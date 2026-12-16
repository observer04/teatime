package config

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestLoad_TURNAndSFUSettings(t *testing.T) {
	t.Setenv("TURN_AUTH_SECRET", "s3cret")
	t.Setenv("TURN_CREDENTIAL_TTL", "90m")
	t.Setenv("SFU_PUBLIC_IP", "203.0.113.7")
	t.Setenv("SFU_UDP_PORT", "10000")

	cfg, err := Load()
	require.NoError(t, err)
	assert.Equal(t, "s3cret", cfg.TURNAuthSecret)
	assert.Equal(t, 90*time.Minute, cfg.TURNCredentialTTL)
	assert.Equal(t, "203.0.113.7", cfg.SFUPublicIP)
	assert.Equal(t, 10000, cfg.SFUUDPPort)
}

func TestLoad_TURNAndSFUDefaults(t *testing.T) {
	t.Setenv("TURN_AUTH_SECRET", "")
	t.Setenv("TURN_CREDENTIAL_TTL", "")
	t.Setenv("SFU_PUBLIC_IP", "")
	t.Setenv("SFU_UDP_PORT", "")

	cfg, err := Load()
	require.NoError(t, err)
	assert.Empty(t, cfg.TURNAuthSecret)
	assert.Equal(t, 6*time.Hour, cfg.TURNCredentialTTL)
	assert.Zero(t, cfg.SFUUDPPort)
}

func TestLoad_RejectsBadValues(t *testing.T) {
	t.Run("ttl", func(t *testing.T) {
		t.Setenv("TURN_CREDENTIAL_TTL", "soon")
		_, err := Load()
		assert.Error(t, err)
	})
	t.Run("port", func(t *testing.T) {
		t.Setenv("SFU_UDP_PORT", "70000")
		_, err := Load()
		assert.Error(t, err)
	})
}
