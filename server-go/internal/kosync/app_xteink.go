package kosync

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const xteinkInstructions = "Minha biblioteca — Xteink X4 Pro\n\nCopie Biblioteca para o cartão ou para o modo USB Drive. Os EPUBs são cópias exatas do acervo; não os reconverta, pois a sincronização identifica os bytes.\n\nPrimeira configuracao é opcional e contém a credencial nativa de sincronização (não a senha do portal). Faça backup de .crosspoint antes de copiar os dois JSONs para .crosspoint na raiz do cartão. Não substitua wifi.json. Se já há servidores OPDS, use o painel web do leitor para adicionar este, sem trocar seu opds.json.\n\nServidor e catálogo: "

var (
	firmwareFile   = regexp.MustCompile(`^[a-zA-Z0-9._-]+\.bin$`)
	firmwareSum    = regexp.MustCompile(`^[a-f0-9]{64}$`)
	xteinkJobID    = regexp.MustCompile(`^[a-f0-9-]{36}$`)
	unsafeFilename = regexp.MustCompile(`[\\/:*?"<>|]`)
	unsafeUpload   = regexp.MustCompile(`[\\/\x00-\x1f]`)
	stableTag      = regexp.MustCompile(`^v?\d+\.\d+\.\d+$`)
	assetDigest    = regexp.MustCompile(`^sha256:[a-f0-9]{64}$`)
	dottedIPv4     = regexp.MustCompile(`^\d+\.\d+\.\d+\.\d+$`)
	deviceName     = regexp.MustCompile(`(?i)[^a-z0-9]`)
)

// undefinedValue stands for a JavaScript property that is present with the
// value undefined, which never equals a stored revision.
type undefinedValue struct{}

type xteinkLibrary struct {
	app         *App
	store       *docStore
	folder      string
	publicURL   string
	localBridge bool
	bundled     map[string]any
	recoverErr  error

	mu          sync.Mutex
	controllers map[string]context.CancelFunc
	queue       chan func()
	done        chan struct{}

	conversionOnce  sync.Once
	conversionReady bool
}

func newXteinkLibrary(a *App, publicURL string) (*xteinkLibrary, error) {
	file := a.cfg.XteinkFile
	if file == "" {
		file = filepath.Join(a.cfg.AppRoot, "data", "xteink.json")
	}
	raw, err := os.ReadFile(filepath.Join(a.cfg.AppRoot, "server", "xteink-firmware.json"))
	if err != nil {
		return nil, fmt.Errorf("read bundled Xteink firmware catalog: %w", err)
	}
	var bundled map[string]any
	if err := json.Unmarshal(raw, &bundled); err != nil {
		return nil, err
	}
	x := &xteinkLibrary{app: a, store: newDocStore(file, nil), folder: filepath.Join(a.cfg.LibraryRoot, "_catalogo", "dispositivos", "xteink-x4-pro"),
		publicURL: publicURL, localBridge: a.cfg.LocalBridge, bundled: bundled, controllers: map[string]context.CancelFunc{},
		queue: make(chan func(), 1024), done: make(chan struct{})}
	x.recoverErr = x.recover()
	go func() {
		defer close(x.done)
		for task := range x.queue {
			task()
		}
	}()
	return x, nil
}

func jobActive(job any) bool {
	status := objectValue(job)["status"]
	return status == "running" || status == "queued"
}

func (x *xteinkLibrary) recover() error {
	state, err := x.store.read()
	if err != nil {
		return err
	}
	interrupted := false
	for _, job := range arrayValue(state["jobs"]) {
		interrupted = interrupted || jobActive(job)
	}
	if !interrupted {
		return nil
	}
	_, err = x.store.update(func(s map[string]any) (map[string]any, bool, error) {
		jobs := []any{}
		for _, job := range arrayValue(s["jobs"]) {
			if jobActive(job) {
				next := cloneMap(objectValue(job))
				next["status"], next["error"] = "interrupted", "O servidor reiniciou. Prepare novamente; os originais estão preservados."
				job = next
			}
			jobs = append(jobs, job)
		}
		next := cloneMap(s)
		next["jobs"] = jobs
		return next, true, nil
	})
	return err
}

func (x *xteinkLibrary) close() {
	x.mu.Lock()
	for _, cancel := range x.controllers {
		cancel()
	}
	queue := x.queue
	x.queue = nil
	x.mu.Unlock()
	if queue != nil {
		close(queue)
		<-x.done
	}
}

func (x *xteinkLibrary) state() (map[string]any, error) {
	if x.recoverErr != nil {
		return nil, x.recoverErr
	}
	s, err := x.store.read()
	if err != nil {
		return nil, err
	}
	profile := s["profile"]
	if !truthy(profile) {
		profile = map[string]any{"model": "x4pro", "variant": "unknown", "installed": "unknown", "version": "", "address": "", "received": false}
	}
	updated := s["profileUpdatedAt"]
	if !truthy(updated) {
		updated = nil
	}
	jobs := s["jobs"]
	if !truthy(jobs) {
		jobs = []any{}
	}
	return map[string]any{"profile": profile, "updatedAt": updated, "jobs": jobs, "localBridge": x.localBridge}, nil
}

func (x *xteinkLibrary) jobs() ([]any, error) {
	state, err := x.state()
	if err != nil {
		return nil, err
	}
	return arrayValue(state["jobs"]), nil
}

