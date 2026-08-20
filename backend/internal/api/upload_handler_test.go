package api

import "testing"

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
