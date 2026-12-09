package main

import (
	"bytes"
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.buf.Len() > 16*1024 {
		b.buf.Reset()
	}
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return strings.TrimSpace(b.buf.String())
}

// LocalServer manages a local Lolobase Node.js child process with embedded SurrealKV storage.
type LocalServer struct {
	URL        string
	DataDir    string
	ProjectDir string

	cmd    *exec.Cmd
	done   chan error
	output *lockedBuffer
	mu     sync.Mutex
	closed bool
}

func pickFreePort() (int, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	defer ln.Close()
	addr, ok := ln.Addr().(*net.TCPAddr)
	if !ok {
		return 0, fmt.Errorf("unexpected listener address type")
	}
	return addr.Port, nil
}

func formatSurrealKVURL(dataDir string) string {
	dbPath := filepath.ToSlash(filepath.Join(dataDir, "wiki.surrealkv"))
	return "surrealkv://" + dbPath
}

// StartLocalServer launches `node scripts/start.mjs` and waits until the HTTP server responds.
func StartLocalServer(ctx context.Context, cfg DesktopConfig, projectDir, dataDir string) (*LocalServer, error) {
	port := cfg.LocalPort
	if port == 0 {
		var err error
		port, err = pickFreePort()
		if err != nil {
			return nil, fmt.Errorf("failed to allocate free local port: %w", err)
		}
	}

	assetsDir := filepath.Join(dataDir, "assets")
	if err := os.MkdirAll(assetsDir, 0o755); err != nil {
		return nil, fmt.Errorf("failed to create desktop data directory %s: %w", dataDir, err)
	}

	serverURL := fmt.Sprintf("http://127.0.0.1:%d", port)
	startScript := filepath.Join(projectDir, "scripts", "start.mjs")

	cmd := exec.Command(cfg.NodeBinary, startScript)
	cmd.Dir = projectDir
	configureChildProcess(cmd)

	output := &lockedBuffer{}
	cmd.Stdout = output
	cmd.Stderr = output

	cmd.Env = append(
		os.Environ(),
		"HOST=127.0.0.1",
		"PORT="+strconv.Itoa(port),
		"ORIGIN="+serverURL,
		"WIKI_DB_URL="+formatSurrealKVURL(dataDir),
		"WIKI_ASSETS_DIR="+assetsDir,
	)

	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("failed to launch %s %s: %w", cfg.NodeBinary, startScript, err)
	}

	srv := &LocalServer{
		URL:        serverURL,
		DataDir:    dataDir,
		ProjectDir: projectDir,
		cmd:        cmd,
		done:       make(chan error, 1),
		output:     output,
	}

	go func() {
		srv.done <- cmd.Wait()
	}()

	if err := srv.waitReady(ctx, 20*time.Second); err != nil {
		_ = srv.Stop()
		return nil, err
	}

	return srv, nil
}

func (s *LocalServer) waitReady(ctx context.Context, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	client := &http.Client{
		Timeout: 1500 * time.Millisecond,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	probeURL := s.URL + "/_auth"
	for time.Now().Before(deadline) {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-s.done:
			logs := s.output.String()
			if logs != "" {
				return fmt.Errorf("local Lolobase server exited prematurely (%v):\n%s", err, logs)
			}
			return fmt.Errorf("local Lolobase server exited prematurely: %v", err)
		default:
		}

		req, err := http.NewRequestWithContext(ctx, http.MethodGet, probeURL, nil)
		if err == nil {
			resp, reqErr := client.Do(req)
			if reqErr == nil {
				_ = resp.Body.Close()
				if resp.StatusCode < 500 {
					return nil
				}
			}
		}

		time.Sleep(200 * time.Millisecond)
	}

	logs := s.output.String()
	if logs != "" {
		return fmt.Errorf("timed out waiting for local Lolobase server at %s:\n%s", s.URL, logs)
	}
	return fmt.Errorf("timed out waiting for local Lolobase server at %s", s.URL)
}

func (s *LocalServer) Stop() error {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil
	}
	s.closed = true
	cmd := s.cmd
	s.mu.Unlock()

	if cmd == nil || cmd.Process == nil {
		return nil
	}

	_ = cmd.Process.Signal(os.Interrupt)
	select {
	case <-s.done:
		return nil
	case <-time.After(2 * time.Second):
		_ = cmd.Process.Kill()
		<-s.done
		return nil
	}
}
