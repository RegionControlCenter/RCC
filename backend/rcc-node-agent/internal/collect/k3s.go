package collect

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
)

func k3sDigest(etcRoot string) string {
	if etcRoot == "" {
		etcRoot = "/etc"
	}
	path := filepath.Join(etcRoot, "rancher/k3s/config.yaml.d/90-polyon-managed.yaml")
	info, err := os.Lstat(path)
	value := []byte{}
	if err == nil {
		if !info.Mode().IsRegular() || info.Size() > 4096 {
			return ""
		}
		value, err = os.ReadFile(path)
		if err != nil {
			return ""
		}
	} else if !os.IsNotExist(err) {
		return ""
	}
	sum := sha256.Sum256(value)
	return "sha256:" + hex.EncodeToString(sum[:])
}
