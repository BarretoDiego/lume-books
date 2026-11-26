package kosync

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

var libraryBookID = regexp.MustCompile(`^(?:v[1-9]\d*|hq|zero)-[1-9]\d*$`)

func arrayValue(value any) []any {
	items, _ := value.([]any)
	return items
}

func integerValue(value any) (float64, bool) {
	number, ok := value.(float64)
	return number, ok && math.Trunc(number) == number
}

func volumeValue(value any) (int, bool) {
	number, ok := integerValue(value)
	if !ok || number < 1 || number > 9007199254740991 {
		return 0, false
	}
	return int(number), true
}

func distinctStrings(values []any, accept func(string) bool) []string {
	output := []string{}
	seen := map[string]bool{}
	for _, value := range values {
		if text, ok := value.(string); ok && accept(text) && !seen[text] {
			seen[text] = true
			output = append(output, text)
		}
	}
	return output
}

// whatwgURL approximates the WHATWG URL parser used by the Node hub for the
// http(s) sources of the catalog: it strips tabs and newlines, trims C0
// controls and spaces, treats backslashes as slashes, lowercases the host,
// drops default ports and resolves dot segments.
func whatwgURL(input string) (*url.URL, bool) {
	input = strings.Map(func(r rune) rune {
		if r == '\t' || r == '\n' || r == '\r' {
			return -1
		}
		return r
	}, input)
	input = strings.TrimFunc(input, func(r rune) bool { return r <= ' ' })
	scheme, rest, found := strings.Cut(input, ":")
	if !found || scheme == "" {
		return nil, false
	}
	lower := strings.ToLower(scheme)
	if lower == "http" || lower == "https" {
		rest = strings.ReplaceAll(rest, "\\", "/")
		input = lower + ":" + rest
	}
	u, err := url.Parse(input)
	if err != nil {
		return nil, false
	}
	if u.Scheme == "http" || u.Scheme == "https" {
		if u.Host == "" {
			// "http:example.com" and "http:/example.com" are special-scheme
			// inputs that WHATWG resolves to an authority.
			trimmed := strings.TrimLeft(rest, "/")
			if trimmed == "" {
				return nil, false
			}
			u, err = url.Parse(u.Scheme + "://" + trimmed)
			if err != nil || u.Host == "" {
				return nil, false
			}
		}
		u.Host = strings.ToLower(u.Host)
		if (u.Scheme == "http" && u.Port() == "80") || (u.Scheme == "https" && u.Port() == "443") {
			u.Host = strings.TrimSuffix(u.Host, ":"+u.Port())
		}
		if u.Port() == "" {
			u.Host = strings.TrimSuffix(u.Host, ":")
		}
		if u.Path == "" {
			u.Path = "/"
		} else {
			cleaned := path.Clean(u.Path)
			if strings.HasSuffix(u.Path, "/") || strings.HasSuffix(u.Path, "/.") || strings.HasSuffix(u.Path, "/..") {
				cleaned = strings.TrimSuffix(cleaned, "/") + "/"
			}
			u.Path, u.RawPath = cleaned, ""
		}
	}
	return u, true
}

// nativeSource validates a catalog source with the messages of the Node hub.
func nativeSource(value any, id string) (catalogRecord, error) {
	source := objectValue(value)
	input, isText := value.(string)
	if source != nil {
		input, isText = source["url"].(string)
	}
	if !isText {
		return nil, fmt.Errorf("Fonte inválida na obra %s.", id)
	}
	u, ok := whatwgURL(input)
	if !ok {
		return nil, fmt.Errorf("Fonte inválida na obra %s.", id)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return nil, fmt.Errorf("Fonte não permitida na obra %s.", id)
	}
	label, ok := source["label"].(string)
	if !ok {
		label = strings.TrimPrefix(u.Hostname(), "www.")
	}
	return catalogRecord{"url": u.String(), "label": label}, nil
}

func validVolume(value any) bool {
	_, ok := volumeValue(value)
	return ok
}

