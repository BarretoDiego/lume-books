package kosync

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// AppConfig carries the paths and switches of the Lume Books hub. The
// defaults match `node server/index.mjs` so an existing data directory works
// without changes.
type AppConfig struct {
	LibraryRoot, AppRoot, BuildDir                     string
	TrackingFile, ReaderFile, SyncFile, SyncConfigFile string
	AudioRoot, AudioQualityFile, XteinkFile            string
	CatalogFile, PublicURL                             string
	PairingURLs                                        []string
	PairingFingerprint                                 string
	// Port is the port of the private application listener. It is part of
	// the default public address reported to Xteink packages.
	Port        int
	SyncEnabled bool
	// SyncPort reports the port of the KOSync listener once it is bound.
	SyncPort    func() int
	LocalBridge bool
	Quiet       bool
}

// App answers every route of the former Node hub on the private listener.
type App struct {
	cfg      AppConfig
	catalog  *AssetGateway
	tracking *TrackingStore
	progress *Store
	reader   *docStore
	library  *Library
	config   *Config
	sessions *PasswordSessions
	pairing  *suitePairing
	audio    *audioLibrary
	xteink   *xteinkLibrary
}

// NewApp prepares the stores. With SyncEnabled it also creates the KOSync
// account file when it does not exist, like the hub's ensureSyncConfig.
func NewApp(cfg AppConfig) (*App, error) {
	trackingLock := new(sync.Mutex)
	a := &App{cfg: cfg}
	a.tracking = NewSharedTrackingStore(cfg.TrackingFile, trackingLock)
	a.progress = NewStore(cfg.SyncFile)
	a.reader = newDocStore(cfg.ReaderFile, nil)
	a.reader.corrupt = "Não foi possível ler os dados do leitor. Preserve data/leitura.json e confira o arquivo."
	a.catalog = &AssetGateway{Tracking: a.tracking, LibraryRoot: cfg.LibraryRoot, AppRoot: cfg.AppRoot,
		TrackingFile: cfg.TrackingFile, CatalogFile: cfg.CatalogFile, PublicURL: cfg.PublicURL}
	a.library = &Library{Root: cfg.LibraryRoot, Catalog: cfg.CatalogFile, Tracking: NewSharedStore(cfg.TrackingFile, trackingLock)}
	if cfg.SyncEnabled {
		config, err := ReadConfig(cfg.SyncConfigFile)
		if err != nil {
			return nil, err
		}
		a.config = &config
		a.pairing, err = newSuitePairing(cfg)
		if err != nil {
			return nil, err
		}
		if config.WebAccess != nil {
			a.sessions = NewPasswordSessions(config.WebAccess)
		}
	}
	a.audio = newAudioLibrary(cfg.AppRoot, cfg.AudioRoot, cfg.AudioQualityFile)
	publicURL := cfg.PublicURL
	if publicURL == "" {
		publicURL = "http://127.0.0.1:" + strconv.Itoa(cfg.Port)
	}
	x, err := newXteinkLibrary(a, publicURL)
	if err != nil {
		return nil, err
	}
	a.xteink = x
	return a, nil
}

// Close stops background preparations and waits for them.
func (a *App) Close() {
	a.xteink.close()
	a.audio.close()
}

// SyncConfig returns the KOSync account loaded at startup.
func (a *App) SyncConfig() *Config { return a.config }

// Progress exposes the shared reading-position store used by KOSync.
func (a *App) Progress() *Store { return a.progress }

// Library resolves KOSync digests and projects native progress.
func (a *App) Library() *Library { return a.library }

type httpError struct {
	status     int
	message    string
	current    any
	hasCurrent bool
}

func (e *httpError) Error() string { return e.message }

func fail(status int, message string) error { return &httpError{status: status, message: message} }

var clientErrorWords = regexp.MustCompile(`(?i)status|notas|backup|acompanhamento|JSON`)

func errorStatus(err error) int {
	var known *httpError
	if errors.As(err, &known) && known.status > 0 {
		return known.status
	}
	var edit *libraryEditError
	if errors.As(err, &edit) {
		return edit.status
	}
	if errors.Is(err, ErrProgress) || errors.Is(err, ErrLocator) {
		return 400
	}
	var conflict *Conflict
	if errors.As(err, &conflict) {
		return 409
	}
	if clientErrorWords.MatchString(err.Error()) {
		return 400
	}
	return 500
}

type requestState struct{ publicRead bool }
type requestKey struct{}

func stateOf(r *http.Request) *requestState {
	state, _ := r.Context().Value(requestKey{}).(*requestState)
	if state == nil {
		return &requestState{}
	}
	return state
}

func jsMarshal(value any) ([]byte, error) {
	var out bytes.Buffer
	encoder := json.NewEncoder(&out)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(out.Bytes(), []byte("\n")), nil
}

