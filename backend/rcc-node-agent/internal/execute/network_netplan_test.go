package execute

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"opensphere.io/rcc/node-agent/internal/netplan"
	"opensphere.io/rcc/node-agent/internal/plan"
)

const netplanSource = `# existing cloud-init configuration
network:
  version: 2
  ethernets:
    primary:
      set-name: eth0
      match: {macaddress: "02:00:00:00:00:01"}
      dhcp4: true
      mtu: 9000
    data:
      set-name: eth1
      match: {macaddress: "02:00:00:00:00:02"}
      dhcp4: false
      addresses: [192.0.2.10/24]
      mtu: 1500
  wifis:
    wifi0:
      access-points:
        office: {password: "never-forward-this-secret"}
`
const oldNetwork = "[Match]\nName=eth1\n[Link]\nMTUBytes=1500\n[Network]\nAddress=192.0.2.10/24\n"
const newNetwork = "[Match]\nName=eth1\n[Link]\nMTUBytes=1400\n[Network]\nAddress=192.0.2.20/24\n"
const oldLink = "[Match]\nOriginalName=eth1\n[Link]\nMTUBytes=1500\n"
const newLink = "[Match]\nOriginalName=eth1\n[Link]\nMTUBytes=1400\n"

type netplanRunner struct {
	calls                                       [][]string
	extraChange, failActivation, failGeneration bool
}

func (r *netplanRunner) Run(_ context.Context, argv []string, _ int) (Result, error) {
	r.calls = append(r.calls, append([]string{}, argv...))
	if len(argv) > 1 && argv[1] == "generate" {
		if r.failGeneration {
			return Result{ExitCode: 1, Stdout: "YAML secret: never-forward-this-secret"}, nil
		}
		root := argv[len(argv)-1]
		after := filepath.Base(root) == "after"
		network, link := oldNetwork, oldLink
		if after {
			network, link = newNetwork, newLink
		}
		for name, body := range map[string]string{"10-netplan-data.network": network, "10-netplan-data.link": link, "10-netplan-primary.network": "unchanged management link"} {
			path := filepath.Join(root, "run/systemd/network", name)
			if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
				return Result{}, err
			}
			if after && r.extraChange && strings.Contains(name, "primary") {
				body = "unexpected management edit"
			}
			if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
				return Result{}, err
			}
		}
		return Result{}, nil
	}
	if len(argv) > 1 && argv[1] == "--json=short" {
		return Result{Stdout: `{"Name":"eth1","NetworkFile":"/run/systemd/network/10-netplan-data.network","NetworkFileDropins":[]}`}, nil
	}
	if len(argv) > 1 && argv[1] == "reconfigure" && r.failActivation {
		r.failActivation = false
		return Result{ExitCode: 1}, nil
	}
	if len(argv) > 1 && argv[1] == "-j" {
		return Result{Stdout: `[{"ifname":"eth1","mtu":1400,"addr_info":[{"local":"192.0.2.20","prefixlen":24}]}]`}, nil
	}
	return Result{}, nil
}

