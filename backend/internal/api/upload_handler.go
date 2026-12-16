package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/observer/teatime/internal/auth"
	"github.com/observer/teatime/internal/database"
	"github.com/observer/teatime/internal/domain"
	"github.com/observer/teatime/internal/storage"
)

// objectStore is the subset of object storage the upload handler needs.
type objectStore interface {
	GeneratePresignedPutURL(ctx context.Context, objectKey string, contentType string, expiryDuration time.Duration) (string, error)
	GeneratePresignedGetURL(ctx context.Context, objectKey string, expiryDuration time.Duration) (string, error)
	HeadObject(ctx context.Context, objectKey string) (int64, error)
	DeleteObject(ctx context.Context, objectKey string) error
}

type UploadHandler struct {
	attachmentRepo   *database.AttachmentRepository
	conversationRepo *database.ConversationRepository
	r2Storage        objectStore
	maxUploadBytes   int64
	allowedMimeTypes []string
	r2Bucket         string
}

func NewUploadHandler(
	attachmentRepo *database.AttachmentRepository,
	conversationRepo *database.ConversationRepository,
	r2Storage *storage.R2Storage,
	maxUploadBytes int64,
	r2Bucket string,
) *UploadHandler {
	return &UploadHandler{
		attachmentRepo:   attachmentRepo,
		conversationRepo: conversationRepo,
		r2Storage:        r2Storage,
		maxUploadBytes:   maxUploadBytes,
		r2Bucket:         r2Bucket,
		allowedMimeTypes: []string{
			"image/", "video/", "audio/",
			"application/pdf",
			"application/msword",
			"application/vnd.openxmlformats-officedocument",
			"text/plain",
			// E2EE attachments are uploaded as opaque ciphertext (.ttenc); the real
			// type travels inside the encrypted message payload.
			"application/octet-stream",
		},
	}
}

// InitUpload godoc
//
//	@Summary		Initialize file upload
//	@Description	Request a presigned URL for uploading a file to R2
//	@Tags			uploads
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			request	body		domain.UploadInitRequest	true	"Upload initialization request"
//	@Success		200		{object}	domain.UploadInitResponse	"Presigned upload URL generated"
//	@Failure		400		{object}	map[string]string	"Invalid input"
//	@Failure		403		{object}	map[string]string	"Not a member of conversation"
//	@Failure		401		{object}	map[string]string	"Unauthorized"
//	@Router			/uploads/init [post]
func (h *UploadHandler) InitUpload(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	userID, ok := auth.GetUserID(ctx)
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}

	var req domain.UploadInitRequest
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request")
		return
	}

	req.Filename = strings.TrimSpace(req.Filename)
	req.MimeType = strings.ToLower(strings.TrimSpace(req.MimeType))
	if req.MimeType == "" {
		// Browsers report an empty type for unknown files; store them as opaque bytes.
		req.MimeType = "application/octet-stream"
	}
	if req.ConversationID == "" || req.Filename == "" || req.MimeType == "" || req.SizeBytes <= 0 {
		writeError(w, http.StatusBadRequest, "missing required fields")
		return
	}
	if len(req.Filename) > 255 {
		writeError(w, http.StatusBadRequest, "filename is too long")
		return
	}
	if req.SizeBytes > h.maxUploadBytes {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("file too large (max %d bytes)", h.maxUploadBytes))
		return
	}
	if !h.isMimeTypeAllowed(req.MimeType) {
		writeError(w, http.StatusBadRequest, "file type not allowed")
		return
	}

	convID, err := uuid.Parse(req.ConversationID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid conversation_id")
		return
	}

	isMember, err := h.conversationRepo.IsMember(ctx, convID, userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to verify membership")
		return
	}
	if !isMember {
		writeError(w, http.StatusForbidden, "not a member of this conversation")
		return
	}

	attachmentID := uuid.New().String()
	objectKey := h.generateObjectKey(req.ConversationID, attachmentID, req.Filename)
	attachment := &domain.Attachment{
		ID:             attachmentID,
		UploaderID:     userID.String(),
		ConversationID: req.ConversationID,
		Bucket:         h.r2Bucket,
		ObjectKey:      objectKey,
		Filename:       req.Filename,
		MimeType:       req.MimeType,
		SizeBytes:      req.SizeBytes,
		Status:         domain.AttachmentStatusUploading,
		CreatedAt:      time.Now(),
	}

	if err := h.attachmentRepo.CreateAttachment(ctx, attachment); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create attachment record")
		return
	}

	presignedURL, err := h.r2Storage.GeneratePresignedPutURL(ctx, objectKey, req.MimeType, 15*time.Minute)
	if err != nil {
		// Avoid leaving a permanent uploading row when object storage rejected
		// initialization. The client can retry with a fresh attachment ID.
		_ = h.attachmentRepo.MarkAttachmentError(ctx, attachmentID)
		writeError(w, http.StatusInternalServerError, "failed to generate upload URL")
		return
	}

	writeJSON(w, http.StatusOK, domain.UploadInitResponse{
		AttachmentID: attachmentID,
		ObjectKey:    objectKey,
		PresignedURL: presignedURL,
		RequiredHeaders: map[string]string{
			"Content-Type": req.MimeType,
		},
	})
}