func findJob(jobs []any, id string) map[string]any {
	for _, job := range jobs {
		if record := objectValue(job); record["id"] == id {
			return record
		}
	}
	return nil
}

func (x *xteinkLibrary) saveProfile(value any) (map[string]any, error) {
	if x.recoverErr != nil {
		return nil, x.recoverErr
	}
	body, ok := value.(map[string]any)
	if !ok {
		return nil, errors.New("Cannot destructure the Xteink profile.")
	}
	var expected any = undefinedValue{}
	if provided, present := body["expectedUpdatedAt"]; present {
		expected = provided
	}
	p := cloneMap(body)
	delete(p, "expectedUpdatedAt")
	variant, _ := p["variant"].(string)
	installed, _ := p["installed"].(string)
	_, received := p["received"].(bool)
	version, versionOK := p["version"].(string)
	address, addressOK := p["address"].(string)
	if p["model"] != "x4pro" || !containsString([]string{"unknown", "international", "chinese"}, variant) ||
		!containsString([]string{"unknown", "stock", "crossink", "crosspoint"}, installed) || !received ||
		!versionOK || jsLen(version) > 80 || !addressOK {
		return nil, badRequest("Confira os dados do X4 Pro.")
	}
	if address != "" {
		origin, err := deviceAddress(address)
		if err != nil {
			return nil, err
		}
		p["address"] = origin
	}
	s, err := x.store.update(func(s map[string]any) (map[string]any, bool, error) {
		previous := s["profileUpdatedAt"]
		if err := checkRevision(map[string]any{"expectedUpdatedAt": expected}, map[string]any{"updatedAt": previous}); err != nil {
			return nil, false, err
		}
		next := cloneMap(s)
		next["profile"], next["profileUpdatedAt"] = p, nextRevision(previous)
		return next, true, nil
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{"profile": s["profile"], "updatedAt": s["profileUpdatedAt"]}, nil
}

func validFirmwareCatalog(catalog map[string]any) bool {
	releases := arrayValue(catalog["releases"])
	if len(releases) != 2 {
		return false
	}
	for _, raw := range releases {
		r := objectValue(raw)
		bytes, isInt := isInteger(r["bytes"])
		if !containsString([]string{"crossink", "crosspoint"}, stringValue(r["id"])) || r["model"] != "x4pro" ||
			!firmwareFile.MatchString(stringValue(r["file"])) || !firmwareSum.MatchString(stringValue(r["sha256"])) ||
			!isInt || bytes <= 0 || bytes > 16*1024*1024 {
			return false
		}
	}
	return true
}

func (x *xteinkLibrary) firmwareCatalog() map[string]any {
	raw, err := os.ReadFile(filepath.Join(x.folder, "firmware", "proveniencia.json"))
	if err == nil {
		var catalog map[string]any
		if json.Unmarshal(raw, &catalog) == nil && validFirmwareCatalog(catalog) {
			return catalog
		}
	}
	return x.bundled
}

func hashFile(file string) (string, error) {
	f, err := os.Open(file)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func (x *xteinkLibrary) python() string {
	return filepath.Join(x.app.cfg.AppRoot, ".tools", "xteink-venv", "bin", "python")
}

func (x *xteinkLibrary) conversion() bool {
	x.conversionOnce.Do(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		defer cancel()
		out, err := exec.CommandContext(ctx, x.python(), filepath.Join(x.app.cfg.AppRoot, "scripts", "xteink-prepare.py"), "--check").Output()
		var reply struct {
			Ready any `json:"ready"`
		}
		x.conversionReady = err == nil && json.Unmarshal(out, &reply) == nil && reply.Ready == true
	})
	return x.conversionReady
}

func (x *xteinkLibrary) info(context.Context) (map[string]any, error) {
	catalog := x.firmwareCatalog()
	releases := []any{}
	for _, raw := range arrayValue(catalog["releases"]) {
		release := cloneMap(objectValue(raw))
		sum, err := hashFile(filepath.Join(x.folder, "firmware", stringValue(release["file"])))
		release["ready"] = err == nil && sum == release["sha256"]
		release["downloadUrl"] = "/api/xteink/firmware/" + stringValue(release["id"])
		releases = append(releases, release)
	}
	return map[string]any{"checkedAt": catalog["checkedAt"], "releases": releases, "conversionReady": x.conversion(),
		"opds": x.publicURL + "/opds/epub", "localPortal": "http://127.0.0.1:4317/?dispositivo=xteink"}, nil
}

func (x *xteinkLibrary) serveFirmware(w http.ResponseWriter, r *http.Request, id string) error {
	info, err := x.info(r.Context())
	if err != nil {
		return err
	}
	for _, raw := range arrayValue(info["releases"]) {
		release := objectValue(raw)
		if release["id"] == id {
			if release["ready"] != true {
				break
			}
			return x.app.sendFile(w, r, filepath.Join(x.folder, "firmware", stringValue(release["file"])), true, "")
		}
	}
	x.app.sendJS(w, r, 404, map[string]string{"error": "Firmware ainda não preparado ou checksum divergente."})
	return nil
}

// deviceAddress mirrors xteink.mjs deviceAddress.
func deviceAddress(value any) (string, error) {
	text, ok := value.(string)
	if !ok || jsLen(text) > 240 {
		return "", badRequest("Informe o IP do leitor.")
	}
	text = strings.TrimSpace(text)
	raw := text
	if !strings.Contains(text, "://") {
		raw = "http://" + text
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" && u.Scheme == "http" {
		return "", badRequest("Informe o IP mostrado na tela Transferência de arquivos do leitor.")
	}
	host := u.Hostname()
	private := false
	if dottedIPv4.MatchString(host) {
		parts := strings.Split(host, ".")
		ip := make([]int, 4)
		valid := true
		for i, part := range parts {
			n, err := strconv.Atoi(part)
			if err != nil || n < 0 || n > 255 {
				valid = false
			}
			ip[i] = n
		}
		private = valid && (ip[0] == 10 || (ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31) || (ip[0] == 192 && ip[1] == 168))
	}
	path := u.EscapedPath()
	if path == "" {
		path = "/"
	}
	if u.Scheme != "http" || !private || u.User != nil || path != "/" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || strings.HasSuffix(raw, "#") {
		return "", badRequest("Use apenas o IP privado do leitor, por exemplo 192.168.4.1.")
	}
	origin := "http://" + host
	if port := u.Port(); port != "" && port != "80" {
		origin += ":" + strings.TrimLeft(port, "0")
	}
	return origin, nil
}

func checkDevice(info any) (map[string]any, error) {
	record := objectValue(info)
	version, ok := record["version"].(string)
	device := ""
	if truthy(record["device"]) {
		device = strings.ToLower(deviceName.ReplaceAllString(fmt.Sprint(record["device"]), ""))
	}
	if record == nil || !ok || (device != "x4pro" && device != "xteinkx4pro") {
		return nil, badRequest("A resposta não identifica um X4 Pro compatível. Nenhum arquivo foi enviado.")
	}
	units := []rune(version)
	if jsLen(version) > 80 {
		units = units[:80]
	}
	mode := record["mode"]
	if !truthy(mode) {
		mode = nil
	}
	return map[string]any{"model": "x4pro", "version": string(units), "mode": mode, "device": record["device"]}, nil
}

var deviceClient = &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error {
	return errors.New("redirect mode is set to error")
}}

func deviceRequest(ctx context.Context, method, target string, body io.Reader, contentType string, timeout time.Duration) (*http.Response, context.CancelFunc, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	req, err := http.NewRequestWithContext(ctx, method, target, body)
	if err != nil {
		cancel()
		return nil, nil, err
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	res, err := deviceClient.Do(req)
	if err != nil {
		cancel()
		return nil, nil, errors.New("fetch failed")
	}
	return res, cancel, nil
}

func deviceJSON(ctx context.Context, target string, timeout time.Duration) (int, any, error) {
	res, cancel, err := deviceRequest(ctx, http.MethodGet, target, nil, "", timeout)
	if err != nil {
		return 0, nil, err
	}
	defer cancel()
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return res.StatusCode, nil, nil
	}
	var value any
	if err := json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&value); err != nil {
		return res.StatusCode, nil, fmt.Errorf("Unexpected token in JSON from the reader")
	}
	return res.StatusCode, value, nil
}