// sendJS writes a JSON reply with the hub's headers. Anonymous reads of
// personal routes are redacted like the hub's publicPayload.
func (a *App) sendJS(w http.ResponseWriter, r *http.Request, status int, value any) {
	data, err := jsMarshal(value)
	if err == nil && status == 200 && stateOf(r).publicRead && NeedsRedaction(appRoute(r)) {
		data, err = PublicPayload(appRoute(r), data)
	}
	if err != nil {
		status, data = 500, []byte(`{"error":"Não foi possível concluir a operação."}`)
	}
	writeJS(w, status, data)
}

func writeJS(w http.ResponseWriter, status int, data []byte) {
	w.Header().Set("Content-Type", webMedia)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.WriteHeader(status)
	_, _ = w.Write(data)
}

func (a *App) sendError(w http.ResponseWriter, r *http.Request, err error) {
	status := errorStatus(err)
	message := err.Error()
	if message == "" {
		message = "Não foi possível concluir a operação."
	}
	payload := map[string]any{"error": message}
	if status == 409 {
		var known *httpError
		var edit *libraryEditError
		var conflict *Conflict
		switch {
		case errors.As(err, &known):
			payload["current"] = known.current
		case errors.As(err, &edit):
			payload["current"] = edit.current
			if missingJSON(edit.current) {
				payload["current"] = nil
			}
		case errors.As(err, &conflict):
			payload["current"] = map[string]any{"sharedTimestamp": conflict.Current}
		default:
			payload["current"] = nil
		}
	}
	if status >= 500 && !a.cfg.Quiet {
		log.Printf("Lume Books %s %s: %v", r.Method, appRoute(r), err)
	}
	data, _ := jsMarshal(payload)
	w.Header().Set("Content-Type", webMedia)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.WriteHeader(status)
	_, _ = w.Write(data)
}

// readBody parses a JSON body with the hub's limits and messages.
func readBody(r *http.Request, limit int64) (any, error) {
	raw, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(raw)) > limit {
		return nil, fail(413, fmt.Sprintf("O arquivo é grande demais. Limite: %d MB.", int64(math.Round(float64(limit)/1024/1024))))
	}
	var value any
	if json.Unmarshal(raw, &value) != nil {
		return nil, fail(400, "Envie um JSON válido.")
	}
	return value, nil
}

type routeKey struct{}

// appRoute is the request pathname after the WHATWG dot-segment
// normalization performed by `new URL(req.url)` in the hub. It keeps the
// percent-encoding of the original request.
func appRoute(r *http.Request) string {
	if route, ok := r.Context().Value(routeKey{}).(string); ok {
		return route
	}
	return whatwgPath(r.URL.EscapedPath())
}

func whatwgPath(escaped string) string {
	if escaped == "" {
		return "/"
	}
	segments := strings.Split(escaped, "/")
	out := []string{}
	last := len(segments) - 1
	for i, segment := range segments[1:] {
		lower := strings.ToLower(segment)
		single := lower == "." || lower == "%2e"
		double := lower == ".." || lower == ".%2e" || lower == "%2e." || lower == "%2e%2e"
		switch {
		case double:
			if len(out) > 0 {
				out = out[:len(out)-1]
			}
			if i+1 == last {
				out = append(out, "")
			}
		case single:
			if i+1 == last {
				out = append(out, "")
			}
		default:
			out = append(out, segment)
		}
	}
	return "/" + strings.Join(out, "/")
}

func decodeComponent(value string) (string, error) {
	decoded, err := url.PathUnescape(value)
	if err != nil {
		return "", errors.New("URI malformed")
	}
	return decoded, nil
}

var loopbackHost = regexp.MustCompile(`^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$`)
var isolatedRoute = regexp.MustCompile(`^/simulador(?:/|$)|^/simulator-assets/`)

func (a *App) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	header := w.Header()
	header.Set("X-Content-Type-Options", "nosniff")
	header.Set("Referrer-Policy", "same-origin")
	header.Set("X-Frame-Options", "DENY")
	route := whatwgPath(r.URL.EscapedPath())
	state := &requestState{}
	r = r.WithContext(context.WithValue(context.WithValue(r.Context(), routeKey{}, route), requestKey{}, state))
	if !loopbackHost.MatchString(r.Host) {
		a.sendJS(w, r, 403, map[string]string{"error": "Acesso permitido somente pelo endereço local."})
		return
	}
	if origin := r.Header.Get("Origin"); origin != "" && origin != "http://"+r.Host && origin != "https://"+r.Host {
		a.sendJS(w, r, 403, map[string]string{"error": "Origem não autorizada."})
		return
	}
	if route == "/simulador" || strings.HasPrefix(route, "/simulador/") || strings.HasPrefix(route, "/simulator-assets/") {
		header.Set("Cross-Origin-Opener-Policy", "same-origin")
		header.Set("Cross-Origin-Embedder-Policy", "require-corp")
		header.Set("Cross-Origin-Resource-Policy", "same-origin")
	}
	if a.sessions != nil {
		authenticated := a.sessions.Request(r) || same(r.Header.Get(upstreamAuth), a.config.WebAccess.SessionKey)
		if a.sessions.Handle(w, r, authenticated) {
			return
		}
		read := r.Method == http.MethodGet || r.Method == http.MethodHead
		publicRead := read && (!strings.HasPrefix(route, "/api/") || PublicAPI(route))
		if !authenticated && !publicRead {
			a.sendJS(w, r, 401, map[string]string{"error": "Confirme a senha para salvar ou acessar seus dados pessoais."})
			return
		}
		state.publicRead = !authenticated
	}
	if err := a.route(w, r, route); err != nil {
		if errors.Is(err, errResponded) {
			return
		}
		a.sendError(w, r, err)
	}
}

