package kosync

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"sync"
	"time"
	"unicode/utf16"
)

var documents = regexp.MustCompile(`^[A-Za-z0-9_]{1,128}$`)

var (
	ErrProgress = errors.New("Progresso de sincronização inválido.")
	ErrLocator  = errors.New("Localizador de leitura inválido.")
)

type Locator struct {
	SpineIndex float64 `json:"spineIndex"`
	CharOffset float64 `json:"charOffset"`
}

type Progress struct {
	Document       string   `json:"document"`
	Progress       string   `json:"progress"`
	Percentage     float64  `json:"percentage"`
	Device         string   `json:"device"`
	DeviceID       string   `json:"device_id"`
	Locator        *Locator `json:"locator,omitempty"`
	Timestamp      float64  `json:"timestamp"`
	LastMutationID string   `json:"lastMutationId,omitempty"`
}

func jsLen(value string) int { return len(utf16.Encode([]rune(value))) }

func ParseProgress(raw []byte) (Progress, error) {
	var input struct {
		Document   *string  `json:"document"`
		Progress   *string  `json:"progress"`
		Percentage *float64 `json:"percentage"`
		Device     *string  `json:"device"`
		DeviceID   *string  `json:"device_id"`
		Locator    *struct {
			SpineIndex *float64 `json:"spineIndex"`
			CharOffset *float64 `json:"charOffset"`
		} `json:"locator"`
	}
	if err := json.Unmarshal(raw, &input); err != nil {
		return Progress{}, ErrProgress
	}
	if input.Document == nil || input.Progress == nil || input.Percentage == nil || input.Device == nil {
		return Progress{}, ErrProgress
	}
	p := Progress{Document: *input.Document, Progress: *input.Progress, Percentage: *input.Percentage, Device: *input.Device}
	if input.DeviceID != nil {
		p.DeviceID = *input.DeviceID
	}
	if input.Locator != nil {
		if input.Locator.SpineIndex == nil || input.Locator.CharOffset == nil {
			return Progress{}, ErrLocator
		}
		p.Locator = &Locator{SpineIndex: *input.Locator.SpineIndex, CharOffset: *input.Locator.CharOffset}
	}
	return p, validate(p)
}

func validate(p Progress) error {
	if !documents.MatchString(p.Document) || p.Progress == "" || jsLen(p.Progress) > 4096 ||
		math.IsNaN(p.Percentage) || p.Percentage < 0 || p.Percentage > 1 || p.Device == "" || jsLen(p.Device) > 128 || jsLen(p.DeviceID) > 128 {
		return ErrProgress
	}
	if l := p.Locator; l != nil {
		validInt := func(value, limit float64) bool { return value >= 0 && value <= limit && math.Trunc(value) == value }
		if !validInt(l.SpineIndex, 20000) || !validInt(l.CharOffset, 5000000) {
			return ErrLocator
		}
	}
	return nil
}

type Store struct {
	path string
	now  func() time.Time
	mu   *sync.Mutex
}

func NewStore(path string) *Store { return &Store{path: path, now: time.Now, mu: new(sync.Mutex)} }

// NewSharedStore returns a progress store that serializes its writes with
// other stores of the same file, so two writers in one process never race.
func NewSharedStore(path string, lock *sync.Mutex) *Store {
	return &Store{path: path, now: time.Now, mu: lock}
}

type state struct {
	Version   int                        `json:"version"`
	UpdatedAt *string                    `json:"updatedAt"`
	Books     map[string]json.RawMessage `json:"books"`
	Metadata  map[string]json.RawMessage `json:"-"`
}

func readState(path string) (state, error) {
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return state{Version: 1, Books: map[string]json.RawMessage{}}, nil
	}
	if err != nil {
		return state{}, err
	}
	var output state
	err = json.Unmarshal(raw, &output)
	if err != nil || output.Version != 1 || output.Books == nil {
		return state{}, errors.New("Não foi possível ler o acompanhamento salvo. Preserve data/estado.json e confira o arquivo.")
	}
	if err := json.Unmarshal(raw, &output.Metadata); err != nil {
		return state{}, err
	}
	return output, nil
}

func stageWrite(path string, payload []byte) (string, error) {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	out, err := os.CreateTemp(dir, ".lume-*")
	if err != nil {
		return "", err
	}
	_, writeErr := out.Write(payload)
	if err := errors.Join(writeErr, out.Sync(), out.Close()); err != nil {
		_ = os.Remove(out.Name())
		return "", err
	}
	return out.Name(), nil
}

func writeState(path string, s state) error {
	fields := s.Metadata
	if fields == nil {
		fields = map[string]json.RawMessage{}
	}
	fields["version"], fields["updatedAt"], fields["books"] = rawJSON(s.Version), rawJSON(s.UpdatedAt), rawJSON(s.Books)
	data, err := json.MarshalIndent(fields, "", "  ")
	if err != nil {
		return err
	}
	stage, err := stageWrite(path, append(data, '\n'))
	if err != nil {
		return err
	}
	defer os.Remove(stage)
	return os.Rename(stage, path)
}

func (s *Store) Get(document string) (json.RawMessage, error) {
	value, err := readState(s.path)
	if err != nil {
		return nil, err
	}
	item := value.Books[document]
	if bytes.Equal(item, []byte("null")) {
		return nil, nil
	}
	return item, nil
}

type PutOptions struct {
	CheckTimestamp    bool
	MismatchTimestamp bool
	ExpectedTimestamp *float64
	MutationID        string
}

type Conflict struct{ Current *float64 }

func (c *Conflict) Error() string {
	return "O progresso mudou em outro aparelho. Revise antes de sincronizar."
}

func (s *Store) Put(p Progress, opts PutOptions) (Progress, error) {
	if err := validate(p); err != nil {
		return Progress{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	current, err := readState(s.path)
	if err != nil {
		return Progress{}, err
	}
	var metadata struct {
		Timestamp      *float64
		LastMutationID string
	}
	old := current.Books[p.Document]
	if old != nil {
		if err := json.Unmarshal(old, &metadata); err != nil {
			return Progress{}, err
		}
		if opts.MutationID != "" && metadata.LastMutationID == opts.MutationID {
			var reloaded Progress
			err := json.Unmarshal(old, &reloaded)
			return reloaded, err
		}
	}
	if opts.CheckTimestamp && (opts.MismatchTimestamp || !equalRevision(opts.ExpectedTimestamp, metadata.Timestamp)) {
		return Progress{}, &Conflict{Current: metadata.Timestamp}
	}
	now := s.now().UTC()
	p.Timestamp = float64(now.UnixMilli()) / 1000
	p.LastMutationID = opts.MutationID
	if metadata.Timestamp != nil {
		p.Timestamp = math.Max(p.Timestamp, *metadata.Timestamp+0.001)
	}
	raw, err := json.Marshal(p)
	if err != nil {
		return Progress{}, fmt.Errorf("encode progress: %w", err)
	}
	current.Books[p.Document] = raw
	timestamp := now.Format("2006-01-02T15:04:05.000Z")
	current.UpdatedAt = &timestamp
	if err := writeState(s.path, current); err != nil {
		return Progress{}, err
	}
	return p, nil
}

func equalRevision(expected, actual *float64) bool {
	if expected == nil || actual == nil {
		return expected == actual
	}
	return *expected == *actual
}