func ok2xx(status int) bool { return status >= 200 && status <= 299 }

func (x *xteinkLibrary) probe(ctx context.Context, address any) (map[string]any, error) {
	if !x.localBridge {
		return nil, fail(409, "Abra o painel no Mac conectado à mesma rede do leitor. O homelab não alcança o ponto de acesso do Xteink.")
	}
	base, err := deviceAddress(address)
	if err != nil {
		return nil, err
	}
	status, value, err := deviceJSON(ctx, base+"/api/status", 6*time.Second)
	if err != nil {
		return nil, err
	}
	if !ok2xx(status) {
		return nil, badRequest("Abra Transferência de arquivos no leitor e confira o IP.")
	}
	return checkDevice(value)
}

func configureDeviceCatalog(ctx context.Context, address any, catalogURL string) (map[string]any, error) {
	base, err := deviceAddress(address)
	if err != nil {
		return nil, err
	}
	status, value, err := deviceJSON(ctx, base+"/api/status", 8*time.Second)
	if err != nil {
		return nil, err
	}
	if !ok2xx(status) {
		return nil, badRequest("O leitor não respondeu.")
	}
	if _, err := checkDevice(value); err != nil {
		return nil, err
	}
	status, value, err = deviceJSON(ctx, base+"/api/opds", 8*time.Second)
	if err != nil {
		return nil, err
	}
	if !ok2xx(status) {
		return nil, badRequest("Esta versão não permite adicionar catálogos pela rede. Use a configuração no cartão.")
	}
	existing, isArray := value.([]any)
	if !isArray {
		return nil, badRequest("Formato de catálogos não reconhecido.")
	}
	for _, server := range existing {
		if objectValue(server)["url"] == catalogURL {
			return map[string]any{"saved": true, "alreadyExists": true}, nil
		}
	}
	if len(existing) >= 8 {
		return nil, badRequest("O leitor já tem oito catálogos. Remova um pelo próprio leitor para continuar.")
	}
	payload, _ := jsMarshal(map[string]string{"name": "Minha biblioteca", "url": catalogURL})
	res, cancel, err := deviceRequest(ctx, http.MethodPost, base+"/api/opds", bytes.NewReader(payload), "application/json", 8*time.Second)
	if err != nil {
		return nil, err
	}
	defer cancel()
	res.Body.Close()
	if !ok2xx(res.StatusCode) {
		return nil, badRequest("O leitor não salvou o catálogo.")
	}
	return map[string]any{"saved": true, "alreadyExists": false}, nil
}

