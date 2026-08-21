package database

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/observer/teatime/internal/domain"
)

// MaxActiveDevicesPerUser bounds encrypted fanout and limits abandoned keys.
const MaxActiveDevicesPerUser = 8

// DeviceRepository stores public device key material for encrypted messaging.
type DeviceRepository struct {
	db *DB
}

func NewDeviceRepository(db *DB) *DeviceRepository {
	return &DeviceRepository{db: db}
}

// Register creates a device or refreshes its last-seen timestamp. An existing
// device ID can never silently change owner or key fingerprint; key rotation
// must create a new device identity so clients can surface the change.
func (r *DeviceRepository) Register(ctx context.Context, device *domain.Device) (*domain.Device, error) {
	var ownerID uuid.UUID
	var fingerprint string
	var revokedAt *time.Time

	err := r.db.Pool.QueryRow(ctx, `
		SELECT user_id, key_fingerprint, revoked_at
		FROM user_devices
		WHERE id = $1
	`, device.ID).Scan(&ownerID, &fingerprint, &revokedAt)

	switch {
	case errors.Is(err, pgx.ErrNoRows):
		var existingKeyDevice uuid.UUID
		var existingKeyRevokedAt *time.Time
		keyErr := r.db.Pool.QueryRow(ctx, `
			SELECT id, revoked_at
			FROM user_devices
			WHERE user_id = $1 AND key_fingerprint = $2
		`, device.UserID, device.KeyFingerprint).Scan(&existingKeyDevice, &existingKeyRevokedAt)
		switch {
		case keyErr == nil && existingKeyRevokedAt != nil:
			return nil, domain.ErrDeviceRevoked
		case keyErr == nil:
			return nil, domain.ErrDeviceKeyMismatch
		case !errors.Is(keyErr, pgx.ErrNoRows):
			return nil, fmt.Errorf("find device fingerprint: %w", keyErr)
		}

		var activeCount int
		if countErr := r.db.Pool.QueryRow(ctx, `
			SELECT COUNT(*) FROM user_devices
			WHERE user_id = $1 AND revoked_at IS NULL
		`, device.UserID).Scan(&activeCount); countErr != nil {
			return nil, fmt.Errorf("count active devices: %w", countErr)
		}
		if activeCount >= MaxActiveDevicesPerUser {
			return nil, domain.ErrDeviceLimit
		}

		_, err = r.db.Pool.Exec(ctx, `
			INSERT INTO user_devices (
				id, user_id, device_name, encryption_public_key,
				signing_public_key, key_fingerprint
			)
			VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6)
		`,
			device.ID,
			device.UserID,
			device.DeviceName,
			[]byte(device.EncryptionPublicKey),
			[]byte(device.SigningPublicKey),
			device.KeyFingerprint,
		)
		if err != nil {
			return nil, fmt.Errorf("register device: %w", err)
		}
	case err != nil:
		return nil, fmt.Errorf("find device: %w", err)
	case ownerID != device.UserID:
		return nil, domain.ErrDeviceOwnership
	case revokedAt != nil:
		return nil, domain.ErrDeviceRevoked
	case fingerprint != device.KeyFingerprint:
		return nil, domain.ErrDeviceKeyMismatch
	default:
		_, err = r.db.Pool.Exec(ctx, `
			UPDATE user_devices
			SET device_name = $2,
				encryption_public_key = $3::jsonb,
				signing_public_key = $4::jsonb,
				last_seen_at = NOW()
			WHERE id = $1 AND revoked_at IS NULL
		`,
			device.ID,
			device.DeviceName,
			[]byte(device.EncryptionPublicKey),
			[]byte(device.SigningPublicKey),
		)
		if err != nil {
			return nil, fmt.Errorf("refresh device: %w", err)
		}
	}

	return r.GetByID(ctx, device.ID)
}

func (r *DeviceRepository) GetByID(ctx context.Context, deviceID uuid.UUID) (*domain.Device, error) {
	device := &domain.Device{}
	err := r.db.Pool.QueryRow(ctx, `
		SELECT id, user_id, device_name,
		       encryption_public_key, signing_public_key, key_fingerprint,
		       created_at, last_seen_at, revoked_at
		FROM user_devices
		WHERE id = $1
	`, deviceID).Scan(
		&device.ID,
		&device.UserID,
		&device.DeviceName,
		&device.EncryptionPublicKey,
		&device.SigningPublicKey,
		&device.KeyFingerprint,
		&device.CreatedAt,
		&device.LastSeenAt,
		&device.RevokedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, domain.ErrDeviceNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("get device: %w", err)
	}
	return device, nil
}

// ListByUser returns active public devices for message fanout.
func (r *DeviceRepository) ListByUser(ctx context.Context, userID uuid.UUID) ([]domain.Device, error) {
	rows, err := r.db.Pool.Query(ctx, `
		SELECT id, user_id, device_name,
		       encryption_public_key, signing_public_key, key_fingerprint,
		       created_at, last_seen_at, revoked_at
		FROM user_devices
		WHERE user_id = $1 AND revoked_at IS NULL
		ORDER BY created_at ASC
	`, userID)
	if err != nil {
		return nil, fmt.Errorf("list user devices: %w", err)
	}
	defer rows.Close()

	devices := make([]domain.Device, 0)
	for rows.Next() {
		var device domain.Device
		if err := rows.Scan(
			&device.ID,
			&device.UserID,
			&device.DeviceName,
			&device.EncryptionPublicKey,
			&device.SigningPublicKey,
			&device.KeyFingerprint,
			&device.CreatedAt,
			&device.LastSeenAt,
			&device.RevokedAt,
		); err != nil {
			return nil, fmt.Errorf("scan user device: %w", err)
		}
		devices = append(devices, device)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate user devices: %w", err)
	}
	return devices, nil
}

// ListOwned returns every device belonging to the current user, including
// revoked devices so the settings UI can show an audit trail.
func (r *DeviceRepository) ListOwned(ctx context.Context, userID uuid.UUID) ([]domain.Device, error) {
	rows, err := r.db.Pool.Query(ctx, `
		SELECT id, user_id, device_name,
		       encryption_public_key, signing_public_key, key_fingerprint,
		       created_at, last_seen_at, revoked_at
		FROM user_devices
		WHERE user_id = $1
		ORDER BY created_at DESC
	`, userID)
	if err != nil {
		return nil, fmt.Errorf("list owned devices: %w", err)
	}
	defer rows.Close()

	devices := make([]domain.Device, 0)
	for rows.Next() {
		var device domain.Device
		if err := rows.Scan(
			&device.ID,
			&device.UserID,
			&device.DeviceName,
			&device.EncryptionPublicKey,
			&device.SigningPublicKey,
			&device.KeyFingerprint,
			&device.CreatedAt,
			&device.LastSeenAt,
			&device.RevokedAt,
		); err != nil {
			return nil, fmt.Errorf("scan owned device: %w", err)
		}
		devices = append(devices, device)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate owned devices: %w", err)
	}
	return devices, nil
}

func (r *DeviceRepository) Revoke(ctx context.Context, deviceID, userID uuid.UUID) error {
	result, err := r.db.Pool.Exec(ctx, `
		UPDATE user_devices
		SET revoked_at = COALESCE(revoked_at, NOW())
		WHERE id = $1 AND user_id = $2
	`, deviceID, userID)
	if err != nil {
		return fmt.Errorf("revoke device: %w", err)
	}
	if result.RowsAffected() == 0 {
		return domain.ErrDeviceNotFound
	}
	return nil
}
