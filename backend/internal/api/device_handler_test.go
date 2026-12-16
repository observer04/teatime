package api

import (
	"crypto/elliptic"
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
)

func publicJWKForScalar(scalar byte) json.RawMessage {
	x, y := elliptic.P256().ScalarBaseMult([]byte{scalar})
	xBytes := x.FillBytes(make([]byte, 32))
	yBytes := y.FillBytes(make([]byte, 32))
	return json.RawMessage(`{"kty":"EC","crv":"P-256","x":"` +
		base64.RawURLEncoding.EncodeToString(xBytes) + `","y":"` +
		base64.RawURLEncoding.EncodeToString(yBytes) + `","ext":true}`)
}

func TestValidatePublicJWK(t *testing.T) {
	if err := validatePublicJWK(publicJWKForScalar(1)); err != nil {
		t.Fatalf("valid public JWK rejected: %v", err)
	}

	private := append(json.RawMessage(nil), publicJWKForScalar(1)...)
	private = json.RawMessage(strings.TrimSuffix(string(private), "}") + `,"d":"secret"}`)
	if err := validatePublicJWK(private); err == nil {
		t.Fatal("private key material must be rejected")
	}

	wrongCurve := json.RawMessage(`{"kty":"EC","crv":"P-384","x":"x","y":"y"}`)
	if err := validatePublicJWK(wrongCurve); err == nil {
		t.Fatal("unsupported curve must be rejected")
	}

	offCurve := json.RawMessage(`{"kty":"EC","crv":"P-256","x":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","y":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}`)
	if err := validatePublicJWK(offCurve); err == nil {
		t.Fatal("off-curve point must be rejected")
	}
}

func TestCalculateKeyFingerprint(t *testing.T) {
	encryption := publicJWKForScalar(1)
	signing := publicJWKForScalar(2)
	fingerprint, err := calculateKeyFingerprint(encryption, signing)
	if err != nil {
		t.Fatalf("calculate fingerprint: %v", err)
	}
	if err := validateFingerprint(fingerprint); err != nil {
		t.Fatalf("calculated fingerprint rejected: %v", err)
	}

	other, err := calculateKeyFingerprint(signing, encryption)
	if err != nil {
		t.Fatalf("calculate swapped fingerprint: %v", err)
	}
	if fingerprint == other {
		t.Fatal("fingerprint must bind encryption and signing key roles")
	}
}

func TestValidateFingerprint(t *testing.T) {
	if err := validateFingerprint(strings.Repeat("a", 64)); err != nil {
		t.Fatalf("valid fingerprint rejected: %v", err)
	}
	for _, candidate := range []string{
		strings.Repeat("A", 64),
		strings.Repeat("z", 64),
		strings.Repeat("a", 63),
	} {
		if err := validateFingerprint(candidate); err == nil {
			t.Fatalf("invalid fingerprint accepted: %q", candidate)
		}
	}
}
