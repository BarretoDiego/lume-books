package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/barretodiego/biblioteca/server-go/internal/kosync"
	"github.com/joho/godotenv"
)

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	if err := godotenv.Load(); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("load .env: %w", err)
	}
	base := env("BIBLIOTECA_STATE_FILE", filepath.Join("data", "estado.json"))
	config, err := kosync.ReadConfig(env("BIBLIOTECA_KOSYNC_CONFIG", base+".sync-config.json"))
	if err != nil {
		return err
	}
	var target *url.URL
	if raw := os.Getenv("BIBLIOTECA_KOSYNC_PROXY"); raw != "" {
		target, err = url.Parse(raw)
		if err != nil {
			return err
		}
	}
	store := kosync.NewStore(env("BIBLIOTECA_KOSYNC_STATE", base+".sync.json"))
	options := kosync.Options{Config: config, Store: store, ProxyTarget: target}
	token := os.Getenv("BIBLIOTECA_KOSYNC_CONTROL_TOKEN")
	tracking := kosync.NewTrackingStore(os.Getenv("BIBLIOTECA_KOSYNC_TRACKING_FILE"))
	if raw := os.Getenv("BIBLIOTECA_KOSYNC_CALLBACK"); raw != "" {
		callback, err := kosync.NewCallback(raw, token)
		if err != nil {
			return err
		}
		options.ResolveDocument, options.OnProgress = callback.Resolve, callback.Project
		options.Assets = &kosync.AssetGateway{Tracking: tracking, LibraryRoot: os.Getenv("BIBLIOTECA_KOSYNC_LIBRARY_ROOT"),
			AppRoot: os.Getenv("BIBLIOTECA_KOSYNC_APP_ROOT"), TrackingFile: os.Getenv("BIBLIOTECA_KOSYNC_TRACKING_FILE"),
			CatalogFile: os.Getenv("BIBLIOTECA_KOSYNC_CATALOG_FILE"), PublicURL: os.Getenv("BIBLIOTECA_KOSYNC_PUBLIC_URL"),
			Resolve: callback.Asset, OPDS: callback.OPDS, CatalogSummary: callback.CatalogSummary}
	}
	if root := strings.TrimSpace(os.Getenv("BIBLIOTECA_LIBRARY_ROOT")); root != "" && options.ResolveDocument == nil {
		library := &kosync.Library{Root: root, Catalog: os.Getenv("BIBLIOTECA_CATALOG_FILE"), Tracking: kosync.NewStore(base)}
		options.ResolveDocument, options.OnProgress = library.Resolve, library.Project
	}
	h, err := kosync.New(options)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	listener, err := net.Listen("tcp", net.JoinHostPort(env("BIBLIOTECA_KOSYNC_HOST", "127.0.0.1"), env("BIBLIOTECA_SYNC_PORT", "4318")))
	if err != nil {
		return err
	}
	srv := http.Server{Handler: h, ReadHeaderTimeout: 10 * time.Second}
	var control *http.Server
	if token != "" {
		private, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			listener.Close()
			return err
		}
		control = &http.Server{Handler: kosync.ControlWithTracking(store, tracking, kosync.NewTrackingStore(os.Getenv("BIBLIOTECA_KOSYNC_READER_FILE")), token), ReadHeaderTimeout: 5 * time.Second}
		defer control.Close()
		go control.Serve(private)
		report := map[string]any{"port": listener.Addr().(*net.TCPAddr).Port, "controlPort": private.Addr().(*net.TCPAddr).Port}
		if err := json.NewEncoder(os.Stdout).Encode(report); err != nil {
			listener.Close()
			return err
		}
	}
	done := make(chan error, 1)
	go func() { done <- srv.Serve(listener) }()
	log.Printf("Lume Books KOSync Go listening on http://%s", listener.Addr())
	select {
	case err := <-done:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return srv.Shutdown(shutdown)
	}
}

func env(name, fallback string) string {
	if value, ok := os.LookupEnv(name); ok {
		return value
	}
	return fallback
}
