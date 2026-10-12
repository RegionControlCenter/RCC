package execute

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"opensphere.io/rcc/node-agent/internal/plan"
	"os"
	"path/filepath"
	"time"
)

// K3sExecutor is separate from arbitrary service.restart. The general restart
// denylist remains intact. Only reviewed typed configuration can use it.
type K3sExecutor struct {
	Enabled bool
	Dir     string
	Runner  Runner
	Confirm func(context.Context) error
	Persist func(map[string]string) error
}

func configHash(value []byte) string {
	sum := sha256.Sum256(value)
	return "sha256:" + hex.EncodeToString(sum[:])
}
func (e *K3sExecutor) path() (string, error) {
	dir := e.Dir
	if dir == "" {
		dir = "/etc/rancher/k3s/config.yaml.d"
	}
	real, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return "", err
	}
	if real != filepath.Clean(dir) {
		return "", errors.New("k3s configuration directory may not be a symlink")
	}
	return filepath.Join(dir, "90-polyon-managed.yaml"), nil
}
func readManaged(path string) ([]byte, bool, error) {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return []byte{}, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	if !info.Mode().IsRegular() || info.Size() > 4096 {
		return nil, false, errors.New("managed configuration is not a bounded regular file")
	}
	value, err := os.ReadFile(path)
	return value, true, err
}
func writeManaged(path string, value []byte) error {
	file, err := os.CreateTemp(filepath.Dir(path), ".polyon-k3s-*")
	if err != nil {
		return err
	}
	name := file.Name()
	defer os.Remove(name)
	if err = file.Chmod(0600); err == nil {
		_, err = file.Write(value)
	}
	if err == nil {
		err = file.Sync()
	}
	closeErr := file.Close()
	if err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if err = os.Rename(name, path); err != nil {
		return err
	}
	dir, err := os.Open(filepath.Dir(path))
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}
func (e *K3sExecutor) restart(ctx context.Context) error {
	if e.Runner == nil || e.Confirm == nil {
		return errors.New("k3s restart and readiness verifier are unavailable")
	}
	runCtx, cancel := context.WithTimeout(ctx, 180*time.Second)
	defer cancel()
	result, err := e.Runner.Run(runCtx, []string{"/usr/bin/systemctl", "restart", "--", "k3s.service"}, 512)
	if err != nil {
		return err
	}
	if result.ExitCode != 0 {
		return fmt.Errorf("k3s restart exited %d", result.ExitCode)
	}
	return e.Confirm(runCtx)
}
func (e *K3sExecutor) Apply(ctx context.Context, args *plan.K3sConfigureArgs) (map[string]string, error) {
	if !e.Enabled {
		return nil, errors.New("k3s configuration authority is disabled")
	}
	if args == nil || !args.DrainConfirmed || e.Persist == nil {
		return nil, errors.New("confirmed maintenance and durable recovery store are required")
	}
	if err := plan.ValidateK3sContent(args.Content); err != nil {
		return nil, err
	}
	path, err := e.path()
	if err != nil {
		return nil, err
	}
	old, existed, err := readManaged(path)
	if err != nil {
		return nil, err
	}
	if existed {
		if err := plan.ValidateK3sContent(string(old)); err != nil {
			return nil, errors.New("existing managed file is outside the supported contract; no overwrite")
		}
	}
	if configHash(old) != args.ExpectedDigest {
		return nil, errors.New("k3s configuration changed since review")
	}
	// Backup contains only the bounded managed file, never kubeconfig/tokens or
	// unrelated configuration. Persist it before the first file side effect.
	evidence := map[string]string{"k3sBefore": string(old), "k3sBeforeDigest": configHash(old), "k3sDesiredDigest": configHash([]byte(args.Content)), "k3sExisted": fmt.Sprint(existed)}
	if err := e.Persist(evidence); err != nil {
		return nil, err
	}
	if err := writeManaged(path, []byte(args.Content)); err != nil {
		// Rename may have succeeded even if directory fsync failed. Recover
		// using the durable pre-state, rather than reporting an inert failure.
		recoveryCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 180*time.Second)
		recoveryErr := e.Rollback(recoveryCtx, evidence)
		cancel()
		if recoveryErr != nil {
			return evidence, fmt.Errorf("configuration write failed; recovery failed: %v; %v", err, recoveryErr)
		}
		evidence["rollback"] = "verified"
		return evidence, fmt.Errorf("configuration write failed; pre-state restored: %v", err)
	}
	if err := e.restart(ctx); err != nil {
		rollbackCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 180*time.Second)
		rollbackErr := e.Rollback(rollbackCtx, evidence)
		cancel()
		if rollbackErr != nil {
			return evidence, fmt.Errorf("k3s apply failed and rollback failed: %v; %v", err, rollbackErr)
		}
		evidence["rollback"] = "verified"
		return evidence, fmt.Errorf("k3s apply failed; previous managed configuration restored: %v", err)
	}
	evidence["configDigest"] = configHash([]byte(args.Content))
	evidence["nodeReady"] = "true"
	return evidence, nil
}
func (e *K3sExecutor) Rollback(ctx context.Context, evidence map[string]string) error {
	if !e.Enabled {
		return errors.New("k3s rollback authority is disabled")
	}
	path, err := e.path()
	if err != nil {
		return err
	}
	current, _, err := readManaged(path)
	if err != nil {
		return err
	}
	// An intervening human edit is never overwritten by automatic recovery.
	currentHash := configHash(current)
	if currentHash != evidence["k3sDesiredDigest"] && currentHash != evidence["k3sBeforeDigest"] {
		return errors.New("managed configuration drift prevents automatic rollback")
	}
	old := []byte(evidence["k3sBefore"])
	if configHash(old) != evidence["k3sBeforeDigest"] {
		return errors.New("rollback backup digest mismatch")
	}
	if evidence["k3sExisted"] == "true" {
		if err := writeManaged(path, old); err != nil {
			return err
		}
	} else {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		dir, err := os.Open(filepath.Dir(path))
		if err != nil {
			return err
		}
		err = dir.Sync()
		dir.Close()
		if err != nil {
			return err
		}
	}
	return e.restart(ctx)
}

// ConfirmK3sReady proves both service activity and the target Kubernetes node's
// Ready condition. A successful systemctl invocation alone is insufficient.
func ConfirmK3sReady(ctx context.Context, runner Runner, node string) error {
	if node == "" {
		return errors.New("node identity unavailable")
	}
	var last error
	for i := 0; i < 15; i++ {
		checkCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
		active, err := runner.Run(checkCtx, []string{"/usr/bin/systemctl", "is-active", "--", "k3s.service"}, 64)
		if err == nil && active.ExitCode == 0 {
			result, readErr := runner.Run(checkCtx, []string{"/usr/local/bin/k3s", "kubectl", "get", "node", node, "-o", "json", "--request-timeout=5s"}, 65536)
			if readErr == nil && result.ExitCode == 0 {
				var value struct {
					Metadata struct {
						Name string `json:"name"`
					} `json:"metadata"`
					Status struct {
						Conditions []struct {
							Type   string `json:"type"`
							Status string `json:"status"`
						} `json:"conditions"`
					} `json:"status"`
				}
				if json.Unmarshal([]byte(result.Stdout), &value) == nil && value.Metadata.Name == node {
					for _, c := range value.Status.Conditions {
						if c.Type == "Ready" && c.Status == "True" {
							cancel()
							return nil
						}
					}
				}
			}
			last = readErr
		} else {
			last = err
		}
		cancel()
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(2 * time.Second):
		}
	}
	return fmt.Errorf("k3s service/node readiness not confirmed: %v", last)
}
