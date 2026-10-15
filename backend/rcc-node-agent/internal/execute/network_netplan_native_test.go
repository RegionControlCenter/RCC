package execute

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"opensphere.io/rcc/node-agent/internal/netplan"
	"opensphere.io/rcc/node-agent/internal/plan"
)

// This integration test must be explicitly run in a disposable Linux mount,
// PID and network namespace. It refuses the host namespace and requires
// sentinels on the private /etc/netplan bind mount and private /run tmpfs.
// Ordinary developer test runs never change their network.
func TestNetplanNativeNamespace(t *testing.T) {
	if os.Getenv("RCC_NETPLAN_NAMESPACE_TEST") != "47958" {
		t.Skip("requires the isolated native Netplan fixture")
	}
	for kind, key := range map[string]string{"net": "RCC_NETPLAN_HOST_NETNS", "mnt": "RCC_NETPLAN_HOST_MNTNS", "pid": "RCC_NETPLAN_HOST_PIDNS"} {
		actual, err := os.Readlink("/proc/self/ns/" + kind)
		if err != nil || os.Getenv(key) == "" || actual == os.Getenv(key) {
			t.Fatal("native network tests may not run in a host namespace")
		}
	}
	for _, path := range []string{"/etc/netplan/.rcc-netplan-lab", "/run/.rcc-netplan-lab"} {
		value, err := os.ReadFile(path)
		if err != nil || strings.TrimSpace(string(value)) != "47958" {
			t.Fatal("missing isolated network filesystem sentinel")
		}
	}
	if os.Geteuid() != 0 {
		t.Fatal("native fixture requires namespace-local root")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	source := `# isolated integration fixture, never a cloud host definition
network:
  version: 2
  ethernets:
    rccmgmt0:
      dhcp4: false
      accept-ra: false
      addresses: [192.0.2.1/24]
      routes: [{to: default, via: 192.0.2.254}]
    rccdata0:
      dhcp4: false
      accept-ra: false
      addresses: [198.51.100.10/24]
      mtu: 1500
`
	path := "/etc/netplan/60-rcc-lab.yaml"
	if err := os.WriteFile(path, []byte(source), 0o600); err != nil {
		t.Fatal(err)
	}
	runner := ExecRunner{}
	run := func(argv ...string) {
		t.Helper()
		r, err := runner.Run(ctx, argv, 4096)
		if err != nil || r.ExitCode != 0 {
			t.Fatalf("native command %v failed: %v %s", argv, err, r.Stdout)
		}
	}
	run("/usr/sbin/netplan", "generate")
	run("/usr/bin/networkctl", "reload")
	run("/usr/bin/networkctl", "reconfigure", "--", "rccmgmt0", "rccdata0")
	deadline := time.Now().Add(8 * time.Second)
	for defaultRouteInterface("/proc") != "rccmgmt0" {
		if time.Now().After(deadline) {
			t.Fatal("isolated management fixture did not come up")
		}
		time.Sleep(100 * time.Millisecond)
	}
	primaryPath := "/run/systemd/network/10-netplan-rccmgmt0.network"
	primaryBefore, err := os.ReadFile(primaryPath)
	if err != nil {
		t.Fatal(err)
	}
	state := t.TempDir()
	if err := os.Chmod(state, 0o700); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }))
	defer server.Close()
	confirm := func(ctx context.Context) error {
		req, _ := http.NewRequestWithContext(ctx, http.MethodHead, server.URL, nil)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			return err
		}
		resp.Body.Close()
		if resp.StatusCode != 204 {
			return errors.New("unexpected control fixture response")
		}
		return nil
	}
	for _, failure := range []bool{false, true} {
		cfg, err := netplan.Load("/")
		if err != nil {
			t.Fatal(err)
		}
		args := &plan.NetworkConfigureArgs{Adapter: plan.AdapterNetplan, Connection: "rccdata0", Interface: "rccdata0", Method: "manual", Addresses: []string{"198.51.100.20/24"}, DNS: []string{"198.51.100.53"}, MTU: 1400, RollbackSeconds: 30,
			PreState: &plan.NetworkPreState{Method: "manual", Addresses: []string{"198.51.100.10/24"}, MTU: 1500, DefaultRouteInterface: "rccmgmt0", ConfigurationDigest: cfg.Digest}}
		e := &NetworkExecutor{Runner: runner, Enabled: true, Allowlist: []string{"rccdata0"}, StateDir: state, Confirm: confirm, ProcRoot: "/proc", ConfirmInterval: 250 * time.Millisecond}
		if failure {
			e.Confirm = func(context.Context) error { return errors.New("controlled central connectivity failure") }
		}
		prepared, _, err := e.Preflight(ctx, args)
		if err != nil {
			t.Fatalf("native preflight: %v", err)
		}
		result, evidence, err := e.Apply(ctx, prepared, args)
		if failure {
			if err == nil || evidence["rollbackState"] != "rolled-back" {
				t.Fatalf("native failure did not roll back: %v %+v", err, evidence)
			}
		} else {
			if err != nil || result.ExitCode != 0 || evidence["rollbackState"] != "confirmed" {
				t.Fatalf("native apply: %v %+v", err, evidence)
			}
			if err := e.netplanTargetReady(ctx, args); err != nil {
				t.Fatal(err)
			}
			// Inspect the real daemon's resolved DNS property, not just a YAML
			// string, before restoring the isolated fixture for the next case.
			r, err := runner.Run(ctx, []string{"/usr/bin/networkctl", "--json=short", "status", "rccdata0"}, maxNetworkOutput)
			if err != nil || r.ExitCode != 0 {
				t.Fatal("native target daemon state unavailable")
			}
			var actual map[string]json.RawMessage
			if json.Unmarshal([]byte(r.Stdout), &actual) != nil || len(actual["DNS"]) == 0 || string(actual["DNS"]) == "[]" {
				t.Fatal("native DNS settings did not reach networkd")
			}
			if _, err := e.RestoreFromEvidence(ctx, prepared.Rollback); err != nil {
				t.Fatalf("native recovery: %v", err)
			}
		}
		current, err := os.ReadFile(path)
		if err != nil || string(current) != source {
			t.Fatal("native rollback did not restore exact source bytes")
		}
		primaryAfter, err := os.ReadFile(primaryPath)
		if err != nil || string(primaryBefore) != string(primaryAfter) {
			t.Fatal("native changes touched the management definition")
		}
		if defaultRouteInterface("/proc") != "rccmgmt0" {
			t.Fatal("native changes moved the management route")
		}
		if _, err := os.Stat(filepath.Join(state, "netplan")); err != nil {
			t.Fatal("durable native recovery state missing")
		}
		t.Logf("native netplan target, MTU, DNS, central confirmation and exact rollback: forcedConnectivityFailure=%t", failure)
	}
}
