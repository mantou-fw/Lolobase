package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

const (
	ModeLocal  = "local"
	ModeRemote = "remote"
)

// DesktopConfig controls whether the MyGo desktop shell starts a local Lolobase
// Node+SurrealKV server or connects directly to a remote Lolobase instance (e.g. Proxmox LXC).
type DesktopConfig struct {
	Mode       string `json:"mode"`
	RemoteURL  string `json:"remoteUrl"`
	LocalPort  int    `json:"localPort"`
	ProjectDir string `json:"projectDir,omitempty"`
	DataDir    string `json:"dataDir,omitempty"`
	NodeBinary string `json:"nodeBinary,omitempty"`
}

// CLIOptions represents command-line flags that override saved config and env vars.
type CLIOptions struct {
	URL        string
	Mode       string
	Port       int
	ProjectDir string
	DataDir    string
}

func DefaultDesktopConfig() DesktopConfig {
	return DesktopConfig{
		Mode:       ModeLocal,
		RemoteURL:  "http://127.0.0.1:3000",
		LocalPort:  0,
		NodeBinary: "node",
	}
}

func DefaultConfigPath() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(base, "Lolobase", "desktop.json"), nil
}

func DefaultDataDir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(base, "Lolobase", "data"), nil
}

// LoadOrInitConfig loads desktop.json if present, or writes a default config file on first launch.
func LoadOrInitConfig(configPath string) (DesktopConfig, error) {
	cfg := DefaultDesktopConfig()

	raw, err := os.ReadFile(configPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			if writeErr := SaveConfig(configPath, cfg); writeErr != nil {
				return cfg, writeErr
			}
			return cfg, nil
		}
		return cfg, err
	}

	if err := json.Unmarshal(raw, &cfg); err != nil {
		return cfg, fmt.Errorf("invalid desktop config %s: %w", configPath, err)
	}

	cfg = normalizeConfig(cfg)
	return cfg, nil
}

func SaveConfig(configPath string, cfg DesktopConfig) error {
	cfg = normalizeConfig(cfg)
	if err := os.MkdirAll(filepath.Dir(configPath), 0o755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	return os.WriteFile(configPath, data, 0o644)
}

func normalizeConfig(cfg DesktopConfig) DesktopConfig {
	cfg.Mode = strings.ToLower(strings.TrimSpace(cfg.Mode))
	if cfg.Mode != ModeRemote {
		cfg.Mode = ModeLocal
	}
	cfg.RemoteURL = strings.TrimRight(strings.TrimSpace(cfg.RemoteURL), "/")
	if cfg.RemoteURL == "" {
		cfg.RemoteURL = "http://127.0.0.1:3000"
	}
	if cfg.LocalPort < 0 || cfg.LocalPort > 65535 {
		cfg.LocalPort = 0
	}
	cfg.ProjectDir = strings.TrimSpace(cfg.ProjectDir)
	cfg.DataDir = strings.TrimSpace(cfg.DataDir)
	cfg.NodeBinary = strings.TrimSpace(cfg.NodeBinary)
	if cfg.NodeBinary == "" {
		cfg.NodeBinary = "node"
	}
	return cfg
}

// ResolveEffectiveConfig applies environment variables and CLI flags over the base file config.
// Precedence: CLI flags > environment variables > saved desktop.json.
func ResolveEffectiveConfig(base DesktopConfig, getenv func(string) string, cli CLIOptions) (DesktopConfig, error) {
	cfg := normalizeConfig(base)

	if envMode := strings.ToLower(strings.TrimSpace(getenv("LOLOBASE_MODE"))); envMode == ModeLocal || envMode == ModeRemote {
		cfg.Mode = envMode
	}
	if envURL := strings.TrimRight(strings.TrimSpace(getenv("LOLOBASE_URL")), "/"); envURL != "" {
		cfg.RemoteURL = envURL
		if strings.TrimSpace(getenv("LOLOBASE_MODE")) == "" {
			cfg.Mode = ModeRemote
		}
	}
	if envProj := strings.TrimSpace(getenv("LOLOBASE_PROJECT_DIR")); envProj != "" {
		cfg.ProjectDir = envProj
	}
	if envData := strings.TrimSpace(getenv("LOLOBASE_DATA_DIR")); envData != "" {
		cfg.DataDir = envData
	}
	if envNode := strings.TrimSpace(getenv("LOLOBASE_NODE_BIN")); envNode != "" {
		cfg.NodeBinary = envNode
	}

	if cliMode := strings.ToLower(strings.TrimSpace(cli.Mode)); cliMode != "" {
		if cliMode != ModeLocal && cliMode != ModeRemote {
			return cfg, fmt.Errorf("invalid --mode %q (expected local or remote)", cli.Mode)
		}
		cfg.Mode = cliMode
	}
	if cliURL := strings.TrimRight(strings.TrimSpace(cli.URL), "/"); cliURL != "" {
		cfg.RemoteURL = cliURL
		if strings.TrimSpace(cli.Mode) == "" {
			cfg.Mode = ModeRemote
		}
	}
	if cli.Port > 0 {
		cfg.LocalPort = cli.Port
	}
	if strings.TrimSpace(cli.ProjectDir) != "" {
		cfg.ProjectDir = strings.TrimSpace(cli.ProjectDir)
	}
	if strings.TrimSpace(cli.DataDir) != "" {
		cfg.DataDir = strings.TrimSpace(cli.DataDir)
	}

	if cfg.Mode == ModeRemote {
		if err := ValidateServerURL(cfg.RemoteURL); err != nil {
			return cfg, err
		}
	}

	return cfg, nil
}

func ValidateServerURL(raw string) error {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return fmt.Errorf("invalid server URL %q: %w", raw, err)
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return fmt.Errorf("server URL %q must start with http:// or https://", raw)
	}
	if parsed.Host == "" {
		return fmt.Errorf("server URL %q is missing host", raw)
	}
	return nil
}

