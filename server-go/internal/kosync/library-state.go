package kosync

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"sync"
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
	if !validLibraryState(raw) {
		return nil, invalidLibraryState
	}
	return raw, nil
}

func validLibraryState(raw json.RawMessage) bool {
	var metadata struct {
		Version float64
		Books   map[string]json.RawMessage
	}
	return json.Unmarshal(raw, &metadata) == nil && metadata.Version == 1 && metadata.Books != nil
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

type TrackingStore struct {
	filename string
	mu       *sync.Mutex
}

type trackingSnapshot struct {
	State    json.RawMessage `json:"state"`
	Revision string          `json:"revision"`
}

func NewTrackingStore(filename string) *TrackingStore {
	if filename == "" {
		return nil
	}
	return &TrackingStore{filename: filename, mu: new(sync.Mutex)}
}

// NewSharedTrackingStore shares the write lock with another store of the
// same file (for example the KOSync status projection).
func NewSharedTrackingStore(filename string, lock *sync.Mutex) *TrackingStore {
	return &TrackingStore{filename: filename, mu: lock}
}

func (s *TrackingStore) snapshot() (trackingSnapshot, error) {
	state, err := readLibraryState(s.filename)
	if err != nil {
		return trackingSnapshot{}, err
	}
	return trackingSnapshot{State: state, Revision: fmt.Sprintf("%x", sha256.Sum256(state))}, nil
}

func (s *TrackingStore) replace(next trackingSnapshot) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	current, err := s.snapshot()
	if err != nil {
		return false, err
	}
	if current.Revision != next.Revision {
		return false, nil
	}
	return true, s.write(next.State)
}

func (s *TrackingStore) write(state json.RawMessage) error {
	if !validLibraryState(state) {
		return invalidLibraryState
	}
	var pretty bytes.Buffer
	if err := json.Indent(&pretty, state, "", "  "); err != nil {
		return err
	}
	pretty.WriteByte('\n')
	stage, err := stageWrite(s.filename, pretty.Bytes())
	if err != nil {
		return err
	}
	defer os.Remove(stage)
	return os.Rename(stage, s.filename)
}

func (s *TrackingStore) handleControl(w http.ResponseWriter, r *http.Request, path string) bool {
	if s == nil || r.URL.Path != path {
		return false
	}
	switch r.Method {
	case http.MethodGet:
		state, err := s.snapshot()
		if err != nil {
			sendJSON(w, 500, webMedia, map[string]string{"error": err.Error()})
			break
		}
		sendJSON(w, 200, webMedia, state)
	case http.MethodPut:
		var next trackingSnapshot
		decoder := json.NewDecoder(r.Body)
		if decoder.Decode(&next) != nil || decoder.Decode(new(any)) != io.EOF || len(next.Revision) != 64 {
			sendJSON(w, 400, webMedia, map[string]string{"error": "Acompanhamento inválido."})
			break
		}
		written, err := s.replace(next)
		if err != nil {
			sendJSON(w, 500, webMedia, map[string]string{"error": "Não foi possível gravar o acompanhamento salvo."})
			break
		}
		if !written {
			sendJSON(w, 409, webMedia, map[string]string{"error": "O acompanhamento mudou durante a gravação."})
			break
		}
		sendJSON(w, 200, webMedia, next.State)
	default:
		return false
	}
	return true
}
