package kosync

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type Library struct {
	Root, Catalog string
	Tracking      *Store
	mu            sync.Mutex
	loaded        time.Time
	aliases       map[string]string
	books         map[string][]download
}

type download struct {
	ID             string `json:"id"`
	Path           string `json:"path"`
	SourceCoverage string `json:"sourceCoverage"`
	Quality        struct {
		ConversionKind string      `json:"conversionKind"`
		TotalParts     json.Number `json:"totalParts"`
		Start          *int        `json:"pageStart"`
		End            *int        `json:"pageEnd"`
		Pages          *int        `json:"sourcePages"`
	} `json:"quality"`
}

type catalogBook struct {
	ID    string `json:"id"`
	Notes string `json:"initialNotes"`
}
type catalogFile struct {
	Items []download    `json:"items"`
	Books []catalogBook `json:"books"`
}

func readCatalog(path string) (catalogFile, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return catalogFile{}, err
	}
	var file catalogFile
	err = json.Unmarshal(raw, &file)
	return file, err
}

func (l *Library) Resolve(ctx context.Context, document string) (string, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if time.Since(l.loaded) > 30*time.Second {
		if err := l.reload(ctx); err != nil {
			return "", err
		}
	}
	if existing, ok := l.aliases[document]; ok {
		return existing, nil
	}
	return document, nil
}

func (l *Library) reload(ctx context.Context) error {
	main, _ := readCatalog(filepath.Join(l.Root, "_catalogo", "downloads.json"))
	extras, err := readCatalog(filepath.Join(l.Root, "_catalogo", "importados-web.json"))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	aliases := map[string]string{}
	books := map[string][]download{}
	distinct := map[string]bool{}
	for _, item := range append(main.Items, extras.Items...) {
		if err := ctx.Err(); err != nil {
			return err
		}
		if distinct[item.Path] {
			continue
		}
		distinct[item.Path] = true
		digests, ok, err := downloadDigests(l.Root, item.Path)
		if err != nil {
			return err
		}
		if !ok {
			continue
		}
		aliases[digests.Filename], aliases[digests.Content] = digests.Content, digests.Content
		books[digests.Content] = append(books[digests.Content], item)
	}
	l.loaded, l.aliases, l.books = time.Now(), aliases, books
	return nil
}

func downloadDigests(root, path string) (Digests, bool, error) {
	if !filepath.IsLocal(path) {
		return Digests{}, false, nil
	}
	realRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return Digests{}, false, nil
		}
		return Digests{}, false, err
	}
	absolute, err := filepath.EvalSymlinks(filepath.Join(realRoot, path))
	if err != nil {
		return Digests{}, false, nil
	}
	rel, err := filepath.Rel(realRoot, absolute)
	if err != nil || !filepath.IsLocal(rel) {
		return Digests{}, false, nil
	}
	folder, within, ok := strings.Cut(rel, string(filepath.Separator))
	if !ok || (folder != "livros" && folder != "quadrinhos" && folder != "idiomas") {
		return Digests{}, false, nil
	}
	dir, err := os.OpenRoot(filepath.Join(realRoot, folder))
	if err != nil {
		return Digests{}, false, err
	}
	defer dir.Close()
	f, err := dir.Open(within)
	if err != nil {
		return Digests{}, false, nil
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return Digests{}, false, err
	}
	if !info.Mode().IsRegular() {
		return Digests{}, false, nil
	}
	hash, err := DocumentDigests(f, filepath.Base(absolute))
	return hash, err == nil, err
}

func (l *Library) Project(_ context.Context, p Progress) error {
	if l.Tracking == nil || p.Percentage <= 0 {
		return nil
	}
	l.mu.Lock()
	files := append([]download(nil), l.books[p.Document]...)
	l.mu.Unlock()
	if len(files) == 0 {
		return nil
	}
	path := l.Catalog
	if path == "" {
		path = filepath.Join(l.Root, "_catalogo", "biblioteca-unificada.json")
	}
	catalog, err := readCatalog(path)
	if err != nil && (l.Catalog != "" || !errors.Is(err, os.ErrNotExist)) {
		return err
	}
	extras, err := readCatalog(filepath.Join(l.Root, "_catalogo", "importados-web.json"))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	notes := map[string]string{}
	for _, b := range append(catalog.Books, extras.Books...) {
		if _, exists := notes[b.ID]; !exists {
			notes[b.ID] = b.Notes
		}
	}
	unique := map[string]bool{}
	updates := []statusUpdate{}
	for _, item := range files {
		if item.ID == "" || unique[item.ID] {
			continue
		}
		unique[item.ID] = true
		updates = append(updates, statusUpdate{BookID: item.ID, Percentage: workPercentage(item, p.Percentage), InitialNotes: notes[item.ID]})
	}
	return l.Tracking.project(updates)
}

