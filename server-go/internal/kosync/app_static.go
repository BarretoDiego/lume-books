package kosync

import (
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

var versionPattern = regexp.MustCompile(`(?i)^https?://`)

func readAppVersion(appRoot string) string {
	raw, err := os.ReadFile(filepath.Join(appRoot, "package.json"))
	if err != nil {
		return "1.0.0"
	}
	var parsed struct {
		Version any `json:"version"`
	}
	if json.Unmarshal(raw, &parsed) != nil {
		return "1.0.0"
	}
	if text, ok := parsed.Version.(string); ok && strings.TrimSpace(text) != "" {
		return strings.TrimSpace(text)
	}
	return "1.0.0"
}

func (a *App) serveDiscovery(w http.ResponseWriter, r *http.Request, route string) {
	version := readAppVersion(a.cfg.AppRoot)
	var payload any
	if route == "/healthz" {
		payload = map[string]any{"ok": true, "app": "biblioteca", "version": version}
	} else {
		links := map[string]any{"repository": "https://github.com/BarretoDiego/biblioteca"}
		if versionPattern.MatchString(a.cfg.PublicURL) {
			links["web"] = strings.TrimSuffix(a.cfg.PublicURL, "/")
		}
		scheme := "biblioteca://pair"
		if a.pairing != nil && len(a.pairing.invite.URLs) != 0 {
			scheme = suitePairScheme + "://pair"
		}
		payload = map[string]any{
			"suite": "selfstream", "schemaVersion": 1, "app": "biblioteca", "displayName": "Biblioteca", "version": version,
			"pairing":      map[string]any{"version": 2, "scheme": scheme, "claimPath": "/v1/pair/claim"},
			"capabilities": suiteCapabilities,
			"healthPath":   "/healthz", "license": "AGPL-3.0-or-later", "links": links,
		}
	}
	data, _ := jsMarshal(payload)
	w.Header().Set("Content-Type", webMedia)
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(200)
	if r.Method != http.MethodHead {
		_, _ = w.Write(data)
	}
}

func (a *App) publicBase(r *http.Request) string {
	if a.cfg.PublicURL != "" {
		return a.cfg.PublicURL
	}
	return "http://" + r.Host
}

func (a *App) serveOpenSearch(w http.ResponseWriter, r *http.Request) error {
	w.Header().Set("Content-Type", "application/opensearchdescription+xml; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(200)
	fmt.Fprintf(w, `<?xml version="1.0"?><OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/"><ShortName>Minha biblioteca</ShortName><Description>Buscar EPUBs por título e autoria</Description><Url type="application/atom+xml" template="%s/opds/epub?q={searchTerms}"/></OpenSearchDescription>`, escapeXML(a.publicBase(r)))
	return nil
}

func (a *App) serveOPDS(w http.ResponseWriter, r *http.Request) error {
	books, err := a.enrichedBooks(r.Context(), false)
	if err != nil {
		return err
	}
	entries := []OPDSBook{}
	for _, book := range books {
		files, _ := book["files"].([]catalogRecord)
		for i, file := range files {
			if strings.ToUpper(stringValue(file["format"])) == "EPUB" {
				entries = append(entries, OPDSBook{ID: stringValue(book["id"]), Title: stringValue(book["title"]),
					Author: stringValue(book["author"]), Language: stringValue(book["language"]),
					Description: stringValue(book["description"]), Cover: stringValue(objectValue(book["cover"])["url"]),
					Volume: rawJSON(book["volume"]), Index: i})
				break
			}
		}
	}
	base, err := url.Parse(a.publicBase(r))
	if err != nil || base.Host == "" {
		return errors.New("Invalid URL")
	}
	requested := base.ResolveReference(&url.URL{Path: r.URL.Path, RawPath: r.URL.RawPath, RawQuery: r.URL.RawQuery})
	w.Header().Set("Content-Type", atomType+"; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(200)
	writeOPDS(w, requested, entries)
	return nil
}

type simulatorManifest struct {
	Project    any              `json:"project"`
	PreparedAt any              `json:"preparedAt"`
	Builds     []map[string]any `json:"builds"`
	Files      []map[string]any `json:"files"`
}

var simulatorCache sync.Map

type simulatorCheck struct {
	size    int64
	modTime time.Time
	valid   bool
}

//go:embed simulator-runtime.json
var bundledSimulator []byte

func readSimulatorManifest(string) (simulatorManifest, error) {
	var manifest simulatorManifest
	err := json.Unmarshal(bundledSimulator, &manifest)
	return manifest, err
}

// simulatorAsset returns the verified runtime file for a manifest path.
func simulatorAsset(appRoot, relative string) string {
	manifest, err := readSimulatorManifest(appRoot)
	if err != nil {
		return ""
	}
	for _, entry := range manifest.Files {
		if entry["path"] != relative {
			continue
		}
		file := filepath.Join(appRoot, "data", "simulator-runtime", relative)
		info, err := os.Stat(file)
		if err != nil || !info.Mode().IsRegular() {
			return ""
		}
		bytes, _ := entry["bytes"].(float64)
		if info.Size() != int64(bytes) {
			return ""
		}
		if cached, ok := simulatorCache.Load(file); ok {
			check := cached.(simulatorCheck)
			if check.size == info.Size() && check.modTime.Equal(info.ModTime()) {
				if check.valid {
					return file
				}
				return ""
			}
		}
		f, err := os.Open(file)
		if err != nil {
			return ""
		}
		h := sha256.New()
		_, err = io.Copy(h, f)
		f.Close()
		valid := err == nil && hex.EncodeToString(h.Sum(nil)) == entry["sha256"]
		simulatorCache.Store(file, simulatorCheck{size: info.Size(), modTime: info.ModTime(), valid: valid})
		if valid {
			return file
		}
		return ""
	}
	return ""
}

func simulatorInfo(appRoot string) (map[string]any, error) {
	manifest, err := readSimulatorManifest(appRoot)
	if err != nil {
		return nil, err
	}
	ready := make([]bool, len(manifest.Files))
	for i, entry := range manifest.Files {
		ready[i] = simulatorAsset(appRoot, stringValue(entry["path"])) != ""
	}
	builds := []any{}
	for _, build := range manifest.Builds {
		item := cloneMap(build)
		prefix := stringValue(build["id"]) + "/"
		all := true
		for i, entry := range manifest.Files {
			if strings.HasPrefix(stringValue(entry["path"]), prefix) && !ready[i] {
				all = false
			}
		}
		item["ready"] = all
		builds = append(builds, item)
	}
	return map[string]any{"project": manifest.Project, "preparedAt": manifest.PreparedAt, "builds": builds,
		"files": manifest.Files, "simulation": true, "physicalHardware": false}, nil
}

// nodeExtname mirrors path.extname: a leading dot does not start an
// extension.
func nodeExtname(name string) string {
	base := filepath.Base(name)
	ext := filepath.Ext(base)
	if ext == base || base == ".." {
		return ""
	}
	return ext
}

// serveStatic serves the PWA build with the hub's SPA fallback and
// traversal checks.
func (a *App) serveStatic(w http.ResponseWriter, r *http.Request, route string) error {
	build := a.cfg.BuildDir
	if !filepath.IsAbs(build) {
		build = filepath.Join(a.cfg.AppRoot, build)
	}
	dist, err := filepath.EvalSymlinks(build)
	if err != nil {
		return fmt.Errorf("ENOENT: no such file or directory, realpath '%s'", build)
	}
	if dist, err = filepath.Abs(dist); err != nil {
		return err
	}
	decoded, err := decodeComponent(route)
	if err != nil {
		return err
	}
	if strings.ContainsRune(decoded, 0) {
		return errors.New("The argument 'path' must be a string without null bytes.")
	}
	requested := filepath.Join(dist, filepath.FromSlash("."+decoded))
	if !strings.HasPrefix(requested, dist+string(filepath.Separator)) && requested != dist {
		a.sendJS(w, r, 403, map[string]string{"error": "Caminho não autorizado."})
		return nil
	}
	if nodeExtname(requested) == "" {
		requested = filepath.Join(dist, "index.html")
	}
	resolved, err := filepath.EvalSymlinks(requested)
	if err != nil || !strings.HasPrefix(resolved, dist+string(filepath.Separator)) {
		a.sendJS(w, r, 404, map[string]string{"error": "Arquivo não encontrado."})
		return nil
	}
	if info, err := os.Stat(resolved); err != nil || !info.Mode().IsRegular() {
		a.sendJS(w, r, 404, map[string]string{"error": "Arquivo não encontrado."})
		return nil
	}
	return a.sendFile(w, r, resolved, false, "")
}
