package netplan

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeFixture(t *testing.T, root, name, body string) {
	t.Helper()
	path := filepath.Join(root, name)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

const twoLinks = `# cloud-init-owned primary definition is preserved
network:
  version: 2
  ethernets:
    uplink:
      match:
        macaddress: "02:00:00:00:00:01"
      set-name: eth0
      dhcp4: true
      mtu: 9000
    data:
      match:
        macaddress: "02:00:00:00:00:02"
      set-name: eth1
      dhcp4: false
      addresses: [192.0.2.10/24]
      mtu: 1500
  wifis:
    wifi0:
      access-points:
        office:
          password: "must-stay-local"
`

func TestLoadSelectsEffectiveFilesInNativeOrder(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, root, "lib/netplan/10-base.yaml", "network: {version: 2, renderer: NetworkManager}")
	writeFixture(t, root, "etc/netplan/10-base.yaml", "network: {version: 2, renderer: NetworkManager}")
	writeFixture(t, root, "run/netplan/10-base.yaml", "network: {version: 2, renderer: networkd}")
	writeFixture(t, root, "etc/netplan/20-links.yaml", twoLinks)
	cfg, err := Load(root)
	if err != nil {
		t.Fatal(err)
	}
	if len(cfg.Files) != 2 || cfg.Files[0].Path != "run/netplan/10-base.yaml" {
		t.Fatalf("wrong precedence: %+v", cfg.Files)
	}
	p, err := cfg.Find("data")
	if err != nil || p.Interface != "eth1" || p.ReadOnlyReason != "" || p.MTU != 1500 {
		t.Fatalf("profile: %+v, %v", p, err)
	}
	if strings.Contains(cfg.Digest, "must-stay-local") {
		t.Fatal("configuration must be represented by a digest only")
	}
	old := cfg.Digest
	writeFixture(t, root, "etc/netplan/20-links.yaml", twoLinks+"# manual edit\n")
	next, _ := Load(root)
	if old == next.Digest {
		t.Fatal("even a concurrent source edit must invalidate review")
	}
}

func TestChangeReplacesListsInTheExistingDefinitionAndPreservesOthers(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, root, "etc/netplan/50-cloud-init.yaml", twoLinks)
	cfg, err := Load(root)
	if err != nil {
		t.Fatal(err)
	}
	changed, err := cfg.Change("data", Settings{Method: "manual", Addresses: []string{"192.0.2.20/24"}, DNS: []string{"192.0.2.53"}, MTU: 1400})
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(changed, []byte("192.0.2.10/24")) {
		t.Fatal("an override file would append the previous address; this must replace it")
	}
	if !bytes.Contains(changed, []byte("must-stay-local")) || !bytes.Contains(changed, []byte("cloud-init-owned")) {
		t.Fatal("unrelated credentials and comments must remain in the local file")
	}
	writeFixture(t, root, "etc/netplan/50-cloud-init.yaml", string(changed))
	after, err := Load(root)
	if err != nil {
		t.Fatal(err)
	}
	uplink, _ := after.Find("uplink")
	oldUplink, _ := cfg.Find("uplink")
	if uplink.Method != oldUplink.Method || uplink.MTU != 9000 || uplink.Interface != "eth0" {
		t.Fatal("primary settings changed")
	}
	data, _ := after.Find("data")
	if len(data.Addresses) != 1 || data.Addresses[0] != "192.0.2.20/24" || data.MTU != 1400 {
		t.Fatalf("wrong desired settings: %+v", data)
	}
}

func TestSecondaryDHCPDoesNotIntroduceANewDefaultRoute(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, root, "etc/netplan/60-test.yaml", twoLinks)
	cfg, _ := Load(root)
	value, err := cfg.Change("data", Settings{Method: "auto"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(value), "use-routes: false") || !strings.Contains(string(value), "accept-ra: false") {
		t.Fatal("secondary DHCP and RA must not create a default path")
	}
	writeFixture(t, root, "etc/netplan/60-test.yaml", string(value))
	next, err := Load(root)
	if err != nil {
		t.Fatal(err)
	}
	p, _ := next.Find("data")
	if len(p.Addresses) != 0 || p.Method != "auto" {
		t.Fatalf("automatic state: %+v", p)
	}
}

func TestSplitDefinitionsAndCompoundDevicesAreNotOfferedForMutation(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, root, "etc/netplan/10-first.yaml", twoLinks)
	writeFixture(t, root, "etc/netplan/20-second.yaml", "network:\n  version: 2\n  ethernets:\n    data: {dhcp4: true}\n  bridges:\n    br0: {interfaces: [uplink]}\n")
	cfg, err := Load(root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := cfg.Find("data"); err == nil {
		t.Fatal("a split definition must not be mistaken for one source file")
	}
	p, _ := cfg.Find("uplink")
	if !strings.Contains(p.ReadOnlyReason, "bridge") {
		t.Fatal("bridge members must not be changed independently")
	}
}

func TestMalformedAliasedDuplicateAndUnboundedYAMLFailClosed(t *testing.T) {
	cases := []string{
		"network: {version: 2, version: 2}",
		"network: &x {version: 2}\nother: *x\n",
		"network: !custom {version: 2}",
		"network: {version: 2}\n---\nnetwork: {}",
		"network: [",
		strings.Repeat(" ", MaxBytes+1),
	}
	for _, body := range cases {
		root := t.TempDir()
		writeFixture(t, root, "etc/netplan/60-test.yaml", body)
		if _, err := Load(root); err == nil {
			t.Errorf("unsafe YAML was accepted: %.60q", body)
		}
	}
}

func TestSymlinksAndWritableSourcesAreRefused(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, root, "etc/netplan/60-test.yaml", twoLinks)
	path := filepath.Join(root, "etc/netplan/60-test.yaml")
	if err := os.Chmod(path, 0o666); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(root); err == nil {
		t.Fatal("world-writable network configuration must not be trusted")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/etc/passwd", path); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(root); err == nil {
		t.Fatal("symlinked network files must not be followed")
	}
}

func TestUnsupportedProfileShapesRemainReadableButNotChangeable(t *testing.T) {
	for _, body := range []string{
		"renderer: NetworkManager\n      dhcp4: true",
		"dhcp6: true",
		"dhcp4: true\n      addresses: [192.0.2.10/24]",
		"addresses: [2001:db8::1/64]",
		"gateway4: 192.0.2.1",
		"match: {name: 'eth*'}",
	} {
		root := t.TempDir()
		writeFixture(t, root, "etc/netplan/60-test.yaml", "network:\n  version: 2\n  ethernets:\n    eth1:\n      "+body+"\n")
		cfg, err := Load(root)
		if err != nil {
			t.Fatal(err)
		}
		p, _ := cfg.Find("eth1")
		if p.ReadOnlyReason == "" {
			t.Errorf("unsupported profile was offered: %s", body)
		}
		if _, err := cfg.Change("eth1", Settings{Method: "auto"}); err == nil {
			t.Fatal("read-only profile must not be changed")
		}
	}
}