type xteinkFile struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Source string `json:"source"`
	Bytes  int64  `json:"bytes"`
	SHA256 string `json:"sha256"`
}

func (x *xteinkLibrary) files(ctx context.Context, value any) ([]xteinkFile, error) {
	ids, isArray := value.([]any)
	invalid := !isArray || len(ids) > 500
	for _, id := range ids {
		text, ok := id.(string)
		invalid = invalid || !ok || !libraryBookID.MatchString(text)
	}
	if invalid {
		return nil, badRequest("Seleção de livros inválida.")
	}
	books, err := x.app.enrichedBooks(ctx, true)
	if err != nil {
		return nil, err
	}
	files := []xteinkFile{}
	names := map[string]bool{}
	seen := map[string]bool{}
	var total int64
	for _, raw := range ids {
		id := raw.(string)
		if seen[id] {
			continue
		}
		seen[id] = true
		var epub catalogRecord
		if book := findBook(books, id); book != nil {
			files, _ := book["files"].([]catalogRecord)
			for _, file := range files {
				if strings.ToUpper(stringValue(file["format"])) == "EPUB" {
					epub = file
					break
				}
			}
		}
		if epub == nil {
			return nil, badRequest("Um dos livros selecionados não tem EPUB disponível.")
		}
		absolute, info := x.app.localFile(epub)
		if info == nil || info.Size() > 100*1024*1024 {
			return nil, badRequest("Arquivo ausente ou maior que 100 MB.")
		}
		sum, err := hashFile(absolute)
		if err != nil {
			return nil, err
		}
		if expected := stringValue(epub["sha256"]); expected != "" && sum != expected {
			return nil, badRequest("O arquivo do acervo não confere. Confira sua integridade antes de copiar.")
		}
		name := filepath.Base(stringValue(epub["path"]))
		if names[name] {
			name = id + " - " + name
		}
		names[name] = true
		files = append(files, xteinkFile{ID: id, Name: name, Source: absolute, Bytes: info.Size(), SHA256: sum})
		total += info.Size()
	}
	if total > 1536*1024*1024 {
		return nil, badRequest("Selecione até 1,5 GB por pacote.")
	}
	return files, nil
}

func jsSlice(text string, limit int) string {
	units := []rune(text)
	if len(units) > limit {
		units = units[:limit]
	}
	return string(units)
}

