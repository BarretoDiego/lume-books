package kosync

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"
)

func (g *AssetGateway) handleSyncWeb(w http.ResponseWriter, r *http.Request, store Backend, authenticated bool) bool {
	if g == nil || g.LibraryRoot == "" || (r.Method != http.MethodGet && (r.Method != http.MethodPost || !authenticated)) {
		return false
	}
	path := r.URL.EscapedPath()
	bookID, isBook := strings.CutPrefix(path, "/api/sync/books/")
	if !isBook && (path != "/api/sync/backup" || r.Method != http.MethodGet) {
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
	asset, err := g.resolveAsset(r.Context(), "/api/files/"+bookID, r.URL.RawQuery)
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
	if r.Method == http.MethodPost {
		storeWebProgress(w, r, store, digests.Content)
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

func storeWebProgress(w http.ResponseWriter, r *http.Request, store Backend, document string) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 16384))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			sendJSON(w, 413, webMedia, map[string]string{"error": "O arquivo é grande demais. Limite: 0 MB."})
		} else {
			syncFailed(w, err)
		}
		return
	}
	if !json.Valid(raw) {
		sendJSON(w, 400, webMedia, map[string]string{"error": "Envie um JSON válido."})
		return
	}
	var fields map[string]json.RawMessage
	_ = json.Unmarshal(raw, &fields)
	var spine, percentage *float64
	spineErr := json.Unmarshal(fields["spineIndex"], &spine)
	percentageErr := json.Unmarshal(fields["percentage"], &percentage)
	if spineErr != nil || percentageErr != nil || spine == nil || percentage == nil || math.Trunc(*spine) != *spine || *spine < 0 || *spine > 20000 || *percentage < 0 || *percentage > 1 {
		sendJSON(w, 400, webMedia, map[string]string{"error": "Posição de leitura inválida."})
		return
	}
	device, deviceID := "Leitor web", "biblioteca-web"
	var medium string
	if json.Unmarshal(fields["medium"], &medium) == nil && medium == "audio" {
		device, deviceID = "Audiobook", "biblioteca-audio"
	}
	data := map[string]any{
		"document": document, "progress": fmt.Sprintf("/body/DocFragment[%.0f]/body", *spine+1),
		"percentage": percentage, "device": device, "device_id": deviceID,
	}
	if offset := fields["charOffset"]; !missingJSON(offset) {
		data["locator"] = map[string]any{"spineIndex": spine, "charOffset": offset}
	}
	progress, err := ParseProgress(rawJSON(data))
	if err != nil {
		controlError(w, err)
		return
	}
	saved, err := store.Put(progress, PutOptions{})
	if err != nil {
		controlError(w, err)
		return
	}
	sendJSON(w, 200, webMedia, map[string]any{"progress": saved})
}
