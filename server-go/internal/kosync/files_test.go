package kosync

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestAssetGatewayRejectsSymlinkOutsideAllowedFolder(t *testing.T) {
	root := t.TempDir()
	allowed := filepath.Join(root, "livros")
	if err := os.Mkdir(allowed, 0700); err != nil {
		t.Fatal(err)
	}
	private := filepath.Join(root, "private.epub")
	if err := os.WriteFile(private, []byte("private"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(private, filepath.Join(allowed, "link.epub")); err != nil {
		t.Fatal(err)
	}
	gateway := &AssetGateway{
		LibraryRoot: root,
		Resolve: func(context.Context, string, string) (Asset, error) {
			return Asset{Relative: filepath.Join("livros", "link.epub")}, nil
		},
	}
	response := httptest.NewRecorder()
	if !gateway.handle(response, httptest.NewRequest(http.MethodGet, "/api/files/v1-1", nil)) {
		t.Fatal("file route was not handled")
	}
	if response.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", response.Code)
	}
}
