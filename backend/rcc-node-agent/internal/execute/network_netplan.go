package execute

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"

	"opensphere.io/rcc/node-agent/internal/netplan"
	"opensphere.io/rcc/node-agent/internal/plan"
)

var netplanBinaryPaths = []string{"/usr/sbin/netplan", "/usr/bin/netplan"}
var networkctlBinaryPaths = []string{"/usr/bin/networkctl", "/bin/networkctl"}

// All file bytes below stay in a root-only local journal. The receipt carries
// its random identifier and digest, never YAML or a caller-supplied path.
type netplanFileImage struct {
	Path                      string
	Before, After             []byte
	BeforeExists, AfterExists bool
	Mode                      os.FileMode
	UID, GID                  int
}

type netplanTransaction struct {
	ID                                                        string `json:"-"`
	Connection, Interface, ConfigurationDigest, RuntimeDigest string
	DefaultInterface                                          string
	Images                                                    []netplanFileImage
}

func (e *NetworkExecutor) netplanBinary() (string, error) {
	if e.NetplanPath != "" {
		return e.NetplanPath, nil
	}
	return resolveBinary(netplanBinaryPaths)
}
func (e *NetworkExecutor) networkctlBinary() (string, error) {
	if e.NetworkctlPath != "" {
		return e.NetworkctlPath, nil
	}
	return resolveBinary(networkctlBinaryPaths)
}
func (e *NetworkExecutor) netplanStateDir() (string, error) {
	if e.StateDir == "" || !filepath.IsAbs(e.StateDir) {
		return "", errors.New("private operation state is required for Netplan recovery")
	}
	root, err := filepath.EvalSymlinks(e.StateDir)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(root)
	if err != nil || !info.IsDir() || info.Mode().Perm()&0o077 != 0 {
		return "", errors.New("Netplan recovery state must be a private directory")
	}
	dir := filepath.Join(root, "netplan")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	resolved, err := filepath.EvalSymlinks(dir)
	if err != nil || resolved != dir {
		return "", errors.New("Netplan recovery directory must not be a symlink")
	}
	if info, err := os.Stat(dir); err != nil || !info.IsDir() || info.Mode().Perm()&0o077 != 0 {
		return "", errors.New("Netplan recovery directory is not private")
	}
	return dir, nil
}

// netplanManagement rechecks the live route, including every IPv4 default
// rather than just the lowest metric one. No known control path is a refusal,
// not permission to operate on an arbitrary link.
func (e *NetworkExecutor) netplanManagement(iface, reviewed string) (string, error) {
	data, err := os.ReadFile(filepath.Join(e.procRoot(), "net/route"))
	if err != nil || len(data) > 256*1024 {
		return "", errors.New("the live management route cannot be established")
	}
	for _, line := range strings.Split(string(data), "\n") {
		f := strings.Fields(line)
		if len(f) >= 8 && f[0] != "Iface" && isZeroHex(f[1]) && isZeroHex(f[7]) && f[0] == iface {
			return "", errors.New("the interface carries a default route and is protected")
		}
	}
	if v6, err := os.ReadFile(filepath.Join(e.procRoot(), "net/ipv6_route")); err == nil {
		if len(v6) > 256*1024 {
			return "", errors.New("the IPv6 route inventory exceeds its bound")
		}
		for _, line := range strings.Split(string(v6), "\n") {
			f := strings.Fields(line)
			if len(f) >= 10 && f[1] == "00" && isZeroHex(f[0]) && f[len(f)-1] == iface {
				return "", errors.New("the interface carries an IPv6 default route and is protected")
			}
		}
	}
	current := defaultRouteInterface(e.procRoot())
	if current == "" || reviewed == "" || current != reviewed {
		return "", errors.New("the management route is unknown or changed since review")
	}
	return current, nil
}

func fileOwner(info os.FileInfo) (int, int) {
	if stat, ok := info.Sys().(*syscall.Stat_t); ok {
		return int(stat.Uid), int(stat.Gid)
	}
	return -1, -1
}