// errResponded signals that a handler failed after writing its headers.
var errResponded = errors.New("response already started")

var (
	firmwareRoute  = regexp.MustCompile(`^/api/xteink/firmware/(crossink|crosspoint)$`)
	jobRemoveRoute = regexp.MustCompile(`^/api/xteink/jobs/([a-f0-9-]{36})$`)
	jobRoute       = regexp.MustCompile(`^/api/xteink/jobs/([a-f0-9-]{36})/(file|preview|cancel)$`)
	sampleRoute    = regexp.MustCompile(`^/api/audio/samples/(?:kokoro-dora|qwen-narrativa)\.wav$`)
	voiceRoute     = regexp.MustCompile(`^/api/audio/voices/(?:kokoro-dora|qwen-narrativa)$`)
	streamRoute    = regexp.MustCompile(`^/api/audio/stream/[a-f0-9]{64}/(?:kokoro-dora|qwen-narrativa)/\d+\.m4a$`)
)

func (a *App) route(w http.ResponseWriter, r *http.Request, route string) error {
	get, head, post := r.Method == http.MethodGet, r.Method == http.MethodHead, r.Method == http.MethodPost
	if (get || head) && (route == "/.well-known/suite-service.json" || route == "/healthz") {
		a.serveDiscovery(w, r, route)
		return nil
	}
	switch {
	case route == "/opds/search.xml" && get:
		return a.serveOpenSearch(w, r)
	case (route == "/opds" || route == "/opds/epub") && get:
		return a.serveOPDS(w, r)
	case route == "/api/simulator" && get:
		info, err := simulatorInfo(a.cfg.AppRoot)
		if err != nil {
			return err
		}
		a.sendJS(w, r, 200, info)
		return nil
	case strings.HasPrefix(route, "/simulator-assets/") && (get || head):
		file := simulatorAsset(a.cfg.AppRoot, strings.TrimPrefix(route, "/simulator-assets/"))
		if file == "" {
			a.sendJS(w, r, 404, map[string]string{"error": "Arquivo do simulador indisponível ou não conferido."})
			return nil
		}
		return a.sendFile(w, r, file, false, "")
	case route == "/api/xteink/info" && get:
		info, err := a.xteink.info(r.Context())
		if err != nil {
			return err
		}
		a.sendJS(w, r, 200, info)
		return nil
	}
	if m := firmwareRoute.FindStringSubmatch(route); m != nil && get {
		return a.xteink.serveFirmware(w, r, m[1])
	}
	switch {
	case route == "/api/xteink" && get:
		return a.serveXteinkState(w, r)
	case route == "/api/xteink/profile" && r.Method == http.MethodPatch:
		value, err := readBody(r, 8192)
		if err != nil {
			return err
		}
		result, err := a.xteink.saveProfile(value)
		if err != nil {
			return err
		}
		a.sendJS(w, r, 200, result)
		return nil
	case route == "/api/xteink/probe" && post:
		value, err := readBody(r, 4096)
		if err != nil {
			return err
		}
		result, err := a.xteink.probe(r.Context(), field(value, "address"))
		if err != nil {
			return err
		}
		a.sendJS(w, r, 200, result)
		return nil
	case route == "/api/xteink/catalog" && post:
		value, err := readBody(r, 4096)
		if err != nil {
			return err
		}
		if _, err := a.xteink.probe(r.Context(), field(value, "address")); err != nil {
			return err
		}
		base := a.cfg.PublicURL
		if base == "" {
			base = "http://" + r.Host
		}
		result, err := configureDeviceCatalog(r.Context(), field(value, "address"), base+"/opds/epub")
		if err != nil {
			return err
		}
		a.sendJS(w, r, 200, result)
		return nil
	case route == "/api/xteink/jobs" && post:
		value, err := readBody(r, 65536)
		if err != nil {
			return err
		}
		job, err := a.xteink.start(r.Context(), value)
		if err != nil {
			return err
		}
		a.sendJS(w, r, 202, map[string]any{"job": job})
		return nil
	}
	if m := jobRemoveRoute.FindStringSubmatch(route); m != nil && r.Method == http.MethodDelete {
		result, err := a.xteink.remove(m[1])
		if err != nil {
			return err
		}
		a.sendJS(w, r, 200, result)
		return nil
	}
	if m := jobRoute.FindStringSubmatch(route); m != nil {
		if get && m[2] != "cancel" {
			file, name, err := a.xteink.output(m[1], m[2])
			if err != nil {
				return err
			}
			return a.sendFile(w, r, file, m[2] == "file", name)
		}
		if post && m[2] == "cancel" {
			a.sendJS(w, r, 200, a.xteink.cancel(m[1]))
			return nil
		}
	}
	if route == "/api/audio/samples" && get {
		samples, err := a.audio.samples()
		if err != nil {
			return err
		}
		a.sendJS(w, r, 200, map[string]any{"samples": samples})
		return nil
	}
	if sampleRoute.MatchString(route) && get {
		relative, info := safeMetadata(a.cfg.AppRoot, "data/audio/samples/"+filepath.Base(route), []string{"data/audio/samples"})
		if info == nil {
			a.sendJS(w, r, 404, map[string]string{"error": "Amostra ainda não preparada."})
			return nil
		}
		return a.sendFile(w, r, filepath.Join(realRoot(a.cfg.AppRoot), relative), false, "")
	}
	if voiceRoute.MatchString(route) && post {
		value, err := readBody(r, 1024)
		if err != nil {
			return err
		}
		if err := a.audio.approve(filepath.Base(route), field(value, "approved")); err != nil {
			return err
		}
		samples, err := a.audio.samples()
		if err != nil {
			return err
		}
		a.sendJS(w, r, 200, map[string]any{"samples": samples})
		return nil
	}
	if streamRoute.MatchString(route) && get {
		relative, info := safeMetadata(a.cfg.AudioRoot, "books/"+strings.TrimPrefix(route, "/api/audio/stream/"), []string{"books"})
		if info == nil {
			a.sendJS(w, r, 404, map[string]string{"error": "Trecho ainda não gerado."})
			return nil
		}
		return a.sendFile(w, r, filepath.Join(realRoot(a.cfg.AudioRoot), relative), false, "")
	}
	if strings.HasPrefix(route, "/api/audio/books/") && (get || post) {
		return a.serveAudioBook(w, r, route)
	}
	switch {
	case route == "/api/sync/config" && get:
		return a.serveSyncConfig(w, r)
	case route == "/api/sync/backup" && get:
		state, err := a.progress.Read()
		if err != nil {
			return err
		}
		w.Header().Set("Content-Disposition", `attachment; filename="progresso-dispositivos.json"`)
		a.sendJS(w, r, 200, state)
		return nil
	case strings.HasPrefix(route, "/api/sync/books/") && (get || post):
		return a.serveSyncBook(w, r, route)
	case technicalPackage.MatchString(route) && get:
		return a.sendResolvedAsset(w, r, route)
	case route == "/api/reader/settings" && r.Method == http.MethodPatch:
		return a.serveReaderSettings(w, r)
	case route == "/api/reader/backup" && get:
		backup, err := a.readerBackup()
		if err != nil {
			return err
		}
		w.Header().Set("Content-Disposition", `attachment; filename="minhas-leituras-backup.json"`)
		a.sendJS(w, r, 200, backup)
		return nil
	case route == "/api/reader/backup" && r.Method == http.MethodPut:
		return a.serveReaderRestore(w, r)
	case strings.HasPrefix(route, "/api/reader/books/") && (get || r.Method == http.MethodPatch):
		return a.serveReaderBook(w, r, route)
	case route == "/api/catalog" && get:
		return a.serveCatalog(w, r)
	case strings.HasPrefix(route, "/api/books/") && r.Method == http.MethodPatch:
		return a.serveBookPatch(w, r, route)
	case route == "/api/backup" && get:
		state, err := readLibraryState(a.cfg.TrackingFile)
		if err != nil {
			return err
		}
		w.Header().Set("Content-Disposition", `attachment; filename="minha-biblioteca-backup.json"`)
		a.sendJS(w, r, 200, state)
		return nil
	case route == "/api/backup" && r.Method == http.MethodPut:
		return a.serveBackupRestore(w, r)
	case get && (strings.HasPrefix(route, "/api/files/") || strings.HasPrefix(route, "/api/covers/") || publicCover.MatchString(route)):
		return a.sendResolvedAsset(w, r, route)
	case strings.HasPrefix(route, "/api/"):
		a.sendJS(w, r, 404, map[string]string{"error": "Página não encontrada."})
		return nil
	case !get && !head:
		a.sendJS(w, r, 405, map[string]string{"error": "Método não permitido."})
		return nil
	}
	return a.serveStatic(w, r, route)
}

