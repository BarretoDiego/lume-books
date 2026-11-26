package kosync

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"sync"
	"time"
)

// docStore reproduces the hub's StateStore: a JSON document with
// version 1 and a books object, read on every access and replaced
// atomically after each change. All writers of one file in this process
// share the same lock.
type docStore struct {
	file    string
	mu      *sync.Mutex
	corrupt string
	now     func() time.Time
}

const corruptTracking = "Não foi possível ler o acompanhamento salvo. Preserve data/estado.json e confira o arquivo."

func newDocStore(file string, lock *sync.Mutex) *docStore {
	if lock == nil {
		lock = new(sync.Mutex)
	}
	return &docStore{file: file, mu: lock, corrupt: corruptTracking, now: time.Now}
}

func (s *docStore) read() (map[string]any, error) {
	raw, err := os.ReadFile(s.file)
	if errors.Is(err, os.ErrNotExist) {
		return map[string]any{"version": float64(1), "updatedAt": nil, "books": map[string]any{}}, nil
	}
	if err != nil {
		return nil, &httpError{message: s.corrupt}
	}
	var data map[string]any
	if json.Unmarshal(raw, &data) != nil || data == nil || data["version"] != float64(1) {
		return nil, &httpError{message: s.corrupt}
	}
	if _, ok := data["books"].(map[string]any); !ok {
		return nil, &httpError{message: s.corrupt}
	}
	return data, nil
}

// update applies change under the file lock. change returns the next
// document and whether it differs; unchanged documents are not written.
// Like the hub, every write stamps the top-level updatedAt.
func (s *docStore) update(change func(map[string]any) (map[string]any, bool, error)) (map[string]any, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	current, err := s.read()
	if err != nil {
		return nil, err
	}
	next, changed, err := change(current)
	if err != nil {
		return nil, err
	}
	if !changed {
		return current, nil
	}
	next["updatedAt"] = isoTime(s.now())
	if err := writeJSONFile(s.file, next); err != nil {
		return nil, err
	}
	return next, nil
}

func isoTime(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000Z") }

// writeJSONFile writes value as two-space indented JSON with a trailing
// newline and replaces the target atomically with mode 0600.
func writeJSONFile(file string, value any) error {
	var out bytes.Buffer
	encoder := json.NewEncoder(&out)
	encoder.SetEscapeHTML(false)
	encoder.SetIndent("", "  ")
	if err := encoder.Encode(value); err != nil {
		return err
	}
	stage, err := stageWrite(file, out.Bytes())
	if err != nil {
		return err
	}
	defer os.Remove(stage)
	return os.Rename(stage, file)
}

// cloneMap returns a shallow copy, the equivalent of {...value}.
func cloneMap(value map[string]any) map[string]any {
	out := make(map[string]any, len(value)+4)
	for key, item := range value {
		out[key] = item
	}
	return out
}
