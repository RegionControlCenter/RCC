package plan

import (
	"strings"
	"testing"
	"time"
)

func TestNetplanRequiresAnExplicitAdapterAndCompleteReviewedDigest(t *testing.T) {
	args := validNetworkArgs()
	args.Adapter = AdapterNetplan
	if err := args.validate(); err == nil {
		t.Fatal("a Netplan plan without a reviewed configuration digest must be refused")
	}
	args.PreState.ConfigurationDigest = "sha256:" + strings.Repeat("a", 64)
	if err := args.validate(); err != nil {
		t.Fatal(err)
	}
	args.Gateway = "192.0.2.1"
	if err := args.validate(); err == nil {
		t.Fatal("secondary Netplan profiles must not introduce a default gateway")
	}
	args.Gateway = ""
	args.Interface = args.PreState.DefaultRouteInterface
	if err := args.validate(); err == nil {
		t.Fatal("Netplan does not bypass the management-interface guard")
	}
}

func TestNetplanConfigurationFingerprintIsInsideApprovedContent(t *testing.T) {
	now := time.Date(2026, 10, 15, 10, 0, 0, 0, time.UTC)
	p := stage4Base(OpNetworkConfigure, now)
	p.Network = validNetworkArgs()
	p.Network.Adapter = AdapterNetplan
	p.Network.PreState.ConfigurationDigest = "sha256:" + strings.Repeat("a", 64)
	digest, err := p.CanonicalContentDigest()
	if err != nil {
		t.Fatal(err)
	}
	p.ContentDigest = digest
	if err := p.VerifyContentDigest(); err != nil {
		t.Fatal(err)
	}
	p.Network.PreState.ConfigurationDigest = "sha256:" + strings.Repeat("b", 64)
	if err := p.VerifyContentDigest(); err == nil {
		t.Fatal("a plan approved against another configuration must not verify")
	}
}
