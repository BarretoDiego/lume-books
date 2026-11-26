package kosync

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"
)

var readerChoices = map[string][]string{
	"theme":   {"paper", "sepia", "night", "forest", "custom"},
	"font":    {"lora", "sans", "georgia", "times", "verdana", "mono", "publisher"},
	"align":   {"left", "justify"},
	"flow":    {"paginated", "scrolled-doc"},
	"columns": {"auto", "single", "double"},
	"effect":  {"slide", "fade", "none"},
}

var readerRanges = map[string][2]float64{
	"fontSize": {12, 40}, "lineHeight": {1.2, 2.5}, "letterSpacing": {-0.5, 3}, "wordSpacing": {0, 8},
	"paragraphSpacing": {0, 2}, "margin": {8, 100}, "width": {480, 1600}, "brightness": {60, 120},
}

var (
	readerColor      = regexp.MustCompile(`(?i)^#[\da-f]{6}$`)
	readerCFI        = regexp.MustCompile(`(?s)^epubcfi\(/\d+/.+\)$`)
	annotationID     = regexp.MustCompile(`^[\w-]{8,80}$`)
	readerBackupKey  = regexp.MustCompile(`^(.+):([a-f\d]{64})$`)
	readerMutationID = regexp.MustCompile(`^[\w-]{16,80}$`)
)

func readerDefaultSettings() map[string]any {
	var defaults map[string]any
	_ = json.Unmarshal(readerDefaults, &defaults)
	return defaults
}

func badRequest(message string) error { return fail(400, message) }

