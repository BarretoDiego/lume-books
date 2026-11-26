package kosync

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestCatalogReadUsesLocalTrackingAndBookMetadata(t *testing.T) {
	root := t.TempDir()
	state := filepath.Join(root, "estado.json")
	bookDir := filepath.Join(root, "livros")
	if err := os.Mkdir(bookDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bookDir, "Maria Leitora - Coletânea nova.pdf"), []byte("PDF"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(state, []byte(`{"version":1,"books":{"v1-1":{"status":"reading","notes":"nota privada"}}}`), 0600); err != nil {
		t.Fatal(err)
	}
	gateway := &AssetGateway{
		LibraryRoot: root, AppRoot: root, TrackingFile: state,
		CatalogSummary: func(context.Context) (catalogSummary, error) {
			return catalogSummary{Books: []catalogRecord{
				{"id": "v1-1", "title": "Coletânea nova", "author": "Maria Leitora", "language": "pt"},
			}}, nil
		},
	}
	for _, test := range []struct {
		authenticated bool
		notes, status string
	}{
		{true, "nota privada", "reading"},
		{false, "", "downloaded"},
	} {
		response := httptest.NewRecorder()
		if !gateway.handleCatalogRead(response, httptest.NewRequest(http.MethodGet, "/api/catalog", nil), test.authenticated) {
			t.Fatalf("Go did not handle catalog read, authenticated=%t", test.authenticated)
		}
		var result struct {
			Books []struct {
				Notes, Status string
				Files         []struct {
					Format string
					Bytes  int
				}
			}
		}
		if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		if len(result.Books) != 1 || result.Books[0].Notes != test.notes || result.Books[0].Status != test.status {
			t.Fatalf("unexpected book projection: %+v", result.Books)
		}
		files := result.Books[0].Files
		if len(files) != 1 || files[0].Format != "PDF" || files[0].Bytes != 3 {
			t.Fatalf("unexpected local file metadata: %+v", files)
		}
	}
}

func TestCatalogReadWithoutNodeCallback(t *testing.T) {
	for _, test := range []struct {
		name, filename, contents, title string
	}{
		{"override", "custom.json", `{"version":1,"books":[{"id":"v2-3","volume":2,"title":"Catálogo próprio","author":"Autora"}]}`, "Catálogo próprio"},
		{"legacy", "README.md", "## Volume 1\n### 1. Clássicos\n| 1 | **Título legado** | Autora | Romance | Fácil | https://www.example.com/livro | 📖 |\n", "Título legado"},
	} {
		t.Run(test.name, func(t *testing.T) {
			root := t.TempDir()
			filename := filepath.Join(root, test.filename)
			if err := os.WriteFile(filename, []byte(test.contents), 0600); err != nil {
				t.Fatal(err)
			}
			gateway := &AssetGateway{LibraryRoot: root, AppRoot: root, TrackingFile: filepath.Join(root, "estado.json")}
			if test.name == "override" {
				gateway.CatalogFile = filename
			}
			response := httptest.NewRecorder()
			if !gateway.handleCatalogRead(response, httptest.NewRequest(http.MethodGet, "/api/catalog", nil), true) {
				t.Fatal("Go did not serve catalog without a Node callback")
			}
			var result catalogSummary
			if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
			if len(result.Books) != 1 || result.Books[0]["title"] != test.title {
				t.Fatalf("unexpected books: %+v", result.Books)
			}
		})
	}
}

// The manifest-free files model the filename matching work of an imported library.
func BenchmarkEnrichCatalogWithUnregisteredFiles(b *testing.B) {
	root := b.TempDir()
	dir := filepath.Join(root, "livros")
	if err := os.Mkdir(dir, 0700); err != nil {
		b.Fatal(err)
	}
	for i := 0; i < 300; i++ {
		name := fmt.Sprintf("Maria Leitora – Coletânea inédita da coleção %03d.pdf", i)
		if err := os.WriteFile(filepath.Join(dir, name), []byte("PDF"), 0600); err != nil {
			b.Fatal(err)
		}
	}

	books := make([]catalogRecord, 507)
	for i := range books {
		books[i] = catalogRecord{
			"id": fmt.Sprintf("v1-%d", i+1), "title": fmt.Sprintf("Coletânea inédita da coleção %03d", i),
			"author": "Maria Leitora", "language": "pt",
		}
	}
	gateway := &AssetGateway{LibraryRoot: root, AppRoot: root}
	ctx := context.Background()
	b.ReportAllocs()
	for b.Loop() {
		if err := gateway.enrichBooks(ctx, books, nil); err != nil {
			b.Fatal(err)
		}
	}
}

func TestCatalogMetadataKeepsAliasesAndFolderConfinement(t *testing.T) {
	root := t.TempDir()
	for _, folder := range []string{"livros", "quadrinhos", "privado"} {
		if err := os.Mkdir(filepath.Join(root, folder), 0700); err != nil {
			t.Fatal(err)
		}
	}
	book := filepath.Join(root, "quadrinhos", "obra.epub")
	private := filepath.Join(root, "privado", "nota.epub")
	for _, filename := range []string{book, private} {
		if err := os.WriteFile(filename, []byte("EPUB"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(book, filepath.Join(root, "livros", "alias.epub")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(private, filepath.Join(root, "livros", "escape.epub")); err != nil {
		t.Fatal(err)
	}

	metadata := openCatalogMetadata(root)
	defer metadata.close()
	canonical, info := metadata.file("livros/alias.epub", bookFolders)
	if canonical != "quadrinhos/obra.epub" || info == nil || info.Size() != 4 {
		t.Fatalf("valid alias = %q, %v", canonical, info)
	}
	if _, info := metadata.file("livros/escape.epub", bookFolders); info != nil {
		t.Fatal("accepted metadata outside the allowed folders")
	}
	if err := os.Remove(book); err != nil {
		t.Fatal(err)
	}
	if _, info := metadata.file("livros/alias.epub", bookFolders); info != nil {
		t.Fatal("removed file metadata was cached")
	}
}
