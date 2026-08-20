package websocket

import "testing"

func TestOriginAllowed(t *testing.T) {
	tests := []struct {
		name             string
		origin           string
		configuredOrigin string
		requestHost      string
		allowAny         bool
		want             bool
	}{
		{
			name:             "configured production origin",
			origin:           "https://teatime.omm.engineer",
			configuredOrigin: "https://teatime.omm.engineer/",
			requestHost:      "backend:8080",
			want:             true,
		},
		{
			name:        "same host",
			origin:      "https://teatime.omm.engineer",
			requestHost: "teatime.omm.engineer",
			want:        true,
		},
		{
			name:             "cross site browser origin",
			origin:           "https://attacker.example",
			configuredOrigin: "https://teatime.omm.engineer",
			requestHost:      "teatime.omm.engineer",
			want:             false,
		},
		{
			name:     "native client without origin",
			origin:   "",
			allowAny: false,
			want:     true,
		},
		{
			name:        "development mode",
			origin:      "http://192.168.1.10:5173",
			requestHost: "localhost:8080",
			allowAny:    true,
			want:        true,
		},
		{
			name:             "non http scheme",
			origin:           "file://local",
			configuredOrigin: "https://teatime.omm.engineer",
			requestHost:      "teatime.omm.engineer",
			want:             false,
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got := originAllowed(test.origin, test.configuredOrigin, test.requestHost, test.allowAny)
			if got != test.want {
				t.Fatalf("originAllowed() = %v, want %v", got, test.want)
			}
		})
	}
}