// field returns value[name] for a decoded JSON object, nil otherwise. A
// null body makes the hub throw a TypeError; it is reported as invalid.
func field(value any, name string) any {
	if record, ok := value.(map[string]any); ok {
		return record[name]
	}
	return nil
}

// books returns the catalog records, without file enrichment.
func (a *App) books() ([]catalogRecord, error) {
	summary, err := a.catalog.loadCatalog()
	if err != nil {
		return nil, err
	}
	return summary.Books, nil
}

func (a *App) trackingState() (catalogRecord, error) {
	raw, err := readLibraryState(a.cfg.TrackingFile)
	if err != nil {
		return nil, err
	}
	var state catalogRecord
	if err := json.Unmarshal(raw, &state); err != nil {
		return nil, err
	}
	return state, nil
}

// enrichedBooks returns the catalog with local files, covers and the
// personal tracking. A nil state is the anonymous projection.
func (a *App) enrichedBooks(ctx context.Context, withTracking bool) ([]catalogRecord, error) {
	books, err := a.books()
	if err != nil {
		return nil, err
	}
	state := catalogRecord{"books": map[string]any{}}
	if withTracking {
		if state, err = a.trackingState(); err != nil {
			return nil, err
		}
	}
	if err := a.catalog.enrichBooks(ctx, books, state); err != nil {
		return nil, err
	}
	return books, nil
}

