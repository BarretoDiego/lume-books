package kosync

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf16"
)

type libraryEditError struct {
	status  int
	message string
	current json.RawMessage
}

func (e *libraryEditError) Error() string { return e.message }

var libraryMutationID = regexp.MustCompile(`^[A-Za-z0-9_-]{16,80}$`)

const libraryRevisionConflict = "Este dado mudou em outro aparelho. Revise a alteração antes de sincronizar."

func libraryTimestamp(value time.Time) string {
	return value.UTC().Format("2006-01-02T15:04:05.000Z")
}

func missingJSON(raw json.RawMessage) bool {
	return len(raw) == 0 || bytes.Equal(raw, []byte("null"))
}

func normalizedProgress(status, notes json.RawMessage, revision time.Time) (map[string]json.RawMessage, error) {
	if !bytes.Equal(status, []byte("null")) {
		var value string
		_ = json.Unmarshal(status, &value)
		switch value {
		case "pending", "downloaded", "owned", "reading", "read":
		default:
			return nil, &libraryEditError{status: 400, message: "Escolha um status válido."}
		}
	}
	var text string
	if missingJSON(notes) || json.Unmarshal(notes, &text) != nil || len(utf16.Encode([]rune(text))) > 5000 {
		return nil, &libraryEditError{status: 400, message: "As notas devem ter até 5.000 caracteres."}
	}
	return map[string]json.RawMessage{
		"status": status, "notes": notes, "updatedAt": rawJSON(libraryTimestamp(revision)),
	}, nil
}

func patchLibraryBook(id, initialNotes string, patch map[string]json.RawMessage, saved map[string]json.RawMessage) (map[string]json.RawMessage, any, error) {
	var books map[string]json.RawMessage
	if err := json.Unmarshal(saved["books"], &books); err != nil {
		return nil, nil, err
	}
	old := books[id]
	current := map[string]json.RawMessage{}
	_ = json.Unmarshal(old, &current)
	var clientID string
	if provided, exists := patch["clientMutationId"]; exists {
		if json.Unmarshal(provided, &clientID) != nil || !libraryMutationID.MatchString(clientID) {
			return nil, nil, &libraryEditError{status: 400, message: "Identificador de alteração inválido."}
		}
		var last string
		if json.Unmarshal(current["lastMutationId"], &last) == nil && last == clientID {
			return nil, map[string]any{"progress": old, "savedAt": current["updatedAt"]}, nil
		}
	}
	currentRevision := current["updatedAt"]
	if missingJSON(currentRevision) {
		currentRevision = rawJSON(nil)
	}
	if expected, ok := patch["expectedUpdatedAt"]; ok {
		var provided, actual any
		_ = json.Unmarshal(expected, &provided)
		_ = json.Unmarshal(currentRevision, &actual)
		if !equalLibraryRevision(provided, actual) {
			return nil, nil, &libraryEditError{status: 409, message: libraryRevisionConflict, current: old}
		}
	}
	status, supplied := patch["status"]
	if !supplied {
		status = current["status"]
		if missingJSON(status) {
			status = rawJSON(nil)
		}
	}
	notes, supplied := patch["notes"]
	if !supplied {
		notes = current["notes"]
		if missingJSON(notes) {
			notes = rawJSON(initialNotes)
		}
	}
	now := time.Now()
	revision := now
	var prior string
	_ = json.Unmarshal(currentRevision, &prior)
	if date, err := time.Parse(time.RFC3339Nano, prior); err == nil && date.Add(time.Millisecond).After(revision) {
		revision = date.Add(time.Millisecond)
	}
	next, err := normalizedProgress(status, notes, revision)
	if err != nil {
		return nil, nil, err
	}
	if clientID != "" {
		next["lastMutationId"] = rawJSON(clientID)
	}
	books[id] = rawJSON(next)
	saved["books"], saved["updatedAt"] = rawJSON(books), rawJSON(libraryTimestamp(now))
	return saved, map[string]any{"progress": next, "savedAt": next["updatedAt"]}, nil
}

func equalLibraryRevision(left, right any) bool {
	switch left := left.(type) {
	case nil:
		return right == nil
	case string:
		text, ok := right.(string)
		return ok && left == text
	case float64:
		number, ok := right.(float64)
		return ok && left == number
	case bool:
		flag, ok := right.(bool)
		return ok && left == flag
	}
	return false
}