func workPercentage(file download, p float64) float64 {
	almostRead := math.Nextafter(math.Nextafter(1, 0), 0)
	kind := file.Quality.ConversionKind
	if kind == "zip-ocr-transcription" {
		return math.Min(p, almostRead)
	}
	if kind != "pdf-to-epub" {
		return p
	}
	parts, _ := file.Quality.TotalParts.Float64()
	if parts > 1 {
		start, end, total := file.Quality.Start, file.Quality.End, file.Quality.Pages
		if start != nil && end != nil && total != nil && *start >= 1 && *end >= *start && *end <= *total {
			p = (float64(*start-1) + float64(*end-*start+1)*p) / float64(*total)
		} else {
			p = math.Min(p, almostRead)
		}
	}
	if file.SourceCoverage != "" && file.SourceCoverage != "complete" {
		p = math.Min(p, almostRead)
	}
	return p
}

type statusUpdate struct {
	BookID, InitialNotes string
	Percentage           float64
}

func (s *Store) project(updates []statusUpdate) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	current, err := readState(s.path)
	if err != nil {
		return err
	}
	changed := false
	now := s.now().UTC()
	for _, next := range updates {
		old := map[string]json.RawMessage{}
		if raw := current.Books[next.BookID]; len(raw) > 0 {
			if err := json.Unmarshal(raw, &old); err != nil {
				return err
			}
			if old == nil {
				old = map[string]json.RawMessage{}
			}
		}
		var status, previous string
		_ = json.Unmarshal(old["status"], &status)
		_ = json.Unmarshal(old["updatedAt"], &previous)
		if status == "read" || next.Percentage <= 0 {
			continue
		}
		desired := "reading"
		if next.Percentage >= 1 {
			desired = "read"
		}
		if desired == status {
			continue
		}
		changed = true
		stamp := now
		if prev, err := time.Parse(time.RFC3339Nano, previous); err == nil && !stamp.After(prev.Add(time.Millisecond)) {
			stamp = prev.Add(time.Millisecond)
		}
		old["status"], old["updatedAt"] = rawJSON(desired), rawJSON(stamp.Format("2006-01-02T15:04:05.000Z"))
		if value := old["notes"]; len(value) == 0 || string(value) == "null" {
			old["notes"] = rawJSON(next.InitialNotes)
		}
		current.Books[next.BookID] = rawJSON(old)
	}
	if !changed {
		return nil
	}
	stamp := now.Format("2006-01-02T15:04:05.000Z")
	current.UpdatedAt = &stamp
	return writeState(s.path, current)
}

func Addresses(port string) []string {
	interfaces, err := net.Interfaces()
	if err != nil {
		return []string{}
	}
	return syncAddresses(port, interfaces, (*net.Interface).Addrs)
}

func syncAddresses(port string, interfaces []net.Interface, addressesFor func(*net.Interface) ([]net.Addr, error)) []string {
	out := []string{}
	seen := map[netip.Addr]bool{}
	// The legacy hub uses libuv getifaddrs, which requires IFF_UP and IFF_RUNNING.
	const active = net.FlagUp | net.FlagRunning
	for _, iface := range interfaces {
		if iface.Flags&active != active || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addresses, _ := addressesFor(&iface)
		for _, entry := range addresses {
			prefix, err := netip.ParsePrefix(entry.String())
			if err != nil {
				continue
			}
			ip := prefix.Addr()
			if ip.Is4() && ip.IsPrivate() && !seen[ip] {
				out = append(out, "http://"+net.JoinHostPort(ip.String(), port))
				seen[ip] = true
			}
		}
	}
	return out
}

// BookIDs returns the catalog IDs of the manifest files with a content
// digest, in manifest order, after the last Resolve refresh.
func (l *Library) BookIDs(document string) []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	ids := []string{}
	for _, item := range l.books[document] {
		if !containsString(ids, item.ID) {
			ids = append(ids, item.ID)
		}
	}
	return ids
}
