package domain

import "errors"

// Domain errors - use these for consistent error handling
var (
	// Auth errors
	ErrUserNotFound  = errors.New("user not found")
	ErrUsernameTaken = errors.New("username already taken")
	ErrTokenExpired  = errors.New("token has expired")
	ErrTokenRevoked  = errors.New("token has been revoked")
	ErrTokenInvalid  = errors.New("invalid token")

	// Conversation errors
	ErrConversationNotFound = errors.New("conversation not found")
	ErrNotMember            = errors.New("user is not a member of this conversation")
	ErrAlreadyMember        = errors.New("user is already a member")
	ErrCannotRemoveAdmin    = errors.New("cannot remove the last admin")

	// Message errors
	ErrMessageNotFound = errors.New("message not found")
	ErrEmptyMessage    = errors.New("message cannot be empty")
	ErrE2EERequired    = errors.New("direct messages require a TeaTime E2EE envelope")

	// Attachment errors
	ErrAttachmentInvalid = errors.New("attachment cannot be used in this message")

	// Device / E2EE errors
	ErrDeviceNotFound    = errors.New("device not found")
	ErrDeviceOwnership   = errors.New("device belongs to another user")
	ErrDeviceRevoked     = errors.New("device has been revoked")
	ErrDeviceKeyMismatch = errors.New("device key fingerprint does not match")
	ErrDeviceLimit       = errors.New("active device limit reached")

	// Block errors
	ErrUserBlocked = errors.New("user has blocked you")
	ErrSelfBlock   = errors.New("cannot block yourself")
)