func (x *xteinkLibrary) start(ctx context.Context, raw any) (map[string]any, error) {
	if x.recoverErr != nil {
		return nil, x.recoverErr
	}
	if raw == nil {
		return nil, errors.New("Cannot read properties of null (reading 'kind')")
	}
	value := objectValue(raw)
	kind, _ := value["kind"].(string)
	if !containsString([]string{"bundle", "pdf", "wifi", "firmware"}, kind) {
		return nil, badRequest("Escolha como preparar os arquivos.")
	}
	jobs, err := x.jobs()
	if err != nil {
		return nil, err
	}
	active := 0
	for _, job := range jobs {
		if jobActive(job) {
			active++
		}
	}
	if active >= 4 {
		return nil, badRequest("Aguarde os preparos em andamento.")
	}
	files := []xteinkFile{}
	var sourcePath, sourceSum string
	bookTitle := ""
	if kind == "bundle" || kind == "wifi" {
		if files, err = x.files(ctx, value["bookIds"]); err != nil {
			return nil, err
		}
		if len(files) == 0 && !truthy(value["includeConfig"]) {
			return nil, badRequest("Selecione pelo menos um EPUB.")
		}
		if kind == "wifi" {
			if len(files) == 0 {
				return nil, badRequest("Selecione pelo menos um EPUB.")
			}
			if _, err := x.probe(ctx, value["address"]); err != nil {
				return nil, err
			}
		}
	}
	if kind == "pdf" {
		layout, _ := value["layout"].(string)
		mono, hasMono := value["monochrome"]
		monoText, _ := mono.(string)
		page, pageOK := isInteger(value["page"])
		if !containsString([]string{"fit", "width", "landscape"}, layout) || (hasMono && !containsString([]string{"text", "images"}, monoText)) ||
			!pageOK || page < 1 || page > 2000 {
			return nil, badRequest("Confira a página e o modo de conversão.")
		}
		books, err := x.app.enrichedBooks(ctx, true)
		if err != nil {
			return nil, err
		}
		book := findBook(books, stringValue(value["bookId"]))
		if _, isText := value["bookId"].(string); !isText {
			book = nil
		}
		var file catalogRecord
		if book != nil {
			list, _ := book["files"].([]catalogRecord)
			index, ok := isInteger(value["fileIndex"])
			if text, isText := value["fileIndex"].(string); isText {
				if parsed, err := strconv.Atoi(text); err == nil && strconv.Itoa(parsed) == text {
					index, ok = float64(parsed), true
				}
			}
			if ok && index >= 0 && index < float64(len(list)) {
				file = list[int(index)]
			}
		}
		if file == nil || file["format"] != "PDF" {
			return nil, badRequest("Selecione um PDF do catálogo.")
		}
		bookTitle = stringValue(book["title"])
		if !truthy(book["title"]) {
			bookTitle = "PDF"
		}
		absolute, info := x.app.localFile(file)
		if info == nil {
			return nil, badRequest("PDF não encontrado.")
		}
		if sourceSum, err = hashFile(absolute); err != nil {
			return nil, err
		}
		if expected := stringValue(file["sha256"]); expected != "" && expected != sourceSum {
			return nil, badRequest("O PDF não confere com o acervo.")
		}
		sourcePath = absolute
		if !x.conversion() {
			return nil, fail(503, "O conversor precisa ser preparado neste servidor.")
		}
	}
	preview := truthy(value["preview"])
	title := "Pacote para cartão"
	switch kind {
	case "firmware":
		title = "Conferir firmwares estáveis"
	case "pdf":
		title = "PDF: " + bookTitle
		if preview {
			title = "Amostra: " + bookTitle
		}
	case "wifi":
		title = "Envio por Wi-Fi"
	}
	filename := jsSlice(unsafeFilename.ReplaceAllString(bookTitle, " - "), 110) + ".xtc"
	if preview {
		filename = jsSlice(unsafeFilename.ReplaceAllString(bookTitle, " - "), 110) + " - amostra.xtc"
	}
	if kind == "bundle" {
		filename = "Minha biblioteca - X4 Pro.zip"
		if truthy(value["includeConfig"]) {
			filename = "Configuracao inicial - X4 Pro.zip"
		}
	}
	bookIDs := []string{}
	for _, file := range files {
		bookIDs = append(bookIDs, file.ID)
	}
	orNull := func(key string) any {
		if v, ok := value[key]; ok && v != nil {
			return v
		}
		return nil
	}
	layout := value["layout"]
	if !truthy(layout) {
		layout = nil
	}
	monochrome := value["monochrome"]
	if !truthy(monochrome) {
		monochrome = "text"
	}
	bookID := value["bookId"]
	if !truthy(bookID) {
		bookID = nil
	}
	job := map[string]any{
		"id": randomUUID(), "kind": kind, "title": title, "status": "queued", "done": 0, "total": len(files),
		"createdAt": isoTime(time.Now()), "bookIds": bookIDs, "bookId": bookID, "filename": filename, "preview": preview,
		"fileIndex": orNull("fileIndex"), "page": orNull("page"), "layout": layout, "crop": value["crop"] != false,
		"monochrome": monochrome, "includeConfig": truthy(value["includeConfig"]),
	}
	if _, err := x.store.update(func(s map[string]any) (map[string]any, bool, error) {
		previous := arrayValue(s["jobs"])
		next := cloneMap(s)
		next["jobs"] = append([]any{job}, previous[:min(len(previous), 39)]...)
		return next, true, nil
	}); err != nil {
		return nil, err
	}
	snapshot, _ := jsMarshal(job)
	var reply map[string]any
	_ = json.Unmarshal(snapshot, &reply)
	id := job["id"].(string)
	runCtx, cancel := context.WithCancel(context.Background())
	x.mu.Lock()
	x.controllers[id] = cancel
	queue := x.queue
	x.mu.Unlock()
	task := func() {
		defer func() {
			x.mu.Lock()
			delete(x.controllers, id)
			x.mu.Unlock()
			cancel()
		}()
		x.run(runCtx, job, value, files, sourcePath, sourceSum)
	}
	if queue != nil {
		queue <- task
	} else {
		cancel()
	}
	return reply, nil
}

func (x *xteinkLibrary) change(id string, patch map[string]any) {
	_, _ = x.store.update(func(s map[string]any) (map[string]any, bool, error) {
		jobs := []any{}
		for _, job := range arrayValue(s["jobs"]) {
			if record := objectValue(job); record["id"] == id {
				next := cloneMap(record)
				for key, value := range patch {
					next[key] = value
				}
				job = next
			}
			jobs = append(jobs, job)
		}
		next := cloneMap(s)
		next["jobs"] = jobs
		return next, true, nil
	})
}

