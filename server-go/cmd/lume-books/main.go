// Command lume-books is the single Lume Books server process. It replaces
// `node server/index.mjs`: the private application listener (PORT, default
// 127.0.0.1:4317) and the public KOSync/portal listener
// (BIBLIOTECA_SYNC_PORT, default 0.0.0.0:4318) run in one process and share
// the same stores, so every state file has exactly one writer.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
	"unicode"

	"github.com/barretodiego/biblioteca/server-go/internal/kosync"
	"github.com/joho/godotenv"
)

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func env(name, fallback string) string {
	if value, ok := os.LookupEnv(name); ok && value != "" {
		return value
	}
	return fallback
}

// appRoot is the checkout that holds package.json, server/, data/ and dist/.
func appRoot() (string, error) {
	if root := strings.TrimSpace(os.Getenv("BIBLIOTECA_APP_ROOT")); root != "" {
		return filepath.Abs(root)
	}
	if exe, err := os.Executable(); err == nil {
		if exe, err = filepath.EvalSymlinks(exe); err == nil {
			candidate := filepath.Clean(filepath.Join(filepath.Dir(exe), "..", ".."))
			if _, err := os.Stat(filepath.Join(candidate, "server", "xteink-firmware.json")); err == nil {
				return candidate, nil
			}
		}
	}
	return os.Getwd()
}

func listen(host, port string) (net.Listener, error) {
	return net.Listen("tcp", net.JoinHostPort(host, port))
}

func run() error {
	root, err := appRoot()
	if err != nil {
		return err
	}
	if err := godotenv.Load(filepath.Join(root, ".env")); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("load .env: %w", err)
	}
	library := filepath.Clean(filepath.Join(root, ".."))
	if configured := strings.TrimSpace(os.Getenv("BIBLIOTECA_LIBRARY_ROOT")); configured != "" {
		if library, err = filepath.Abs(configured); err != nil {
			return err
		}
	}
	cfg := kosync.AppConfig{
		LibraryRoot: library, AppRoot: root, BuildDir: env("BIBLIOTECA_BUILD_DIR", "dist"),
		CatalogFile: os.Getenv("BIBLIOTECA_CATALOG_FILE"), LocalBridge: runtime.GOOS == "darwin",
		PairingURLs:        strings.FieldsFunc(os.Getenv("BIBLIOTECA_PAIR_URLS"), func(r rune) bool { return r == '|' || unicode.IsSpace(r) }),
		PairingFingerprint: os.Getenv("BIBLIOTECA_PAIR_TLS_FP"),
		SyncEnabled:        os.Getenv("BIBLIOTECA_SYNC_ENABLED") != "0", Quiet: os.Getenv("BIBLIOTECA_QUIET") == "1",
		TrackingFile: filepath.Join(root, "data", "estado.json"), ReaderFile: filepath.Join(root, "data", "leitura.json"),
		AudioRoot: filepath.Join(root, "data", "audio"), XteinkFile: filepath.Join(root, "data", "xteink.json"),
	}
	cfg.AudioQualityFile = filepath.Join(cfg.AudioRoot, "quality.json")
	// BIBLIOTECA_STATE_FILE selects a copy of the state, with the same
	// derived names the hub uses for createApp({stateFile}).
	if state := os.Getenv("BIBLIOTECA_STATE_FILE"); state != "" {
		cfg.TrackingFile, cfg.ReaderFile = state, state+".leitura.json"
		cfg.AudioRoot, cfg.AudioQualityFile = filepath.Join(filepath.Dir(state), "audio"), state+".audio-quality.json"
		cfg.XteinkFile = state + ".xteink.json"
	}
	if reader := os.Getenv("BIBLIOTECA_READER_STATE_FILE"); reader != "" {
		cfg.ReaderFile = reader
	}
	cfg.SyncFile, cfg.SyncConfigFile = cfg.TrackingFile+".sync.json", cfg.TrackingFile+".sync-config.json"
	if raw := os.Getenv("BIBLIOTECA_PUBLIC_URL"); raw != "" {
		origin, err := originOf(raw)
		if err != nil {
			return err
		}
		cfg.PublicURL = origin
	}
	appListener, err := listen("127.0.0.1", env("PORT", "4317"))
	if err != nil {
		return err
	}
	appPort := appListener.Addr().(*net.TCPAddr).Port
	cfg.Port, _ = strconv.Atoi(env("PORT", "4317"))
	var syncPort atomic.Int64
	cfg.SyncPort = func() int { return int(syncPort.Load()) }
	app, err := kosync.NewApp(cfg)
	if err != nil {
		appListener.Close()
		return err
	}
	defer app.Close()
	servers := []*http.Server{{Handler: app.WithSuitePairing(app), ReadHeaderTimeout: 10 * time.Second}}
	listeners := []net.Listener{appListener}
	if cfg.SyncEnabled {
		account := *app.SyncConfig()
		host := "127.0.0.1:" + strconv.Itoa(appPort)
		handler, err := kosync.New(kosync.Options{
			Config: account, Store: app.Progress(), ResolveDocument: app.Library().Resolve, OnProgress: app.Library().Project,
			Upstream: kosync.InProcessUpstream(account, app, func() string { return host }),
		})
		if err != nil {
			appListener.Close()
			return err
		}
		syncListener, err := listen(env("BIBLIOTECA_KOSYNC_HOST", "0.0.0.0"), env("BIBLIOTECA_SYNC_PORT", "4318"))
		if err != nil {
			appListener.Close()
			return err
		}
		syncPort.Store(int64(syncListener.Addr().(*net.TCPAddr).Port))
		servers = append(servers, &http.Server{Handler: app.WithSuitePairing(handler), ReadHeaderTimeout: 10 * time.Second})
		listeners = append(listeners, syncListener)
	}
	url := "http://127.0.0.1:" + strconv.Itoa(appPort)
	if os.Getenv("BIBLIOTECA_READY_JSON") == "1" {
		_ = json.NewEncoder(os.Stdout).Encode(map[string]any{"url": url, "syncPort": syncPort.Load()})
	} else if !cfg.Quiet {
		fmt.Println("Minha biblioteca disponível em " + url)
		if cfg.SyncEnabled {
			log.Printf("Lume Books KOSync listening on %s", listeners[1].Addr())
		}
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	failed := make(chan error, len(servers))
	for i, server := range servers {
		go func() { failed <- server.Serve(listeners[i]) }()
	}
	var result error
	select {
	case err := <-failed:
		if !errors.Is(err, http.ErrServerClosed) {
			result = err
		}
	case <-ctx.Done():
	}
	shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for _, server := range servers {
		_ = server.Shutdown(shutdown)
	}
	return result
}

func originOf(raw string) (string, error) {
	scheme, rest, ok := strings.Cut(strings.TrimSpace(raw), "://")
	if !ok || scheme == "" || rest == "" {
		return "", fmt.Errorf("BIBLIOTECA_PUBLIC_URL inválida: %q", raw)
	}
	host, _, _ := strings.Cut(rest, "/")
	host, _, _ = strings.Cut(host, "?")
	host, _, _ = strings.Cut(host, "#")
	scheme = strings.ToLower(scheme)
	host = strings.ToLower(host)
	if (scheme == "https" && strings.HasSuffix(host, ":443")) || (scheme == "http" && strings.HasSuffix(host, ":80")) {
		host = host[:strings.LastIndex(host, ":")]
	}
	return scheme + "://" + host, nil
}
