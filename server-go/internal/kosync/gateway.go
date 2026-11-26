package kosync

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

//go:embed reader-defaults.json
var readerDefaults json.RawMessage

const redactLimit = 32 << 20
const upstreamAuth = "X-Biblioteca-Upstream"

var publicMatches = []*regexp.Regexp{
	regexp.MustCompile(`^/api/xteink/firmware/(?:crossink|crosspoint)$`),
	regexp.MustCompile(`^/api/(?:files|covers|reader/books|sync/books|audio/books)/(?:v[1-9]\d*|hq|zero)-[1-9]\d*$`),
	regexp.MustCompile(`^/api/audio/samples/(?:kokoro-dora|qwen-narrativa)\.wav$`),
	regexp.MustCompile(`^/api/audio/stream/[a-f0-9]{64}/(?:kokoro-dora|qwen-narrativa)/\d+\.m4a$`),
	regexp.MustCompile(`^/api/offline/technical/(?:all|epub|pdf)\.zip$`),
}

func PublicAPI(path string) bool {
	switch path {
	case "/api/catalog", "/api/simulator", "/api/audio/samples", "/api/xteink/info":
		return true
	}
	for _, allowed := range publicMatches {
		if allowed.MatchString(path) {
			return true
		}
	}
	return false
}

func NeedsRedaction(path string) bool {
	return path == "/api/catalog" || path == "/api/audio/samples" || strings.HasPrefix(path, "/api/reader/books/") ||
		strings.HasPrefix(path, "/api/sync/books/") || strings.HasPrefix(path, "/api/audio/books/")
}

func rawJSON(value any) json.RawMessage {
	data, _ := json.Marshal(value)
	return data
}

// redactCatalogBook applies the same privacy projection to native books
// and to JSON received through the legacy gateway.
func redactCatalogBook[T any](book map[string]T, present bool, value func(any) T, null T) {
	empty := value("")
	book["notes"], book["initialNotes"] = empty, empty
	book["manualStatus"], book["updatedAt"] = null, null
	pending := value("pending")
	book["initialStatus"], book["status"] = pending, pending
	if present {
		book["status"] = value("downloaded")
	}
	delete(book, "ownedPhysical")
	delete(book, "acquisitionStatus")
}

func PublicPayload(path string, payload []byte) ([]byte, error) {
	var data map[string]json.RawMessage
	err := json.Unmarshal(payload, &data)
	if err != nil {
		return nil, err
	}
	if data == nil {
		return nil, errors.New("upstream returned no public object")
	}
	null := json.RawMessage("null")
	switch {
	case path == "/api/catalog":
		var books []map[string]json.RawMessage
		if err := json.Unmarshal(data["books"], &books); err != nil || books == nil {
			return nil, errors.New("invalid public catalog")
		}
		for i, book := range books {
			if book == nil {
				book = map[string]json.RawMessage{}
				books[i] = book
			}
			var present bool
			_ = json.Unmarshal(book["filePresent"], &present)
			redactCatalogBook(book, present, rawJSON, null)
		}
		data["savedAt"], data["books"] = null, rawJSON(books)
	case strings.HasPrefix(path, "/api/reader/books/"):
		data["settings"], data["settingsUpdatedAt"] = readerDefaults, null
		data["reading"], data["shared"], data["canWrite"] = json.RawMessage(`{"position":null,"annotations":[]}`), null, rawJSON(false)
	case strings.HasPrefix(path, "/api/sync/books/"):
		result := map[string]json.RawMessage{"progress": null}
		if doc, ok := data["document"]; ok {
			result["document"] = doc
		}
		data = result
	case strings.HasPrefix(path, "/api/audio/books/"):
		data["progress"], data["job"] = null, null
	case path == "/api/audio/samples":
		var samples []map[string]json.RawMessage
		if raw, ok := data["samples"]; ok {
			if err := json.Unmarshal(raw, &samples); err != nil {
				return nil, err
			}
		}
		if samples == nil {
			samples = []map[string]json.RawMessage{}
		}
		for i, item := range samples {
			if item == nil {
				item = map[string]json.RawMessage{}
				samples[i] = item
			}
			item["review"] = null
		}
		data["samples"] = rawJSON(samples)
	}
	return json.Marshal(data)
}

type gatewayContext struct{}
type upstreamOptions struct {
	authenticated, redact bool
	path                  string
}

var publicOversize = errors.New("public payload exceeds maximum")
var publicInvalid = errors.New("invalid public payload")

