package kosync

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

type catalogRecord = map[string]any

type catalogSummary struct {
	Books          []catalogRecord `json:"books"`
	Routes         json.RawMessage `json:"routes"`
	VolumeGroups   json.RawMessage `json:"volumeGroups"`
	TechnicalGuide json.RawMessage `json:"technicalGuide"`
}

var bookFormats = map[string]bool{".epub": true, ".pdf": true, ".mobi": true, ".azw3": true, ".cbz": true, ".cbr": true, ".djvu": true, ".txt": true}
var nameSeparators = regexp.MustCompile(`[^a-z0-9]+`)
var titleSuffix = regexp.MustCompile(`\s*\(.*$`)

func bookName(value string) string {
	return strings.TrimSpace(nameSeparators.ReplaceAllString(normalized(value), " "))
}

func stringValue(value any) string {
	text, _ := value.(string)
	return text
}

func objectValue(value any) catalogRecord {
	item, _ := value.(map[string]any)
	return item
}

func pick(values ...any) any {
	for _, value := range values {
		switch value := value.(type) {
		case nil:
		case string:
			if value != "" {
				return value
			}
		case bool:
			if value {
				return value
			}
		case float64:
			if value != 0 {
				return value
			}
		default:
			return value
		}
	}
	return nil
}

func edition(value any) any {
	if text, ok := value.(string); ok {
		return text
	}
	record := objectValue(value)
	parts := make([]string, 0, 3)
	for _, key := range []string{"publisher", "series", "year"} {
		switch field := record[key].(type) {
		case string:
			parts = append(parts, field)
		case float64:
			parts = append(parts, strconv.FormatFloat(field, 'f', -1, 64))
		}
	}
	return pick(strings.Join(parts, " · "))
}

func readObject(filename string) (catalogRecord, error) {
	data, err := os.ReadFile(filename)
	if err != nil {
		return nil, err
	}
	var result catalogRecord
	err = json.Unmarshal(data, &result)
	return result, err
}

func downloadIndex(root string) (map[string][]catalogRecord, map[string]bool, error) {
	primary, _ := readObject(filepath.Join(root, "_catalogo", "downloads.json"))
	extra, err := readObject(filepath.Join(root, "_catalogo", "importados-web.json"))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, nil, err
	}
	index := map[string][]catalogRecord{}
	registered := map[string]bool{}
	distinct := map[string]bool{}
	for _, source := range []catalogRecord{primary, extra} {
		items, _ := source["items"].([]any)
		for _, entry := range items {
			item := objectValue(entry)
			file := stringValue(item["path"])
			if distinct[file] {
				continue
			}
			distinct[file] = true
			if file != "" {
				registered[filepath.Clean(file)] = true
			}
			id := stringValue(item["id"])
			index[id] = append(index[id], item)
		}
	}
	return index, registered, nil
}

type scannedBookFile struct {
	path string
	name string
}

func scanUnregistered(root string, registered map[string]bool) []scannedBookFile {
	var files []scannedBookFile
	for _, dir := range bookFolders {
		_ = filepath.WalkDir(filepath.Join(root, dir), func(path string, entry fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if path == filepath.Join(root, dir) {
				return nil
			}
			if strings.HasPrefix(entry.Name(), ".") {
				if entry.IsDir() {
					return filepath.SkipDir
				}
				return nil
			}
			if len(files) >= 10000 {
				return filepath.SkipAll
			}
			if !entry.Type().IsRegular() || !bookFormats[strings.ToLower(filepath.Ext(path))] {
				return nil
			}
			relative, err := filepath.Rel(root, path)
			if err == nil && !registered[relative] {
				name := strings.TrimSuffix(entry.Name(), filepath.Ext(entry.Name()))
				files = append(files, scannedBookFile{path: relative, name: bookName(name)})
			}
			return nil
		})
	}
	return files
}

func canonicalAssetPath(root string, name string) (string, error) {
	full, err := filepath.EvalSymlinks(filepath.Join(root, name))
	if err != nil {
		return "", err
	}
	return filepath.Rel(root, full)
}

func safeMetadata(root string, relative any, folders []string) (string, fs.FileInfo) {
	name, ok := relative.(string)
	if !ok || name == "" || filepath.IsAbs(name) {
		return "", nil
	}
	root, err := filepath.EvalSymlinks(root)
	if err != nil {
		return "", nil
	}
	canonical, err := canonicalAssetPath(root, name)
	if err != nil {
		return "", nil
	}
	f, info := openAsset(root, canonical, folders)
	if f == nil {
		return "", nil
	}
	_ = f.Close()
	return canonical, info
}