func normalizeCanonicalBook(book catalogRecord, index int) error {
	if book == nil {
		return fmt.Errorf("ID inválido na obra %d do catálogo unificado.", index+1)
	}
	id, _ := book["id"].(string)
	if !libraryBookID.MatchString(id) {
		return fmt.Errorf("ID inválido na obra %d do catálogo unificado.", index+1)
	}
	rawTitle, titleOK := book["title"].(string)
	rawAuthor, authorOK := book["author"].(string)
	title, author := strings.TrimSpace(rawTitle), strings.TrimSpace(rawAuthor)
	if !titleOK || title == "" || !authorOK || author == "" {
		return fmt.Errorf("Título ou autoria ausente na obra %s.", id)
	}
	if book["volume"] != "hq" && book["volume"] != "technical" && !validVolume(book["volume"]) {
		return fmt.Errorf("Coleção inválida na obra %s.", id)
	}
	if v, present := book["sourceVolume"]; present && !validVolume(v) {
		return fmt.Errorf("Volume de origem inválido na obra %s.", id)
	}
	prefix := ""
	switch book["volume"] {
	case "hq":
		prefix = "hq-"
	case "technical":
		prefix = "zero-"
	default:
		volume, _ := volumeValue(book["volume"])
		prefix = fmt.Sprintf("v%d-", volume)
	}
	if !strings.HasPrefix(id, prefix) {
		return fmt.Errorf("O ID e a coleção divergem na obra %s.", id)
	}
	status := "pending"
	if truthy(book["initialStatus"]) {
		text, _ := book["initialStatus"].(string)
		switch text {
		case "pending", "downloaded", "owned", "reading", "read":
			status = text
		default:
			return fmt.Errorf("Status inicial inválido na obra %s.", id)
		}
	}
	sources := []catalogRecord{}
	for _, record := range arrayValue(book["sources"]) {
		source, err := nativeSource(record, id)
		if err != nil {
			return err
		}
		sources = append(sources, source)
	}
	if _, ok := integerValue(book["number"]); !ok {
		_, number, _ := strings.Cut(id, "-")
		book["number"], _ = strconv.ParseFloat(number, 64)
	}
	book["title"], book["author"] = title, author
	if _, ok := book["originalTitle"].(string); !ok {
		book["originalTitle"] = title
	}
	for _, key := range []string{"category", "collection", "difficulty", "description", "access", "initialNotes", "readingNotes"} {
		book[key] = stringValue(book[key])
	}
	book["edition"] = pick(edition(book["edition"]), "")
	if book["edition"] == nil {
		book["edition"] = ""
	}
	book["priority"] = book["priority"] == true
	book["timelineEligible"] = book["volume"] != "technical" && book["timelineEligible"] != false
	areas := arrayValue(book["areas"])
	if len(areas) > 0 {
		book["areas"] = distinctStrings(areas, func(s string) bool { return strings.TrimSpace(s) != "" })
	} else {
		book["areas"] = []any{pick(book["category"], "Sem área")}
	}
	aliases := []string{}
	for _, alias := range arrayValue(book["aliases"]) {
		if alias, ok := alias.(string); ok {
			aliases = append(aliases, alias)
		}
	}
	book["aliases"], book["sources"], book["initialStatus"] = aliases, sources, status
	book["language"] = pick(stringValue(book["language"]), "pt")
	return nil
}

type catalogGroup struct {
	Volume     int    `json:"volume"`
	Label      string `json:"label"`
	Subtitle   string `json:"subtitle,omitempty"`
	BookCount  int    `json:"bookCount"`
	ComicCount int    `json:"comicCount"`
}