func newGateway(cfg Config, target *url.URL, assets *AssetGateway, backend Backend) http.Handler {
	return gatewayHandler(cfg, reverseProxy(cfg, target), assets, backend)
}

func reverseProxy(cfg Config, target *url.URL) http.Handler {
	return &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) {
			options, _ := r.In.Context().Value(gatewayContext{}).(upstreamOptions)
			r.SetURL(target)
			r.Out.Host = target.Host
			r.Out.Header.Del("Authorization")
			r.Out.Header.Del("Origin")
			r.Out.Header.Del(upstreamAuth)
			if options.authenticated && cfg.WebAccess != nil {
				r.Out.Header.Set(upstreamAuth, cfg.WebAccess.SessionKey)
			}
			if options.redact {
				r.Out.Header.Set("Accept-Encoding", "identity")
				r.Out.Header.Del("Range")
			}
		},
		ModifyResponse: func(res *http.Response) error {
			options, _ := res.Request.Context().Value(gatewayContext{}).(upstreamOptions)
			res.Header.Add("Vary", "Authorization, Cookie")
			res.Header.Set("X-Content-Type-Options", "nosniff")
			if res.Header.Get("Cache-Control") == "" {
				res.Header.Set("Cache-Control", "no-store")
			}
			if !options.redact || res.StatusCode != 200 {
				return nil
			}
			raw, err := io.ReadAll(io.LimitReader(res.Body, redactLimit+1))
			if err != nil {
				return err
			}
			_ = res.Body.Close()
			if len(raw) > redactLimit {
				return publicOversize
			}
			output, err := PublicPayload(options.path, raw)
			if err != nil {
				return publicInvalid
			}
			res.Body = io.NopCloser(bytes.NewReader(output))
			res.ContentLength = int64(len(output))
			res.TransferEncoding = nil
			res.Header.Del("Content-Encoding")
			res.Header.Del("Transfer-Encoding")
			res.Header.Set("Content-Length", strconv.Itoa(len(output)))
			res.Header.Set("Cache-Control", "no-store")
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			switch {
			case errors.Is(err, publicOversize):
				sendNative(w, 502, map[string]string{"error": "Resposta de leitura pública grande demais."})
			case errors.Is(err, publicInvalid):
				sendNative(w, 502, map[string]string{"error": "Não foi possível preparar a leitura pública."})
			default:
				sendNative(w, 502, map[string]string{"message": "O portal está indisponível."})
			}
		},
	}
}

// gatewayHandler authenticates the public listener and forwards the
// remaining requests to upstream with the options in gatewayContext.
func gatewayHandler(cfg Config, proxy http.Handler, assets *AssetGateway, backend Backend) http.Handler {
	sessions := NewPasswordSessions(cfg.WebAccess)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.EscapedPath()
		if !originAllowed(r) {
			sendNative(w, 403, map[string]string{"message": "Origem não autorizada."})
			return
		}
		name, password, ok := r.BasicAuth()
		authenticated := (ok && same(name, cfg.Username) && same(password, cfg.Password)) || sessions.Request(r)
		if sessions.Handle(w, r, authenticated) {
			return
		}
		read := r.Method == http.MethodGet || r.Method == http.MethodHead
		if path == "/admin" && read {
			if !authenticated {
				w.Header().Set("WWW-Authenticate", `Basic realm="Biblioteca pessoal", charset="UTF-8"`)
				sendNative(w, 401, map[string]string{"error": "Entre com os dados de administração da biblioteca."})
				return
			}
			w.Header().Set("Location", "/")
			w.Header().Set("Content-Type", nativeMedia)
			w.Header().Set("X-Content-Type-Options", "nosniff")
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(http.StatusSeeOther)
			return
		}
		publicRead := read && (!strings.HasPrefix(path, "/api/") || PublicAPI(path))
		if !authenticated && !publicRead {
			sendNative(w, 403, map[string]string{"error": "Entre na administração para acessar estes dados ou alterar a biblioteca."})
			return
		}
		if assets.handleLibraryMutation(w, r, authenticated) || assets.handleCatalogRead(w, r, authenticated) || assets.handleLibraryBackup(w, r, authenticated) || assets.handleSyncWeb(w, r, backend, authenticated) || assets.handleOPDS(w, r) || assets.handle(w, r) {
			return
		}
		meta := upstreamOptions{authenticated: authenticated, redact: !authenticated && NeedsRedaction(path) && r.Method == http.MethodGet, path: path}
		proxy.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), gatewayContext{}, meta)))
	})
}
