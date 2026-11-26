package kosync

import (
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"os"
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

func nativeSource(value any) (catalogRecord, bool) {
	source := objectValue(value)
	input := stringValue(value)
	if source != nil {
		input = stringValue(source["url"])
	}
	u, err := url.Parse(strings.TrimSpace(input))
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return nil, false
	}
	// The Node fallback handles WHATWG-specific URL conversions.
	if strings.ContainsAny(input, "\\<>\t\r\n") || strings.Contains(input, "..") || !regexpASCIIHost.MatchString(u.Hostname()) {
		return nil, false
	}
	u.Host = strings.ToLower(u.Host)
	if (u.Scheme == "http" && u.Port() == "80") || (u.Scheme == "https" && u.Port() == "443") {
		u.Host = u.Hostname()
	}
	if u.Path == "" {
		u.Path = "/"
	}
	label, ok := source["label"].(string)
	if !ok {
		label = strings.TrimPrefix(u.Hostname(), "www.")
	}
	return catalogRecord{"url": u.String(), "label": label}, true
}

var regexpASCIIHost = regexp.MustCompile(`^[A-Za-z0-9.-]+$`)

func normalizeCanonicalBook(book catalogRecord) bool {
	id := stringValue(book["id"])
	title, author := strings.TrimSpace(stringValue(book["title"])), strings.TrimSpace(stringValue(book["author"]))
	if !libraryBookID.MatchString(id) || title == "" || author == "" {
		return false
	}
	prefix := ""
	switch book["volume"] {
	case "hq":
		prefix = "hq-"
	case "technical":
		prefix = "zero-"
	default:
		volume, ok := volumeValue(book["volume"])
		if !ok {
			return false
		}
		prefix = fmt.Sprintf("v%d-", volume)
	}
	if !strings.HasPrefix(id, prefix) {
		return false
	}
	if v, present := book["sourceVolume"]; present {
		if _, valid := volumeValue(v); !valid {
			return false
		}
	}
	status := pick(book["initialStatus"], "pending")
	switch status {
	case "pending", "downloaded", "owned", "reading", "read":
	default:
		return false
	}
	sources := []catalogRecord{}
	for _, record := range arrayValue(book["sources"]) {
		source, ok := nativeSource(record)
		if !ok {
			return false
		}
		sources = append(sources, source)
	}
	if _, ok := integerValue(book["number"]); !ok {
		book["number"], _ = strconv.ParseFloat(strings.TrimPrefix(id, prefix), 64)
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
	return true
}

type catalogGroup struct {
	Volume     int    `json:"volume"`
	Label      string `json:"label"`
	Subtitle   string `json:"subtitle,omitempty"`
	BookCount  int    `json:"bookCount"`
	ComicCount int    `json:"comicCount"`
}

func deriveNativeGroups(document catalogRecord, books []catalogRecord, byID map[string]catalogRecord) ([]catalogGroup, bool) {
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
		return nil, false
	}
	for id, raw := range memberships {
		values := arrayValue(raw)
		if len(values) == 0 || byID[id] == nil {
			return nil, false
		}
		seen := map[int]bool{}
		for _, value := range values {
			volume, ok := volumeValue(value)
			if !ok || seen[volume] {
				return nil, false
			}
			seen[volume] = true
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
	return ordered, true
}

func validRouteIDs(value any, books map[string]catalogRecord) (map[string]catalogRecord, bool) {
	values := arrayValue(value)
	ids := map[string]catalogRecord{}
	for _, value := range values {
		id := stringValue(value)
		if books[id] == nil || ids[id] != nil {
			return nil, false
		}
		ids[id] = books[id]
	}
	return ids, len(ids) > 0
}

func nativeRoutes(document catalogRecord, books map[string]catalogRecord) ([]catalogRecord, bool) {
	routes := []catalogRecord{}
	seen := map[string]bool{}
	for _, value := range arrayValue(document["routes"]) {
		record := objectValue(value)
		id := stringValue(record["id"])
		if id != "nordeste" && id != "volumes-3-4" {
			continue
		}
		title := strings.TrimSpace(stringValue(record["title"]))
		rawStages := arrayValue(record["stages"])
		routeBooks, ok := validRouteIDs(record["bookIds"], books)
		if seen[id] || title == "" || !ok || len(rawStages) == 0 {
			return nil, false
		}
		seen[id] = true
		stages := []catalogRecord{}
		orders := map[float64]bool{}
		for _, value := range rawStages {
			stage := objectValue(value)
			order, ok := integerValue(stage["order"])
			stageTitle := strings.TrimSpace(stringValue(stage["title"]))
			_, stageIDsOK := validRouteIDs(stage["bookIds"], routeBooks)
			if !ok || order < 1 || orders[order] || stageTitle == "" || !stageIDsOK {
				return nil, false
			}
			orders[order] = true
			filtered := catalogRecord{"order": order, "title": stageTitle, "bookIds": stage["bookIds"]}
			for _, key := range []string{"rationale", "attention", "sourcesText"} {
				filtered[key] = strings.TrimSpace(stringValue(stage[key]))
			}
			stages = append(stages, filtered)
		}
		sort.Slice(stages, func(i, j int) bool { return stages[i]["order"].(float64) < stages[j]["order"].(float64) })
		route := catalogRecord{"id": id, "title": title, "bookIds": record["bookIds"], "stages": stages}
		for _, key := range []string{"objective", "pace", "source"} {
			route[key] = strings.TrimSpace(stringValue(record[key]))
		}
		routes = append(routes, route)
	}
	return routes, true
}

func (g *AssetGateway) nativeCatalog(document catalogRecord) (catalogSummary, bool) {
	if document["version"] != float64(1) {
		return catalogSummary{}, false
	}
	entries := arrayValue(document["books"])
	extra, err := readObject(filepath.Join(g.LibraryRoot, "_catalogo", "importados-web.json"))
	if err != nil && !os.IsNotExist(err) {
		return catalogSummary{}, false
	}
	existing := map[string]catalogRecord{}
	for _, entry := range entries {
		book := objectValue(entry)
		existing[stringValue(book["id"])] = book
	}
	for _, entry := range arrayValue(extra["books"]) {
		book := objectValue(entry)
		same := existing[stringValue(book["id"])]
		if same == nil {
			entries = append(entries, entry)
		} else if bookName(stringValue(same["title"])) != bookName(stringValue(book["title"])) || bookName(stringValue(same["author"])) != bookName(stringValue(book["author"])) {
			return catalogSummary{}, false
		}
	}
	if len(entries) == 0 {
		return catalogSummary{}, false
	}
	books := make([]catalogRecord, 0, len(entries))
	byID := map[string]catalogRecord{}
	for _, entry := range entries {
		book := objectValue(entry)
		id := stringValue(book["id"])
		if byID[id] != nil || !normalizeCanonicalBook(book) {
			return catalogSummary{}, false
		}
		byID[id] = book
		books = append(books, book)
	}
	groups, groupOK := deriveNativeGroups(document, books, byID)
	routes, routeOK := nativeRoutes(document, byID)
	if !groupOK || !routeOK {
		return catalogSummary{}, false
	}
	guide := arrayValue(document["technicalGuide"])
	if guide == nil {
		guide = []any{}
	}
	return makeCatalogSummary(books, groups, routes, guide)
}

func makeCatalogSummary(books []catalogRecord, groups []catalogGroup, routes []catalogRecord, guide []any) (catalogSummary, bool) {
	groupJSON, err1 := json.Marshal(groups)
	routeJSON, err2 := json.Marshal(routes)
	guideJSON, err3 := json.Marshal(guide)
	if err1 != nil || err2 != nil || err3 != nil {
		return catalogSummary{}, false
	}
	return catalogSummary{Books: books, Routes: routeJSON, VolumeGroups: groupJSON, TechnicalGuide: guideJSON}, true
}