// enrichedBook enriches only the requested book. Enrichment is per book,
// so the record equals the one in enrichedBooks without scanning the
// files of the whole catalog on every file request.
func (a *App) enrichedBook(ctx context.Context, id string) (catalogRecord, error) {
	books, err := a.books()
	if err != nil {
		return nil, err
	}
	book := findBook(books, id)
	if book == nil {
		return nil, nil
	}
	state, err := a.trackingState()
	if err != nil {
		return nil, err
	}
	if err := a.catalog.enrichBooks(ctx, []catalogRecord{book}, state); err != nil {
		return nil, err
	}
	return book, nil
}

func findBook(books []catalogRecord, id string) catalogRecord {
	for _, book := range books {
		if book["id"] == id {
			return book
		}
	}
	return nil
}

// bookFile returns book.files[index] for the index query parameter.
func bookFile(book catalogRecord, r *http.Request) catalogRecord {
	if book == nil {
		return nil
	}
	index := 0.0
	if raw := r.URL.Query().Get("index"); raw != "" {
		var err error
		index, err = jsNumber(raw)
		if err != nil {
			return nil
		}
	}
	files, _ := book["files"].([]catalogRecord)
	if math.Trunc(index) != index || index < 0 || index >= float64(len(files)) {
		return nil
	}
	return files[int(index)]
}

// jsNumber mirrors Number(text) for query parameters.
func jsNumber(text string) (float64, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return 0, nil
	}
	if strings.HasPrefix(text, "0x") || strings.HasPrefix(text, "0X") {
		value, err := strconv.ParseInt(text[2:], 16, 64)
		return float64(value), err
	}
	return strconv.ParseFloat(text, 64)
}

func realRoot(root string) string {
	resolved, err := filepath.EvalSymlinks(root)
	if err != nil {
		return root
	}
	return resolved
}

// localFile resolves a catalog file inside the book folders.
func (a *App) localFile(file catalogRecord) (string, os.FileInfo) {
	if file == nil {
		return "", nil
	}
	relative, info := safeMetadata(a.cfg.LibraryRoot, file["path"], bookFolders)
	if info == nil {
		return "", nil
	}
	return filepath.Join(realRoot(a.cfg.LibraryRoot), relative), info
}

func (a *App) digests(absolute string) (Digests, error) {
	f, err := os.Open(absolute)
	if err != nil {
		return Digests{}, err
	}
	defer f.Close()
	return DocumentDigests(f, filepath.Base(absolute))
}

func (a *App) syncProgress(document string) (any, error) {
	raw, err := a.progress.Get(document)
	if err != nil || len(raw) == 0 {
		return nil, err
	}
	var value any
	err = json.Unmarshal(raw, &value)
	return value, err
}

// manifestItem finds the manifest entry of a catalog file.
func (a *App) manifestItem(id string, file catalogRecord) catalogRecord {
	index, _, err := downloadIndex(a.cfg.LibraryRoot)
	if err != nil {
		return nil
	}
	for _, item := range index[id] {
		if item["path"] == file["path"] {
			return item
		}
	}
	return nil
}

var sha256Hex = regexp.MustCompile(`^[a-f\d]{64}$`)

func readerFileKey(file, item catalogRecord) string {
	if sum, ok := item["sha256"].(string); ok && sha256Hex.MatchString(sum) {
		return sum
	}
	bytes, _ := file["bytes"].(int64)
	if number, ok := file["bytes"].(float64); ok {
		bytes = int64(number)
	}
	sum := sha256.Sum256([]byte(stringValue(file["path"]) + "\x00" + strconv.FormatInt(bytes, 10)))
	return hex.EncodeToString(sum[:])
}

