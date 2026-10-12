package execute

import (
	"context"
	"errors"
	"opensphere.io/rcc/node-agent/internal/plan"
	"os"
	"path/filepath"
	"testing"
)

type k3sRunner struct {
	calls int
	fail  bool
}

func (r *k3sRunner) Run(_ context.Context, argv []string, _ int) (Result, error) {
	r.calls++
	if r.fail && r.calls == 1 {
		return Result{}, errors.New("restart failure")
	}
	return Result{}, nil
}
func TestK3sApplyBoundedWithDurableRecovery(t *testing.T) {
	dir := t.TempDir()
	r := &k3sRunner{}
	saved := false
	e := &K3sExecutor{Enabled: true, Dir: dir, Runner: r, Confirm: func(context.Context) error { return nil }, Persist: func(map[string]string) error {
		if _, err := os.Stat(filepath.Join(dir, "90-polyon-managed.yaml")); !os.IsNotExist(err) {
			t.Fatal("side effect before recovery record")
		}
		saved = true
		return nil
	}}
	_, err := e.Apply(context.Background(), &plan.K3sConfigureArgs{Content: `{"kubelet-arg+":["max-pods=110"]}`, ExpectedDigest: configHash(nil), DrainConfirmed: true})
	if err != nil || !saved || r.calls != 1 {
		t.Fatalf("apply: %v", err)
	}
}
func TestK3sRestartFailureRestoresAbsentFile(t *testing.T) {
	dir := t.TempDir()
	r := &k3sRunner{fail: true}
	e := &K3sExecutor{Enabled: true, Dir: dir, Runner: r, Confirm: func(context.Context) error { return nil }, Persist: func(map[string]string) error { return nil }}
	ev, err := e.Apply(context.Background(), &plan.K3sConfigureArgs{Content: `{"tls-san+":["api.example.com"]}`, ExpectedDigest: configHash(nil), DrainConfirmed: true})
	if err == nil || ev["rollback"] != "verified" || r.calls != 2 {
		t.Fatalf("rollback missing: %v %v", ev, err)
	}
	if _, err := os.Stat(filepath.Join(dir, "90-polyon-managed.yaml")); !os.IsNotExist(err) {
		t.Fatal("rollback left file")
	}
}
func TestK3sAuthorityDriftAndUnsafeContentRefused(t *testing.T) {
	dir := t.TempDir()
	r := &k3sRunner{}
	e := &K3sExecutor{Enabled: true, Dir: dir, Runner: r, Confirm: func(context.Context) error { return nil }, Persist: func(map[string]string) error { return nil }}
	for _, a := range []*plan.K3sConfigureArgs{{Content: `{"token":"secret"}`, ExpectedDigest: configHash(nil), DrainConfirmed: true}, {Content: `{"tls-san+":["api.example.com"]}`, ExpectedDigest: "sha256:stale", DrainConfirmed: true}, {Content: `{"tls-san+":["api.example.com"]}`, ExpectedDigest: configHash(nil)}} {
		if _, err := e.Apply(context.Background(), a); err == nil {
			t.Fatal("unsafe apply accepted")
		}
	}
	if r.calls != 0 {
		t.Fatal("restart despite refusal")
	}
}

func TestK3sRollbackRefusesInterveningEdit(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "90-polyon-managed.yaml")
	before := `{"tls-san+":["old.example.com"]}`
	desired := `{"tls-san+":["new.example.com"]}`
	edited := `{"tls-san+":["human.example.com"]}`
	if err := os.WriteFile(path, []byte(edited), 0600); err != nil {
		t.Fatal(err)
	}
	r := &k3sRunner{}
	e := &K3sExecutor{Enabled: true, Dir: dir, Runner: r, Confirm: func(context.Context) error { return nil }}
	ev := map[string]string{"k3sBefore": before, "k3sBeforeDigest": configHash([]byte(before)), "k3sDesiredDigest": configHash([]byte(desired)), "k3sExisted": "true"}
	if err := e.Rollback(context.Background(), ev); err == nil {
		t.Fatal("human drift overwritten")
	}
	if r.calls != 0 {
		t.Fatal("restart after drift")
	}
	actual, _ := os.ReadFile(path)
	if string(actual) != edited {
		t.Fatal("human edit changed")
	}
}
func TestK3sSymlinkAndRecoveryStoreFailureHaveNoSideEffect(t *testing.T) {
	dir := t.TempDir()
	r := &k3sRunner{}
	e := &K3sExecutor{Enabled: true, Dir: dir, Runner: r, Confirm: func(context.Context) error { return nil }, Persist: func(map[string]string) error { return errors.New("disk unavailable") }}
	a := &plan.K3sConfigureArgs{Content: `{"kubelet-arg+":["max-pods=110"]}`, ExpectedDigest: configHash(nil), DrainConfirmed: true}
	if _, err := e.Apply(context.Background(), a); err == nil {
		t.Fatal("undurable apply")
	}
	path := filepath.Join(dir, "90-polyon-managed.yaml")
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("file written before persistence")
	}
	outside := filepath.Join(t.TempDir(), "protected")
	if err := os.WriteFile(outside, []byte("protected"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, path); err != nil {
		t.Fatal(err)
	}
	if _, err := e.Apply(context.Background(), a); err == nil {
		t.Fatal("followed symlink")
	}
	if r.calls != 0 {
		t.Fatal("unsafe restart")
	}
}
