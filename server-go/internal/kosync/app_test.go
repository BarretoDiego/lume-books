package kosync

import (
	"crypto/md5"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

const testWebPassword = "fixture-web-password"

type testInstall struct {
	app       *App
	appURL    string
	gateway   string
	config    Config
	cookie    string
	state     string
	library   string
	outside   string
	documents map[string]string
}

func writeTestFile(t *testing.T, name string, data any) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(name), 0o755); err != nil {
		t.Fatal(err)
	}
	var raw []byte
	switch value := data.(type) {
	case string:
		raw = []byte(value)
	case []byte:
		raw = value
	default:
		var err error
		if raw, err = json.Marshal(value); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(name, raw, 0o644); err != nil {
		t.Fatal(err)
	}
}

// newTestInstall writes a library with eight books, a web password and the
// KOSync account, and serves both listeners in process.
func newTestInstall(t *testing.T, pairURLs ...string) *testInstall {
	t.Helper()
	root := t.TempDir()
	appRoot, library := filepath.Join(root, "app"), filepath.Join(root, "acervo")
	outside := filepath.Join(root, "outside.epub")
	writeTestFile(t, outside, "SECRET-OUTSIDE-BYTES")
	writeTestFile(t, filepath.Join(appRoot, "dist", "index.html"), "<title>x</title>")
	writeTestFile(t, filepath.Join(root, "secret.txt"), "SECRET-DIST-ESCAPE")
	if err := os.Symlink(filepath.Join(root, "secret.txt"), filepath.Join(appRoot, "dist", "escape.txt")); err != nil {
		t.Fatal(err)
	}
	books, items := []any{}, []any{}
	for i := 1; i <= 8; i++ {
		id := fmt.Sprintf("v1-%d", i)
		books = append(books, map[string]any{"id": id, "volume": 1, "title": "Livro " + id, "author": "Autora"})
		name := fmt.Sprintf("livros/livro-%d.epub", i)
		writeTestFile(t, filepath.Join(library, name), strings.Repeat(id, 900))
		items = append(items, map[string]any{"id": id, "path": name})
	}
	// Hostile manifest entries: each must resolve to "not found".
	if err := os.Symlink(outside, filepath.Join(library, "livros", "link.epub")); err != nil {
		t.Fatal(err)
	}
	books = append(books, map[string]any{"id": "v1-9", "volume": 1, "title": "Hostil", "author": "Autora"})
	for _, path := range []string{"../outside.epub", "livros/../../outside.epub", outside, "livros/link.epub", "livros\x00.epub"} {
		items = append(items, map[string]any{"id": "v1-9", "path": path, "coverPath": "../outside.epub"})
	}
	writeTestFile(t, filepath.Join(library, "_catalogo", "biblioteca-unificada.json"), map[string]any{"version": 1, "books": books})
	writeTestFile(t, filepath.Join(library, "_catalogo", "downloads.json"), map[string]any{"items": items})
	state := filepath.Join(appRoot, "data", "estado.json")
	web, err := PasswordConfiguration(testWebPassword)
	if err != nil {
		t.Fatal(err)
	}
	config := Config{Version: 1, Username: "reader", Password: "native-secret", WebAccess: &web}
	writeTestFile(t, state+".sync-config.json", config)
	app, err := NewApp(AppConfig{LibraryRoot: library, AppRoot: appRoot, BuildDir: "dist", TrackingFile: state,
		ReaderFile: state + ".leitura.json", SyncFile: state + ".sync.json", SyncConfigFile: state + ".sync-config.json",
		AudioRoot: filepath.Join(appRoot, "data", "audio"), AudioQualityFile: state + ".audio-quality.json",
		XteinkFile: state + ".xteink.json", SyncEnabled: true, Quiet: true, PairingURLs: pairURLs})
	if err != nil {
		t.Fatal(err)
	}
	appServer := httptest.NewServer(app.WithSuitePairing(app))
	host := strings.TrimPrefix(appServer.URL, "http://")
	gatewayHandler, err := New(Options{Config: config, Store: app.Progress(), ResolveDocument: app.Library().Resolve,
		OnProgress: app.Library().Project, Upstream: InProcessUpstream(config, app, func() string { return host })})
	if err != nil {
		t.Fatal(err)
	}
	gateway := httptest.NewServer(app.WithSuitePairing(gatewayHandler))
	t.Cleanup(func() {
		gateway.Close()
		appServer.Close()
		app.Close()
	})
	token, err := NewPasswordSessions(&web).login(testWebPassword)
	if err != nil || token == "" {
		t.Fatal("login", err)
	}
	documents := map[string]string{}
	for i := 1; i <= 8; i++ {
		f, _ := os.Open(filepath.Join(library, fmt.Sprintf("livros/livro-%d.epub", i)))
		sums, _ := DocumentDigests(f, filepath.Base(f.Name()))
		f.Close()
		documents[fmt.Sprintf("v1-%d", i)] = sums.Content
	}
	return &testInstall{app: app, appURL: appServer.URL, gateway: gateway.URL, config: config, cookie: sessionCookie + "=" + token,
		state: state, library: library, outside: outside, documents: documents}
}

