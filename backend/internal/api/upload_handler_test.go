package api

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/observer/teatime/internal/domain"
	"github.com/observer/teatime/internal/storage"
)

func TestUploadHandlerMIMETypeValidation(t *testing.T) {
	handler := &UploadHandler{
		allowedMimeTypes: []string{"image/", "audio/", "application/pdf"},
	}

	for _, mimeType := range []string{
		"image/png",
		" Audio/WebM;Codecs=Opus ",
		"application/pdf",
	} {
		if !handler.isMimeTypeAllowed(mimeType) {
			t.Fatalf("expected %q to be allowed", mimeType)
		}
	}

	for _, mimeType := range []string{"text/html", "application/javascript", ""} {
		if handler.isMimeTypeAllowed(mimeType) {
			t.Fatalf("expected %q to be rejected", mimeType)
		}
	}
}

func TestGenerateObjectKeyUsesOnlyNormalizedExtension(t *testing.T) {
	handler := &UploadHandler{}
	got := handler.generateObjectKey("conversation-id", "attachment-id", "../../Profile.PHOTO.JPG")
	want := "conv/conversation-id/attachment-id.jpg"
	if got != want {
		t.Fatalf("generateObjectKey() = %q, want %q", got, want)
	}
}

type fakeStore struct {
	size int64
	err  error
}

func (f fakeStore) GeneratePresignedPutURL(context.Context, string, string, time.Duration) (string, error) {
	return "", nil
}
func (f fakeStore) GeneratePresignedGetURL(context.Context, string, time.Duration) (string, error) {
	return "", nil
}
func (f fakeStore) HeadObject(context.Context, string) (int64, error) { return f.size, f.err }
func (f fakeStore) DeleteObject(context.Context, string) error        { return nil }

func TestVerifyUploadedObject(t *testing.T) {
	att := &domain.Attachment{ObjectKey: "conv/c/a.ttenc", SizeBytes: 100}
	ctx := context.Background()

	if err := verifyUploadedObject(ctx, fakeStore{size: 100}, att); err != nil {
		t.Fatalf("matching size: %v", err)
	}
	if err := verifyUploadedObject(ctx, fakeStore{err: storage.ErrObjectNotFound}, att); !errors.Is(err, errUploadMissing) {
		t.Fatalf("missing object: err = %v", err)
	}
	if err := verifyUploadedObject(ctx, fakeStore{size: 99}, att); !errors.Is(err, errUploadSizeMismatch) {
		t.Fatalf("size mismatch: err = %v", err)
	}
	backendErr := errors.New("r2 unavailable")
	err := verifyUploadedObject(ctx, fakeStore{err: backendErr}, att)
	if !errors.Is(err, backendErr) || errors.Is(err, errUploadMissing) {
		t.Fatalf("storage failure: err = %v", err)
	}
}

func TestUploadHandlerAllowsOpaqueCiphertext(t *testing.T) {
	handler := NewUploadHandler(nil, nil, nil, 1<<20, "bucket")
	if !handler.isMimeTypeAllowed("application/octet-stream") {
		t.Fatal("application/octet-stream must be allowed for E2EE ciphertext")
	}
	if handler.isMimeTypeAllowed("application/zip") {
		t.Fatal("plaintext zip must still be rejected")
	}
}