func (a *App) serveCatalog(w http.ResponseWriter, r *http.Request) error {
	summary, err := a.catalog.loadCatalog()
	if err != nil {
		return err
	}
	state, err := a.trackingState()
	if err != nil {
		return err
	}
	if err := a.catalog.enrichBooks(r.Context(), summary.Books, state); err != nil {
		return err
	}
	offline, err := os.ReadFile(filepath.Join(a.cfg.AppRoot, "data", "zero-offline-packages.json"))
	if err != nil || !json.Valid(offline) {
		offline = []byte("null")
	}
	gateway, _ := r.Context().Value(gatewayContext{}).(upstreamOptions)
	savedAt := state["updatedAt"]
	if stateOf(r).publicRead || gateway.redact {
		savedAt = nil
		for _, book := range summary.Books {
			present, _ := book["filePresent"].(bool)
			redactCatalogBook(book, present, func(value any) any { return value }, nil)
		}
	}
	data, err := jsMarshal(catalogRecord{
		"books": summary.Books, "routes": summary.Routes, "volumeGroups": summary.VolumeGroups,
		"technicalGuide": summary.TechnicalGuide, "offline": json.RawMessage(offline),
		"syncedAt": isoTime(time.Now()), "savedAt": savedAt,
	})
	if err != nil {
		writeJS(w, 500, []byte(`{"error":"Não foi possível concluir a operação."}`))
		return nil
	}
	if gateway.redact && len(data) > redactLimit {
		sendNative(w, 502, map[string]string{"error": "Resposta de leitura pública grande demais."})
		return nil
	}
	writeJS(w, 200, data)
	return nil
}

func (a *App) serveBookPatch(w http.ResponseWriter, r *http.Request, route string) error {
	id, err := decodeComponent(strings.TrimPrefix(route, "/api/books/"))
	if err != nil {
		return err
	}
	books, err := a.books()
	if err != nil {
		return err
	}
	book := findBook(books, id)
	if book == nil {
		a.sendJS(w, r, 404, map[string]string{"error": "Obra não encontrada."})
		return nil
	}
	value, err := readBody(r, 1<<20)
	if err != nil {
		return err
	}
	var patch map[string]json.RawMessage
	if record, ok := value.(map[string]any); ok {
		raw, _ := json.Marshal(record)
		_ = json.Unmarshal(raw, &patch)
	} else {
		return fail(400, "Acompanhamento inválido.")
	}
	answer, err := a.tracking.updateLibrary(func(state map[string]json.RawMessage) (map[string]json.RawMessage, any, error) {
		return patchLibraryBook(id, stringValue(book["initialNotes"]), patch, state)
	})
	if err != nil {
		return err
	}
	a.sendJS(w, r, 200, answer)
	return nil
}

func (a *App) serveBackupRestore(w http.ResponseWriter, r *http.Request) error {
	books, err := a.books()
	if err != nil {
		return err
	}
	ids := make(map[string]catalogRecord, len(books))
	for _, book := range books {
		ids[stringValue(book["id"])] = book
	}
	value, err := readBody(r, 1<<20)
	if err != nil {
		return err
	}
	var payload map[string]json.RawMessage
	if record, ok := value.(map[string]any); ok {
		raw, _ := json.Marshal(record)
		_ = json.Unmarshal(raw, &payload)
	}
	next, result, err := restoreLibraryBackup(payload, ids)
	if err != nil {
		return err
	}
	answer, err := a.tracking.updateLibrary(func(map[string]json.RawMessage) (map[string]json.RawMessage, any, error) {
		return next, result, nil
	})
	if err != nil {
		return err
	}
	a.sendJS(w, r, 200, answer)
	return nil
}

func (a *App) serveSyncConfig(w http.ResponseWriter, r *http.Request) error {
	config := a.config
	if config == nil {
		loaded, err := ReadConfig(a.cfg.SyncConfigFile)
		if err != nil {
			return err
		}
		config = &loaded
	}
	raw, err := a.progress.Read()
	if err != nil {
		return err
	}
	var state struct {
		Books json.RawMessage `json:"books"`
	}
	_ = json.Unmarshal(raw, &state)
	documents := []map[string]any{}
	for _, key := range objectKeys(state.Books) {
		var entry map[string]any
		_ = json.Unmarshal(objectField(state.Books, key), &entry)
		documents = append(documents, map[string]any{"device": entry["device"], "device_id": entry["device_id"], "timestamp": entry["timestamp"]})
	}
	addresses := []string{}
	if a.cfg.PublicURL != "" {
		addresses = []string{a.cfg.PublicURL}
	} else {
		port := 4318
		if a.cfg.SyncPort != nil && a.cfg.SyncPort() > 0 {
			port = a.cfg.SyncPort()
		}
		addresses = Addresses(strconv.Itoa(port))
	}
	a.sendJS(w, r, 200, map[string]any{
		"username": config.Username, "password": config.Password, "enabled": a.cfg.SyncEnabled,
		"remote": a.cfg.PublicURL != "", "addresses": addresses, "documents": documents,
		"instructions": "Use o mesmo arquivo nos aparelhos e comparação por conteúdo. Entre o leitor web e leitores nativos, a retomada é aproximada ao capítulo. O servidor precisa estar ligado e acessível.",
	})
	return nil
}

