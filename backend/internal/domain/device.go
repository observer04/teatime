package domain

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"
)

// Device is a cryptographic TeaTime installation belonging to one account.
// Only public key material is stored on the server. Private keys remain in the
// browser's IndexedDB as non-extractable Web Crypto keys.
type Device struct {
	ID                  uuid.UUID       `json:"id"`
	UserID              uuid.UUID       `json:"user_id"`
	DeviceName          string          `json:"device_name"`
	EncryptionPublicKey json.RawMessage `json:"encryption_public_key"`
	SigningPublicKey    json.RawMessage `json:"signing_public_key"`
	KeyFingerprint      string          `json:"key_fingerprint"`
	CreatedAt           time.Time       `json:"created_at"`
	LastSeenAt          time.Time       `json:"last_seen_at"`
	RevokedAt           *time.Time      `json:"revoked_at,omitempty"`
}

// PublicDevice is safe to return to authenticated clients. Public identity and
// encryption keys are intentionally discoverable so senders can build an
// encrypted envelope for every active recipient device.
type PublicDevice struct {
	ID                  uuid.UUID       `json:"id"`
	UserID              uuid.UUID       `json:"user_id"`
	DeviceName          string          `json:"device_name"`
	EncryptionPublicKey json.RawMessage `json:"encryption_public_key"`
	SigningPublicKey    json.RawMessage `json:"signing_public_key"`
	KeyFingerprint      string          `json:"key_fingerprint"`
	CreatedAt           time.Time       `json:"created_at"`
	LastSeenAt          time.Time       `json:"last_seen_at"`
	RevokedAt           *time.Time      `json:"revoked_at,omitempty"`
}

func (d *Device) ToPublic() PublicDevice {
	return PublicDevice{
		ID:                  d.ID,
		UserID:              d.UserID,
		DeviceName:          d.DeviceName,
		EncryptionPublicKey: append(json.RawMessage(nil), d.EncryptionPublicKey...),
		SigningPublicKey:    append(json.RawMessage(nil), d.SigningPublicKey...),
		KeyFingerprint:      d.KeyFingerprint,
		CreatedAt:           d.CreatedAt,
		LastSeenAt:          d.LastSeenAt,
		RevokedAt:           d.RevokedAt,
	}
}
