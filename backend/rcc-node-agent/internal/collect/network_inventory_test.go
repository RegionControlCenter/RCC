package collect

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"

	"opensphere.io/rcc/node-agent/internal/snapshot"
)

func TestNetworkInventoryRetriesMalformedVXLANDetails(t *testing.T) {
	var calls [][]string
	run := func(argv []string) ([]byte, error) {
		calls = append(calls, argv)
		if len(calls) == 1 {
			return []byte(`[{"ifname":"lo"},{"ifname":"enp0s6"},{"ifname":"flannel.1","linkinfo":{"info_kind":"vxlan","info_data":{"id":1fan-map 10.0.0.1/42`), nil
		}
		return []byte(`[{"ifname":"lo","link_type":"loopback"},{"ifname":"enp0s6","link_type":"ether","mtu":9000}]`), nil
	}
	links, truncated, err := readIPLinks(run, []string{"enp0s6"})
	if err != nil || truncated || len(links) != 2 || links[1].Name != "enp0s6" || links[1].MTU != 9000 {
		t.Fatalf("fallback lost the real management link: %+v, %v, %v", links, truncated, err)
	}
	if len(calls) != 2 || !reflect.DeepEqual(calls[1], []string{"-json", "addr", "show"}) {
		t.Fatalf("unexpected fallback argv: %v", calls)
	}
}

func TestNetworkInventoryRetainsLateManagementAndConfiguredLinks(t *testing.T) {
	entries := []map[string]any{}
	for i := 0; i < snapshot.MaxLinks+4; i++ {
		entries = append(entries, map[string]any{"ifname": fmt.Sprintf("veth%d", i)})
	}
	entries = append(entries, map[string]any{"ifname": "enp0s6"}, map[string]any{"ifname": "eth9"})
	raw, _ := json.Marshal(entries)
	links, truncated, err := parseIPAddrInventory(raw, []string{"enp0s6", "eth9"})
	if err != nil || !truncated || len(links) != snapshot.MaxLinks {
		t.Fatalf("unbounded or hidden truncation: len=%d, %v, %v", len(links), truncated, err)
	}
	found := map[string]bool{}
	for _, link := range links {
		found[link.Name] = true
	}
	if !found["enp0s6"] || !found["eth9"] {
		t.Fatal("management or declared secondary was omitted")
	}
}

func TestNetworkInventoryMalformedOrPartialIsNeverSuccessfulEmpty(t *testing.T) {
	for _, raw := range []string{"", "{}", "null", "[", `[{"ifname":"eth0"},`, `[{"ifname":"eth0"}]junk`} {
		links, truncated, err := parseIPAddrInventory([]byte(raw), nil)
		if err == nil || !truncated || links == nil {
			t.Fatalf("invalid input silently accepted: %q", raw)
		}
	}
	links, truncated, err := parseIPAddrInventory([]byte(`[{"ifname":"eth0"},`), nil)
	if err == nil || !truncated || len(links) != 1 || links[0].Name != "eth0" {
		t.Fatal("complete partial records were lost")
	}
	links, truncated, err = parseIPAddrInventory([]byte(`[]`), nil)
	if err != nil || truncated || len(links) != 0 {
		t.Fatal("legitimate empty inventory must remain distinct")
	}
}

func TestNetworkInventoryQueriesOnlyMissingLiteralNames(t *testing.T) {
	var calls [][]string
	run := func(argv []string) ([]byte, error) {
		calls = append(calls, argv)
		if len(calls) == 1 {
			return []byte(`[{"ifname":"lo"}]`), nil
		}
		if strings.Join(argv, " ") != "-json addr show dev eth9" {
			t.Fatalf("unsafe or unexpected target: %v", argv)
		}
		return []byte(`[{"ifname":"eth9","mtu":1500}]`), nil
	}
	links, _, err := readIPLinks(run, []string{"lo", "eth9", "--bad", "a/b", ""})
	if err != nil || len(calls) != 2 || len(links) != 2 || links[1].Name != "eth9" {
		t.Fatalf("missing declared interface: %+v, %v", links, err)
	}
}
