package api

import (
	"strings"
	"testing"

	"github.com/observer/teatime/internal/domain"
)

func strp(s string) *string { return &s }

func TestValidateConversationUpdate(t *testing.T) {
	tests := []struct {
		name        string
		title       *string
		description *string
		wantErr     string
		wantTitle   *string
		wantDesc    *string
	}{
		{name: "nothing", wantErr: "nothing to update"},
		{name: "title only", title: strp("  Book club "), wantTitle: strp("Book club")},
		{name: "blank title", title: strp("   "), wantErr: "title is required"},
		{name: "long title", title: strp(strings.Repeat("a", 101)), wantErr: "title too long"},
		{name: "description only", description: strp("  about us "), wantDesc: strp("about us")},
		{name: "clear description", description: strp(""), wantDesc: strp("")},
		{name: "long description", description: strp(strings.Repeat("a", 501)), wantErr: "description too long"},
		{name: "multibyte title counts runes", title: strp(strings.Repeat("é", 100)), wantTitle: strp(strings.Repeat("é", 100))},
		{name: "both", title: strp("T"), description: strp("D"), wantTitle: strp("T"), wantDesc: strp("D")},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := validateConversationUpdate(tt.title, tt.description)
			if tt.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantErr) {
					t.Fatalf("err = %v, want containing %q", err, tt.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if (got.Title == nil) != (tt.wantTitle == nil) || (got.Title != nil && *got.Title != *tt.wantTitle) {
				t.Fatalf("title = %v, want %v", got.Title, tt.wantTitle)
			}
			if (got.Description == nil) != (tt.wantDesc == nil) || (got.Description != nil && *got.Description != *tt.wantDesc) {
				t.Fatalf("description = %v, want %v", got.Description, tt.wantDesc)
			}
		})
	}
}

func TestCheckRoleChange(t *testing.T) {
	const (
		admin  = domain.MemberRoleAdmin
		member = domain.MemberRoleMember
	)
	tests := []struct {
		name       string
		caller     domain.MemberRole
		target     domain.MemberRole
		newRole    domain.MemberRole
		adminCount int
		wantStatus int // 0 = allowed
	}{
		{"admin promotes member", admin, member, admin, 1, 0},
		{"admin demotes another admin", admin, admin, member, 2, 0},
		{"admin demotes self with another admin", admin, admin, member, 2, 0},
		{"cannot demote the last admin", admin, admin, member, 1, 400},
		{"member cannot promote", member, member, admin, 1, 403},
		{"member cannot demote", member, admin, member, 2, 403},
		{"unknown role rejected", admin, member, "owner", 1, 400},
		{"empty role rejected", admin, member, "", 1, 400},
		{"no-op change is allowed", admin, member, member, 1, 0},
		{"no-op promote of admin is allowed even as sole admin", admin, admin, admin, 1, 0},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := checkRoleChange(tt.caller, tt.target, tt.newRole, tt.adminCount)
			if tt.wantStatus == 0 {
				if got != nil {
					t.Fatalf("unexpected rejection: %v", got)
				}
				return
			}
			if got == nil || got.Status != tt.wantStatus {
				t.Fatalf("got %+v, want status %d", got, tt.wantStatus)
			}
		})
	}
}