func deriveNativeGroups(document catalogRecord, books []catalogRecord, byID map[string]catalogRecord) ([]catalogGroup, error) {
	mapped := map[string][]string{}
	for _, raw := range arrayValue(document["sourceMappings"]) {
		entry := objectValue(raw)
		id, ok := entry["id"].(string)
		if !ok {
			continue
		}
		aliases := mapped[id]
		for _, key := range []string{"sourceId", "title"} {
			if value, ok := entry[key].(string); ok {
				aliases = append(aliases, value)
			}
		}
		mapped[id] = aliases
	}
	memberships := objectValue(document["volumeMemberships"])
	if document["volumeMemberships"] != nil && memberships == nil {
		return nil, errors.New("As associações de volume precisam ser um objeto por ID de obra.")
	}
	ids := make([]string, 0, len(memberships))
	for id := range memberships {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		values := arrayValue(memberships[id])
		invalid := len(values) == 0 || byID[id] == nil
		seen := map[int]bool{}
		for _, value := range values {
			volume, ok := volumeValue(value)
			if !ok || seen[volume] {
				invalid = true
			}
			seen[volume] = true
		}
		if invalid {
			return nil, fmt.Errorf("Associação de volume inválida na obra %s.", id)
		}
	}
	groups := map[int]*catalogGroup{}
	for _, book := range books {
		id := stringValue(book["id"])
		if aliases, ok := mapped[id]; ok {
			book["inUnified"] = true
			seen := map[string]bool{}
			distinct := []string{}
			for _, alias := range append(book["aliases"].([]string), aliases...) {
				if !seen[alias] {
					distinct = append(distinct, alias)
					seen[alias] = true
				}
			}
			book["aliases"] = distinct
		}
		membership := []int{}
		seen := map[int]bool{}
		values := []any{book["volume"], book["sourceVolume"]}
		values = append(values, arrayValue(memberships[id])...)
		for _, value := range values {
			volume, ok := volumeValue(value)
			if !ok || seen[volume] {
				continue
			}
			seen[volume] = true
			membership = append(membership, volume)
			group := groups[volume]
			if group == nil {
				group = &catalogGroup{Volume: volume, Label: fmt.Sprintf("Volume %d", volume)}
				groups[volume] = group
			}
			if book["volume"] == "hq" {
				group.ComicCount++
			} else {
				group.BookCount++
			}
		}
		sort.Ints(membership)
		book["volumeGroups"] = membership
	}
	for _, raw := range arrayValue(document["volumeDefinitions"]) {
		entry := objectValue(raw)
		volume, ok := volumeValue(entry["volume"])
		if !ok || groups[volume] == nil {
			continue
		}
		if label := strings.TrimSpace(stringValue(entry["label"])); label != "" {
			groups[volume].Label = label
		}
		if subtitle := strings.TrimSpace(stringValue(entry["subtitle"])); subtitle != "" {
			groups[volume].Subtitle = subtitle
		}
	}
	ordered := make([]catalogGroup, 0, len(groups))
	for _, group := range groups {
		ordered = append(ordered, *group)
	}
	sort.Slice(ordered, func(i, j int) bool { return ordered[i].Volume < ordered[j].Volume })
	return ordered, nil
}

func validRouteIDs(value any, books map[string]catalogRecord) (map[string]catalogRecord, bool) {
	values, isArray := value.([]any)
	ids := map[string]catalogRecord{}
	for _, value := range values {
		id, ok := value.(string)
		if !ok || books[id] == nil || ids[id] != nil {
			return nil, false
		}
		ids[id] = books[id]
	}
	return ids, isArray && len(ids) > 0
}

func nativeRoutes(document catalogRecord, books map[string]catalogRecord) ([]catalogRecord, error) {
	selected := []catalogRecord{}
	seen := map[string]bool{}
	for _, value := range arrayValue(document["routes"]) {
		record := objectValue(value)
		id, _ := record["id"].(string)
		if id != "nordeste" && id != "volumes-3-4" {
			continue
		}
		if seen[id] {
			return nil, errors.New("O catálogo contém um percurso duplicado.")
		}
		seen[id] = true
		selected = append(selected, record)
	}
	routes := []catalogRecord{}
	for _, record := range selected {
		id := stringValue(record["id"])
		title := strings.TrimSpace(stringValue(record["title"]))
		rawStages := arrayValue(record["stages"])
		routeBooks, ok := validRouteIDs(record["bookIds"], books)
		if title == "" || !ok || len(rawStages) == 0 {
			return nil, fmt.Errorf("O percurso %s precisa de título, obras e etapas válidas.", id)
		}
		stages := []catalogRecord{}
		orders := map[float64]bool{}
		for _, value := range rawStages {
			stage := objectValue(value)
			order, ok := integerValue(stage["order"])
			stageTitle := strings.TrimSpace(stringValue(stage["title"]))
			_, stageIDsOK := validRouteIDs(stage["bookIds"], routeBooks)
			if !ok || order < 1 || orders[order] || stageTitle == "" || !stageIDsOK {
				return nil, fmt.Errorf("O percurso %s contém uma etapa ou referência de obra inválida.", id)
			}
			orders[order] = true
			filtered := catalogRecord{"order": order, "title": stageTitle, "bookIds": stage["bookIds"]}
			for _, key := range []string{"rationale", "attention", "sourcesText"} {
				filtered[key] = strings.TrimSpace(stringValue(stage[key]))
			}
			stages = append(stages, filtered)
		}
		sort.SliceStable(stages, func(i, j int) bool { return stages[i]["order"].(float64) < stages[j]["order"].(float64) })
		route := catalogRecord{"id": id, "title": title, "bookIds": record["bookIds"], "stages": stages}
		for _, key := range []string{"objective", "pace", "source"} {
			route[key] = strings.TrimSpace(stringValue(record[key]))
		}
		routes = append(routes, route)
	}
	return routes, nil
}

