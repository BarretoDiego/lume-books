package kosync

import (
	"encoding/json"
	"net/http"
	"strings"
)

func (g *AssetGateway) handleSyncRead(w http.ResponseWriter, r *http.Request, store Backend, authenticated bool) bool {
	if g == nil || g.Resolve == nil || g.LibraryRoot == "" || r.Method != http.MethodGet {
		return false
	}
	path := r.URL.EscapedPath()
	bookID, isBook := strings.CutPrefix(path, "/api/sync/books/")
	if !isBook && path != "/api/sync/backup" {
		return false
	}
	w.Header().Set("Vary", "Authorization, Cookie")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "same-origin")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Cache-Control", "no-store")

	if !isBook {
		snapshot, ok := store.(interface {
			Read() (json.RawMessage, error)
		})
		if !ok || !authenticated {
			return false
		}
		data, err := snapshot.Read()
		if err != nil {
			syncFailed(w, err)
			return true
		}
		w.Header().Set("Content-Disposition", `attachment; filename="progresso-dispositivos.json"`)
		sendJSON(w, 200, webMedia, data)
		return true
	}
	asset, err := g.Resolve(r.Context(), "/api/files/"+bookID, r.URL.RawQuery)
	if err != nil {
		syncFailed(w, err)
		return true
	}
	file, info := openAsset(g.LibraryRoot, asset.Relative, bookFolders)
	if file == nil {
		sendJSON(w, 404, webMedia, map[string]string{"error": "Arquivo local não encontrado."})
		return true
	}
	defer file.Close()
	digests, err := DocumentDigests(file, info.Name())
	if err != nil {
		syncFailed(w, err)
		return true
	}
	var progress json.RawMessage
	if authenticated {
		progress, err = store.Get(digests.Content)
		if err != nil {
			syncFailed(w, err)
			return true
		}
	}
	sendJSON(w, 200, webMedia, map[string]any{"document": digests.Content, "progress": progress})
	return true
}