func (e *NetworkExecutor) preflightNetplan(ctx context.Context, args *plan.NetworkConfigureArgs) (*PreparedChange, map[string]string, error) {
	evidence := map[string]string{"adapter": plan.AdapterNetplan, "connection": args.Connection, "interface": args.Interface, "rollbackArmed": "false", "rollbackState": "none"}
	fail := func(err error) (*PreparedChange, map[string]string, error) { return nil, evidence, err }
	if err := e.ConnectionAllowed(args.Connection); err != nil {
		return fail(err)
	}
	if e.Confirm == nil || e.Runner == nil || args.PreState == nil {
		return fail(errors.New("reviewed state, execution and control-center confirmation are required"))
	}
	if args.Gateway != "" {
		return fail(errors.New("a secondary Netplan definition may not introduce a default gateway"))
	}
	if err := e.netplanAddressSafety(args); err != nil {
		return fail(err)
	}
	management, err := e.netplanManagement(args.Interface, args.PreState.DefaultRouteInterface)
	if err != nil {
		return fail(err)
	}
	evidence["defaultRouteInterface"] = management
	cfg, err := netplan.Load(e.NetplanRoot)
	if err != nil {
		return fail(err)
	}
	if args.PreState.ConfigurationDigest == "" || cfg.Digest != args.PreState.ConfigurationDigest {
		return fail(errors.New("Netplan configuration changed since review; request the change again"))
	}
	profile, err := cfg.Find(args.Connection)
	if err != nil {
		return fail(err)
	}
	if profile.Interface != args.Interface || profile.ReadOnlyReason != "" {
		return fail(errors.New("Netplan definition is not an unambiguous supported Ethernet interface: " + profile.ReadOnlyReason))
	}
	before := liveSettings{Interface: profile.Interface, Type: "802-3-ethernet", Method: profile.Method, Addresses: profile.Addresses, Gateway: profile.Gateway, DNS: profile.DNS, Search: profile.Search, MTU: profile.MTU}
	if err := matchesPreState(before, args.PreState); err != nil {
		return fail(err)
	}
	if before.MTU != args.PreState.MTU {
		return fail(errors.New("the persistent MTU changed since review"))
	}
	file := cfg.Files[profile.FileIndex]
	uid, gid := fileOwner(file.Info)
	if e.NetplanRoot == "" && uid != 0 {
		return fail(errors.New("Netplan configuration must be owned by root"))
	}
	after, err := cfg.Change(profile.ID, netplan.Settings{Method: args.Method, Addresses: args.Addresses, DNS: args.DNS, Search: args.SearchDomains, MTU: args.MTU})
	if err != nil {
		return fail(err)
	}
	binary, err := e.netplanBinary()
	if err != nil {
		return fail(err)
	}
	networkctl, err := e.networkctlBinary()
	if err != nil {
		return fail(err)
	}
	if err := e.netplanProvenance(ctx, networkctl, args.Interface, args.Connection); err != nil {
		return fail(err)
	}
	stateDir, err := e.netplanStateDir()
	if err != nil {
		return fail(err)
	}
	stage, err := os.MkdirTemp(stateDir, "stage-")
	if err != nil {
		return fail(err)
	}
	defer os.RemoveAll(stage)
	generated := make([]map[string][]byte, 2)
	for index, name := range []string{"before", "after"} {
		root := filepath.Join(stage, name)
		for _, source := range cfg.Files {
			path := filepath.Join(root, source.Path)
			if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
				return fail(err)
			}
			data := source.Data
			if index == 1 && source.Path == file.Path {
				data = after
			}
			if err := os.WriteFile(path, data, source.Mode); err != nil {
				return fail(err)
			}
		}
		runCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
		result, runErr := e.Runner.Run(runCtx, []string{binary, "generate", "--root-dir", root}, maxNetworkOutput)
		cancel()
		// Native parser diagnostics may quote unrelated YAML credentials. Never
		// forward raw output from generation into a receipt or snapshot.
		if runErr != nil || result.ExitCode != 0 {
			return fail(fmt.Errorf("Netplan %s configuration validation failed", name))
		}
		generated[index], err = generatedFiles(root)
		if err != nil {
			return fail(err)
		}
	}
	allowed := map[string]bool{}
	for _, suffix := range []string{"network", "link"} {
		allowed["run/systemd/network/10-netplan-"+args.Connection+"."+suffix] = true
	}
	for path, data := range generated[0] {
		if !allowed[path] && !bytes.Equal(data, generated[1][path]) {
			return fail(errors.New("the requested settings would change another generated definition"))
		}
	}
	for path, data := range generated[1] {
		if !allowed[path] && !bytes.Equal(data, generated[0][path]) {
			return fail(errors.New("the requested settings would create another generated definition"))
		}
	}
	if _, ok := generated[1]["run/systemd/network/10-netplan-"+args.Connection+".network"]; !ok {
		return fail(errors.New("Netplan did not generate the expected networkd definition"))
	}
	runtimeDigest, err := e.netplanRuntimeDigest()
	if err != nil {
		return fail(err)
	}
	tx := &netplanTransaction{Connection: args.Connection, Interface: args.Interface, ConfigurationDigest: cfg.Digest, RuntimeDigest: runtimeDigest, DefaultInterface: management,
		Images: []netplanFileImage{{Path: file.Path, Before: file.Data, After: after, BeforeExists: true, AfterExists: true, Mode: file.Mode, UID: uid, GID: gid}}}
	paths := []string{}
	for path := range allowed {
		paths = append(paths, path)
	}
	sort.Strings(paths)
	for _, path := range paths {
		actual, exists, info, readErr := e.netplanReadRuntime(path)
		if readErr != nil {
			return fail(readErr)
		}
		old, oldExists := generated[0][path]
		next, nextExists := generated[1][path]
		if exists != oldExists || !bytes.Equal(actual, old) {
			return fail(errors.New("live networkd configuration differs from the persistent Netplan source"))
		}
		mode := os.FileMode(0o644)
		uid, gid := 0, 0
		if exists {
			mode = info.Mode().Perm()
			uid, gid = fileOwner(info)
		}
		tx.Images = append(tx.Images, netplanFileImage{Path: path, Before: actual, After: next, BeforeExists: exists, AfterExists: nextExists, Mode: mode, UID: uid, GID: gid})
	}
	content, err := json.Marshal(tx)
	if err != nil {
		return fail(err)
	}
	// JSON base64 encoding expands the before/after bytes. The same bound is
	// enforced by crash recovery, so prove the journal is recoverable before
	// the operation is armed rather than discovering an oversized record later.
	if len(content) > 2*netplan.MaxBytes {
		return fail(errors.New("Netplan recovery record exceeds its bound; no network change was made"))
	}
	journal, err := os.MkdirTemp(stateDir, "tx-")
	if err != nil {
		return fail(err)
	}
	tx.ID = filepath.Base(journal)
	if err := atomicNetworkWrite(filepath.Join(journal, "transaction.json"), content, 0o600, -1, -1); err != nil {
		return fail(err)
	}
	rollback := map[string]string{"rollbackAdapter": plan.AdapterNetplan, "rollbackConnection": args.Connection, "rollbackNetplanTransaction": tx.ID, "rollbackNetplanDigest": netplan.Digest(content)}
	for k, v := range rollback {
		evidence[k] = v
	}
	evidence["configurationDigest"] = cfg.Digest
	evidence["before"] = describeSettings(before)
	evidence["after"] = describeSettings(liveSettings{Method: args.Method, Addresses: args.Addresses, DNS: args.DNS, Search: args.SearchDomains, MTU: args.MTU})
	evidence["rollbackArmed"] = "true"
	evidence["rollbackState"] = "armed"
	deadline := e.now().Add(time.Duration(args.RollbackSeconds) * time.Second)
	evidence["rollbackDeadline"] = deadline.UTC().Format(time.RFC3339)
	return &PreparedChange{Binary: binary, Before: before, Deadline: deadline, Rollback: rollback, Evidence: evidence, Netplan: tx}, evidence, nil
}

