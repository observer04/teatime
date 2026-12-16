package api

import (
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/observer/teatime/internal/domain"
)

const (
	maxGroupTitleLen       = 100
	maxGroupDescriptionLen = 500
)

// conversationUpdate is the validated form of a PATCH /conversations/{id} body.
// A nil field means "leave unchanged".
type conversationUpdate struct {
	Title       *string
	Description *string
}

// validateConversationUpdate trims and validates the optional title and description.
// At least one field must be present; a title may not be blank, a description may be
// blank (which clears it).
func validateConversationUpdate(title, description *string) (conversationUpdate, error) {
	var out conversationUpdate
	if title == nil && description == nil {
		return out, errors.New("nothing to update")
	}
	if title != nil {
		t := strings.TrimSpace(*title)
		if t == "" {
			return out, errors.New("title is required")
		}
		if utf8.RuneCountInString(t) > maxGroupTitleLen {
			return out, errors.New("title too long (max 100)")
		}
		out.Title = &t
	}
	if description != nil {
		d := strings.TrimSpace(*description)
		if utf8.RuneCountInString(d) > maxGroupDescriptionLen {
			return out, errors.New("description too long (max 500)")
		}
		out.Description = &d
	}
	return out, nil
}

// roleChangeError is a role-change rejection carrying the HTTP status to use.
type roleChangeError struct {
	Status  int
	Message string
}

func (e *roleChangeError) Error() string { return e.Message }

// checkRoleChange decides whether callerID (with callerRole) may set targetID (currently
// targetRole) to newRole in a group that currently has adminCount admins.
// Only admins may change roles, only the "admin" and "member" roles exist, and the
// last remaining admin cannot be demoted (the group would be left unmanaged).
func checkRoleChange(callerRole, targetRole, newRole domain.MemberRole, adminCount int) *roleChangeError {
	if newRole != domain.MemberRoleAdmin && newRole != domain.MemberRoleMember {
		return &roleChangeError{400, "role must be 'admin' or 'member'"}
	}
	if callerRole != domain.MemberRoleAdmin {
		return &roleChangeError{403, "only admins can change member roles"}
	}
	if targetRole == newRole {
		return nil // idempotent
	}
	if targetRole == domain.MemberRoleAdmin && newRole == domain.MemberRoleMember && adminCount <= 1 {
		return &roleChangeError{400, "a group needs at least one admin"}
	}
	return nil
}