func addFile(library *catalogMetadata, book, candidate catalogRecord) catalogRecord {
	quality := objectValue(candidate["quality"])
	if quality["structurallyValid"] == false && quality["readingResourcesPresent"] != true {
		return nil
	}
	relative, info := library.file(candidate["path"], bookFolders)
	if info == nil {
		return nil
	}
	var source any
	if url := stringValue(candidate["sourceUrl"]); strings.HasPrefix(url, "http://") || strings.HasPrefix(url, "https://") {
		source = url
	}
	translator, _ := candidate["translator"].(string)
	var translatorField any
	if _, ok := candidate["translator"].(string); ok {
		translatorField = translator
	}
	return catalogRecord{
		"path": relative, "name": filepath.Base(relative), "bytes": info.Size(),
		"format":    strings.ToUpper(strings.TrimPrefix(filepath.Ext(relative), ".")),
		"sourceUrl": source, "quality": pick(candidate["quality"]), "edition": edition(candidate["edition"]),
		"language": pick(candidate["language"], book["language"]), "coverage": pick(candidate["coverage"], "complete"),
		"license": pick(candidate["license"]), "sha256": pick(candidate["sha256"]), "translator": translatorField,
	}
}

type bookFilenameMatcher struct {
	title   string
	authors []string
}

func filenameMatcher(book catalogRecord) bookFilenameMatcher {
	prefix, subtitle, hasSubtitle := strings.Cut(titleSuffix.ReplaceAllString(stringValue(book["title"]), ""), ":")
	title := bookName(prefix)
	author := bookName(stringValue(book["author"]))
	if hasSubtitle && strings.Contains(author, title) {
		title = bookName(subtitle)
	}
	return bookFilenameMatcher{title: title, authors: strings.Fields(author)}
}

func (m bookFilenameMatcher) matches(name string) bool {
	if len(m.title) < 8 || !strings.Contains(name, m.title) {
		return false
	}
	for _, word := range m.authors {
		if len(word) >= 4 && word != "orgs" && word != "autor" && strings.Contains(name, word) {
			return true
		}
	}
	return false
}

func coverNumber(record catalogRecord, primary, fallback string) float64 {
	value := pick(record[primary], record[fallback])
	switch value := value.(type) {
	case float64:
		return value
	case string:
		number, _ := strconv.ParseFloat(value, 64)
		return number
	}
	return 0
}

func applyCover(library, app *catalogMetadata, id string, downloads []catalogRecord, cached catalogRecord) any {
	var local fs.FileInfo
	for _, item := range downloads {
		if pick(item["coverPath"]) != nil {
			_, local = library.file(item["coverPath"], []string{"_catalogo/capas"})
			break
		}
	}
	_, indexed := app.file(cached["file"], []string{"public/covers"})
	if indexed != nil && (cached["preferred"] == true || local == nil) {
		cover := catalogRecord{"url": "/" + strings.TrimPrefix(stringValue(cached["file"]), "public/") + "?v=" + encodeComponent(stringValue(pick(cached["checkedAt"], "1")))}
		for _, key := range []string{"source", "sourceUrl"} {
			if v, ok := cached[key]; ok {
				cover[key] = v
			}
		}
		width, height := coverNumber(cached, "originalWidth", "width"), coverNumber(cached, "originalHeight", "height")
		if width != 0 && height != 0 && !math.IsNaN(width) && !math.IsNaN(height) {
			cover["width"], cover["height"] = width, height
			if cached["crop"] == nil {
				cover["crop"] = nil
			} else {
				crop := objectValue(cached["crop"])
				x, xOK := crop["x"].(float64)
				y, yOK := crop["y"].(float64)
				w, wOK := crop["width"].(float64)
				h, hOK := crop["height"].(float64)
				if xOK && yOK && wOK && hOK && x >= 0 && y >= 0 && w > 0 && h > 0 && x+w <= width && y+h <= height {
					cover["crop"] = catalogRecord{"x": x, "y": y, "width": w, "height": h}
				}
			}
		}
		return cover
	}
	if local == nil {
		return nil
	}
	return catalogRecord{
		"url":    "/api/covers/" + id + "?v=" + strconv.FormatInt(int64(math.Round(float64(local.ModTime().UnixNano())/1e6)), 10) + "-" + strconv.FormatInt(local.Size(), 10),
		"source": "Capa do arquivo local", "sourceUrl": nil,
	}
}

func (g *AssetGateway) enrichBooks(ctx context.Context, books []catalogRecord, state catalogRecord) error {
	// Large catalogs overlap file metadata lookups. Single-book routes
	// retain their serial path and each request has at most four workers.
	workers := min(4, max(1, len(books)/32))
	return g.enrichBooksWithWorkers(ctx, books, state, workers)
}