// A connected route can shadow SSH/control peers even without a new default
// gateway. Reject overlaps with another link's live subnet or the host's
// already-protected management peers before the first native command.
func (e *NetworkExecutor) netplanAddressSafety(args *plan.NetworkConfigureArgs) error {
	for _, raw := range args.Addresses {
		prefix, err := netip.ParsePrefix(raw)
		if err != nil || !prefix.Addr().Is4() || !prefix.Addr().IsGlobalUnicast() || prefix.Bits() == 0 {
			return errors.New("secondary Netplan addresses must be unicast IPv4 subnets, not a default route")
		}
		for _, peer := range e.ProtectedAddresses {
			if address, err := netip.ParseAddr(peer); err == nil && prefix.Contains(address) {
				return errors.New("the secondary subnet would shadow a protected management peer")
			}
		}
		data, err := os.ReadFile(filepath.Join(e.procRoot(), "net/route"))
		if err != nil || len(data) > 256*1024 {
			return errors.New("the live route inventory cannot be established")
		}
		for _, line := range strings.Split(string(data), "\n") {
			f := strings.Fields(line)
			if len(f) < 8 || f[0] == "Iface" || f[0] == args.Interface {
				continue
			}
			destination, e1 := hex.DecodeString(f[1])
			mask, e2 := hex.DecodeString(f[7])
			if e1 != nil || e2 != nil || len(destination) != 4 || len(mask) != 4 {
				continue
			}
			for i := 0; i < 2; i++ {
				destination[i], destination[3-i] = destination[3-i], destination[i]
				mask[i], mask[3-i] = mask[3-i], mask[i]
			}
			ones, bits := net.IPMask(mask).Size()
			if bits != 32 || ones == 0 {
				continue
			}
			address := netip.AddrFrom4([4]byte(destination))
			if prefix.Overlaps(netip.PrefixFrom(address, ones).Masked()) {
				return errors.New("the secondary subnet overlaps another interface's live route")
			}
		}
	}
	return nil
}