var errCatalogShape = errors.New("O catálogo unificado precisa conter version:1 e uma lista de obras.")

func (g *AssetGateway) nativeCatalog(document catalogRecord) (catalogSummary, error) {
	entries, isArray := document["books"].([]any)
	if document["version"] != float64(1) || !isArray {
		return catalogSummary{}, errCatalogShape
	}
	extraPath := filepath.Join(g.LibraryRoot, "_catalogo", "importados-web.json")
	var extra catalogRecord
	if raw, err := os.ReadFile(extraPath); err == nil {
		var parsed any
		if err := json.Unmarshal(raw, &parsed); err != nil {
			return catalogSummary{}, fmt.Errorf("Unexpected token in JSON: %s", strings.TrimPrefix(err.Error(), "json: "))
		}
		extra = objectValue(parsed)
	} else if !errors.Is(err, os.ErrNotExist) {
		return catalogSummary{}, err
	}
	existing := map[string]catalogRecord{}
	for _, entry := range entries {
		book := objectValue(entry)
		if id, ok := book["id"].(string); ok {
			existing[id] = book
		}
	}
	for _, entry := range arrayValue(extra["books"]) {
		book := objectValue(entry)
		same := existing[stringValue(book["id"])]
		if same != nil && (bookName(fmt.Sprint(same["title"])) != bookName(fmt.Sprint(book["title"])) || bookName(fmt.Sprint(same["author"])) != bookName(fmt.Sprint(book["author"]))) {
			return catalogSummary{}, errors.New("O ID de uma obra importada conflita com a fonte canônica. Preserve _catalogo/importados-web.json antes de reconciliar o catálogo.")
		}
	}
	merged := append([]any{}, entries...)
	for _, entry := range arrayValue(extra["books"]) {
		if existing[stringValue(objectValue(entry)["id"])] == nil {
			merged = append(merged, entry)
		}
	}
	if len(merged) == 0 {
		return catalogSummary{}, errCatalogShape
	}
	books := make([]catalogRecord, 0, len(merged))
	byID := map[string]catalogRecord{}
	duplicate := false
	for index, entry := range merged {
		book := objectValue(entry)
		if err := normalizeCanonicalBook(book, index); err != nil {
			return catalogSummary{}, err
		}
		id := stringValue(book["id"])
		if byID[id] != nil {
			duplicate = true
		}
		byID[id] = book
		books = append(books, book)
	}
	if duplicate {
		return catalogSummary{}, errors.New("O catálogo unificado contém IDs duplicados.")
	}
	groups, err := deriveNativeGroups(document, books, byID)
	if err != nil {
		return catalogSummary{}, err
	}
	routes, err := nativeRoutes(document, byID)
	if err != nil {
		return catalogSummary{}, err
	}
	guide, ok := document["technicalGuide"].([]any)
	if !ok {
		guide = []any{}
	}
	return makeCatalogSummary(books, groups, routes, guide)
}

func makeCatalogSummary(books []catalogRecord, groups []catalogGroup, routes []catalogRecord, guide []any) (catalogSummary, error) {
	groupJSON, err1 := json.Marshal(groups)
	routeJSON, err2 := json.Marshal(routes)
	guideJSON, err3 := json.Marshal(guide)
	if err := errors.Join(err1, err2, err3); err != nil {
		return catalogSummary{}, err
	}
	return catalogSummary{Books: books, Routes: routeJSON, VolumeGroups: groupJSON, TechnicalGuide: guideJSON}, nil
}
