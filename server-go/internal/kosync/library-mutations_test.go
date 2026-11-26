package kosync

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestLibraryTrackingSerializesNativeAndBridgedWrites(t *testing.T) {
	root := t.TempDir()
	filename := filepath.Join(root, "catalog.json")
	rows := []catalogRecord{}
	for i := 1; i <= 16; i++ {
		rows = append(rows, catalogRecord{"id": fmt.Sprintf("v1-%d", i), "volume": 1, "title": "Título", "author": "Autora"})
	}
	if err := os.WriteFile(filename, rawJSON(catalogRecord{"version": 1, "books": rows}), 0600); err != nil {
		t.Fatal(err)
	}
	store := NewTrackingStore(filepath.Join(root, "estado.json"))
	gateway := &AssetGateway{LibraryRoot: root, CatalogFile: filename, Tracking: store}
	stale, err := store.snapshot()
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for _, row := range rows {
		wg.Add(1)
		go func() {
			defer wg.Done()
			path := "/api/books/" + row["id"].(string)
			request := httptest.NewRequest(http.MethodPatch, path, strings.NewReader(`{"status":"read","notes":"Anotação","expectedUpdatedAt":null}`))
			response := httptest.NewRecorder()
			if !gateway.handleLibraryMutation(response, request, true) || response.Code != 200 {
				t.Errorf("%s: %d %s", path, response.Code, response.Body.String())
			}
		}()
	}
	wg.Wait()
	if replaced, err := store.replace(stale); err != nil || replaced {
		t.Fatalf("stale bridge write accepted=%t, err=%v", replaced, err)
	}
	saved, err := store.snapshot()
	if err != nil {
		t.Fatal(err)
	}
	var data struct{ Books map[string]json.RawMessage }
	if err := json.Unmarshal(saved.State, &data); err != nil {
		t.Fatal(err)
	}
	if len(data.Books) != len(rows) {
		t.Fatalf("lost write: got %d rows, want %d", len(data.Books), len(rows))
	}
}
