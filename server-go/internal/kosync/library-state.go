package kosync

import (
	"encoding/json"
	"errors"
	"net/http"
	"os"
)

var emptyLibraryState = json.RawMessage(`{"version":1,"updatedAt":null,"books":{}}`)
var invalidLibraryState = errors.New("Não foi possível ler o acompanhamento salvo. Preserve data/estado.json e confira o arquivo.")

func readLibraryState(filename string) (json.RawMessage, error) {
	raw, err := os.ReadFile(filename)
	if errors.Is(err, os.ErrNotExist) {
		return emptyLibraryState, nil
	}
	if err != nil {
		return nil, invalidLibraryState
	}
	var metadata struct {
		Version float64
		Books   map[string]json.RawMessage
	}
	if json.Unmarshal(raw, &metadata) != nil || metadata.Version != 1 || metadata.Books == nil {
		return nil, invalidLibraryState
	}
	return raw, nil
}

func (g *AssetGateway) handleLibraryBackup(w http.ResponseWriter, r *http.Request, authenticated bool) bool {
	if g == nil || g.TrackingFile == "" || !authenticated || r.Method != http.MethodGet || r.URL.EscapedPath() != "/api/backup" {
		return false
	}
	w.Header().Set("Vary", "Authorization, Cookie")
	w.Header().Set("Referrer-Policy", "same-origin")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Content-Disposition", `attachment; filename="minha-biblioteca-backup.json"`)
	state, err := readLibraryState(g.TrackingFile)
	if err != nil {
		sendJSON(w, 500, webMedia, map[string]string{"error": err.Error()})
		return true
	}
	sendJSON(w, 200, webMedia, state)
	return true
}