func restoreLibraryBackup(payload map[string]json.RawMessage, ids map[string]catalogRecord) (map[string]json.RawMessage, any, error) {
	var version float64
	var books map[string]json.RawMessage
	if json.Unmarshal(payload["version"], &version) != nil || version != 1 || json.Unmarshal(payload["books"], &books) != nil || books == nil {
		return nil, nil, &libraryEditError{status: 400, message: "Este arquivo não é um backup da biblioteca."}
	}
	if len(books) > len(ids) {
		return nil, nil, &libraryEditError{status: 400, message: "Backup possui obras desconhecidas."}
	}
	now := time.Now()
	for id, raw := range books {
		if ids[id] == nil {
			return nil, nil, &libraryEditError{status: 400, message: "Obra desconhecida no backup: " + id}
		}
		var supplied map[string]json.RawMessage
		if json.Unmarshal(raw, &supplied) != nil || supplied == nil {
			return nil, nil, &libraryEditError{status: 400, message: "Acompanhamento inválido."}
		}
		normalized, err := normalizedProgress(supplied["status"], supplied["notes"], now)
		if err != nil {
			return nil, nil, err
		}
		books[id] = rawJSON(normalized)
	}
	stamp := libraryTimestamp(now)
	return map[string]json.RawMessage{"version": rawJSON(1), "updatedAt": rawJSON(stamp), "books": rawJSON(books)}, map[string]any{"savedAt": stamp, "count": len(books)}, nil
}

func (s *TrackingStore) updateLibrary(change func(map[string]json.RawMessage) (map[string]json.RawMessage, any, error)) (any, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	raw, err := readLibraryState(s.filename)
	if err != nil {
		if errors.Is(err, invalidLibraryState) {
			return nil, &libraryEditError{status: 400, message: err.Error()}
		}
		return nil, err
	}
	var state map[string]json.RawMessage
	if err := json.Unmarshal(raw, &state); err != nil {
		return nil, err
	}
	next, answer, err := change(state)
	if err != nil || next == nil {
		return answer, err
	}
	return answer, s.write(rawJSON(next))
}

func (g *AssetGateway) handleLibraryMutation(w http.ResponseWriter, r *http.Request, authenticated bool) bool {
	if g == nil || g.Tracking == nil || !authenticated {
		return false
	}
	path := r.URL.EscapedPath()
	id, edit := strings.CutPrefix(path, "/api/books/")
	edit = edit && r.Method == http.MethodPatch
	restore := path == "/api/backup" && r.Method == http.MethodPut
	if !edit && !restore {
		return false
	}
	catalog, valid := g.readLocalCatalog()
	if !valid {
		return false
	}
	ids := make(map[string]catalogRecord, len(catalog.Books))
	for _, book := range catalog.Books {
		ids[stringValue(book["id"])] = book
	}
	w.Header().Set("Vary", "Authorization, Cookie")
	w.Header().Set("Referrer-Policy", "same-origin")
	w.Header().Set("X-Frame-Options", "DENY")
	id, err := url.PathUnescape(id)
	if err != nil {
		return false
	}
	if edit && ids[id] == nil {
		sendJSON(w, 404, webMedia, map[string]string{"error": "Obra não encontrada."})
		return true
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			sendJSON(w, 413, webMedia, map[string]string{"error": "O arquivo é grande demais. Limite: 1 MB."})
		} else {
			sendJSON(w, 500, webMedia, map[string]string{"error": "Não foi possível concluir a operação."})
		}
		return true
	}
	if !json.Valid(raw) {
		sendJSON(w, 400, webMedia, map[string]string{"error": "Envie um JSON válido."})
		return true
	}
	var payload map[string]json.RawMessage
	_ = json.Unmarshal(raw, &payload)
	if edit && payload == nil {
		sendJSON(w, 400, webMedia, map[string]string{"error": "Acompanhamento inválido."})
		return true
	}
	var answer any
	if edit {
		answer, err = g.Tracking.updateLibrary(func(state map[string]json.RawMessage) (map[string]json.RawMessage, any, error) {
			return patchLibraryBook(id, stringValue(ids[id]["initialNotes"]), payload, state)
		})
	} else {
		next, result, validation := restoreLibraryBackup(payload, ids)
		if validation != nil {
			err = validation
		} else {
			answer, err = g.Tracking.updateLibrary(func(_ map[string]json.RawMessage) (map[string]json.RawMessage, any, error) {
				return next, result, nil
			})
		}
	}
	if err != nil {
		var tracked *libraryEditError
		if errors.As(err, &tracked) {
			response := map[string]any{"error": tracked.message}
			if tracked.status == 409 {
				response["current"] = tracked.current
			}
			sendJSON(w, tracked.status, webMedia, response)
			return true
		}
		sendJSON(w, 500, webMedia, map[string]string{"error": "Não foi possível gravar o acompanhamento salvo."})
		return true
	}
	sendJSON(w, 200, webMedia, answer)
	return true
}