func generatedFiles(root string) (map[string][]byte, error) {
	files := map[string][]byte{}
	total := 0
	err := filepath.WalkDir(filepath.Join(root, "run"), func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		rel, _ := filepath.Rel(root, path)
		var data []byte
		if d.Type()&os.ModeSymlink != 0 {
			target, err := os.Readlink(path)
			if err != nil {
				return err
			}
			data = []byte("symlink:" + target)
		} else {
			info, err := d.Info()
			if err != nil || !info.Mode().IsRegular() || info.Size() > netplan.MaxBytes {
				return errors.New("generated Netplan output is not bounded")
			}
			data, err = os.ReadFile(path)
			if err != nil {
				return err
			}
		}
		total += len(data)
		if total > 1024*1024 || len(files) > 256 {
			return errors.New("generated Netplan output exceeds its bound")
		}
		files[filepath.ToSlash(rel)] = data
		return nil
	})
	return files, err
}

func (e *NetworkExecutor) netplanReadRuntime(rel string) ([]byte, bool, os.FileInfo, error) {
	path := netplan.RootPath(e.NetplanRoot, rel)
	if filepath.Dir(rel) != "run/systemd/network" {
		return nil, false, nil, errors.New("invalid networkd runtime path")
	}
	parent := filepath.Dir(path)
	real, err := filepath.EvalSymlinks(parent)
	if err != nil || real != parent {
		return nil, false, nil, errors.New("networkd runtime directory cannot be safely resolved")
	}
	info, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return nil, false, nil, nil
	}
	if err != nil {
		return nil, false, nil, err
	}
	uid, _ := fileOwner(info)
	if !info.Mode().IsRegular() || info.Size() > netplan.MaxBytes || info.Mode().Perm()&0o022 != 0 || (e.NetplanRoot == "" && uid != 0) {
		return nil, false, nil, errors.New("networkd file is not a bounded root-owned regular file")
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, false, nil, err
	}
	defer f.Close()
	actual, err := f.Stat()
	if err != nil || !os.SameFile(info, actual) {
		return nil, false, nil, errors.New("networkd file changed while being opened")
	}
	data, err := io.ReadAll(io.LimitReader(f, netplan.MaxBytes+1))
	if err != nil || len(data) > netplan.MaxBytes {
		return nil, false, nil, errors.New("networkd file exceeds its bound")
	}
	return data, true, info, nil
}

