package kosync

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const nativeMedia = "application/vnd.koreader.v1+json"

type Backend interface {
	Get(document string) (json.RawMessage, error)
	Put(progress Progress, opts PutOptions) (Progress, error)
}

type Options struct {
	Assets          *AssetGateway
	Config          Config
	Store           Backend
	ResolveDocument func(context.Context, string) (string, error)
	OnProgress      func(context.Context, Progress) error
	ProxyTarget     *url.URL
	// Upstream answers the non-KOSync routes in process. It takes
	// precedence over ProxyTarget.
	Upstream http.Handler
}

type server struct {
	config     Config
	store      Backend
	key        string
	resolve    func(context.Context, string) (string, error)
	onProgress func(context.Context, Progress) error
	failed     attemptLedger
	gateway    http.Handler
}

func New(o Options) (http.Handler, error) {
	if o.Store == nil || o.Config.Username == "" || o.Config.Password == "" {
		return nil, errors.New("KOSync requires a store and library account")
	}
	resolve := o.ResolveDocument
	if resolve == nil {
		resolve = func(_ context.Context, id string) (string, error) { return id, nil }
	}
	s := &server{config: o.Config, store: o.Store, key: digest(o.Config.Password), resolve: resolve, onProgress: o.OnProgress,
		failed: attemptLedger{hits: map[string]failedAttempt{}}}
	if o.Upstream != nil {
		s.gateway = gatewayHandler(o.Config, o.Upstream, o.Assets, o.Store)
	} else if o.ProxyTarget != nil {
		if o.ProxyTarget.Scheme != "http" || o.ProxyTarget.Host == "" || o.ProxyTarget.User != nil || (o.ProxyTarget.Path != "" && o.ProxyTarget.Path != "/") || o.ProxyTarget.RawQuery != "" || o.ProxyTarget.Fragment != "" {
			return nil, errors.New("proxy target must be an HTTP origin")
		}
		s.gateway = newGateway(o.Config, o.ProxyTarget, o.Assets, o.Store)
	}
	return s, nil
}

func (s *server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	route := r.URL.EscapedPath()
	if strings.HasPrefix(route, "/api/") {
		route = strings.TrimPrefix(route, "/api")
	}
	native := route == "/healthcheck" || route == "/users/auth" || route == "/users/create" ||
		route == "/syncs/progress" || strings.HasPrefix(route, "/syncs/progress/")
	if !native && s.gateway != nil {
		s.gateway.ServeHTTP(w, r)
		return
	}
	if r.Method == http.MethodGet && route == "/healthcheck" {
		sendNative(w, 200, map[string]string{"state": "OK"})
		return
	}
	if r.Method == http.MethodPost && route == "/users/create" {
		sendNative(w, 403, map[string]any{"code": 2005, "message": "Registration disabled. Use the configured library account."})
		return
	}
	ok := same(r.Header.Get("X-Auth-User"), s.config.Username) && same(r.Header.Get("X-Auth-Key"), s.key)
	switch s.failed.record(socketAddress(r), 20, ok) {
	case throttled:
		sendNative(w, 429, map[string]string{"message": "Try again in one minute."})
		return
	case rejected:
		sendNative(w, 401, map[string]any{"code": 2001, "message": "Unauthorized user."})
		return
	}
	if r.Method == http.MethodGet && route == "/users/auth" {
		sendNative(w, 200, map[string]string{"authorized": "OK"})
		return
	}
	ctx := r.Context()
	if requested, ok := strings.CutPrefix(route, "/syncs/progress/"); r.Method == http.MethodGet && ok && documents.MatchString(requested) {
		canonical, err := s.resolve(ctx, requested)
		if err != nil {
			syncFailed(w, err)
			return
		}
		value, err := s.store.Get(canonical)
		if err != nil {
			syncFailed(w, err)
			return
		}
		if len(value) == 0 {
			sendNative(w, 200, map[string]any{})
			return
		}
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(value, &fields); err != nil {
			syncFailed(w, err)
			return
		}
		if fields == nil {
			sendNative(w, 200, map[string]any{})
			return
		}
		fields["document"], _ = json.Marshal(requested)
		sendNative(w, 200, fields)
		return
	}
	if r.Method == http.MethodPut && route == "/syncs/progress" {
		raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 16384))
		if err != nil {
			var tooLarge *http.MaxBytesError
			if errors.As(err, &tooLarge) {
				sendNative(w, 413, map[string]string{"message": "Payload too large."})
			} else {
				syncFailed(w, err)
			}
			return
		}
		p, err := ParseProgress(raw)
		if err != nil {
			sendNative(w, 400, map[string]any{"code": 2003, "message": "Invalid fields."})
			return
		}
		p.Document, err = s.resolve(ctx, p.Document)
		if err != nil {
			syncFailed(w, err)
			return
		}
		saved, err := s.store.Put(p, PutOptions{})
		if err == nil && s.onProgress != nil {
			err = s.onProgress(ctx, saved)
		}
		if err != nil {
			syncFailed(w, err)
			return
		}
		sendNative(w, 200, map[string]any{"document": saved.Document, "timestamp": saved.Timestamp})
		return
	}
	sendNative(w, 404, map[string]string{"message": "Not found."})
}

func syncFailed(w http.ResponseWriter, err error) {
	status := 500
	if errors.Is(err, ErrProgress) || errors.Is(err, ErrLocator) {
		status = 400
	}
	log.Printf("KOSync request failed: %v", err)
	sendNative(w, status, map[string]string{"message": "Unable to synchronize progress."})
}

func sendNative(w http.ResponseWriter, status int, value any) {
	sendJSON(w, status, nativeMedia, value)
}

func sendJSON(w http.ResponseWriter, status int, media string, value any) {
	w.Header().Set("Content-Type", media)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func socketAddress(r *http.Request) string {
	ip, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return ip
}

func same(a, b string) bool { return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }

type failedAttempt struct {
	at    time.Time
	count int
}
type attemptLedger struct {
	sync.Mutex
	hits map[string]failedAttempt
}

type decision uint8

const (
	permitted decision = iota
	rejected
	throttled
)

func (l *attemptLedger) record(ip string, limit int, ok bool) decision {
	l.Lock()
	defer l.Unlock()
	now := time.Now()
	failed := l.hits[ip]
	if now.Sub(failed.at) > time.Minute {
		delete(l.hits, ip)
		failed = failedAttempt{at: now}
	}
	if failed.count >= limit {
		return throttled
	}
	if ok {
		delete(l.hits, ip)
		return permitted
	}
	if len(l.hits) > 1000 {
		clear(l.hits)
	}
	failed.count++
	l.hits[ip] = failed
	return rejected
}

func (l *attemptLedger) clear(ip string) {
	l.Lock()
	delete(l.hits, ip)
	l.Unlock()
}