func (x *xteinkLibrary) run(ctx context.Context, job, value map[string]any, files []xteinkFile, sourcePath, sourceSum string) {
	id := job["id"].(string)
	kind := job["kind"].(string)
	err := func() error {
		if ctx.Err() != nil {
			return errors.New("Preparo cancelado.")
		}
		x.change(id, map[string]any{"status": "running"})
		if err := os.MkdirAll(x.folder, 0o700); err != nil {
			return err
		}
		switch kind {
		case "firmware":
			result, err := x.refreshFirmware(ctx)
			if err != nil {
				return err
			}
			names := []string{}
			for _, release := range result["releases"].([]map[string]any) {
				names = append(names, stringValue(release["name"])+" "+stringValue(release["version"]))
			}
			x.change(id, map[string]any{"status": "complete", "result": result, "done": 2, "total": 2,
				"message": strings.Join(names, " · ") + " — SHA-256 e ESP32-S3 conferidos"})
			return nil
		case "wifi":
			result, err := sendDeviceFiles(ctx, value["address"], files, func(done, total int, message string) {
				x.change(id, map[string]any{"done": done, "total": total, "message": message})
			})
			if err != nil {
				return err
			}
			x.change(id, map[string]any{"status": "complete", "result": result, "done": len(files)})
			return nil
		}
		extension := ".xtc"
		if kind == "bundle" {
			extension = ".zip"
		}
		output := filepath.Join(x.folder, id+extension)
		page := value["page"]
		if !truthy(page) {
			page = 1
		}
		layout := value["layout"]
		if !truthy(layout) {
			layout = "fit"
		}
		monochrome := value["monochrome"]
		if !truthy(monochrome) {
			monochrome = "text"
		}
		input := map[string]any{
			"kind": kind, "files": files, "output": output, "page": page, "preview": truthy(value["preview"]),
			"layout": layout, "crop": value["crop"] != false, "monochrome": monochrome,
			"previewImage": filepath.Join(x.folder, id+".png"), "report": filepath.Join(x.folder, id+".json"),
			"instructions": xteinkInstructions + x.publicURL + "\nOPDS: " + x.publicURL + "/opds/epub\nNo leitor: comparação por conteúdo (Binary), servidor personalizado e sincronização ao trocar de aparelho. A posição Web ↔ Xteink é aproximada ao capítulo. PDFs em XTC são páginas fixas e têm progresso separado.\n\nFirmware: use somente o arquivo X4 Pro/ESP32-S3 correspondente; identifique a variante quando receber o aparelho. Nenhum firmware é gravado por este pacote.\n",
		}
		if sourcePath != "" {
			input["source"], input["sourceSha256"] = sourcePath, sourceSum
		}
		if truthy(value["includeConfig"]) {
			config, err := ReadConfig(x.app.cfg.SyncConfigFile)
			if err != nil {
				return err
			}
			input["configuration"] = map[string]any{
				"koreader.json": map[string]any{"cfgVersion": 2, "username": config.Username, "password": config.Password,
					"serverUrl": x.publicURL, "matchMethod": 1, "sendMetadata": false, "syncBehavior": 0},
				"opds.json": map[string]any{"servers": []any{map[string]any{"name": "Minha biblioteca", "url": x.publicURL + "/opds/epub",
					"username": "", "password": "", "filenameFormat": "author_title"}}},
			}
		}
		plan := filepath.Join(x.folder, id+"-plan.json")
		data, err := jsMarshal(input)
		if err != nil {
			return err
		}
		if err := os.WriteFile(plan, data, 0o600); err != nil {
			return err
		}
		runErr := x.prepare(ctx, id, plan)
		_ = os.Remove(plan)
		if runErr != nil {
			return runErr
		}
		result := map[string]any{}
		if kind == "pdf" {
			raw, err := os.ReadFile(filepath.Join(x.folder, id+".json"))
			if err != nil {
				return err
			}
			if err := json.Unmarshal(raw, &result); err != nil {
				return fmt.Errorf("Unexpected token in JSON report")
			}
		}
		info, err := os.Stat(output)
		if err != nil {
			return err
		}
		done := result["sourcePages"]
		if kind == "bundle" {
			done = len(files)
		}
		var previewURL any
		if kind == "pdf" {
			previewURL = "/api/xteink/jobs/" + id + "/preview"
		}
		x.change(id, map[string]any{"status": "complete", "done": done, "result": result, "bytes": info.Size(),
			"downloadUrl": "/api/xteink/jobs/" + id + "/file", "previewUrl": previewURL})
		return nil
	}()
	if err != nil {
		if ctx.Err() != nil {
			x.change(id, map[string]any{"status": "cancelled", "error": "Preparo cancelado."})
			return
		}
		x.change(id, map[string]any{"status": "failed", "error": jsSlice(err.Error(), 600)})
	}
}

func (x *xteinkLibrary) prepare(ctx context.Context, id, plan string) error {
	cmd := exec.CommandContext(ctx, x.python(), filepath.Join(x.app.cfg.AppRoot, "scripts", "xteink-prepare.py"), plan)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	stderr := &tailWriter{limit: 1800}
	cmd.Stderr = stderr
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("spawn %s ENOENT", x.python())
	}
	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 64*1024), 1<<20)
	for scanner.Scan() {
		var progress map[string]any
		if json.Unmarshal(scanner.Bytes(), &progress) == nil && progress != nil {
			x.change(id, map[string]any{"done": progress["done"], "total": progress["total"]})
		}
	}
	if err := cmd.Wait(); err != nil {
		if ctx.Err() != nil {
			return errors.New("The operation was aborted")
		}
		if message := stderr.tail(1800); message != "" {
			return errors.New(message)
		}
		return errors.New("Não foi possível preparar o arquivo.")
	}
	return nil
}

func (x *xteinkLibrary) output(id, kind string) (string, string, error) {
	if !xteinkJobID.MatchString(id) {
		return "", "", fail(404, "Preparo não encontrado.")
	}
	jobs, err := x.jobs()
	if err != nil {
		return "", "", err
	}
	job := findJob(jobs, id)
	if job == nil || job["status"] != "complete" || (job["kind"] != "bundle" && job["kind"] != "pdf") {
		return "", "", fail(404, "O arquivo ainda não está pronto.")
	}
	if kind == "preview" && job["kind"] != "pdf" {
		return "", "", fail(404, "Amostra indisponível.")
	}
	suffix := ".xtc"
	switch {
	case kind == "preview":
		suffix = ".png"
	case job["kind"] == "bundle":
		suffix = ".zip"
	}
	return filepath.Join(x.folder, id+suffix), stringValue(job["filename"]), nil
}

