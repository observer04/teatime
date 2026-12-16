package webrtc

import (
	"crypto/hmac"
	"crypto/sha1" //nolint:gosec // matches the TURN REST API scheme under test
	"encoding/base64"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestMintTURNCredentials_Format(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	userID := uuid.New().String()

	username, credential, expiresAt := MintTURNCredentials("s3cret", userID, 6*time.Hour, now)

	assert.Equal(t, now.Add(6*time.Hour), expiresAt)
	assert.Equal(t, strconv.FormatInt(now.Add(6*time.Hour).Unix(), 10)+":"+userID, username)

	// Independently recompute the expected credential.
	mac := hmac.New(sha1.New, []byte("s3cret"))
	mac.Write([]byte(username))
	assert.Equal(t, base64.StdEncoding.EncodeToString(mac.Sum(nil)), credential)
}

// Known-answer vector so the scheme cannot drift away from what coturn computes.
func TestMintTURNCredentials_KnownVector(t *testing.T) {
	now := time.Unix(1_700_000_000-3600, 0)
	username, credential, _ := MintTURNCredentials("secret", "alice", time.Hour, now)

	assert.Equal(t, "1700000000:alice", username)
	// echo -n "1700000000:alice" | openssl dgst -sha1 -hmac secret -binary | base64
	assert.Equal(t, "d8soP47RbdIKLDUOpnJPVQyq5Ts=", credential)
}

func TestMintTURNCredentials_DependsOnSecretAndUser(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	_, a, _ := MintTURNCredentials("one", "u", time.Hour, now)
	_, b, _ := MintTURNCredentials("two", "u", time.Hour, now)
	_, c, _ := MintTURNCredentials("one", "v", time.Hour, now)
	assert.NotEqual(t, a, b)
	assert.NotEqual(t, a, c)
}

func TestConfig_GetICEServers_MintsPerUserTimeLimitedTURN(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	cfg := &Config{
		STUNURLs:          []string{"stun:stun.example.com:3478"},
		TURNURLs:          []string{"turn:turn.example.com:3478", "turn:turn.example.com:3478?transport=tcp"},
		TURNAuthSecret:    "shared",
		TURNCredentialTTL: 2 * time.Hour,
		now:               func() time.Time { return now },
	}
	alice, bob := uuid.New(), uuid.New()

	as := cfg.GetICEServers(alice)
	bs := cfg.GetICEServers(bob)
	require.Len(t, as, 2)
	require.Len(t, bs, 2)

	turn := as[1]
	assert.Equal(t, cfg.TURNURLs, turn.URLs)
	assert.True(t, strings.HasSuffix(turn.Username, ":"+alice.String()))
	assert.Equal(t, strconv.FormatInt(now.Add(2*time.Hour).Unix(), 10)+":"+alice.String(), turn.Username)
	assert.NotEqual(t, turn.Credential, bs[1].Credential, "credentials must be per user")
	assert.NotContains(t, turn.Credential, "shared", "the secret must never be sent to clients")
}

func TestConfig_GetICEServers_DefaultTTL(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	cfg := &Config{
		TURNURLs:       []string{"turn:turn.example.com:3478"},
		TURNAuthSecret: "shared",
		now:            func() time.Time { return now },
	}
	servers := cfg.GetICEServers(uuid.New())
	require.Len(t, servers, 1)
	assert.True(t, strings.HasPrefix(servers[0].Username, strconv.FormatInt(now.Add(DefaultTURNCredentialTTL).Unix(), 10)+":"))
}

func TestConfig_GetPionICEServers_NeverIncludesTURN(t *testing.T) {
	cfg := &Config{
		STUNURLs:       []string{"stun:stun.example.com:3478"},
		TURNURLs:       []string{"turn:turn.example.com:3478"},
		TURNAuthSecret: "shared",
	}
	servers := cfg.GetPionICEServers()
	require.Len(t, servers, 1)
	assert.Equal(t, []string{"stun:stun.example.com:3478"}, servers[0].URLs)
}
