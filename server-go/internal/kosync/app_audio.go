package kosync

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

var audioVoices = []string{"kokoro-dora", "qwen-narrativa"}
var readySegment = regexp.MustCompile(`^\d+\.json$`)

type audioJob struct {
	mu        sync.Mutex
	status    string
	action    string
	start     any
	requested any
	err       any
}

func (j *audioJob) snapshot() map[string]any {
	j.mu.Lock()
	defer j.mu.Unlock()
	out := map[string]any{"status": j.status, "action": j.action, "error": j.err}
	out["start"], out["requested"] = j.start, j.requested
	return out
}

func (j *audioJob) MarshalJSON() ([]byte, error) { return json.Marshal(j.snapshot()) }

func (j *audioJob) active() bool {
	j.mu.Lock()
	defer j.mu.Unlock()
	return j.status == "queued" || j.status == "running"
}

// audioLibrary reproduces audio.mjs. Narration and alignment keep running
// in the same Python worker; the queue runs one job at a time.
type audioLibrary struct {
	root, sampleRoot, appRoot string
	quality                   *docStore
	mu                        sync.Mutex
	jobs                      map[string]*audioJob
	queue                     chan func()
	done                      chan struct{}
	indexLock                 sync.Mutex
}

func newAudioLibrary(appRoot, dataRoot, qualityFile string) *audioLibrary {
	if dataRoot == "" {
		dataRoot = filepath.Join(appRoot, "data", "audio")
	}
	if qualityFile == "" {
		qualityFile = filepath.Join(dataRoot, "quality.json")
	}
	l := &audioLibrary{root: dataRoot, sampleRoot: filepath.Join(appRoot, "data", "audio", "samples"), appRoot: appRoot,
		quality: newDocStore(qualityFile, nil), jobs: map[string]*audioJob{}, queue: make(chan func(), 4096), done: make(chan struct{})}
	queue := l.queue
	go func() {
		defer close(l.done)
		for task := range queue {
			task()
		}
	}()
	return l
}

func (l *audioLibrary) close() {
	l.mu.Lock()
	queue := l.queue
	l.queue = nil
	l.mu.Unlock()
	if queue != nil {
		close(queue)
		<-l.done
	}
}

func (l *audioLibrary) samples() ([]any, error) {
	quality, err := l.quality.read()
	if err != nil {
		return nil, err
	}
	reviews := objectValue(quality["books"])
	result := []any{}
	for _, id := range audioVoices {
		raw, err := os.ReadFile(filepath.Join(l.sampleRoot, id+".json"))
		if err != nil {
			continue
		}
		var sample map[string]any
		if json.Unmarshal(raw, &sample) != nil || sample == nil {
			continue
		}
		if info, err := os.Stat(filepath.Join(l.sampleRoot, id+".wav")); err != nil || info.IsDir() {
			continue
		}
		review := objectValue(reviews[id])
		entry := cloneMap(sample)
		entry["approved"] = review["approved"] == true
		entry["review"] = nil
		if review != nil {
			entry["review"] = review
		}
		entry["url"] = "/api/audio/samples/" + id + ".wav"
		result = append(result, entry)
	}
	return result, nil
}

func (l *audioLibrary) approve(id string, value any) error {
	approved, isBool := value.(bool)
	samples, err := l.samples()
	if err != nil {
		return err
	}
	available := false
	for _, sample := range samples {
		if objectValue(sample)["id"] == id {
			available = true
		}
	}
	if !containsString(audioVoices, id) || !isBool || !available {
		return badRequest("Amostra de voz indisponível.")
	}
	_, err = l.quality.update(func(state map[string]any) (map[string]any, bool, error) {
		next := cloneMap(state)
		books := cloneMap(objectValue(state["books"]))
		books[id] = map[string]any{"approved": approved, "reviewedAt": isoTime(time.Now())}
		next["books"] = books
		return next, true, nil
	})
	return err
}

func randomUUID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	h := hex.EncodeToString(b)
	return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:]
}