func (x *xteinkLibrary) remove(id string) (map[string]any, error) {
	if !xteinkJobID.MatchString(id) {
		return nil, fail(404, "Preparo não encontrado.")
	}
	jobs, err := x.jobs()
	if err != nil {
		return nil, err
	}
	job := findJob(jobs, id)
	if job == nil {
		return nil, fail(404, "Preparo não encontrado.")
	}
	if jobActive(job) {
		return nil, fail(409, "Cancele o preparo e aguarde antes de removê-lo.")
	}
	for _, suffix := range []string{".zip", ".zip.part", ".xtc", ".xtc.part", ".png", ".json", "-plan.json"} {
		if err := os.Remove(filepath.Join(x.folder, id+suffix)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
	}
	if _, err := x.store.update(func(s map[string]any) (map[string]any, bool, error) {
		kept := []any{}
		for _, job := range arrayValue(s["jobs"]) {
			if objectValue(job)["id"] != id {
				kept = append(kept, job)
			}
		}
		next := cloneMap(s)
		next["jobs"] = kept
		return next, true, nil
	}); err != nil {
		return nil, err
	}
	return map[string]any{"removed": true}, nil
}

func (x *xteinkLibrary) cancel(id string) map[string]any {
	x.mu.Lock()
	cancel := x.controllers[id]
	x.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	return map[string]any{"cancelled": true}
}

func listedNames(value any) []any {
	if list, ok := value.([]any); ok {
		return list
	}
	return arrayValue(objectValue(value)["files"])
}

// sendDeviceFiles mirrors xteink.mjs sendDeviceFiles.
func sendDeviceFiles(ctx context.Context, address any, files []xteinkFile, onProgress func(int, int, string)) (map[string]any, error) {
	base, err := deviceAddress(address)
	if err != nil {
		return nil, err
	}
	const timeout = 90 * time.Second
	status, value, err := deviceJSON(ctx, base+"/api/status", timeout)
	if err != nil {
		return nil, err
	}
	if !ok2xx(status) {
		return nil, badRequest("O leitor não respondeu. Abra Transferência de arquivos e confira o IP.")
	}
	device, err := checkDevice(value)
	if err != nil {
		return nil, err
	}
	status, root, err := deviceJSON(ctx, base+"/api/files?path=%2F", timeout)
	if err != nil {
		return nil, err
	}
	if !ok2xx(status) {
		return nil, badRequest("Não foi possível listar o cartão do leitor.")
	}
	found := false
	for _, entry := range listedNames(root) {
		record := objectValue(entry)
		if record["name"] == "Biblioteca" && truthy(record["isDirectory"]) {
			found = true
		}
	}
	if !found {
		form := url.Values{"name": {"Biblioteca"}, "path": {"/"}}
		res, cancel, err := deviceRequest(ctx, http.MethodPost, base+"/mkdir", strings.NewReader(form.Encode()), "application/x-www-form-urlencoded", timeout)
		if err != nil {
			return nil, err
		}
		res.Body.Close()
		cancel()
		if !ok2xx(res.StatusCode) {
			return nil, badRequest("Não foi possível criar a pasta Biblioteca.")
		}
	}
	status, listed, err := deviceJSON(ctx, base+"/api/files?path=%2FBiblioteca", timeout)
	if err != nil {
		return nil, err
	}
	if !ok2xx(status) {
		return nil, badRequest("Não foi possível listar Biblioteca no cartão.")
	}
	existing := map[string]bool{}
	for _, entry := range listedNames(listed) {
		existing[fmt.Sprint(objectValue(entry)["name"])] = true
	}
	sent, skipped := 0, 0
	for index, file := range files {
		if file.Name == "" || unsafeUpload.MatchString(file.Name) {
			return nil, badRequest("Nome de arquivo inválido.")
		}
		if existing[file.Name] {
			skipped++
			onProgress(index+1, len(files), "Já existia: "+file.Name)
			continue
		}
		data, err := os.ReadFile(file.Source)
		if err != nil {
			return nil, err
		}
		sum := sha256.Sum256(data)
		digest := hex.EncodeToString(sum[:])
		if file.SHA256 != "" && digest != file.SHA256 {
			return nil, badRequest("O arquivo mudou antes da transferência.")
		}
		var body bytes.Buffer
		writer := multipart.NewWriter(&body)
		part, err := writer.CreateFormFile("file", file.Name)
		if err != nil {
			return nil, err
		}
		_, _ = part.Write(data)
		_ = writer.Close()
		res, cancel, err := deviceRequest(ctx, http.MethodPost, base+"/upload?path=%2FBiblioteca", &body, writer.FormDataContentType(), timeout)
		if err != nil {
			return nil, err
		}
		res.Body.Close()
		cancel()
		if !ok2xx(res.StatusCode) {
			return nil, badRequest("O leitor não concluiu " + file.Name + ". Confira o cartão antes de tentar novamente.")
		}
		res, cancel, err = deviceRequest(ctx, http.MethodGet, base+"/download?path="+encodeComponent("/Biblioteca/"+file.Name), nil, "", timeout)
		if err != nil {
			return nil, err
		}
		if !ok2xx(res.StatusCode) {
			res.Body.Close()
			cancel()
			return nil, badRequest("Arquivo enviado, mas a conferência no leitor falhou: " + file.Name)
		}
		actual := sha256.New()
		_, copyErr := io.Copy(actual, res.Body)
		res.Body.Close()
		cancel()
		if copyErr != nil {
			return nil, copyErr
		}
		if hex.EncodeToString(actual.Sum(nil)) != digest {
			return nil, badRequest("A cópia no leitor não confere: " + file.Name)
		}
		sent++
		existing[file.Name] = true
		onProgress(index+1, len(files), "Conferido: "+file.Name)
	}
	return map[string]any{"device": device, "sent": sent, "skipped": skipped, "verified": sent}, nil
}

var firmwareRepos = map[string]string{"crossink": "uxjulia/CrossInk", "crosspoint": "crosspoint-reader/crosspoint-reader"}

// githubAPI is replaced by tests.
var githubAPI = "https://api.github.com"

func (x *xteinkLibrary) selectFirmwareRelease(id string, release map[string]any) (map[string]any, error) {
	var base map[string]any
	for _, raw := range arrayValue(x.bundled["releases"]) {
		if record := objectValue(raw); record["id"] == id {
			base = record
		}
	}
	tag, _ := release["tag_name"].(string)
	if base == nil || truthy(release["prerelease"]) || truthy(release["draft"]) || !stableTag.MatchString(tag) {
		return nil, badRequest("A fonte não anunciou uma versão estável compatível.")
	}
	pattern := regexp.MustCompile(`^firmware-x4pro\.bin$`)
	if id == "crossink" {
		pattern = regexp.MustCompile(`^firmware-x4-pro-v\d+\.\d+\.\d+\.bin$`)
	}
	var asset map[string]any
	for _, raw := range arrayValue(release["assets"]) {
		if record := objectValue(raw); pattern.MatchString(stringValue(record["name"])) {
			asset = record
			break
		}
	}
	repo := firmwareRepos[id]
	size, sizeOK := isInteger(asset["size"])
	if asset == nil || !assetDigest.MatchString(stringValue(asset["digest"])) || !sizeOK || size <= 0 || size > 16*1024*1024 ||
		!strings.HasPrefix(stringValue(asset["browser_download_url"]), "https://github.com/"+repo+"/releases/download/") {
		return nil, badRequest("A versão não publicou um arquivo X4 Pro com checksum verificável. A versão anterior foi mantida.")
	}
	result := cloneMap(base)
	result["version"], result["publishedAt"] = tag, release["published_at"]
	result["releaseUrl"] = "https://github.com/" + repo + "/releases/tag/" + tag
	result["url"], result["assetFile"] = asset["browser_download_url"], asset["name"]
	result["file"] = id + "-" + tag + "-x4pro.bin"
	result["sha256"], result["bytes"] = strings.TrimPrefix(stringValue(asset["digest"]), "sha256:"), size
	return result, nil
}

func (x *xteinkLibrary) refreshFirmware(ctx context.Context) (map[string]any, error) {
	folder := filepath.Join(x.folder, "firmware")
	if err := os.MkdirAll(folder, 0o755); err != nil {
		return nil, err
	}
	client := &http.Client{}
	releases := []map[string]any{}
	for _, id := range []string{"crossink", "crosspoint"} {
		request, cancel := context.WithTimeout(ctx, 20*time.Second)
		req, _ := http.NewRequestWithContext(request, http.MethodGet, githubAPI+"/repos/"+firmwareRepos[id]+"/releases/latest", nil)
		req.Header.Set("Accept", "application/vnd.github+json")
		res, err := client.Do(req)
		if err != nil {
			cancel()
			return nil, errors.New("fetch failed")
		}
		var latest map[string]any
		decodeErr := json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&latest)
		res.Body.Close()
		cancel()
		if !ok2xx(res.StatusCode) {
			return nil, badRequest("Não foi possível consultar o GitHub. Os firmwares já preparados continuam disponíveis.")
		}
		if decodeErr != nil {
			return nil, errors.New("Unexpected token in JSON from GitHub")
		}
		release, err := x.selectFirmwareRelease(id, latest)
		if err != nil {
			return nil, err
		}
		target := filepath.Join(folder, stringValue(release["file"]))
		if sum, err := hashFile(target); err != nil || sum != release["sha256"] {
			if err := downloadFirmware(ctx, release, target); err != nil {
				return nil, err
			}
		}
		releases = append(releases, release)
	}
	catalog := map[string]any{"checkedAt": time.Now().UTC().Format("2006-01-02"), "releases": releases}
	file := filepath.Join(folder, "proveniencia.json")
	if err := writeJSONFile(file, catalog); err != nil {
		return nil, err
	}
	summary := []map[string]any{}
	for _, release := range releases {
		summary = append(summary, map[string]any{"name": release["name"], "version": release["version"]})
	}
	return map[string]any{"releases": summary, "verified": true}, nil
}

func downloadFirmware(ctx context.Context, release map[string]any, target string) error {
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, stringValue(release["url"]), nil)
	if err != nil {
		return err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return errors.New("fetch failed")
	}
	defer res.Body.Close()
	if !ok2xx(res.StatusCode) {
		return badRequest("O download oficial não concluiu.")
	}
	expected := int64(release["bytes"].(float64))
	data, err := io.ReadAll(io.LimitReader(res.Body, expected+1))
	if err != nil {
		return err
	}
	if int64(len(data)) > expected {
		return badRequest("Tamanho do firmware divergente.")
	}
	sum := sha256.Sum256(data)
	if int64(len(data)) != expected || len(data) < 14 || data[0] != 0xe9 || binary.LittleEndian.Uint16(data[12:14]) != 9 ||
		hex.EncodeToString(sum[:]) != release["sha256"] {
		return badRequest("Checksum do firmware divergente. A versão preparada anteriormente foi mantida.")
	}
	if err := os.WriteFile(target+".tmp", data, 0o644); err != nil {
		return err
	}
	return os.Rename(target+".tmp", target)
}

var _ = net.ParseIP
