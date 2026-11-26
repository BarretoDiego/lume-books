package kosync

import (
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestControlPreservesIdempotencyAndReportsConflict(t *testing.T) {
	store := NewStore(filepath.Join(t.TempDir(), "state.json"))
	store.now = func() time.Time { return time.UnixMilli(1000) }
	key := strings.Repeat("a", 43)
	handler := Control(store, key)
	send := func(token, payload string) (int, []byte) {
		r := httptest.NewRequest("PUT", "http://localhost/progress", strings.NewReader(payload))
		r.Header.Set(controlHeader, token)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w.Code, w.Body.Bytes()
	}
	base := `{"document":"fixture","progress":"chapter","device":"Web","percentage":0.4}`
	payload := func(meta string) string { return `{"value":` + base + `,"metadata":` + meta + `}` }
	if status, _ := send("invalid", payload(`{}`)); status != 403 {
		t.Fatalf("unauthorized status %d", status)
	}
	status, first := send(key, payload(`{"expectedTimestamp":null,"clientMutationId":"same"}`))
	if status != 200 {
		t.Fatalf("create: %d %s", status, first)
	}
	status, retry := send(key, payload(`{"expectedTimestamp":"wrong","clientMutationId":"same"}`))
	if status != 200 || !json.Valid(retry) || string(retry) != string(first) {
		t.Fatalf("retry: %d %s", status, retry)
	}
	status, conflict := send(key, payload(`{"expectedTimestamp":null,"clientMutationId":"other"}`))
	if status != 409 || !strings.Contains(string(conflict), `"sharedTimestamp":1`) {
		t.Fatalf("conflict: %d %s", status, conflict)
	}
	status, revised := send(key, payload(`{"expectedTimestamp":1,"clientMutationId":"other"}`))
	if status != 200 || !strings.Contains(string(revised), `"timestamp":1.001`) {
		t.Fatalf("new timestamp: %d %s", status, revised)
	}
}
