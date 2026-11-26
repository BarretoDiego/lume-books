package kosync

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const controlHeader = "X-KOSync-Control"

func (s *Store) Read() (json.RawMessage, error) {
	data, err := readState(s.path)
	if err != nil {
		return nil, err
	}
	fields := data.Metadata
	if fields == nil {
		fields = map[string]json.RawMessage{"version": rawJSON(1), "updatedAt": rawJSON(nil), "books": rawJSON(data.Books)}
	}
	return json.Marshal(fields)
}

func Control(store *Store, token string) http.Handler {
	return ControlWithTracking(store, nil, nil, token)
}

func ControlWithTracking(store *Store, tracking, reader *TrackingStore, token string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !validControl(token) || !same(r.Header.Get(controlHeader), token) {
			sendJSON(w, 403, webMedia, map[string]string{"error": "forbidden"})
			return
		}
		if tracking.handleControl(w, r, "/tracking") || reader.handleControl(w, r, "/reader-state") {
			return
		}
		path := r.URL.Path
		switch {
		case path == "/state" && r.Method == http.MethodGet:
			state, err := store.Read()
			if err != nil {
				controlError(w, err)
				return
			}
			sendJSON(w, 200, webMedia, state)
		case path == "/progress" && r.Method == http.MethodGet:
			doc := r.URL.Query().Get("document")
			state, err := store.Get(doc)
			if err != nil {
				controlError(w, err)
				return
			}
			if state == nil {
				state = rawJSON(nil)
			}
			sendJSON(w, 200, webMedia, state)
		case path == "/progress" && r.Method == http.MethodPut:
			raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 32768))
			if err != nil {
				controlError(w, err)
				return
			}
			var body struct {
				Value    json.RawMessage
				Metadata map[string]json.RawMessage
			}
			if err := json.Unmarshal(raw, &body); err != nil {
				controlError(w, ErrProgress)
				return
			}
			progress, err := ParseProgress(body.Value)
			if err != nil {
				controlError(w, err)
				return
			}
			opts := PutOptions{}
			if revision, exists := body.Metadata["expectedTimestamp"]; exists {
				opts.CheckTimestamp = true
				if err := json.Unmarshal(revision, &opts.ExpectedTimestamp); err != nil {
					opts.MismatchTimestamp = true
				}
			}
			_ = json.Unmarshal(body.Metadata["clientMutationId"], &opts.MutationID)
			saved, err := store.Put(progress, opts)
			if err != nil {
				controlError(w, err)
				return
			}
			sendJSON(w, 200, webMedia, saved)
		default:
			sendJSON(w, 404, webMedia, map[string]string{"error": "not_found"})
		}
	})
}

func controlError(w http.ResponseWriter, err error) {
	var conflict *Conflict
	if errors.As(err, &conflict) {
		sendJSON(w, 409, webMedia, map[string]any{"error": conflict.Error(), "current": map[string]any{"sharedTimestamp": conflict.Current}})
		return
	}
	if errors.Is(err, ErrLocator) || errors.Is(err, ErrProgress) {
		sendJSON(w, 400, webMedia, map[string]any{"error": err.Error()})
		return
	}
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		sendJSON(w, 413, webMedia, map[string]string{"error": "Payload too large."})
		return
	}
	sendJSON(w, 500, webMedia, map[string]string{"error": "Não foi possível sincronizar o progresso."})
}

type Callback struct {
	Origin, Token string
	client        http.Client
}

func NewCallback(origin, token string) (*Callback, error) {
	parsed, err := url.Parse(origin)
	if err != nil || parsed.Scheme != "http" || parsed.Hostname() != "127.0.0.1" || parsed.Port() == "" ||
		parsed.User != nil || parsed.Path != "" || parsed.RawQuery != "" || parsed.Fragment != "" || token == "" {
		return nil, errors.New("KOSync callback requires a private loopback origin and token")
	}
	return &Callback{Origin: origin, Token: token, client: http.Client{
		Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}, nil
}

func (c *Callback) call(ctx context.Context, path string, payload, output any) error {
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.Origin+path, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", webMedia)
	req.Header.Set(controlHeader, c.Token)
	reply, err := c.client.Do(req)
	if err != nil {
		return err
	}
	defer reply.Body.Close()
	if reply.StatusCode != 200 {
		return errors.New("library KOSync callback failed")
	}
	limit := int64(1 << 20)
	if path == "/opds" || path == "/catalog-summary" {
		limit = redactLimit
	}
	return json.NewDecoder(io.LimitReader(reply.Body, limit)).Decode(output)
}

func (c *Callback) Resolve(ctx context.Context, document string) (string, error) {
	var reply struct{ Document string }
	if err := c.call(ctx, "/resolve", map[string]string{"document": document}, &reply); err != nil {
		return "", err
	}
	if !documents.MatchString(reply.Document) {
		return "", ErrProgress
	}
	return reply.Document, nil
}

func (c *Callback) Project(ctx context.Context, p Progress) error {
	var reply struct{ OK bool }
	if err := c.call(ctx, "/project", p, &reply); err != nil {
		return err
	}
	if !reply.OK {
		return errors.New("library KOSync projection failed")
	}
	return nil
}

func validControl(token string) bool {
	return len(token) >= 32 && !strings.ContainsAny(token, " \r\n\t")
}
