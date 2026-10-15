// Package netplan reads the persistent configuration without starting Python,
// changing a file, or forwarding any unrelated (possibly secret) YAML field.
// Mutation is deliberately narrower than Netplan itself: one unambiguous,
// networkd-rendered Ethernet definition, never a bridge, bond, tunnel or a
// definition split over several files. Netplan's list-concatenation rules make
// a second override file an unsafe way to replace an address list.
package netplan

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"syscall"

	"go.yaml.in/yaml/v3"
)

const MaxBytes = 256 * 1024
const MaxFiles = 32

var ErrNotConfigured = errors.New("no Netplan YAML configuration was found")
var idPattern = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9_.-]{0,62}[A-Za-z0-9])?$`)
var interfacePattern = regexp.MustCompile(`^[a-z][a-z0-9_.-]{0,14}$`)

func ValidID(s string) bool { return idPattern.MatchString(s) && s != "." && s != ".." }

// File is private host-local state. Content must never be put in a snapshot or
// receipt: other definitions in the same file can contain credentials.
type File struct {
	Path string
	Data []byte
	Mode os.FileMode
	Info os.FileInfo
	doc  *yaml.Node
}

type Profile struct {
	ID, Interface, Method, Gateway string
	Addresses, DNS, Search         []string
	MTU                            int
	ReadOnlyReason                 string
	FileIndex                      int
	node                           *yaml.Node
}

type Config struct {
	Files    []File
	Profiles []Profile
	Digest   string
}

func RootPath(root, rel string) string {
	if root == "" {
		root = "/"
	}
	if real, err := filepath.EvalSymlinks(root); err == nil {
		root = real
	}
	return filepath.Join(root, rel)
}

func Digest(data []byte) string {
	sum := sha256.Sum256(data)
	return "sha256:" + hex.EncodeToString(sum[:])
}

// ReadFile refuses special files, symlinks, loose permissions, truncation and
// an inode exchanged while it was opened. Parent paths are checked as well.
func ReadFile(root, rel string) ([]byte, os.FileInfo, error) {
	if !SafePath(rel) {
		return nil, nil, errors.New("invalid Netplan path")
	}
	path := RootPath(root, rel)
	parent := filepath.Dir(path)
	resolved, err := filepath.EvalSymlinks(parent)
	if err != nil {
		return nil, nil, err
	}
	// /lib is a root-owned /usr/lib symlink on Ubuntu. It is read-only here;
	// writes are confined to real /etc and /run directories by the executor.
	if !strings.HasPrefix(rel, "lib/") && resolved != parent {
		return nil, nil, errors.New("Netplan directory is reached through a symlink")
	}
	if parentInfo, err := os.Stat(parent); err != nil || parentInfo.Mode().Perm()&0o022 != 0 {
		return nil, nil, errors.New("Netplan directory must not be group/world writable")
	}
	info, err := os.Lstat(path)
	if err != nil {
		return nil, nil, err
	}
	if !info.Mode().IsRegular() || info.Mode().Perm()&0o022 != 0 || info.Size() > MaxBytes {
		return nil, nil, errors.New("Netplan file must be a bounded regular file without group/world write access")
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, nil, err
	}
	defer f.Close()
	actual, err := f.Stat()
	if err != nil || !os.SameFile(info, actual) {
		return nil, nil, errors.New("Netplan file changed while being opened")
	}
	data, err := io.ReadAll(io.LimitReader(f, MaxBytes+1))
	if err != nil || len(data) > MaxBytes {
		return nil, nil, errors.New("Netplan file exceeds its read bound")
	}
	return data, actual, nil
}

func SafePath(rel string) bool {
	if filepath.IsAbs(rel) || filepath.Clean(rel) != rel {
		return false
	}
	parts := strings.Split(filepath.ToSlash(rel), "/")
	if len(parts) != 3 || (parts[0] != "etc" && parts[0] != "run" && parts[0] != "lib") || parts[1] != "netplan" {
		return false
	}
	base := strings.TrimSuffix(parts[2], ".yaml")
	return strings.HasSuffix(parts[2], ".yaml") && ValidID(base)
}

// Load implements Netplan's directory shadowing and lexical file order. A
// definition spread over files is reported, but is not offered for mutation.
func Load(root string) (*Config, error) {
	selected := map[string]string{}
	for _, directory := range []string{"lib/netplan", "etc/netplan", "run/netplan"} {
		entries, err := os.ReadDir(RootPath(root, directory))
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return nil, errors.New("Netplan configuration directory cannot be read")
		}
		for _, entry := range entries {
			if !strings.HasSuffix(entry.Name(), ".yaml") {
				continue
			}
			rel := directory + "/" + entry.Name()
			if !SafePath(rel) {
				return nil, errors.New("Netplan filename is outside the supported grammar")
			}
			selected[entry.Name()] = rel
			if len(selected) > MaxFiles {
				return nil, errors.New("too many Netplan configuration files")
			}
		}
	}
	if len(selected) == 0 {
		return nil, ErrNotConfigured
	}
	names := make([]string, 0, len(selected))
	for name := range selected {
		names = append(names, name)
	}
	sort.Strings(names)
	cfg := &Config{}
	hash := sha256.New()
	total := 0
	renderer := "networkd"
	counts := map[string]int{}
	dependencies := map[string]bool{}
	for _, name := range names {
		rel := selected[name]
		data, info, err := ReadFile(root, rel)
		if err != nil {
			return nil, fmt.Errorf("Netplan file %s cannot be safely read", name)
		}
		total += len(data)
		if total > MaxBytes {
			return nil, errors.New("Netplan configuration exceeds its total read bound")
		}
		doc, err := parse(data)
		if err != nil {
			return nil, errors.New("Netplan YAML is malformed or uses unsupported aliases, tags or duplicate keys")
		}
		net := field(doc.Content[0], "network")
		if net == nil || net.Kind != yaml.MappingNode {
			return nil, errors.New("Netplan YAML has no network mapping")
		}
		if v := scalar(net, "version"); v != "" && v != "2" {
			return nil, errors.New("unsupported Netplan format version")
		}
		if v := scalar(net, "renderer"); v != "" {
			renderer = v
		}
		fileIndex := len(cfg.Files)
		cfg.Files = append(cfg.Files, File{Path: rel, Data: data, Mode: info.Mode().Perm(), Info: info, doc: doc})
		uid, gid := uint32(0), uint32(0)
		if stat, ok := info.Sys().(*syscall.Stat_t); ok {
			uid, gid = stat.Uid, stat.Gid
		}
		fmt.Fprintf(hash, "%s\x00%o\x00%d:%d\x00%d\x00", rel, info.Mode().Perm(), uid, gid, len(data))
		hash.Write(data)
		if eths := field(net, "ethernets"); eths != nil {
			if eths.Kind != yaml.MappingNode {
				return nil, errors.New("Netplan Ethernet definitions are not a mapping")
			}
			for i := 0; i < len(eths.Content); i += 2 {
				id, node := eths.Content[i].Value, eths.Content[i+1]
				counts[id]++
				cfg.Profiles = append(cfg.Profiles, profile(id, node, fileIndex))
			}
		}
		for _, section := range []string{"bridges", "bonds", "vrfs", "vlans"} {
			if defs := field(net, section); defs != nil && defs.Kind == yaml.MappingNode {
				for i := 1; i < len(defs.Content); i += 2 {
					if refs := field(defs.Content[i], "interfaces"); refs != nil {
						for _, ref := range refs.Content {
							dependencies[ref.Value] = true
						}
					}
					if ref := scalar(defs.Content[i], "link"); ref != "" {
						dependencies[ref] = true
					}
				}
			}
		}
	}
	cfg.Digest = "sha256:" + hex.EncodeToString(hash.Sum(nil))
	for i := range cfg.Profiles {
		p := &cfg.Profiles[i]
		r := scalar(p.node, "renderer")
		if r == "" {
			r = renderer
		}
		if r != "networkd" {
			p.ReadOnlyReason = "only the netplan networkd renderer is supported"
		}
		if counts[p.ID] != 1 {
			p.ReadOnlyReason = "the Netplan definition is split over several files"
		}
		if dependencies[p.ID] {
			p.ReadOnlyReason = "the interface belongs to a bridge, bond, VLAN or VRF"
		}
		if !strings.HasPrefix(cfg.Files[p.FileIndex].Path, "etc/netplan/") {
			p.ReadOnlyReason = "only persistent definitions in /etc/netplan can be changed"
		}
		for j := range cfg.Profiles {
			if i != j && p.Interface != "" && p.Interface == cfg.Profiles[j].Interface {
				p.ReadOnlyReason = "several Netplan definitions match this interface"
			}
		}
	}
	return cfg, nil
}

func parse(data []byte) (*yaml.Node, error) {
	var doc yaml.Node
	decoder := yaml.NewDecoder(bytes.NewReader(data))
	if err := decoder.Decode(&doc); err != nil {
		return nil, err
	}
	var extra yaml.Node
	if err := decoder.Decode(&extra); err != io.EOF {
		return nil, errors.New("multiple YAML documents")
	}
	count := 0
	var check func(*yaml.Node, int) error
	check = func(n *yaml.Node, depth int) error {
		count++
		if count > 8192 || depth > 24 || n.Kind == yaml.AliasNode || n.Anchor != "" {
			return errors.New("YAML bounds or aliases")
		}
		if n.Kind != yaml.DocumentNode && !strings.HasPrefix(n.Tag, "!!") {
			return errors.New("custom YAML tag")
		}
		if n.Kind == yaml.MappingNode {
			seen := map[string]bool{}
			for i := 0; i < len(n.Content); i += 2 {
				key := n.Content[i]
				if key.Kind != yaml.ScalarNode || key.Tag != "!!str" || seen[key.Value] {
					return errors.New("duplicate or non-string YAML key")
				}
				seen[key.Value] = true
			}
		}
		for _, child := range n.Content {
			if err := check(child, depth+1); err != nil {
				return err
			}
		}
		return nil
	}
	if len(doc.Content) != 1 || doc.Content[0].Kind != yaml.MappingNode {
		return nil, errors.New("missing YAML mapping")
	}
	if err := check(&doc, 0); err != nil {
		return nil, err
	}
	return &doc, nil
}

func field(node *yaml.Node, key string) *yaml.Node {
	if node == nil || node.Kind != yaml.MappingNode {
		return nil
	}
	for i := 0; i < len(node.Content); i += 2 {
		if node.Content[i].Value == key {
			return node.Content[i+1]
		}
	}
	return nil
}

func scalar(node *yaml.Node, key string) string {
	n := field(node, key)
	if n == nil || n.Kind != yaml.ScalarNode {
		return ""
	}
	return n.Value
}

func stringList(node *yaml.Node) ([]string, bool) {
	list := []string{}
	if node == nil {
		return list, true
	}
	if node.Kind != yaml.SequenceNode || len(node.Content) > 8 {
		return list, false
	}
	for _, item := range node.Content {
		if item.Kind != yaml.ScalarNode {
			return list, false
		}
		list = append(list, item.Value)
	}
	return list, true
}

func profile(id string, node *yaml.Node, fileIndex int) Profile {
	p := Profile{ID: id, FileIndex: fileIndex, node: node, Method: "manual", Addresses: []string{}, DNS: []string{}, Search: []string{}}
	refuse := func(s string) {
		if p.ReadOnlyReason == "" {
			p.ReadOnlyReason = s
		}
	}
	p.Gateway = scalar(node, "gateway4")
	if !ValidID(id) || node.Kind != yaml.MappingNode {
		refuse("the Netplan definition is outside the supported grammar")
		return p
	}
	p.Interface = scalar(node, "set-name")
	if p.Interface == "" && field(node, "match") == nil {
		p.Interface = id
	}
	if !interfacePattern.MatchString(p.Interface) {
		refuse("the Netplan definition does not identify one literal interface name")
	}
	if p.Interface == "lo" {
		refuse("the loopback interface is protected")
	}
	for _, prefix := range []string{"cni", "flannel", "docker", "kube", "veth"} {
		if strings.HasPrefix(p.Interface, prefix) {
			refuse("container-network interfaces are reported read-only")
		}
	}
	allowed := map[string]bool{}
	for _, k := range []string{"renderer", "match", "set-name", "dhcp4", "dhcp6", "addresses", "nameservers", "mtu", "optional", "accept-ra", "link-local", "dhcp4-overrides"} {
		allowed[k] = true
	}
	for i := 0; i < len(node.Content); i += 2 {
		if !allowed[node.Content[i].Value] {
			refuse("the Ethernet definition contains settings outside the supported IPv4 subset")
		}
	}
	if v := scalar(node, "dhcp4"); v == "true" {
		p.Method = "auto"
	} else if v != "" && v != "false" {
		refuse("dhcp4 is not a Boolean")
	}
	if scalar(node, "dhcp6") == "true" || scalar(node, "accept-ra") == "true" {
		refuse("dynamic IPv6 profiles are reported read-only")
	}
	if match := field(node, "match"); match != nil {
		if match.Kind != yaml.MappingNode {
			refuse("the match rule is not a mapping")
		} else {
			for i := 0; i < len(match.Content); i += 2 {
				if match.Content[i].Value != "macaddress" {
					refuse("wildcard and driver match rules are reported read-only")
				}
			}
		}
	}
	var ok bool
	p.Addresses, ok = stringList(field(node, "addresses"))
	if !ok {
		refuse("the static address list is not bounded")
	}
	for _, a := range p.Addresses {
		if v, err := netip.ParsePrefix(a); err != nil || !v.Addr().Is4() {
			refuse("only plain IPv4 address lists can be changed")
		}
	}
	if p.Method == "auto" && len(p.Addresses) != 0 {
		refuse("mixed static and dynamic IPv4 definitions are reported read-only")
	}
	if v := scalar(node, "mtu"); v != "" {
		p.MTU, _ = strconv.Atoi(v)
		if p.MTU < 1280 || p.MTU > 9216 {
			refuse("the configured MTU is outside the supported range")
		}
	}
	if ns := field(node, "nameservers"); ns != nil {
		if ns.Kind != yaml.MappingNode {
			refuse("nameservers is not a mapping")
		} else {
			for i := 0; i < len(ns.Content); i += 2 {
				if ns.Content[i].Value != "addresses" && ns.Content[i].Value != "search" {
					refuse("unsupported nameserver settings")
				}
			}
		}
		p.DNS, ok = stringList(field(ns, "addresses"))
		if !ok {
			refuse("the resolver list is not bounded")
		}
		p.Search, ok = stringList(field(ns, "search"))
		if !ok {
			refuse("the resolver search list is not bounded")
		}
	}
	return p
}

func (c *Config) Find(id string) (Profile, error) {
	var found *Profile
	for i := range c.Profiles {
		if c.Profiles[i].ID == id {
			if found != nil {
				return Profile{}, errors.New("Netplan definition is split over files")
			}
			found = &c.Profiles[i]
		}
	}
	if found == nil {
		return Profile{}, errors.New("Netplan definition was not found")
	}
	return *found, nil
}

type Settings struct {
	Method                 string
	Addresses, DNS, Search []string
	MTU                    int
}

// Change updates only the named definition in its existing source file. There
// is no free-form YAML, filename, renderer, route or command in the request.
func (c *Config) Change(id string, desired Settings) ([]byte, error) {
	p, err := c.Find(id)
	if err != nil {
		return nil, err
	}
	if p.ReadOnlyReason != "" {
		return nil, errors.New(p.ReadOnlyReason)
	}
	doc, err := parse(c.Files[p.FileIndex].Data)
	if err != nil {
		return nil, err
	}
	node := field(field(field(doc.Content[0], "network"), "ethernets"), id)
	set := func(key string, value any) { put(node, key, value) }
	set("dhcp4", desired.Method == "auto")
	// A secondary link must not acquire a new default path through DHCP or RA.
	set("accept-ra", false)
	if desired.Method == "auto" {
		overrides := field(node, "dhcp4-overrides")
		if overrides == nil {
			put(node, "dhcp4-overrides", map[string]any{})
			overrides = field(node, "dhcp4-overrides")
		}
		put(overrides, "use-routes", false)
	}
	set("addresses", append([]string{}, desired.Addresses...))
	set("nameservers", map[string]any{"addresses": append([]string{}, desired.DNS...), "search": append([]string{}, desired.Search...)})
	if desired.MTU != 0 {
		set("mtu", desired.MTU)
	}
	var buf bytes.Buffer
	enc := yaml.NewEncoder(&buf)
	enc.SetIndent(2)
	if err := enc.Encode(doc); err != nil {
		return nil, err
	}
	if err := enc.Close(); err != nil {
		return nil, err
	}
	if buf.Len() > MaxBytes {
		return nil, errors.New("changed Netplan file exceeds its bound")
	}
	return buf.Bytes(), nil
}

func put(node *yaml.Node, key string, value any) {
	var n yaml.Node
	_ = n.Encode(value)
	for i := 0; i < len(node.Content); i += 2 {
		if node.Content[i].Value == key {
			n.HeadComment = node.Content[i+1].HeadComment
			n.LineComment = node.Content[i+1].LineComment
			node.Content[i+1] = &n
			return
		}
	}
	node.Content = append(node.Content, &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: key}, &n)
}
