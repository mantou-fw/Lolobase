package main

import (
	"strings"
	"testing"
)

func TestPickFreePort(t *testing.T) {
	port, err := pickFreePort()
	if err != nil {
		t.Fatalf("pickFreePort failed: %v", err)
	}
	if port <= 0 || port > 65535 {
		t.Fatalf("invalid allocated port: %d", port)
	}
}

func TestFormatSurrealKVURL(t *testing.T) {
	got := formatSurrealKVURL(`C:\Users\demo\AppData\Roaming\Lolobase\data`)
	if !strings.HasPrefix(got, "surrealkv://") {
		t.Fatalf("expected surrealkv:// prefix, got %q", got)
	}
	if strings.Contains(got, `\`) {
		t.Fatalf("expected forward slashes in surrealkv URI, got %q", got)
	}
	if !strings.HasSuffix(got, "/wiki.surrealkv") {
		t.Fatalf("expected /wiki.surrealkv suffix, got %q", got)
	}
}
