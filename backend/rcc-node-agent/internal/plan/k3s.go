package plan

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
)

const OpK3sConfigure = "k3s.configure"

type K3sConfigureArgs struct {
	Content        string `json:"content"`
	ExpectedDigest string `json:"expectedDigest"`
	DrainConfirmed bool   `json:"drainConfirmed"`
}

func (a *K3sConfigureArgs) validate() error {
	if a == nil || !digestRe.MatchString(a.ExpectedDigest) || !a.DrainConfirmed {
		return errors.New("k3s.configure requires pre-state digest and confirmed maintenance")
	}
	return ValidateK3sContent(a.Content)
}

var sanHostnameRe = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)
var maxPodsArgRe = regexp.MustCompile(`^max-pods=([0-9]+)$`)
var maxPidsArgRe = regexp.MustCompile(`^pod-max-pids=([0-9]+)$`)

func ValidateK3sContent(content string) error {
	var values map[string]json.RawMessage
	if len(content) > 4096 || json.Unmarshal([]byte(content), &values) != nil || len(values) == 0 {
		return errors.New("k3s managed configuration must be bounded JSON")
	}
	for key, raw := range values {
		var list []string
		if json.Unmarshal(raw, &list) != nil || len(list) == 0 || len(list) > 16 {
			return errors.New("invalid k3s configuration list")
		}
		switch key {
		case "tls-san+":
			for _, v := range list {
				if len(v) > 253 || !sanHostnameRe.MatchString(v) {
					return errors.New("invalid TLS hostname")
				}
			}
		case "kubelet-arg+":
			if len(list) > 2 {
				return errors.New("too many kubelet options")
			}
			seen := map[string]bool{}
			for _, v := range list {
				var n int
				var flag string
				if maxPodsArgRe.MatchString(v) {
					flag = "max-pods"
					fmt.Sscanf(v, "max-pods=%d", &n)
					if n < 10 || n > 250 {
						return errors.New("max-pods outside range")
					}
				}
				if maxPidsArgRe.MatchString(v) {
					flag = "pod-max-pids"
					fmt.Sscanf(v, "pod-max-pids=%d", &n)
					if n < 100 || n > 32768 {
						return errors.New("pod-max-pids outside range")
					}
				}
				if flag == "" || seen[flag] {
					return errors.New("unsupported or duplicate kubelet option")
				}
				seen[flag] = true
			}
		default:
			return errors.New("unsupported k3s configuration key")
		}
	}
	return nil
}