func (e *NetworkExecutor) netplanRuntimeDigest() (string, error) {
	entries, err := os.ReadDir(netplan.RootPath(e.NetplanRoot, "run/systemd/network"))
	if err != nil {
		return "", err
	}
	if len(entries) > 128 {
		return "", errors.New("networkd runtime inventory exceeds its bound")
	}
	var record bytes.Buffer
	for _, entry := range entries {
		if entry.IsDir() {
			return "", errors.New("networkd runtime drop-ins are outside this adapter's contract")
		}
		path := "run/systemd/network/" + entry.Name()
		data, exists, info, err := e.netplanReadRuntime(path)
		if err != nil || !exists {
			return "", errors.New("networkd runtime cannot be safely read")
		}
		fmt.Fprintf(&record, "%s\x00%o\x00%s\n", path, info.Mode().Perm(), netplan.Digest(data))
	}
	return netplan.Digest(record.Bytes()), nil
}

func (e *NetworkExecutor) netplanProvenance(ctx context.Context, binary, iface, id string) error {
	runCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	r, err := e.Runner.Run(runCtx, []string{binary, "--json=short", "status", iface}, maxNetworkOutput)
	if err != nil || r.ExitCode != 0 || r.Truncated {
		return errors.New("networkd cannot confirm the live interface definition")
	}
	var state struct {
		Name               string
		NetworkFile        string
		NetworkFileDropins []string
	}
	if json.Unmarshal([]byte(r.Stdout), &state) != nil || state.Name != iface || state.NetworkFile != "/run/systemd/network/10-netplan-"+id+".network" || len(state.NetworkFileDropins) != 0 {
		return errors.New("the live interface is not exclusively managed by its generated Netplan definition")
	}
	return nil
}

func atomicNetworkWrite(path string, data []byte, mode os.FileMode, uid, gid int) error {
	dir := filepath.Dir(path)
	real, err := filepath.EvalSymlinks(dir)
	if err != nil || real != dir {
		return errors.New("network write directory must be a real directory")
	}
	f, err := os.CreateTemp(dir, ".rcc-network-*.tmp")
	if err != nil {
		return err
	}
	name := f.Name()
	defer os.Remove(name)
	if err = f.Chmod(mode.Perm()); err == nil && uid >= 0 && gid >= 0 && os.Geteuid() == 0 {
		err = f.Chown(uid, gid)
	}
	if err == nil {
		_, err = f.Write(data)
	}
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if err = os.Rename(name, path); err != nil {
		return err
	}
	directory, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer directory.Close()
	return directory.Sync()
}

func (e *NetworkExecutor) writeNetplanImage(image netplanFileImage, after bool) error {
	data, exists := image.Before, image.BeforeExists
	if after {
		data, exists = image.After, image.AfterExists
	}
	path := netplan.RootPath(e.NetplanRoot, image.Path)
	if exists {
		return atomicNetworkWrite(path, data, image.Mode, image.UID, image.GID)
	}
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return err
	}
	dir, err := os.Open(filepath.Dir(path))
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

func (e *NetworkExecutor) activateNetplan(ctx context.Context, iface string) error {
	binary, err := e.networkctlBinary()
	if err != nil {
		return err
	}
	for _, argv := range [][]string{{binary, "reload"}, {binary, "reconfigure", "--", iface}} {
		runCtx, cancel := context.WithTimeout(ctx, 60*time.Second)
		r, runErr := e.Runner.Run(runCtx, argv, maxNetworkOutput)
		cancel()
		if runErr != nil || r.ExitCode != 0 {
			return fmt.Errorf("targeted networkd %s failed", argv[1])
		}
	}
	return nil
}