func (a *App) serveSyncBook(w http.ResponseWriter, r *http.Request, route string) error {
	id, err := decodeComponent(strings.TrimPrefix(route, "/api/sync/books/"))
	if err != nil {
		return err
	}
	book, err := a.enrichedBook(r.Context(), id)
	if err != nil {
		return err
	}
	absolute, info := a.localFile(bookFile(book, r))
	if info == nil {
		a.sendJS(w, r, 404, map[string]string{"error": "Arquivo local não encontrado."})
		return nil
	}
	digests, err := a.digests(absolute)
	if err != nil {
		return err
	}
	if r.Method == http.MethodGet {
		progress, err := a.syncProgress(digests.Content)
		if err != nil {
			return err
		}
		a.sendJS(w, r, 200, map[string]any{"document": digests.Content, "progress": progress})
		return nil
	}
	value, err := readBody(r, 16384)
	if err != nil {
		return err
	}
	if value == nil {
		return errors.New("Cannot read properties of null (reading 'spineIndex')")
	}
	spine, spineOK := integerValue(field(value, "spineIndex"))
	percentage, percentageOK := field(value, "percentage").(float64)
	if !spineOK || spine < 0 || spine > 20000 || !percentageOK || percentage < 0 || percentage > 1 {
		a.sendJS(w, r, 400, map[string]string{"error": "Posição de leitura inválida."})
		return nil
	}
	device, deviceID := "Leitor web", "biblioteca-web"
	if field(value, "medium") == "audio" {
		device, deviceID = "Audiobook", "biblioteca-audio"
	}
	data := map[string]any{"document": digests.Content, "progress": fmt.Sprintf("/body/DocFragment[%.0f]/body", spine+1),
		"percentage": percentage, "device": device, "device_id": deviceID}
	if offset := field(value, "charOffset"); offset != nil {
		data["locator"] = map[string]any{"spineIndex": spine, "charOffset": offset}
	}
	saved, err := a.putProgress(data, PutOptions{})
	if err != nil {
		return err
	}
	a.sendJS(w, r, 200, map[string]any{"progress": saved})
	return nil
}

// putProgress validates a position like the hub's validateSyncProgress and
// stores it in the shared KOSync state.
func (a *App) putProgress(data map[string]any, opts PutOptions) (Progress, error) {
	raw, err := json.Marshal(data)
	if err != nil {
		return Progress{}, err
	}
	progress, err := ParseProgress(raw)
	if err != nil {
		return Progress{}, err
	}
	return a.progress.Put(progress, opts)
}

func (a *App) sendResolvedAsset(w http.ResponseWriter, r *http.Request, route string) error {
	asset, err := a.resolveAsset(r.Context(), route, r.URL.RawQuery)
	if err != nil {
		return err
	}
	if asset.Missing != "" {
		a.sendJS(w, r, 404, map[string]string{"error": asset.Missing})
		return nil
	}
	return a.sendFile(w, r, asset.Relative, asset.Attachment, "")
}

// resolveAsset mirrors the hub's resolveAsset and returns absolute paths.
func (a *App) resolveAsset(ctx context.Context, pathname, query string) (Asset, error) {
	params, _ := url.ParseQuery(query)
	switch {
	case strings.HasPrefix(pathname, "/api/files/"):
		id, err := decodeComponent(strings.TrimPrefix(pathname, "/api/files/"))
		if err != nil {
			return Asset{}, err
		}
		book, err := a.enrichedBook(ctx, id)
		if err != nil {
			return Asset{}, err
		}
		request := &http.Request{URL: &url.URL{RawQuery: query}}
		file := bookFile(book, request)
		absolute, info := a.localFile(file)
		if info == nil {
			return Asset{Missing: "Arquivo local não encontrado."}, nil
		}
		return Asset{Relative: absolute, Attachment: !(file["format"] == "PDF" && params.Get("inline") == "1")}, nil
	case strings.HasPrefix(pathname, "/api/covers/"):
		id, err := decodeComponent(strings.TrimPrefix(pathname, "/api/covers/"))
		if err != nil {
			return Asset{}, err
		}
		books, err := a.books()
		if err != nil {
			return Asset{}, err
		}
		if findBook(books, id) == nil {
			return Asset{Missing: "Obra não encontrada."}, nil
		}
		index, _, err := downloadIndex(a.cfg.LibraryRoot)
		if err != nil {
			return Asset{}, err
		}
		for _, item := range index[id] {
			if pick(item["coverPath"]) != nil {
				relative, info := safeMetadata(a.cfg.LibraryRoot, item["coverPath"], []string{"_catalogo/capas"})
				if info == nil {
					break
				}
				return Asset{Relative: filepath.Join(realRoot(a.cfg.LibraryRoot), relative)}, nil
			}
		}
		return Asset{Missing: "Capa local não encontrada."}, nil
	case technicalPackage.MatchString(pathname):
		relative, info := safeMetadata(a.cfg.LibraryRoot, "_catalogo/pacotes/biblioteca-zero-"+filepath.Base(pathname), []string{"_catalogo/pacotes"})
		if info == nil {
			return Asset{Missing: "Pacote ainda não preparado."}, nil
		}
		return Asset{Relative: filepath.Join(realRoot(a.cfg.LibraryRoot), relative), Attachment: true}, nil
	case publicCover.MatchString(pathname):
		relative, info := safeMetadata(a.cfg.AppRoot, "public"+pathname, []string{"public/covers"})
		if info == nil {
			return Asset{Missing: "Capa não encontrada."}, nil
		}
		return Asset{Relative: filepath.Join(realRoot(a.cfg.AppRoot), relative)}, nil
	}
	return Asset{Missing: "Página não encontrada."}, nil
}