func writeNetplanTestFile(t *testing.T, root, rel, body string) {
	t.Helper()
	p := filepath.Join(root, rel)
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

func netplanFixture(t *testing.T) (*NetworkExecutor, *netplanRunner, *plan.NetworkConfigureArgs) {
	t.Helper()
	root := t.TempDir()
	state := t.TempDir()
	if err := os.Chmod(state, 0o700); err != nil {
		t.Fatal(err)
	}
	writeNetplanTestFile(t, root, "etc/netplan/50-cloud-init.yaml", netplanSource)
	writeNetplanTestFile(t, root, "run/systemd/network/10-netplan-data.network", oldNetwork)
	writeNetplanTestFile(t, root, "run/systemd/network/10-netplan-data.link", oldLink)
	writeNetplanTestFile(t, root, "run/systemd/network/10-netplan-primary.network", "unchanged management link")
	cfg, err := netplan.Load(root)
	if err != nil {
		t.Fatal(err)
	}
	runner := &netplanRunner{}
	clock := time.Date(2026, 10, 15, 10, 0, 0, 0, time.UTC)
	executor := &NetworkExecutor{Runner: runner, Enabled: true, Allowlist: []string{"data", "primary"}, Confirm: func(context.Context) error { return nil },
		ProcRoot: procRootWithRoute(t, "eth0"), StateDir: state, NetplanRoot: root, NetplanPath: "/usr/sbin/netplan", NetworkctlPath: "/usr/bin/networkctl", IPPath: "/usr/sbin/ip",
		ConfirmInterval: time.Millisecond, Now: func() time.Time { clock = clock.Add(20 * time.Second); return clock }}
	args := &plan.NetworkConfigureArgs{Adapter: plan.AdapterNetplan, Connection: "data", Interface: "eth1", Method: "manual", Addresses: []string{"192.0.2.20/24"}, DNS: []string{"192.0.2.53"}, MTU: 1400, RollbackSeconds: 30,
		PreState: &plan.NetworkPreState{Method: "manual", Addresses: []string{"192.0.2.10/24"}, MTU: 1500, DefaultRouteInterface: "eth0", ConfigurationDigest: cfg.Digest}}
	return executor, runner, args
}

func assertOriginalNetplan(t *testing.T, e *NetworkExecutor) {
	t.Helper()
	for path, body := range map[string]string{"etc/netplan/50-cloud-init.yaml": netplanSource, "run/systemd/network/10-netplan-data.network": oldNetwork, "run/systemd/network/10-netplan-data.link": oldLink, "run/systemd/network/10-netplan-primary.network": "unchanged management link"} {
		actual, err := os.ReadFile(netplan.RootPath(e.NetplanRoot, path))
		if err != nil || string(actual) != body {
			t.Fatalf("original file %s was not preserved/restored: %v", path, err)
		}
	}
}

func TestNetplanSuccessfulChangeKeepsPrimaryAndNeverRunsGlobalApply(t *testing.T) {
	e, r, args := netplanFixture(t)
	p, proof, err := e.Preflight(context.Background(), args)
	if err != nil {
		t.Fatal(err)
	}
	assertOriginalNetplan(t, e)
	encoded, _ := json.Marshal(proof)
	if strings.Contains(string(encoded), "never-forward-this-secret") {
		t.Fatal("private YAML leaked to receipt evidence")
	}
	if proof["rollbackNetplanDigest"] == "" {
		t.Fatal("durable recovery proof is mandatory")
	}
	result, ev, err := e.Apply(context.Background(), p, args)
	if err != nil || result.ExitCode != 0 || ev["rollbackState"] != "confirmed" {
		t.Fatalf("apply failed: %+v,%v", ev, err)
	}
	primary, _ := os.ReadFile(netplan.RootPath(e.NetplanRoot, "run/systemd/network/10-netplan-primary.network"))
	if string(primary) != "unchanged management link" {
		t.Fatal("primary runtime was touched")
	}
	for _, call := range r.calls {
		joined := strings.Join(call, " ")
		if strings.Contains(joined, "netplan apply") || strings.Contains(joined, "restart") || strings.Contains(joined, "reconfigure -- eth0") {
			t.Fatalf("global/management activation is forbidden: %s", joined)
		}
	}
	changed, _ := os.ReadFile(netplan.RootPath(e.NetplanRoot, "etc/netplan/50-cloud-init.yaml"))
	if !strings.Contains(string(changed), "never-forward-this-secret") || strings.Contains(string(changed), "192.0.2.10/24") {
		t.Fatal("wrong source merge")
	}
}

func TestNetplanFailedConnectivityRestoresExactSourceAndGeneratedFiles(t *testing.T) {
	e, _, args := netplanFixture(t)
	e.Confirm = func(context.Context) error { return errors.New("central endpoint unreachable") }
	p, _, err := e.Preflight(context.Background(), args)
	if err != nil {
		t.Fatal(err)
	}
	_, ev, err := e.Apply(context.Background(), p, args)
	if err == nil || ev["rollbackState"] != "rolled-back" {
		t.Fatalf("missing rollback: %+v,%v", ev, err)
	}
	assertOriginalNetplan(t, e)
}

func TestNetplanActivationFailureRestoresWithoutASecondRequestedChange(t *testing.T) {
	e, r, args := netplanFixture(t)
	r.failActivation = true
	p, _, err := e.Preflight(context.Background(), args)
	if err != nil {
		t.Fatal(err)
	}
	_, ev, err := e.Apply(context.Background(), p, args)
	if err == nil || ev["rollbackState"] != "rolled-back" {
		t.Fatalf("activation failure: %+v,%v", ev, err)
	}
	assertOriginalNetplan(t, e)
}

func TestNetplanCrashRecoveryUsesPrivateJournalWithoutForwardingYAML(t *testing.T) {
	e, _, args := netplanFixture(t)
	p, _, err := e.Preflight(context.Background(), args)
	if err != nil {
		t.Fatal(err)
	}
	// Simulate a process killed after the first two writes, not after a clean
	// Apply return. Recovery must accept this partially applied file set.
	for _, image := range p.Netplan.Images[:2] {
		if err := e.writeNetplanImage(image, true); err != nil {
			t.Fatal(err)
		}
	}
	restarted := *e
	if _, err := restarted.RestoreFromEvidence(context.Background(), p.Rollback); err != nil {
		t.Fatal(err)
	}
	assertOriginalNetplan(t, e)
	journal := filepath.Join(e.StateDir, "netplan", p.Netplan.ID, "transaction.json")
	info, _ := os.Stat(journal)
	if info.Mode().Perm() != 0o600 {
		t.Fatal("recovery data is not private")
	}
}

func TestNetplanStaleSourceOrRuntimeIsRefusedBeforeApplying(t *testing.T) {
	for _, rel := range []string{"etc/netplan/50-cloud-init.yaml", "run/systemd/network/10-netplan-primary.network"} {
		e, _, args := netplanFixture(t)
		p, _, err := e.Preflight(context.Background(), args)
		if err != nil {
			t.Fatal(err)
		}
		path := netplan.RootPath(e.NetplanRoot, rel)
		old, _ := os.ReadFile(path)
		if err := os.WriteFile(path, append(old, []byte("\n# independent edit\n")...), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, _, err := e.Apply(context.Background(), p, args); err == nil {
			t.Fatal("stale state was applied")
		}
		got, _ := os.ReadFile(path)
		if !strings.Contains(string(got), "independent edit") {
			t.Fatal("independent edit was overwritten")
		}
	}
}

func TestNetplanRecoveryRefusesConcurrentEditsAndTamperedJournals(t *testing.T) {
	e, _, args := netplanFixture(t)
	p, _, err := e.Preflight(context.Background(), args)
	if err != nil {
		t.Fatal(err)
	}
	path := netplan.RootPath(e.NetplanRoot, "etc/netplan/50-cloud-init.yaml")
	if err := os.WriteFile(path, []byte(netplanSource+"# independent edit\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := e.RestoreFromEvidence(context.Background(), p.Rollback); err == nil {
		t.Fatal("recovery must not overwrite a concurrent administrator edit")
	}
	if err := os.WriteFile(path, []byte(netplanSource), 0o600); err != nil {
		t.Fatal(err)
	}
	p.Rollback["rollbackNetplanDigest"] = "sha256:" + strings.Repeat("0", 64)
	if _, err := e.RestoreFromEvidence(context.Background(), p.Rollback); err == nil {
		t.Fatal("recovery must reject a mismatched journal")
	}
	assertOriginalNetplan(t, e)
}

func TestNetplanProtectedRoutesAuthorityAndReviewedDigestFailClosed(t *testing.T) {
	cases := map[string]func(*NetworkExecutor, *plan.NetworkConfigureArgs){
		"disabled":           func(e *NetworkExecutor, a *plan.NetworkConfigureArgs) { e.Enabled = false },
		"not allowlisted":    func(e *NetworkExecutor, a *plan.NetworkConfigureArgs) { e.Allowlist = nil },
		"primary":            func(e *NetworkExecutor, a *plan.NetworkConfigureArgs) { a.Connection = "primary"; a.Interface = "eth0" },
		"unknown management": func(e *NetworkExecutor, a *plan.NetworkConfigureArgs) { e.ProcRoot = procRootWithRoute(t, "") },
		"moved management":   func(e *NetworkExecutor, a *plan.NetworkConfigureArgs) { e.ProcRoot = procRootWithRoute(t, "eth9") },
		"missing digest":     func(e *NetworkExecutor, a *plan.NetworkConfigureArgs) { a.PreState.ConfigurationDigest = "" },
		"stale digest": func(e *NetworkExecutor, a *plan.NetworkConfigureArgs) {
			a.PreState.ConfigurationDigest = "sha256:" + strings.Repeat("0", 64)
		},
		"new default gateway":  func(e *NetworkExecutor, a *plan.NetworkConfigureArgs) { a.Gateway = "192.0.2.1" },
		"missing confirmation": func(e *NetworkExecutor, a *plan.NetworkConfigureArgs) { e.Confirm = nil },
	}
	for name, mutate := range cases {
		e, r, args := netplanFixture(t)
		mutate(e, args)
		if _, _, err := e.Preflight(context.Background(), args); err == nil {
			t.Errorf("%s was not refused", name)
		}
		if len(r.calls) != 0 {
			t.Errorf("%s reached native commands", name)
		}
		assertOriginalNetplan(t, e)
	}
}

func TestNetplanGenerationCannotChangeOtherDefinitionsOrLeakParserOutput(t *testing.T) {
	for _, generationFailure := range []bool{false, true} {
		e, r, args := netplanFixture(t)
		r.extraChange = !generationFailure
		r.failGeneration = generationFailure
		_, ev, err := e.Preflight(context.Background(), args)
		if err == nil {
			t.Fatal("unsafe native generation was accepted")
		}
		proof, _ := json.Marshal(ev)
		if strings.Contains(err.Error()+string(proof), "never-forward-this-secret") {
			t.Fatal("native diagnostics exposed unrelated credentials")
		}
		assertOriginalNetplan(t, e)
	}
}

func TestNetplanSecondarySubnetsCannotShadowManagementPeersOrExistingRoutes(t *testing.T) {
	for _, address := range []string{"0.0.0.1/0", "127.0.0.2/8", "224.0.0.2/24", "10.0.2.10/24", "203.0.113.10/24"} {
		e, r, args := netplanFixture(t)
		e.ProtectedAddresses = []string{"203.0.113.42"}
		args.Addresses = []string{address}
		if _, _, err := e.Preflight(context.Background(), args); err == nil {
			t.Errorf("unsafe secondary prefix was accepted: %s", address)
		}
		if len(r.calls) != 0 {
			t.Fatal("unsafe prefix reached native tools")
		}
		assertOriginalNetplan(t, e)
	}
}

func TestNetplanOversizedRecoveryRecordIsRefusedBeforeArmingOrApplying(t *testing.T) {
	e, r, args := netplanFixture(t)
	// Large valid comments survive YAML round trips. JSON's base64 expansion
	// can exceed the recovery reader's bound even when each YAML file fits.
	value := "# " + strings.Repeat("x", 200*1024) + "\n" + netplanSource
	writeNetplanTestFile(t, e.NetplanRoot, "etc/netplan/50-cloud-init.yaml", value)
	cfg, err := netplan.Load(e.NetplanRoot)
	if err != nil {
		t.Fatal(err)
	}
	args.PreState.ConfigurationDigest = cfg.Digest
	prepared, proof, err := e.Preflight(context.Background(), args)
	if err == nil || prepared != nil || !strings.Contains(err.Error(), "recovery record exceeds") {
		t.Fatalf("oversized recovery must refuse preflight: %v", err)
	}
	if proof["rollbackArmed"] != "false" {
		t.Fatal("an unrecoverable operation must not be armed")
	}
	actual, _ := os.ReadFile(netplan.RootPath(e.NetplanRoot, "etc/netplan/50-cloud-init.yaml"))
	if string(actual) != value {
		t.Fatal("oversized source was modified")
	}
	for _, call := range r.calls {
		if len(call) > 1 && (call[1] == "reload" || call[1] == "reconfigure") {
			t.Fatal("oversized record reached activation")
		}
	}
}