func (e *NetworkExecutor) applyNetplan(ctx context.Context, prepared *PreparedChange, args *plan.NetworkConfigureArgs) (Result, map[string]string, error) {
	tx, evidence := prepared.Netplan, prepared.Evidence
	fail := func(err error) (Result, map[string]string, error) { return Result{ExitCode: -1}, evidence, err }
	noChange := func(err error) (Result, map[string]string, error) {
		evidence["rollbackArmed"] = "false"
		evidence["rollbackState"] = "none"
		return fail(err)
	}
	if tx.Connection != args.Connection || tx.Interface != args.Interface {
		return noChange(errors.New("the prepared Netplan transaction targets another interface"))
	}
	if _, err := e.netplanManagement(tx.Interface, tx.DefaultInterface); err != nil {
		return noChange(err)
	}
	cfg, err := netplan.Load(e.NetplanRoot)
	if err != nil || cfg.Digest != tx.ConfigurationDigest {
		return noChange(errors.New("Netplan changed after preflight; no change was applied"))
	}
	runtime, err := e.netplanRuntimeDigest()
	if err != nil || runtime != tx.RuntimeDigest {
		return noChange(errors.New("networkd runtime changed after preflight; no change was applied"))
	}
	if err := e.netplanAddressSafety(args); err != nil {
		return noChange(err)
	}
	// The journal was fsynced by preflight and its identifier was persisted by
	// OperationRunner before reaching here. No network file was written earlier.
	for _, image := range tx.Images {
		if err = e.writeNetplanImage(image, true); err != nil {
			break
		}
	}
	if err == nil {
		err = e.activateNetplan(ctx, tx.Interface)
	}
	if err == nil {
		err = e.confirmNetplan(ctx, prepared.Deadline, args)
	}
	if err != nil {
		restoreErr := e.restoreNetplan(ctx, tx)
		evidence["rollbackState"] = rollbackOutcome(restoreErr)
		if restoreErr != nil {
			evidence["rollbackError"] = boundEvidence(restoreErr.Error())
		}
		return fail(err)
	}
	evidence["rollbackState"] = "confirmed"
	evidence["confirmedAt"] = e.now().UTC().Format(time.RFC3339)
	return Result{ExitCode: 0, Stdout: "The reviewed Netplan Ethernet definition was applied and confirmed."}, evidence, nil
}

func (e *NetworkExecutor) confirmNetplan(ctx context.Context, deadline time.Time, args *plan.NetworkConfigureArgs) error {
	interval := e.confirmInterval()
	attempts := 8
	if interval >= time.Second {
		attempts = int(time.Duration(plan.MaxRollbackSeconds)*time.Second/interval) + 2
	}
	var last error
	for i := 0; i < attempts; i++ {
		probe, cancel := context.WithTimeout(ctx, interval)
		last = e.netplanTargetReady(probe, args)
		if last == nil {
			last = e.Confirm(probe)
		}
		cancel()
		if last == nil {
			return nil
		}
		if !e.now().Before(deadline) {
			return errors.New("Netplan target state or central connectivity was not confirmed before the rollback deadline")
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(interval):
		}
	}
	return errors.New("Netplan target state or central connectivity could not be confirmed")
}

func (e *NetworkExecutor) netplanTargetReady(ctx context.Context, args *plan.NetworkConfigureArgs) error {
	if _, err := e.netplanManagement(args.Interface, args.PreState.DefaultRouteInterface); err != nil {
		return err
	}
	binary := e.IPPath
	var err error
	if binary == "" {
		binary, err = resolveBinary(ipPathsForNetplan)
	}
	if err != nil {
		return err
	}
	r, err := e.Runner.Run(ctx, []string{binary, "-j", "-4", "addr", "show", "dev", args.Interface}, maxNetworkOutput)
	if err != nil || r.ExitCode != 0 || r.Truncated {
		return errors.New("target address state could not be read")
	}
	var links []struct {
		IfName    string `json:"ifname"`
		MTU       int    `json:"mtu"`
		Addresses []struct {
			Local     string `json:"local"`
			PrefixLen int    `json:"prefixlen"`
		} `json:"addr_info"`
	}
	if json.Unmarshal([]byte(r.Stdout), &links) != nil || len(links) != 1 || links[0].IfName != args.Interface {
		return errors.New("target interface was not found")
	}
	if args.MTU != 0 && links[0].MTU != args.MTU {
		return errors.New("target MTU was not applied")
	}
	actual := []string{}
	for _, a := range links[0].Addresses {
		if ip, err := netip.ParseAddr(a.Local); err == nil && ip.Is4() {
			actual = append(actual, fmt.Sprintf("%s/%d", ip, a.PrefixLen))
		}
	}
	if args.Method == "manual" && !sameSet(actual, args.Addresses) {
		return errors.New("target static address set was not applied")
	}
	if args.Method == "auto" && len(actual) == 0 {
		return errors.New("target DHCP address has not been acquired")
	}
	return nil
}

