package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoadOrInitConfigAndResolvePrecedence(t *testing.T) {
	tmp := t.TempDir()
	cfgPath := filepath.Join(tmp, "Lolobase", "desktop.json")

	cfg, err := LoadOrInitConfig(cfgPath)
	if err != nil {
		t.Fatalf("LoadOrInitConfig failed: %v", err)
	}
	if cfg.Mode != ModeLocal {
		t.Fatalf("expected default mode %q, got %q", ModeLocal, cfg.Mode)
	}
	if _, err := os.Stat(cfgPath); err != nil {
		t.Fatalf("expected desktop.json to be created: %v", err)
	}

	// Env LOLOBASE_URL should switch to remote mode automatically
	envMap := map[string]string{
		"LOLOBASE_URL": "http://192.168.0.145:3000/",
	}
	effective, err := ResolveEffectiveConfig(cfg, func(k string) string { return envMap[k] }, CLIOptions{})
	if err != nil {
		t.Fatalf("ResolveEffectiveConfig failed: %v", err)
	}
	if effective.Mode != ModeRemote {
		t.Fatalf("expected remote mode when LOLOBASE_URL is set, got %q", effective.Mode)
	}
	if effective.RemoteURL != "http://192.168.0.145:3000" {
		t.Fatalf("expected trimmed RemoteURL, got %q", effective.RemoteURL)
	}

	// CLI --mode local overrides env URL mode
	localOverride, err := ResolveEffectiveConfig(cfg, func(k string) string { return envMap[k] }, CLIOptions{
		Mode: ModeLocal,
		Port: 4123,
	})
	if err != nil {
		t.Fatalf("ResolveEffectiveConfig local override failed: %v", err)
	}
	if localOverride.Mode != ModeLocal || localOverride.LocalPort != 4123 {
		t.Fatalf("unexpected local override: %+v", localOverride)
	}
}

func TestValidateServerURLAndSameOrigin(t *testing.T) {
	if err := ValidateServerURL("http://192.168.0.145:3000"); err != nil {
		t.Fatalf("expected valid http URL, got %v", err)
	}
	if err := ValidateServerURL("ftp://example.com"); err == nil {
		t.Fatalf("expected error for non-http scheme")
	}

	if !IsSameOrigin("http://192.168.0.145:3000", "http://192.168.0.145:3000/_notes") {
		t.Fatalf("expected same-origin URLs to match")
	}
	if IsSameOrigin("http://192.168.0.145:3000", "https://github.com/mantou-fw/Lolobase") {
		t.Fatalf("expected external URL not to match origin")
	}
}

func TestDiscoverLocalProjectDir(t *testing.T) {
	tmp := t.TempDir()
	if err := os.MkdirAll(filepath.Join(tmp, "scripts"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(tmp, "build"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tmp, "scripts", "start.mjs"), []byte(""), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tmp, "build", "index.js"), []byte(""), 0o644); err != nil {
		t.Fatal(err)
	}

	nestedExe := filepath.Join(tmp, "desktop", "dist", "windows-amd64", "Lolobase.exe")
	found, err := DiscoverLocalProjectDir("", nestedExe, "")
	if err != nil {
		t.Fatalf("DiscoverLocalProjectDir failed: %v", err)
	}
	if found != tmp {
		t.Fatalf("expected %q, got %q", tmp, found)
	}
}
