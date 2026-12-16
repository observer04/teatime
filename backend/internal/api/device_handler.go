package api

import (
	"crypto/elliptic"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/big"
	"net/http"
	"strings"

	"github.com/google/uuid"
	"github.com/observer/teatime/internal/auth"
	"github.com/observer/teatime/internal/database"
	"github.com/observer/teatime/internal/domain"
)

// DeviceHandler exposes the public-key directory used by TeaTime E2EE v1.
type DeviceHandler struct {
	devices *database.DeviceRepository
	logger  *slog.Logger
}

func NewDeviceHandler(devices *database.DeviceRepository, logger *slog.Logger) *DeviceHandler {
	return &DeviceHandler{devices: devices, logger: logger}
}

type registerDeviceRequest struct {
	ID                  string          `json:"id"`
	DeviceName          string          `json:"device_name"`
	EncryptionPublicKey json.RawMessage `json:"encryption_public_key"`
	SigningPublicKey    json.RawMessage `json:"signing_public_key"`
	KeyFingerprint      string          `json:"key_fingerprint"`
}

type publicECJWK struct {
	Kty string `json:"kty"`
	Crv string `json:"crv"`
	X   string `json:"x"`
	Y   string `json:"y"`
	D   string `json:"d,omitempty"`
}

func parsePublicJWK(raw json.RawMessage) (publicECJWK, error) {
	if len(raw) == 0 || len(raw) > 4096 {
		return publicECJWK{}, errors.New("public key is required")
	}

	var key publicECJWK
	if err := json.Unmarshal(raw, &key); err != nil {
		return publicECJWK{}, errors.New("public key must be valid JWK JSON")
	}
	if key.Kty != "EC" || key.Crv != "P-256" {
		return publicECJWK{}, errors.New("public key must use EC P-256")
	}
	if key.D != "" {
		return publicECJWK{}, errors.New("private key material is not accepted")
	}

	coordinates := make([][]byte, 0, 2)
	for _, coordinate := range []string{key.X, key.Y} {
		decoded, err := base64.RawURLEncoding.DecodeString(coordinate)
		if err != nil || len(decoded) != 32 {
			return publicECJWK{}, errors.New("public key coordinates are invalid")
		}
		coordinates = append(coordinates, decoded)
	}
	if !elliptic.P256().IsOnCurve(
		new(big.Int).SetBytes(coordinates[0]),
		new(big.Int).SetBytes(coordinates[1]),
	) {
		return publicECJWK{}, errors.New("public key point is not on P-256")
	}
	return key, nil
}

func validatePublicJWK(raw json.RawMessage) error {
	_, err := parsePublicJWK(raw)
	return err
}

func calculateKeyFingerprint(encryptionRaw, signingRaw json.RawMessage) (string, error) {
	encryptionKey, err := parsePublicJWK(encryptionRaw)
	if err != nil {
		return "", fmt.Errorf("invalid encryption key: %w", err)
	}
	signingKey, err := parsePublicJWK(signingRaw)
	if err != nil {
		return "", fmt.Errorf("invalid signing key: %w", err)
	}

	// Match the browser's stableStringify() representation exactly. This lets
	// the server reject a claimed fingerprint that does not belong to the
	// submitted public keys, without receiving any private material.
	canonical := fmt.Sprintf(
		`{"encryption":{"crv":"P-256","ext":true,"kty":"EC","x":%q,"y":%q},"signing":{"crv":"P-256","ext":true,"kty":"EC","x":%q,"y":%q}}`,
		encryptionKey.X,
		encryptionKey.Y,
		signingKey.X,
		signingKey.Y,
	)
	digest := sha256.Sum256([]byte(canonical))
	return hex.EncodeToString(digest[:]), nil
}

func validateFingerprint(fingerprint string) error {
	if len(fingerprint) != 64 || strings.ToLower(fingerprint) != fingerprint {
		return errors.New("key fingerprint must be 64 lowercase hexadecimal characters")
	}
	decoded, err := hex.DecodeString(fingerprint)
	if err != nil || len(decoded) != 32 {
		return errors.New("key fingerprint must be 64 lowercase hexadecimal characters")
	}
	return nil
}

func publicDevices(devices []domain.Device) []domain.PublicDevice {
	result := make([]domain.PublicDevice, 0, len(devices))
	for i := range devices {
		result = append(result, devices[i].ToPublic())
	}
	return result
}

