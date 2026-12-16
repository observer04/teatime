package database

import (
	"errors"
	"fmt"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/observer/teatime/internal/domain"
)

func TestTranslateMessageInsertError(t *testing.T) {
	e2ee := &pgconn.PgError{Code: "23514", Message: "direct messages require a TeaTime E2EE envelope"}
	if err := translateMessageInsertError(fmt.Errorf("exec: %w", e2ee)); !errors.Is(err, domain.ErrE2EERequired) {
		t.Fatalf("err = %v, want ErrE2EERequired", err)
	}

	other := &pgconn.PgError{Code: "23514", Message: "violates check constraint"}
	if err := translateMessageInsertError(other); errors.Is(err, domain.ErrE2EERequired) {
		t.Fatal("unrelated check violation must not map to ErrE2EERequired")
	}

	plain := errors.New("boom")
	if err := translateMessageInsertError(plain); err != plain {
		t.Fatalf("err = %v, want passthrough", err)
	}
	if err := translateMessageInsertError(nil); err != nil {
		t.Fatalf("nil err = %v", err)
	}
}