func (g *AssetGateway) enrichBooksWithWorkers(ctx context.Context, books []catalogRecord, state catalogRecord, workers int) error {
	index, registered, err := downloadIndex(g.LibraryRoot)
	if err != nil {
		return err
	}
	scanned := scanUnregistered(g.LibraryRoot, registered)
	covers, _ := readObject(filepath.Join(g.AppRoot, "data", "capas.json"))
	metadata, _ := readObject(filepath.Join(g.AppRoot, "data", "metadata.json"))
	if metadata["version"] == float64(1) {
		metadata = objectValue(metadata["books"])
	} else {
		metadata = nil
	}
	progresses := objectValue(state["books"])
	libraryPaths := openCatalogMetadata(g.LibraryRoot, append([]string{"_catalogo/capas"}, bookFolders...)...)
	defer libraryPaths.close()
	appPaths := openCatalogMetadata(g.AppRoot, "public/covers")
	defer appPaths.close()
	enrichBook := func(book catalogRecord) {
		id := stringValue(book["id"])
		items := index[id]
		files := []catalogRecord{}
		for _, candidate := range items {
			if file := addFile(libraryPaths, book, candidate); file != nil {
				files = append(files, file)
			}
		}
		if len(scanned) > 0 {
			// Normalize each title/author and filename once per catalog read.
			matcher := filenameMatcher(book)
			for _, candidate := range scanned {
				if matcher.matches(candidate.name) {
					if file := addFile(libraryPaths, book, catalogRecord{"path": candidate.path}); file != nil {
						files = append(files, file)
					}
				}
			}
		}
		progress := objectValue(progresses[id])
		status := "pending"
		if len(files) > 0 {
			status = "downloaded"
		}
		book["downloadStatus"], book["filePresent"], book["files"] = status, len(files) > 0, files
		if len(files) > 0 {
			book["language"] = pick(files[0]["language"], book["language"])
		}
		for _, file := range files {
			language := strings.ToLower(stringValue(file["language"]))
			if language == "pt" || language == "pt-br" {
				book["language"] = file["language"]
				break
			}
		}
		book["metadata"] = pick(metadata[id], book["metadata"])
		cached := objectValue(covers[id])
		book["cover"] = applyCover(libraryPaths, appPaths, id, items, cached)
		book["bibliographicUrl"] = nil
		if pick(cached["matched"]) != nil {
			var source any
			if cached["source"] == "Open Library" {
				source = cached["sourceUrl"]
			}
			book["bibliographicUrl"] = pick(cached["bibliographicUrl"], source)
		}
		book["manualStatus"] = pick(progress["status"])
		personal := stringValue(pick(progress["status"], book["initialStatus"]))
		if personal == "owned" || personal == "reading" || personal == "read" {
			status = personal
		}
		book["status"] = status
		notes, ok := progress["notes"].(string)
		if !ok {
			notes = stringValue(book["initialNotes"])
		}
		book["notes"], book["updatedAt"] = notes, pick(progress["updatedAt"])
	}

	// Workers read the same prepared inputs and update disjoint book
	// records in place, preserving the catalog and file order.
	enrichPartition := func(offset int) {
		for i := offset; i < len(books) && ctx.Err() == nil; i += workers {
			enrichBook(books[i])
		}
	}
	var pending sync.WaitGroup
	for offset := 1; offset < workers; offset++ {
		pending.Go(func() { enrichPartition(offset) })
	}
	enrichPartition(0)
	pending.Wait()
	return ctx.Err()
}

func (c *Callback) CatalogSummary(ctx context.Context) (catalogSummary, error) {
	var result catalogSummary
	err := c.call(ctx, "/catalog-summary", struct{}{}, &result)
	return result, err
}

func (g *AssetGateway) handleCatalogRead(w http.ResponseWriter, r *http.Request, authenticated bool) bool {
	if g == nil || g.LibraryRoot == "" || r.Method != http.MethodGet || r.URL.EscapedPath() != "/api/catalog" {
		return false
	}
	summary, native := g.readLocalCatalog()
	if !native {
		if g.CatalogSummary == nil {
			return false
		}
		var err error
		summary, err = g.CatalogSummary(r.Context())
		if err != nil {
			return false
		}
	}
	raw, err := readLibraryState(g.TrackingFile)
	if err != nil {
		return false
	}
	var state catalogRecord
	if err := json.Unmarshal(raw, &state); err != nil {
		return false
	}
	if err := g.enrichBooks(r.Context(), summary.Books, state); err != nil {
		return false
	}
	offline, err := os.ReadFile(filepath.Join(g.AppRoot, "data", "zero-offline-packages.json"))
	if err != nil || !json.Valid(offline) {
		offline = []byte("null")
	}
	result := catalogRecord{
		"books": summary.Books, "routes": summary.Routes, "volumeGroups": summary.VolumeGroups,
		"technicalGuide": summary.TechnicalGuide, "offline": json.RawMessage(offline),
		"savedAt": state["updatedAt"], "syncedAt": time.Now().UTC().Format("2006-01-02T15:04:05.000Z"),
	}
	w.Header().Set("Vary", "Authorization, Cookie")
	w.Header().Set("Referrer-Policy", "same-origin")
	w.Header().Set("X-Frame-Options", "DENY")
	if !authenticated {
		encoded, err := json.Marshal(result)
		if err != nil {
			return false
		}
		result, err := PublicPayload("/api/catalog", encoded)
		if err != nil {
			return false
		}
		sendJSON(w, 200, webMedia, json.RawMessage(result))
		return true
	}
	sendJSON(w, 200, webMedia, result)
	return true
}