func IsSameOrigin(baseURL, targetURL string) bool {
	base, err1 := url.Parse(baseURL)
	target, err2 := url.Parse(targetURL)
	if err1 != nil || err2 != nil {
		return false
	}
	return strings.EqualFold(base.Scheme, target.Scheme) && strings.EqualFold(base.Host, target.Host)
}

func hasServerArtifacts(dir string) bool {
	if dir == "" {
		return false
	}
	startScript := filepath.Join(dir, "scripts", "start.mjs")
	buildIndex := filepath.Join(dir, "build", "index.js")
	if _, err := os.Stat(startScript); err != nil {
		return false
	}
	if _, err := os.Stat(buildIndex); err != nil {
		return false
	}
	return true
}

// DiscoverLocalProjectDir searches candidate locations for the built Lolobase Node server.
func DiscoverLocalProjectDir(explicitDir, exePath, cwd string) (string, error) {
	candidates := make([]string, 0, 8)
	addCandidate := func(p string) {
		if p == "" {
			return
		}
		abs, err := filepath.Abs(p)
		if err == nil {
			candidates = append(candidates, abs)
		}
	}

	addCandidate(explicitDir)
	if exePath != "" {
		exeDir := filepath.Dir(exePath)
		addCandidate(filepath.Join(exeDir, "server"))
		addCandidate(exeDir)
		addCandidate(filepath.Join(exeDir, ".."))
		addCandidate(filepath.Join(exeDir, "..", ".."))
		addCandidate(filepath.Join(exeDir, "..", "..", ".."))
	}
	if cwd != "" {
		addCandidate(cwd)
		addCandidate(filepath.Join(cwd, ".."))
	}

	seen := make(map[string]struct{}, len(candidates))
	for _, candidate := range candidates {
		if _, ok := seen[candidate]; ok {
			continue
		}
		seen[candidate] = struct{}{}
		if hasServerArtifacts(candidate) {
			return candidate, nil
		}
	}

	return "", fmt.Errorf(
		"could not locate built Lolobase server (scripts/start.mjs + build/index.js). Run `pnpm build` in the Lolobase root or set `projectDir` / `remoteUrl` in desktop.json",
	)
}