var ipPathsForNetplan = []string{"/usr/sbin/ip", "/sbin/ip", "/usr/bin/ip", "/bin/ip"}

func (e *NetworkExecutor) restoreNetplan(ctx context.Context, tx *netplanTransaction) error {
	// Refuse to overwrite an administrator's concurrent edit. An interrupted
	// apply can leave each individual file in either its before or after state.
	for _, image := range tx.Images {
		var data []byte
		var exists bool
		var err error
		if strings.HasPrefix(image.Path, "etc/netplan/") {
			data, _, err = netplan.ReadFile(e.NetplanRoot, image.Path)
			exists = err == nil
		} else {
			data, exists, _, err = e.netplanReadRuntime(image.Path)
		}
		if err != nil && !os.IsNotExist(err) {
			return err
		}
		isBefore := exists == image.BeforeExists && bytes.Equal(data, image.Before)
		isAfter := exists == image.AfterExists && bytes.Equal(data, image.After)
		if !isBefore && !isAfter {
			return errors.New("a Netplan recovery target was edited independently; it was not overwritten")
		}
	}
	for _, image := range tx.Images {
		if err := e.writeNetplanImage(image, false); err != nil {
			return err
		}
	}
	restoreCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Minute)
	defer cancel()
	return e.activateNetplan(restoreCtx, tx.Interface)
}

func (e *NetworkExecutor) restoreNetplanEvidence(ctx context.Context, evidence map[string]string) (string, error) {
	if err := e.ConnectionAllowed(evidence["rollbackConnection"]); err != nil {
		return "", err
	}
	id := evidence["rollbackNetplanTransaction"]
	if !strings.HasPrefix(id, "tx-") || !netplan.ValidID(id) {
		return "", errors.New("invalid Netplan recovery identifier")
	}
	dir, err := e.netplanStateDir()
	if err != nil {
		return "", err
	}
	path := filepath.Join(dir, id, "transaction.json")
	real, err := filepath.EvalSymlinks(path)
	if err != nil || real != path {
		return "", errors.New("Netplan recovery journal must not be reached through a symlink")
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 2*netplan.MaxBytes || info.Mode().Perm() != 0o600 {
		return "", errors.New("Netplan recovery journal is not private or bounded")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	if netplan.Digest(data) != evidence["rollbackNetplanDigest"] {
		return "", errors.New("Netplan recovery journal digest does not match")
	}
	var tx netplanTransaction
	if json.Unmarshal(data, &tx) != nil || tx.Connection != evidence["rollbackConnection"] || !netplan.ValidID(tx.Connection) || len(tx.Images) != 3 {
		return "", errors.New("Netplan recovery journal is invalid")
	}
	if len(tx.Interface) > 15 || tx.Interface == "" || strings.ContainsAny(tx.Interface, "/ \t\n") {
		return "", errors.New("invalid recovery interface")
	}
	if !strings.HasPrefix(tx.Images[0].Path, "etc/netplan/") || !netplan.SafePath(tx.Images[0].Path) {
		return "", errors.New("invalid persistent recovery path")
	}
	for i, suffix := range []string{"link", "network"} {
		if tx.Images[i+1].Path != "run/systemd/network/10-netplan-"+tx.Connection+"."+suffix {
			return "", errors.New("invalid runtime recovery path")
		}
	}
	if err := e.restoreNetplan(ctx, &tx); err != nil {
		return "", err
	}
	return "the previous Netplan source and generated target files were restored after an interrupted change", nil
}
