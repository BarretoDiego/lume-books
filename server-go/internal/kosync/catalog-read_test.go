package kosync

import (
	"context"
	"encoding/json"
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
