package kosync

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

type Asset struct {
	Relative   string `json:"relative"`
	Attachment bool   `json:"attachment"`
	Missing    string `json:"missing"`
}

type AssetGateway struct {
	Tracking                                                   *TrackingStore
	LibraryRoot, AppRoot, TrackingFile, CatalogFile, PublicURL string
	Resolve                                                    func(context.Context, string, string) (Asset, error)
	OPDS                                                       func(context.Context, bool) (OPDSCatalog, error)
	CatalogSummary                                             func(context.Context) (catalogSummary, error)
}

var bookFolders = []string{"livros", "quadrinhos", "idiomas"}

var publicCover = regexp.MustCompile(`^/covers/[a-z0-9-]+\.(?:jpg|png|webp)$`)
var singleRange = regexp.MustCompile(`^bytes=(\d*)-(\d*)$`)

var media = map[string]string{
	".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json; charset=utf-8",
	".ico": "image/x-icon", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
	".jpeg": "image/jpeg", ".webp": "image/webp", ".woff2": "font/woff2", ".epub": "application/epub+zip",
	".pdf": "application/pdf", ".zip": "application/zip", ".mp3": "audio/mpeg", ".m4a": "audio/mp4",
	".wav": "audio/wav", ".xtc": "application/octet-stream", ".bin": "application/octet-stream",
	".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8", ".keys": "text/plain; charset=utf-8",
	".md": "text/plain; charset=utf-8",
}

func (g *AssetGateway) handle(w http.ResponseWriter, r *http.Request) bool {
	path := r.URL.EscapedPath()
	if g == nil || r.Method != http.MethodGet {
		return false
	}
	var root string
	var allowed []string
	switch {
	case strings.HasPrefix(path, "/api/files/"):
		root = g.LibraryRoot
		allowed = bookFolders
	case strings.HasPrefix(path, "/api/covers/"):
		root = g.LibraryRoot
		allowed = []string{"_catalogo/capas"}
	case strings.HasPrefix(path, "/api/offline/technical/"):
		root = g.LibraryRoot
		allowed = []string{"_catalogo/pacotes"}
	case publicCover.MatchString(path):
		root = g.AppRoot
		allowed = []string{"public/covers"}
	default:
		return false
	}
	if root == "" {
		return false
	}
	resolved, err := g.resolveAsset(r.Context(), path, r.URL.RawQuery)
	if err != nil {
		sendJSON(w, 502, webMedia, map[string]string{"error": "Não foi possível localizar o arquivo."})
		return true
	}
	if resolved.Missing != "" {
		sendJSON(w, 404, webMedia, map[string]string{"error": resolved.Missing})
		return true
	}
	f, info := openAsset(root, resolved.Relative, allowed)
	if f == nil {
		sendJSON(w, 404, webMedia, map[string]string{"error": "Arquivo local não encontrado."})
		return true
	}
	defer f.Close()
	sendAsset(w, r, f, info, resolved.Attachment)
	return true
}

func openAsset(root, relative string, allowed []string) (*os.File, os.FileInfo) {
	base, err := os.OpenRoot(root)
	if err != nil {
		return nil, nil
	}
	defer base.Close()
	for _, folder := range allowed {
		prefix := filepath.FromSlash(folder) + string(filepath.Separator)
		inside, ok := strings.CutPrefix(relative, prefix)
		if !ok || !filepath.IsLocal(inside) {
			continue
		}
		assets, err := base.OpenRoot(filepath.FromSlash(folder))
		if err != nil {
			return nil, nil
		}
		f, info := openRegularAsset(assets, inside)
		_ = assets.Close()
		return f, info
	}
	return nil, nil
}

func openRegularAsset(scope *os.Root, name string) (*os.File, os.FileInfo) {
	f, err := scope.Open(name)
	if err != nil {
		return nil, nil
	}
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		_ = f.Close()
		return nil, nil
	}
	return f, info
}

func sendAsset(w http.ResponseWriter, r *http.Request, f *os.File, fi os.FileInfo, attachment bool) {
	size := fi.Size()
	start, end := int64(0), size-1
	rangeHeader := r.Header.Get("Range")
	status := 200
	if rangeHeader != "" {
		m := singleRange.FindStringSubmatch(rangeHeader)
		var err error
		if m == nil || (m[1] == "" && m[2] == "") {
			err = errRange
		} else if m[1] == "" {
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
		if err != nil || start > end || start >= size {
			w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", size))
			w.WriteHeader(416)
			return
		}
		status = 206
		w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, size))
	}
	name := fi.Name()
	ext := strings.ToLower(filepath.Ext(name))
	typ := media[ext]
	if typ == "" {
		typ = "application/octet-stream"
	}
	cache := "private, max-age=3600"
	if attachment || ext == ".html" || name == "sw.js" || ext == ".webmanifest" {
		cache = "no-store, max-age=0"
	}
	if attachment {
		w.Header().Set("Content-Disposition", "attachment; filename*=UTF-8''"+encodeComponent(name))
	}
	contentLength := end - start + 1
	w.Header().Set("Accept-Ranges", "bytes")
	w.Header().Set("Content-Type", typ)
	w.Header().Set("Cache-Control", cache)
	w.Header().Set("Content-Length", strconv.FormatInt(contentLength, 10))
	w.Header().Set("Vary", "Authorization, Cookie")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	if contentLength > 0 {
		_, _ = io.Copy(w, io.NewSectionReader(f, start, contentLength))
	}
}

var errRange = errors.New("invalid range")
var legacyComponent = strings.NewReplacer("+", "%20", "%21", "!", "%27", "'", "%28", "(", "%29", ")", "%2A", "*")

func encodeComponent(raw string) string { return legacyComponent.Replace(url.QueryEscape(raw)) }

func (c *Callback) Asset(ctx context.Context, pathname, query string) (Asset, error) {
	var result Asset
	err := c.call(ctx, "/asset", map[string]string{"pathname": pathname, "query": query}, &result)
	return result, err
}