// sendFile streams a file with the hub's single-range support.
func (a *App) sendFile(w http.ResponseWriter, r *http.Request, absolute string, attachment bool, name string) error {
	f, err := os.Open(absolute)
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fail(404, "Arquivo não encontrado.")
	}
	size := info.Size()
	start, end := int64(0), size-1
	status := 200
	if rangeHeader := r.Header.Get("Range"); rangeHeader != "" {
		m := singleRange.FindStringSubmatch(rangeHeader)
		invalid := m == nil || (m[1] == "" && m[2] == "")
		if !invalid {
			var err error
			if m[1] == "" {
				var count int64
				count, err = strconv.ParseInt(m[2], 10, 64)
				start = max(0, size-count)
			} else {
				start, err = strconv.ParseInt(m[1], 10, 64)
				if err == nil && m[2] != "" {
					var last int64
					last, err = strconv.ParseInt(m[2], 10, 64)
					end = min(end, last)
				}
			}
			invalid = err != nil || start > end || start >= size
		}
		if invalid {
			w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", size))
			w.WriteHeader(416)
			return nil
		}
		status = 206
		w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, size))
	}
	ext := strings.ToLower(filepath.Ext(absolute))
	typ := media[ext]
	if typ == "" {
		typ = "application/octet-stream"
	}
	cache := "private, max-age=3600"
	if attachment || ext == ".html" || filepath.Base(absolute) == "sw.js" || filepath.Ext(absolute) == ".webmanifest" {
		cache = "no-store, max-age=0"
	}
	header := w.Header()
	header.Set("Accept-Ranges", "bytes")
	header.Set("Content-Type", typ)
	header.Set("Content-Length", strconv.FormatInt(end-start+1, 10))
	header.Set("Cache-Control", cache)
	if attachment {
		if name == "" {
			name = filepath.Base(absolute)
		}
		header.Set("Content-Disposition", "attachment; filename*=UTF-8''"+encodeComponent(name))
	}
	w.WriteHeader(status)
	if r.Method != http.MethodHead && end >= start {
		_, _ = io.Copy(w, io.NewSectionReader(f, start, end-start+1))
	}
	return nil
}

// objectKeys returns the keys of a JSON object in document order.
func objectKeys(raw json.RawMessage) []string {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	token, err := decoder.Token()
	if err != nil || token != json.Delim('{') {
		return nil
	}
	keys := []string{}
	for decoder.More() {
		token, err := decoder.Token()
		if err != nil {
			return keys
		}
		key, _ := token.(string)
		var skip json.RawMessage
		if decoder.Decode(&skip) != nil {
			return keys
		}
		keys = append(keys, key)
	}
	return keys
}

func objectField(raw json.RawMessage, key string) json.RawMessage {
	var fields map[string]json.RawMessage
	_ = json.Unmarshal(raw, &fields)
	return fields[key]
}

func (a *App) serveXteinkState(w http.ResponseWriter, r *http.Request) error {
	books, err := a.books()
	if err != nil {
		return err
	}
	raw, err := a.progress.Read()
	if err != nil {
		return err
	}
	var state struct {
		Books json.RawMessage `json:"books"`
	}
	_ = json.Unmarshal(raw, &state)
	var entries map[string]map[string]any
	_ = json.Unmarshal(state.Books, &entries)
	type item struct {
		value map[string]any
		order int
	}
	values := []item{}
	for order, key := range objectKeys(state.Books) {
		if value := entries[key]; value != nil {
			values = append(values, item{value, order})
		}
	}
	timestamp := func(value map[string]any) float64 {
		number, _ := value["timestamp"].(float64)
		return number
	}
	sort.SliceStable(values, func(i, j int) bool { return timestamp(values[i].value) > timestamp(values[j].value) })
	if len(values) > 100 {
		values = values[:100]
	}
	progress := []map[string]any{}
	for _, entry := range values {
		document := stringValue(entry.value["document"])
		if _, err := a.library.Resolve(r.Context(), document); err != nil {
			return err
		}
		ids := a.library.BookIDs(document)
		var title any
		for _, book := range books {
			if containsString(ids, stringValue(book["id"])) {
				title = pick(book["title"])
				break
			}
		}
		progress = append(progress, map[string]any{"document": entry.value["document"], "device": entry.value["device"],
			"percentage": entry.value["percentage"], "timestamp": entry.value["timestamp"], "bookIds": ids, "title": title})
	}
	result, err := a.xteink.state()
	if err != nil {
		return err
	}
	result["progress"] = progress
	a.sendJS(w, r, 200, result)
	return nil
}

func containsString(values []string, value string) bool {
	for _, item := range values {
		if item == value {
			return true
		}
	}
	return false
}