// Register creates or refreshes the authenticated user's device identity.
func (h *DeviceHandler) Register(w http.ResponseWriter, r *http.Request) {
	userID, ok := auth.GetUserID(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}

	var input registerDeviceRequest
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	deviceID, err := uuid.Parse(input.ID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid device ID")
		return
	}

	input.DeviceName = strings.TrimSpace(input.DeviceName)
	if input.DeviceName == "" || len(input.DeviceName) > 100 {
		writeError(w, http.StatusBadRequest, "device name must be 1-100 characters")
		return
	}
	if err := validatePublicJWK(input.EncryptionPublicKey); err != nil {
		writeError(w, http.StatusBadRequest, "invalid encryption public key: "+err.Error())
		return
	}
	if err := validatePublicJWK(input.SigningPublicKey); err != nil {
		writeError(w, http.StatusBadRequest, "invalid signing public key: "+err.Error())
		return
	}
	if err := validateFingerprint(input.KeyFingerprint); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	calculatedFingerprint, err := calculateKeyFingerprint(
		input.EncryptionPublicKey,
		input.SigningPublicKey,
	)
	if err != nil || calculatedFingerprint != input.KeyFingerprint {
		writeError(w, http.StatusBadRequest, "key fingerprint does not match public keys")
		return
	}

	device, err := h.devices.Register(r.Context(), &domain.Device{
		ID:                  deviceID,
		UserID:              userID,
		DeviceName:          input.DeviceName,
		EncryptionPublicKey: input.EncryptionPublicKey,
		SigningPublicKey:    input.SigningPublicKey,
		KeyFingerprint:      input.KeyFingerprint,
	})
	if err != nil {
		switch {
		case errors.Is(err, domain.ErrDeviceOwnership):
			writeError(w, http.StatusForbidden, "device belongs to another account")
		case errors.Is(err, domain.ErrDeviceRevoked):
			writeError(w, http.StatusConflict, "device has been revoked; create a new device identity")
		case errors.Is(err, domain.ErrDeviceKeyMismatch):
			writeError(w, http.StatusConflict, "device keys changed; create a new device identity")
		case errors.Is(err, domain.ErrDeviceLimit):
			writeError(w, http.StatusConflict, "active device limit reached")
		default:
			h.logger.Error("register device failed", "error", err, "user_id", userID)
			writeError(w, http.StatusInternalServerError, "failed to register device")
		}
		return
	}

	writeJSON(w, http.StatusOK, device.ToPublic())
}

func (h *DeviceHandler) ListMine(w http.ResponseWriter, r *http.Request) {
	userID, ok := auth.GetUserID(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}

	devices, err := h.devices.ListOwned(r.Context(), userID)
	if err != nil {
		h.logger.Error("list devices failed", "error", err, "user_id", userID)
		writeError(w, http.StatusInternalServerError, "failed to list devices")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"devices": publicDevices(devices),
		"count":   len(devices),
	})
}

func (h *DeviceHandler) ListUser(w http.ResponseWriter, r *http.Request) {
	if _, ok := auth.GetUserID(r.Context()); !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}

	userID, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user ID")
		return
	}

	devices, err := h.devices.ListByUser(r.Context(), userID)
	if err != nil {
		h.logger.Error("list user devices failed", "error", err, "user_id", userID)
		writeError(w, http.StatusInternalServerError, "failed to list user devices")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"devices": publicDevices(devices),
		"count":   len(devices),
	})
}

func (h *DeviceHandler) Get(w http.ResponseWriter, r *http.Request) {
	if _, ok := auth.GetUserID(r.Context()); !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}

	deviceID, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid device ID")
		return
	}

	device, err := h.devices.GetByID(r.Context(), deviceID)
	if err != nil {
		if errors.Is(err, domain.ErrDeviceNotFound) {
			writeError(w, http.StatusNotFound, "device not found")
			return
		}
		h.logger.Error("get device failed", "error", err, "device_id", deviceID)
		writeError(w, http.StatusInternalServerError, "failed to get device")
		return
	}
	writeJSON(w, http.StatusOK, device.ToPublic())
}

func (h *DeviceHandler) Revoke(w http.ResponseWriter, r *http.Request) {
	userID, ok := auth.GetUserID(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}

	deviceID, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid device ID")
		return
	}
	if err := h.devices.Revoke(r.Context(), deviceID, userID); err != nil {
		if errors.Is(err, domain.ErrDeviceNotFound) {
			writeError(w, http.StatusNotFound, "device not found")
			return
		}
		h.logger.Error("revoke device failed", "error", err, "device_id", deviceID)
		writeError(w, http.StatusInternalServerError, "failed to revoke device")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "device revoked"})
}