func (ti *testInstall) do(t *testing.T, method, url string, body string, headers map[string]string) (int, string) {
	t.Helper()
	req, err := http.NewRequest(method, url, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	for key, value := range headers {
		if key == "Host" {
			req.Host = value
			continue
		}
		req.Header.Set(key, value)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(data)
}

func TestFileGatewayRejectsTraversal(t *testing.T) {
	ti := newTestInstall(t)
	auth := map[string]string{"Cookie": ti.cookie}
	paths := []string{"/api/files/v1-9", "/api/files/v1-9?index=1", "/api/files/v1-9?index=2", "/api/files/v1-9?index=3",
		"/api/files/v1-9?index=4", "/api/covers/v1-9", "/api/files/..%2F..%2Foutside.epub", "/api/files/v1-1?index=-1",
		"/escape.txt", "/..%2F..%2Fsecret.txt", "/%2e%2e/%2e%2e/secret.txt", "/api/audio/stream/" + strings.Repeat("a", 64) + "/kokoro-dora/1.m4a",
		"/simulator-assets/../../outside.epub", "/api/xteink/jobs/../../x/file", "/covers/..%2F..%2Fsecret.jpg"}
	for _, base := range []string{ti.appURL, ti.gateway} {
		for _, path := range paths {
			status, body := ti.do(t, http.MethodGet, base+path, "", auth)
			if strings.Contains(body, "SECRET") {
				t.Fatalf("%s%s leaked a file outside the allowed roots (status %d)", base, path, status)
			}
			if status == 200 && !strings.HasPrefix(body, "<title>") {
				t.Fatalf("%s%s answered 200: %q", base, path, body)
			}
		}
	}
	// The hostile entries are not offered as files either.
	_, catalog := ti.do(t, http.MethodGet, ti.appURL+"/api/catalog", "", auth)
	var parsed struct{ Books []map[string]any }
	_ = json.Unmarshal([]byte(catalog), &parsed)
	for _, book := range parsed.Books {
		if book["id"] == "v1-9" && len(book["files"].([]any)) != 0 {
			t.Fatalf("hostile manifest entries were listed: %v", book["files"])
		}
	}
}

func TestWritesAndPrivateReadsRequireAuthentication(t *testing.T) {
	ti := newTestInstall(t)
	writes := [][2]string{{"PATCH", "/api/books/v1-1"}, {"PUT", "/api/backup"}, {"PATCH", "/api/reader/settings"},
		{"PUT", "/api/reader/backup"}, {"PATCH", "/api/reader/books/v1-1"}, {"POST", "/api/sync/books/v1-1"},
		{"POST", "/api/audio/books/v1-1"}, {"POST", "/api/audio/voices/kokoro-dora"}, {"PATCH", "/api/xteink/profile"},
		{"POST", "/api/xteink/jobs"}, {"POST", "/api/xteink/probe"}, {"POST", "/api/xteink/catalog"},
		{"DELETE", "/api/xteink/jobs/00000000-0000-0000-0000-000000000000"}}
	reads := []string{"/api/sync/config", "/api/sync/backup", "/api/backup", "/api/reader/backup", "/api/xteink"}
	spoof := map[string]string{upstreamAuth: "not-the-key"}
	realKey := map[string]string{upstreamAuth: ti.config.WebAccess.SessionKey}
	for _, write := range writes {
		if status, _ := ti.do(t, write[0], ti.appURL+write[1], `{}`, spoof); status != 401 {
			t.Fatalf("app %v answered %d without a session", write, status)
		}
		// The gateway drops a client-supplied upstream key, even a correct one.
		if status, _ := ti.do(t, write[0], ti.gateway+write[1], `{}`, realKey); status != 403 {
			t.Fatalf("gateway %v answered %d without a session", write, status)
		}
	}
	for _, path := range reads {
		if status, _ := ti.do(t, "GET", ti.appURL+path, "", nil); status != 401 {
			t.Fatalf("app GET %s answered %d anonymously", path, status)
		}
		if status, _ := ti.do(t, "GET", ti.gateway+path, "", realKey); status != 403 {
			t.Fatalf("gateway GET %s answered %d anonymously", path, status)
		}
	}
	if status, _ := ti.do(t, "GET", ti.appURL+"/api/catalog", "", map[string]string{"Host": "books.example"}); status != 403 {
		t.Fatalf("a non-loopback Host reached the private listener: %d", status)
	}
	// Anonymous reads of the public catalog never carry personal data.
	if status, _ := ti.do(t, "PATCH", ti.appURL+"/api/books/v1-1", `{"notes":"privada"}`, map[string]string{"Cookie": ti.cookie}); status != 200 {
		t.Fatalf("authenticated edit failed: %d", status)
	}
	// The private listener trusts the upstream key (the gateway forwards a
	// login with it); the public gateway must never accept it from a client.
	if _, body := ti.do(t, "GET", ti.appURL+"/api/catalog", "", nil); strings.Contains(body, "privada") {
		t.Fatal("anonymous catalog on the private listener exposed personal notes")
	}
	if _, body := ti.do(t, "GET", ti.gateway+"/api/catalog", "", realKey); strings.Contains(body, "privada") {
		t.Fatal("a client-supplied upstream key exposed personal notes through the gateway")
	}
	basic := map[string]string{"Authorization": "Basic " + basicToken(ti.config.Username, ti.config.Password)}
	if status, body := ti.do(t, "GET", ti.gateway+"/api/catalog", "", basic); status != 200 || !strings.Contains(body, "privada") {
		t.Fatalf("administration login on the gateway did not reach personal data: %d", status)
	}
}

func basicToken(user, password string) string {
	req, _ := http.NewRequest("GET", "/", nil)
	req.SetBasicAuth(user, password)
	return strings.TrimPrefix(req.Header.Get("Authorization"), "Basic ")
}

// Web edits, backup restores and KOSync status projection all write
// estado.json; none of them may lose another's update.
func TestConcurrentWritersKeepEveryUpdate(t *testing.T) {
	ti := newTestInstall(t)
	auth := map[string]string{"Cookie": ti.cookie}
	sum := md5.Sum([]byte(ti.config.Password))
	native := map[string]string{"X-Auth-User": ti.config.Username, "X-Auth-Key": hex.EncodeToString(sum[:])}
	var wg sync.WaitGroup
	errs := make(chan error, 200)
	for round := 0; round < 5; round++ {
		for i := 1; i <= 4; i++ {
			wg.Add(3)
			go func() {
				defer wg.Done()
				body := fmt.Sprintf(`{"notes":"round %d book %d"}`, round, i)
				if status, text := ti.do(t, "PATCH", fmt.Sprintf("%s/api/books/v1-%d", ti.appURL, i), body, auth); status != 200 {
					errs <- fmt.Errorf("patch v1-%d: %d %s", i, status, text)
				}
			}()
			go func() {
				defer wg.Done()
				body := fmt.Sprintf(`{"document":%q,"progress":"/body/DocFragment[2]/body","percentage":0.5,"device":"KOReader"}`, ti.documents[fmt.Sprintf("v1-%d", i+4)])
				if status, text := ti.do(t, "PUT", ti.gateway+"/syncs/progress", body, native); status != 200 {
					errs <- fmt.Errorf("kosync v1-%d: %d %s", i+4, status, text)
				}
			}()
			go func() {
				defer wg.Done()
				body := fmt.Sprintf(`{"type":"upsert","value":{"id":"mark-%04d-%d","type":"bookmark","cfi":"epubcfi(/6/2!/4)","label":"x"}}`, round, i)
				key := readerKeyFor(t, ti, "v1-1")
				if status, text := ti.do(t, "PATCH", ti.appURL+"/api/reader/books/v1-1?fileKey="+key, body, auth); status != 200 {
					errs <- fmt.Errorf("reader: %d %s", status, text)
				}
			}()
		}
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}
	var state struct {
		Books map[string]map[string]any `json:"books"`
	}
	raw, _ := os.ReadFile(ti.state)
	if err := json.Unmarshal(raw, &state); err != nil {
		t.Fatal(err)
	}
	for i := 1; i <= 4; i++ {
		if notes, _ := state.Books[fmt.Sprintf("v1-%d", i)]["notes"].(string); !strings.HasPrefix(notes, "round ") {
			t.Fatalf("web edit of v1-%d was lost: %v", i, state.Books[fmt.Sprintf("v1-%d", i)])
		}
		if state.Books[fmt.Sprintf("v1-%d", i+4)]["status"] != "reading" {
			t.Fatalf("KOSync projection of v1-%d was lost: %v", i+4, state.Books[fmt.Sprintf("v1-%d", i+4)])
		}
	}
	var reader struct {
		Books map[string]struct{ Annotations []any } `json:"books"`
	}
	raw, _ = os.ReadFile(ti.state + ".leitura.json")
	_ = json.Unmarshal(raw, &reader)
	for _, entry := range reader.Books {
		if len(entry.Annotations) != 20 {
			t.Fatalf("expected 20 bookmarks after concurrent writes, got %d", len(entry.Annotations))
		}
	}
	var progress struct{ Books map[string]any }
	raw, _ = os.ReadFile(ti.state + ".sync.json")
	_ = json.Unmarshal(raw, &progress)
	if len(progress.Books) != 4 {
		t.Fatalf("expected 4 native positions, got %d", len(progress.Books))
	}
}

func readerKeyFor(t *testing.T, ti *testInstall, id string) string {
	_, body := ti.do(t, "GET", ti.appURL+"/api/reader/books/"+id, "", map[string]string{"Cookie": ti.cookie})
	var reply struct{ FileKey string }
	if err := json.Unmarshal([]byte(body), &reply); err != nil || reply.FileKey == "" {
		t.Fatalf("reader book %s: %s", id, body)
	}
	return reply.FileKey
}

func TestAnonymousGatewayCatalogRedactsBeforeWebPasswordSetup(t *testing.T) {
	ti := newTestInstall(t)
	cfg := ti.app.cfg
	cfg.SyncConfigFile += ".no-web"
	config := ti.config
	config.WebAccess = nil
	writeTestFile(t, cfg.SyncConfigFile, config)
	writeTestFile(t, ti.state, catalogRecord{
		"version": 1, "updatedAt": "2026-01-01T00:00:00.000Z",
		"books": map[string]catalogRecord{"v1-1": {"status": "reading", "notes": "fixture-private-note"}},
	})

	app, err := NewApp(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer app.Close()
	appServer := httptest.NewServer(app)
	defer appServer.Close()
	host := strings.TrimPrefix(appServer.URL, "http://")
	gatewayHandler, err := New(Options{Config: config, Store: app.Progress(),
		Upstream: InProcessUpstream(config, app, func() string { return host })})
	if err != nil {
		t.Fatal(err)
	}
	gateway := httptest.NewServer(gatewayHandler)
	defer gateway.Close()

	status, body := ti.do(t, http.MethodGet, appServer.URL+"/api/catalog", "", nil)
	if status != http.StatusOK || !strings.Contains(body, "fixture-private-note") {
		t.Fatalf("local catalog should retain private state before web password setup, status %d", status)
	}

	status, body = ti.do(t, http.MethodGet, gateway.URL+"/api/catalog", "", nil)
	if status != http.StatusOK || strings.Contains(body, "fixture-private-note") {
		t.Fatalf("anonymous gateway catalog did not safely project private state, status %d", status)
	}
	var public struct {
		SavedAt *string
		Books   []catalogRecord
	}
	if err := json.Unmarshal([]byte(body), &public); err != nil {
		t.Fatal(err)
	}
	book := findBook(public.Books, "v1-1")
	if public.SavedAt != nil || book["notes"] != "" || book["manualStatus"] != nil || book["status"] != "downloaded" {
		t.Fatal("anonymous gateway catalog did not preserve the public book contract")
	}
}