func sortedKeys(value map[string]any) []string {
	keys := make([]string, 0, len(value))
	for key := range value {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

func jsText(value any, limit int, name string) (string, error) {
	text, ok := value.(string)
	if !ok || jsLen(text) > limit || strings.ContainsRune(text, 0) {
		return "", badRequest(name + " inválido.")
	}
	return text, nil
}

func readerPosition(value any) (string, error) {
	text, err := jsText(value, 4096, "Posição")
	if err != nil {
		return "", err
	}
	if !readerCFI.MatchString(text) {
		return "", badRequest("Posição EPUB inválida.")
	}
	return text, nil
}

func isInteger(value any) (float64, bool) {
	number, ok := value.(float64)
	return number, ok && !math.IsInf(number, 0) && math.Trunc(number) == number
}

func validateReaderSettings(value any) (map[string]any, error) {
	record, ok := value.(map[string]any)
	if !ok {
		return nil, badRequest("Ajustes de leitura inválidos.")
	}
	defaults := readerDefaultSettings()
	result := map[string]any{}
	for _, key := range sortedKeys(record) {
		setting := record[key]
		if _, known := defaults[key]; !known {
			return nil, badRequest("Ajuste de leitura desconhecido.")
		}
		if choices, ok := readerChoices[key]; ok {
			text, _ := setting.(string)
			if !containsString(choices, text) || setting == nil {
				return nil, badRequest(fmt.Sprintf("Opção inválida: %s.", key))
			}
		} else if limits, ok := readerRanges[key]; ok {
			number, isNumber := setting.(float64)
			if !isNumber || number < limits[0] || number > limits[1] {
				return nil, badRequest(fmt.Sprintf("Valor fora do intervalo: %s.", key))
			}
		} else if key == "hyphenate" || key == "indent" {
			if _, isBool := setting.(bool); !isBool {
				return nil, badRequest(fmt.Sprintf("Opção inválida: %s.", key))
			}
		} else if text, isText := setting.(string); !isText || !readerColor.MatchString(text) {
			return nil, badRequest("Escolha uma cor válida.")
		}
		result[key] = setting
	}
	return result, nil
}

func validateReaderPosition(value any) (map[string]any, error) {
	record, ok := value.(map[string]any)
	if !ok {
		return nil, badRequest("Posição de leitura inválida.")
	}
	percentage, isNumber := record["percentage"].(float64)
	if !isNumber || percentage < 0 || percentage > 1 {
		return nil, badRequest("Progresso de leitura inválido.")
	}
	result := map[string]any{}
	if spine := record["spineIndex"]; spine != nil {
		number, ok := isInteger(spine)
		if !ok || number < 0 || number > 20000 {
			return nil, badRequest("Capítulo inválido.")
		}
		result["spineIndex"] = number
	}
	if offset := record["charOffset"]; offset != nil {
		number, ok := isInteger(offset)
		if !ok || number < 0 || number > 5000000 {
			return nil, badRequest("Posição textual inválida.")
		}
		result["charOffset"] = number
	}
	cfi, err := readerPosition(record["cfi"])
	if err != nil {
		return nil, err
	}
	href, err := jsText(record["href"], 2048, "Capítulo")
	if err != nil {
		return nil, err
	}
	chapter, err := jsText(record["chapter"], 300, "Nome do capítulo")
	if err != nil {
		return nil, err
	}
	result["cfi"], result["href"], result["chapter"], result["percentage"] = cfi, href, chapter, percentage
	return result, nil
}

func orEmpty(value any) any {
	if !truthy(value) {
		return ""
	}
	return value
}

func validateAnnotation(value any) (map[string]any, error) {
	record, ok := value.(map[string]any)
	kind, _ := record["type"].(string)
	if !ok || (kind != "bookmark" && kind != "highlight") {
		return nil, badRequest("Anotação inválida.")
	}
	id, ok := record["id"].(string)
	if !ok || !annotationID.MatchString(id) {
		return nil, badRequest("Identificador de anotação inválido.")
	}
	cfi, err := readerPosition(record["cfi"])
	if err != nil {
		return nil, err
	}
	label, err := jsText(record["label"], 300, "Título")
	if err != nil {
		return nil, err
	}
	text, err := jsText(orEmpty(record["text"]), 4000, "Trecho")
	if err != nil {
		return nil, err
	}
	note, err := jsText(orEmpty(record["note"]), 5000, "Nota")
	if err != nil {
		return nil, err
	}
	color := record["color"]
	if !truthy(color) {
		color = "yellow"
	}
	if text, _ := color.(string); !containsString([]string{"yellow", "green", "blue", "pink"}, text) {
		return nil, badRequest("Cor de destaque inválida.")
	}
	return map[string]any{"id": id, "type": kind, "cfi": cfi, "label": label, "text": text, "note": note, "color": color}, nil
}

// checkRevision mirrors state.mjs checkRevision.
func checkRevision(value map[string]any, current map[string]any) error {
	if id, present := value["clientMutationId"]; present && id != nil {
		text, ok := id.(string)
		if !ok || !readerMutationID.MatchString(text) {
			return badRequest("Identificador de alteração inválido.")
		}
	} else if present {
		return badRequest("Identificador de alteração inválido.")
	}
	if expected, present := value["expectedUpdatedAt"]; present {
		var actual any
		if current != nil {
			actual = current["updatedAt"]
		}
		if !equalLibraryRevision(expected, actual) {
			var snapshot any
			if current != nil {
				snapshot = current
			}
			return &httpError{status: 409, message: libraryRevisionConflict, current: snapshot, hasCurrent: true}
		}
	}
	return nil
}

// nextRevision returns max(now, previous+1ms) as an ISO timestamp.
func nextRevision(previous any) string {
	now := time.Now().UTC().Truncate(time.Millisecond)
	if text, ok := previous.(string); ok {
		if date, err := parseJSDate(text); err == nil {
			if after := date.Add(time.Millisecond); after.After(now) {
				now = after
			}
		}
	}
	return isoTime(now)
}

func parseJSDate(text string) (time.Time, error) {
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02T15:04:05.000Z07:00", "2006-01-02T15:04:05", "2006-01-02"} {
		if date, err := time.Parse(layout, text); err == nil {
			return date, nil
		}
	}
	return time.Time{}, fmt.Errorf("invalid date")
}

func mutationOf(value map[string]any) string {
	id, _ := value["clientMutationId"].(string)
	return id
}

func (a *App) readerState() (map[string]any, error) { return a.reader.read() }

func (a *App) readerGet(id, fileKey string) (map[string]any, error) {
	state, err := a.readerState()
	if err != nil {
		return nil, err
	}
	stored := state["settings"]
	if !truthy(stored) {
		stored = map[string]any{}
	}
	valid, err := validateReaderSettings(stored)
	if err != nil {
		return nil, err
	}
	settings := readerDefaultSettings()
	for key, value := range valid {
		settings[key] = value
	}
	books, _ := state["books"].(map[string]any)
	reading := books[id+":"+fileKey]
	if !truthy(reading) {
		reading = map[string]any{"position": nil, "annotations": []any{}}
	}
	updated := state["settingsUpdatedAt"]
	if !truthy(updated) {
		updated = nil
	}
	return map[string]any{"settings": settings, "reading": reading, "fileKey": fileKey, "settingsUpdatedAt": updated}, nil
}

func (a *App) readerBackup() (map[string]any, error) {
	state, err := a.readerState()
	if err != nil {
		return nil, err
	}
	settings := readerDefaultSettings()
	if stored, ok := state["settings"].(map[string]any); ok {
		for key, value := range stored {
			settings[key] = value
		}
	}
	result := cloneMap(state)
	result["source"], result["settings"] = "biblioteca-reader", settings
	return result, nil
}

func (a *App) serveReaderSettings(w http.ResponseWriter, r *http.Request) error {
	value, err := readBody(r, 1<<20)
	if err != nil {
		return err
	}
	body, ok := value.(map[string]any)
	if !ok {
		return fmt.Errorf("Cannot destructure the reader settings body.")
	}
	patch := cloneMap(body)
	metadata := map[string]any{}
	if expected, present := patch["expectedUpdatedAt"]; present {
		metadata["expectedUpdatedAt"] = expected
	}
	if id, present := patch["clientMutationId"]; present {
		metadata["clientMutationId"] = id
	}
	delete(patch, "expectedUpdatedAt")
	delete(patch, "clientMutationId")
	valid, err := validateReaderSettings(patch)
	if err != nil {
		return err
	}
	state, err := a.reader.update(func(state map[string]any) (map[string]any, bool, error) {
		if id := mutationOf(metadata); id != "" && state["settingsLastMutationId"] == id {
			return state, false, nil
		}
		previous := state["settingsUpdatedAt"]
		if !truthy(previous) {
			previous = nil
		}
		if err := checkRevision(metadata, map[string]any{"updatedAt": previous}); err != nil {
			return nil, false, err
		}
		next := cloneMap(state)
		settings := readerDefaultSettings()
		if stored, ok := state["settings"].(map[string]any); ok {
			for key, value := range stored {
				settings[key] = value
			}
		}
		for key, value := range valid {
			settings[key] = value
		}
		next["source"], next["settings"] = "biblioteca-reader", settings
		next["settingsUpdatedAt"] = nextRevision(state["settingsUpdatedAt"])
		if id := mutationOf(metadata); id != "" {
			next["settingsLastMutationId"] = id
		}
		return next, true, nil
	})
	if err != nil {
		return err
	}
	a.sendJS(w, r, 200, map[string]any{"savedAt": state["settingsUpdatedAt"]})
	return nil
}

func (a *App) serveReaderRestore(w http.ResponseWriter, r *http.Request) error {
	value, err := readBody(r, 20*1024*1024)
	if err != nil {
		return err
	}
	books, err := a.books()
	if err != nil {
		return err
	}
	ids := map[string]bool{}
	for _, book := range books {
		ids[stringValue(book["id"])] = true
	}
	record, ok := value.(map[string]any)
	stored, booksOK := record["books"].(map[string]any)
	if !ok || record["version"] != float64(1) || record["source"] != "biblioteca-reader" || !booksOK {
		return badRequest("Este arquivo não é um backup do leitor.")
	}
	valid, err := validateReaderSettings(record["settings"])
	if err != nil {
		return err
	}
	settings := readerDefaultSettings()
	for key, value := range valid {
		settings[key] = value
	}
	if len(stored) > len(ids)*10 {
		return badRequest("O backup possui arquivos demais.")
	}
	restored := map[string]any{}
	for _, key := range sortedKeys(stored) {
		entry, isObject := stored[key].(map[string]any)
		annotations, isArray := entry["annotations"].([]any)
		match := readerBackupKey.FindStringSubmatch(key)
		if match == nil || !libraryBookID.MatchString(match[1]) || !ids[match[1]] || !isObject || !isArray || len(annotations) > 1000 {
			return badRequest("O backup possui uma leitura inválida.")
		}
		var position any
		if truthy(entry["position"]) {
			if position, err = validateReaderPosition(entry["position"]); err != nil {
				return err
			}
		}
		validated := []any{}
		for _, annotation := range annotations {
			item, err := validateAnnotation(annotation)
			if err != nil {
				return err
			}
			validated = append(validated, item)
		}
		restored[key] = map[string]any{"bookId": match[1], "fileKey": match[2], "position": position, "annotations": validated}
	}
	state, err := a.reader.update(func(map[string]any) (map[string]any, bool, error) {
		return map[string]any{"version": float64(1), "source": "biblioteca-reader", "settings": settings, "books": restored}, true, nil
	})
	if err != nil {
		return err
	}
	a.sendJS(w, r, 200, map[string]any{"savedAt": state["updatedAt"]})
	return nil
}

func (a *App) serveReaderBook(w http.ResponseWriter, r *http.Request, route string) error {
	id, err := decodeComponent(strings.TrimPrefix(route, "/api/reader/books/"))
	if err != nil {
		return err
	}
	books, err := a.enrichedBooks(r.Context(), true)
	if err != nil {
		return err
	}
	file := bookFile(findBook(books, id), r)
	if file == nil || file["format"] != "EPUB" {
		a.sendJS(w, r, 404, map[string]string{"error": "EPUB local não encontrado para leitura."})
		return nil
	}
	fileKey := readerFileKey(file, a.manifestItem(id, file))
	document := func() (string, error) {
		absolute, info := a.localFile(file)
		if info == nil {
			return "", fmt.Errorf("Cannot read properties of null (reading 'absolutePath')")
		}
		digests, err := a.digests(absolute)
		return digests.Content, err
	}
	if r.Method == http.MethodGet {
		doc, err := document()
		if err != nil {
			return err
		}
		result, err := a.readerGet(id, fileKey)
		if err != nil {
			return err
		}
		if result["shared"], err = a.syncProgress(doc); err != nil {
			return err
		}
		a.sendJS(w, r, 200, result)
		return nil
	}
	if r.URL.Query().Get("fileKey") != fileKey {
		a.sendJS(w, r, 409, map[string]string{"error": "O arquivo mudou. Feche e abra o leitor novamente."})
		return nil
	}
	value, err := readBody(r, 1<<20)
	if err != nil {
		return err
	}
	if value == nil {
		return fmt.Errorf("Cannot read properties of null (reading 'type')")
	}
	action, _ := value.(map[string]any)
	_, expectsShared := action["expectedSharedTimestamp"]
	share := action != nil && action["type"] == "position" && action["share"] == true
	if share && expectsShared {
		doc, err := document()
		if err != nil {
			return err
		}
		raw, err := a.progress.Get(doc)
		if err != nil {
			return err
		}
		var current map[string]any
		_ = json.Unmarshal(raw, &current)
		var timestamp any
		if current != nil {
			timestamp = current["timestamp"]
		}
		repeated := mutationOf(action) != "" && current != nil && current["lastMutationId"] == mutationOf(action)
		if !repeated && !equalLibraryRevision(action["expectedSharedTimestamp"], timestamp) {
			reading, err := a.readerGet(id, fileKey)
			if err != nil {
				return err
			}
			snapshot := cloneMap(objectValue(reading["reading"]))
			snapshot["sharedTimestamp"] = timestamp
			return &httpError{status: 409, message: "O progresso mudou em outro aparelho. Revise antes de sincronizar.", current: snapshot, hasCurrent: true}
		}
	}
	state, err := a.readerChange(id, fileKey, value)
	if err != nil {
		return err
	}
	key := id + ":" + fileKey
	reading := objectValue(state["books"])[key]
	result := map[string]any{"savedAt": objectValue(reading)["updatedAt"], "reading": reading}
	position := objectValue(action["value"])
	if spine, ok := isInteger(position["spineIndex"]); share && ok {
		doc, err := document()
		if err != nil {
			return err
		}
		data := map[string]any{"document": doc, "progress": fmt.Sprintf("/body/DocFragment[%.0f]/body", spine+1),
			"percentage": position["percentage"], "device": "Leitor web", "device_id": "biblioteca-web"}
		if offset, ok := isInteger(position["charOffset"]); ok {
			data["locator"] = map[string]any{"spineIndex": spine, "charOffset": offset}
		}
		opts := PutOptions{MutationID: mutationOf(action)}
		if expected, present := action["expectedSharedTimestamp"]; present {
			opts.CheckTimestamp = true
			if number, ok := expected.(float64); ok {
				opts.ExpectedTimestamp = &number
			} else if expected != nil {
				opts.MismatchTimestamp = true
			}
		}
		shared, err := a.putProgress(data, opts)
		if err != nil {
			return err
		}
		result["shared"] = shared
	}
	a.sendJS(w, r, 200, result)
	return nil
}

func (a *App) readerChange(id, fileKey string, value any) (map[string]any, error) {
	action, ok := value.(map[string]any)
	if !ok {
		return nil, badRequest("Alteração de leitura inválida.")
	}
	var validated map[string]any
	var err error
	switch action["type"] {
	case "position":
		validated, err = validateReaderPosition(action["value"])
	case "upsert":
		validated, err = validateAnnotation(action["value"])
	default:
		target, isText := action["id"].(string)
		if action["type"] != "remove" || !isText || !annotationID.MatchString(target) {
			err = badRequest("Alteração de leitura desconhecida.")
		}
	}
	if err != nil {
		return nil, err
	}
	return a.reader.update(func(state map[string]any) (map[string]any, bool, error) {
		key := id + ":" + fileKey
		books, _ := state["books"].(map[string]any)
		current, _ := books[key].(map[string]any)
		if current == nil {
			current = map[string]any{"position": nil, "annotations": []any{}}
		}
		if mutation := mutationOf(action); mutation != "" && current["lastMutationId"] == mutation {
			return state, false, nil
		}
		if err := checkRevision(action, current); err != nil {
			return nil, false, err
		}
		next := cloneMap(current)
		next["bookId"], next["fileKey"], next["updatedAt"] = id, fileKey, nextRevision(current["updatedAt"])
		if mutation := mutationOf(action); mutation != "" {
			next["lastMutationId"] = mutation
		}
		annotations, _ := current["annotations"].([]any)
		switch action["type"] {
		case "position":
			next["position"] = validated
		case "remove":
			kept := []any{}
			for _, item := range annotations {
				if objectValue(item)["id"] != action["id"] {
					kept = append(kept, item)
				}
			}
			next["annotations"] = kept
		default:
			kept := []any{}
			for _, item := range annotations {
				if objectValue(item)["id"] != validated["id"] {
					kept = append(kept, item)
				}
			}
			kept = append(kept, validated)
			if len(kept) > 1000 {
				return nil, false, badRequest("Limite de 1.000 marcações por arquivo atingido.")
			}
			next["annotations"] = kept
		}
		updated := cloneMap(state)
		nextBooks := cloneMap(books)
		nextBooks[key] = next
		updated["source"], updated["books"] = "biblioteca-reader", nextBooks
		return updated, true, nil
	})
}