// CompleteUpload godoc
//
//	@Summary		Complete file upload
//	@Description	Mark a file upload as complete after successfully uploading to R2
//	@Tags			uploads
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			request	body		domain.UploadCompleteRequest	true	"Upload completion request"
//	@Success		200		{object}	map[string]string	"Upload completed"
//	@Failure		400		{object}	map[string]string	"Invalid input"
//	@Failure		403		{object}	map[string]string	"Not authorized"
//	@Failure		404		{object}	map[string]string	"Attachment not found"
//	@Router			/uploads/complete [post]
func (h *UploadHandler) CompleteUpload(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	userID, ok := auth.GetUserID(ctx)
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}

	var req domain.UploadCompleteRequest
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request")
		return
	}
	if _, err := uuid.Parse(req.AttachmentID); err != nil {
		writeError(w, http.StatusBadRequest, "invalid attachment_id")
		return
	}

	attachment, err := h.attachmentRepo.GetAttachmentByID(ctx, req.AttachmentID)
	if err != nil {
		writeError(w, http.StatusNotFound, "attachment not found")
		return
	}
	if attachment.UploaderID != userID.String() {
		writeError(w, http.StatusForbidden, "not authorized")
		return
	}

	// Completion is idempotent for a client retry after it lost the response.
	if attachment.Status == domain.AttachmentStatusReady {
		writeJSON(w, http.StatusOK, map[string]string{
			"status":        "completed",
			"attachment_id": req.AttachmentID,
		})
		return
	}
	if attachment.Status != domain.AttachmentStatusUploading {
		writeError(w, http.StatusConflict, "attachment cannot be completed")
		return
	}

	if err := verifyUploadedObject(ctx, h.r2Storage, attachment); err != nil {
		switch {
		case errors.Is(err, errUploadMissing):
			writeError(w, http.StatusConflict, "uploaded file not found in storage")
		case errors.Is(err, errUploadSizeMismatch):
			// The stored object can never match the declared size; fail the attachment
			// and drop the object so it cannot be reused.
			_ = h.attachmentRepo.MarkAttachmentError(ctx, req.AttachmentID)
			_ = h.r2Storage.DeleteObject(ctx, attachment.ObjectKey)
			writeError(w, http.StatusBadRequest, "uploaded file size does not match declared size")
		default:
			writeError(w, http.StatusBadGateway, "failed to verify uploaded file")
		}
		return
	}

	if err := h.attachmentRepo.MarkAttachmentReady(ctx, req.AttachmentID, req.SHA256); err != nil {
		writeError(w, http.StatusConflict, "attachment could not be completed")
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{
		"status":        "completed",
		"attachment_id": req.AttachmentID,
	})
}

// GetAttachmentURL godoc
//
//	@Summary		Get file download URL
//	@Description	Get a presigned download URL for an attachment
//	@Tags			attachments
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id	path		string	true	"Attachment ID"
//	@Success		200	{object}	domain.AttachmentDownloadResponse	"Download URL generated"
//	@Failure		403	{object}	map[string]string	"Not authorized"
//	@Failure		404	{object}	map[string]string	"Attachment not found"
//	@Router			/attachments/{id}/url [get]
func (h *UploadHandler) GetAttachmentURL(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	userID, ok := auth.GetUserID(ctx)
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}

	attachmentID := r.PathValue("id")
	if _, err := uuid.Parse(attachmentID); err != nil {
		writeError(w, http.StatusBadRequest, "invalid attachment ID")
		return
	}

	attachment, err := h.attachmentRepo.GetAttachmentByID(ctx, attachmentID)
	if err != nil {
		writeError(w, http.StatusNotFound, "attachment not found")
		return
	}
	if attachment.Status != domain.AttachmentStatusReady {
		writeError(w, http.StatusConflict, "attachment is not ready")
		return
	}

	convID, err := uuid.Parse(attachment.ConversationID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "invalid conversation_id")
		return
	}

	isMember, err := h.conversationRepo.IsMember(ctx, convID, userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to verify membership")
		return
	}
	if !isMember {
		writeError(w, http.StatusForbidden, "not authorized")
		return
	}

	downloadURL, err := h.r2Storage.GeneratePresignedGetURL(ctx, attachment.ObjectKey, 1*time.Hour)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate download URL")
		return
	}

	writeJSON(w, http.StatusOK, domain.AttachmentDownloadResponse{
		AttachmentID: attachment.ID,
		Filename:     attachment.Filename,
		MimeType:     attachment.MimeType,
		SizeBytes:    attachment.SizeBytes,
		DownloadURL:  downloadURL,
	})
}

func (h *UploadHandler) isMimeTypeAllowed(mimeType string) bool {
	mimeType = strings.ToLower(strings.TrimSpace(mimeType))
	for _, allowed := range h.allowedMimeTypes {
		if strings.HasPrefix(mimeType, allowed) {
			return true
		}
	}
	return false
}

func (h *UploadHandler) generateObjectKey(conversationID, attachmentID, filename string) string {
	extension := strings.ToLower(path.Ext(filename))
	return fmt.Sprintf("conv/%s/%s%s", conversationID, attachmentID, extension)
}

var (
	errUploadMissing      = errors.New("uploaded object not found")
	errUploadSizeMismatch = errors.New("uploaded object size mismatch")
)

// verifyUploadedObject confirms the object exists in storage and has the size declared at init.
func verifyUploadedObject(ctx context.Context, store objectStore, attachment *domain.Attachment) error {
	size, err := store.HeadObject(ctx, attachment.ObjectKey)
	if err != nil {
		if errors.Is(err, storage.ErrObjectNotFound) {
			return errUploadMissing
		}
		return err
	}
	if size != attachment.SizeBytes {
		return errUploadSizeMismatch
	}
	return nil
}