func (l *audioLibrary) index(absolute, fileKey string) (map[string]any, error) {
	l.indexLock.Lock()
	defer l.indexLock.Unlock()
	folder := filepath.Join(l.root, "books", fileKey)
	if err := os.MkdirAll(folder, 0o755); err != nil {
		return nil, err
	}
	target := filepath.Join(folder, "index.json")
	raw, err := os.ReadFile(target)
	if err == nil {
		var index map[string]any
		if err := json.Unmarshal(raw, &index); err != nil || index == nil {
			return nil, fmt.Errorf("Unexpected token in JSON at %s", target)
		}
		return index, nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	index, err := extractEpubIndex(absolute, fileKey)
	if err != nil {
		return nil, err
	}
	data, err := jsMarshal(index)
	if err != nil {
		return nil, err
	}
	temp := target + "." + randomUUID() + ".tmp"
	if err := os.WriteFile(temp, data, 0o644); err != nil {
		return nil, err
	}
	if err := os.Rename(temp, target); err != nil {
		_ = os.Remove(temp)
		return nil, err
	}
	// Round-trip through JSON so the reply matches a cached index.
	var cached map[string]any
	_ = json.Unmarshal(data, &cached)
	return cached, nil
}

func (l *audioLibrary) job(key string) *audioJob {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.jobs[key]
}

func (l *audioLibrary) get(absolute, fileKey, voice string) (map[string]any, error) {
	if !containsString(audioVoices, voice) {
		return nil, badRequest("Voz desconhecida.")
	}
	index, err := l.index(absolute, fileKey)
	if err != nil {
		return nil, err
	}
	folder := filepath.Join(l.root, "books", fileKey, voice)
	ready := map[float64]map[string]any{}
	entries, _ := os.ReadDir(folder)
	for _, entry := range entries {
		if !readySegment.MatchString(entry.Name()) {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(folder, entry.Name()))
		if err != nil {
			continue
		}
		var item any
		if json.Unmarshal(raw, &item) != nil {
			continue
		}
		number, _ := strconv.ParseFloat(strings.TrimSuffix(entry.Name(), ".json"), 64)
		record, _ := item.(map[string]any)
		if record == nil {
			record = map[string]any{}
		}
		ready[number] = record
	}
	result := cloneMap(index)
	segments := []any{}
	for _, raw := range arrayValue(index["segments"]) {
		segment := cloneMap(objectValue(raw))
		number, _ := segment["index"].(float64)
		item, has := ready[number]
		for key, value := range item {
			segment[key] = value
		}
		segment["ready"] = has
		segments = append(segments, segment)
	}
	result["voice"], result["segments"] = voice, segments
	if job := l.job(fileKey + ":" + voice); job != nil {
		result["job"] = job.snapshot()
	} else {
		result["job"] = nil
	}
	return result, nil
}

func validSegmentStart(start any, count int) (int, bool) {
	number, ok := isInteger(start)
	if !ok || number < 0 || number >= float64(count) {
		return 0, false
	}
	return int(number), true
}

func (l *audioLibrary) prepare(file catalogRecord, absolute, fileKey, voice string, start any) (any, error) {
	if language := stringValue(file["language"]); language != "" && !strings.HasPrefix(language, "pt") {
		return nil, fail(409, "Os perfis disponíveis foram preparados em português. A narração deste idioma ficará para um perfil validado específico.")
	}
	samples, err := l.samples()
	if err != nil {
		return nil, err
	}
	approved := false
	for _, sample := range samples {
		if record := objectValue(sample); record["id"] == voice && truthy(record["approved"]) {
			approved = true
		}
	}
	if !approved {
		return nil, fail(409, "Avalie e aprove uma amostra de voz antes de gerar um audiobook.")
	}
	key := fileKey + ":" + voice
	if running := l.job(key); running != nil && running.active() {
		return running, nil
	}
	index, err := l.index(absolute, fileKey)
	if err != nil {
		return nil, err
	}
	all := arrayValue(index["segments"])
	first, ok := validSegmentStart(start, len(all))
	if !ok {
		return nil, badRequest("Trecho de áudio inválido.")
	}
	folder := filepath.Join(l.root, "books", fileKey, voice)
	if err := os.MkdirAll(folder, 0o755); err != nil {
		return nil, err
	}
	segments := all[first:min(len(all), first+8)]
	return l.enqueue(key, map[string]any{"voice": voice, "segments": segments, "folder": folder}, start, min(8, len(all)-first)), nil
}

func (l *audioLibrary) align(absolute, fileKey, voice string, start any) (any, error) {
	if !containsString(audioVoices, voice) {
		return nil, badRequest("Voz desconhecida.")
	}
	key := fileKey + ":" + voice
	if running := l.job(key); running != nil && running.active() {
		return running, nil
	}
	data, err := l.get(absolute, fileKey, voice)
	if err != nil {
		return nil, err
	}
	all := arrayValue(data["segments"])
	first, ok := validSegmentStart(start, len(all))
	if !ok {
		return nil, badRequest("Trecho de áudio inválido.")
	}
	segments := []any{}
	for _, raw := range all[first:min(len(all), first+16)] {
		segment := objectValue(raw)
		if segment["ready"] == true && segment["alignmentVersion"] != float64(1) {
			segments = append(segments, segment)
		}
	}
	if len(segments) == 0 {
		return map[string]any{"status": "ready", "action": "align"}, nil
	}
	folder := filepath.Join(l.root, "books", fileKey, voice)
	return l.enqueue(key, map[string]any{"voice": voice, "segments": segments, "folder": folder, "alignmentOnly": true}, start, len(segments)), nil
}

func (l *audioLibrary) python() string {
	if value := os.Getenv("BIBLIOTECA_AUDIO_PYTHON"); value != "" {
		return value
	}
	return filepath.Join(l.appRoot, ".tools", "audio-venv", "bin", "python")
}

func (l *audioLibrary) enqueue(key string, job map[string]any, start any, requested int) *audioJob {
	action := "generate"
	if job["alignmentOnly"] == true {
		action = "align"
	}
	state := &audioJob{status: "queued", action: action, start: start, requested: requested}
	l.mu.Lock()
	defer l.mu.Unlock()
	l.jobs[key] = state
	queue := l.queue
	task := func() {
		state.mu.Lock()
		state.status = "running"
		state.mu.Unlock()
		err := l.run(job)
		state.mu.Lock()
		defer state.mu.Unlock()
		if err != nil {
			state.status, state.err = "error", err.Error()
			return
		}
		state.status = "ready"
	}
	if queue == nil {
		state.status, state.err = "error", "O servidor está encerrando."
		return state
	}
	queue <- task
	return state
}

// tailWriter keeps the last bytes written to it.
type tailWriter struct {
	limit int
	data  []byte
}

func (t *tailWriter) Write(p []byte) (int, error) {
	t.data = append(t.data, p...)
	if len(t.data) > t.limit {
		t.data = t.data[len(t.data)-t.limit:]
	}
	return len(p), nil
}

func (t *tailWriter) tail(n int) string {
	data := t.data
	if len(data) > n {
		data = data[len(data)-n:]
	}
	return string(bytes.ToValidUTF8(data, nil))
}

func (l *audioLibrary) run(job map[string]any) error {
	jobFile := filepath.Join(stringValue(job["folder"]), "job.json")
	data, err := jsMarshal(job)
	if err != nil {
		return err
	}
	if err := os.WriteFile(jobFile, data, 0o644); err != nil {
		return err
	}
	cmd := exec.Command(l.python(), filepath.Join(l.appRoot, "scripts", "audio-worker.py"), jobFile)
	espeak := os.Getenv("PHONEMIZER_ESPEAK_LIBRARY")
	if espeak == "" {
		espeak = "libespeak-ng.so.1"
		if runtime.GOOS == "darwin" {
			espeak = "/opt/homebrew/lib/libespeak-ng.dylib"
		}
	}
	cmd.Env = append(os.Environ(), "PHONEMIZER_ESPEAK_LIBRARY="+espeak)
	stderr := &tailWriter{limit: 4000}
	cmd.Stderr = stderr
	if err := cmd.Run(); err != nil {
		var exit *exec.ExitError
		if !errors.As(err, &exit) {
			return fmt.Errorf("spawn %s ENOENT", l.python())
		}
		if message := stderr.tail(600); message != "" {
			return errors.New(message)
		}
		return errors.New("Preparação de áudio interrompida.")
	}
	return nil
}

func (a *App) serveAudioBook(w http.ResponseWriter, r *http.Request, route string) error {
	id, err := decodeComponent(strings.TrimPrefix(route, "/api/audio/books/"))
	if err != nil {
		return err
	}
	books, err := a.enrichedBooks(r.Context(), true)
	if err != nil {
		return err
	}
	file := bookFile(findBook(books, id), r)
	var absolute string
	var info os.FileInfo
	if file != nil && file["format"] == "EPUB" {
		absolute, info = a.localFile(file)
	}
	if info == nil {
		a.sendJS(w, r, 404, map[string]string{"error": "EPUB local necessário para preparar áudio."})
		return nil
	}
	fileKey := readerFileKey(file, a.manifestItem(id, file))
	digests, err := a.digests(absolute)
	if err != nil {
		return err
	}
	voice := r.URL.Query().Get("voice")
	if voice == "" {
		voice = "kokoro-dora"
	}
	if r.Method == http.MethodPost {
		value, err := readBody(r, 1024)
		if err != nil {
			return err
		}
		if value == nil {
			return errors.New("Cannot read properties of null (reading 'action')")
		}
		var start any = float64(0)
		if record, ok := value.(map[string]any); ok {
			if provided, present := record["start"]; present {
				start = provided
			}
		}
		var result any
		if field(value, "action") == "align" {
			result, err = a.audio.align(absolute, fileKey, voice, start)
		} else {
			result, err = a.audio.prepare(file, absolute, fileKey, voice, start)
		}
		if err != nil {
			return err
		}
		a.sendJS(w, r, 202, result)
		return nil
	}
	result, err := a.audio.get(absolute, fileKey, voice)
	if err != nil {
		return err
	}
	if result["progress"], err = a.syncProgress(digests.Content); err != nil {
		return err
	}
	a.sendJS(w, r, 200, result)
	return nil
}
