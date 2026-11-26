package kosync

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

var legacyDigits = regexp.MustCompile(`^[0-9]+$`)
var legacyCategoryIndex = regexp.MustCompile(`^\d+\. `)
var legacyLink = regexp.MustCompile(`\[([^\]]+)\]\([^)]*\)`)
var legacyTitleNote = regexp.MustCompile(`\s*\([^)]*(?:PDF grátis|EN|Carambaia|sem DRM|Unesp, trad\.)[^)]*\)`)
var legacySourceURL = regexp.MustCompile(`https?://[^\s)<>]+`)
var legacyMarkup = strings.NewReplacer("*", "", "_", "", "⭐", "")

func cleanLegacy(value string) string {
	return strings.Join(strings.Fields(legacyMarkup.Replace(legacyLink.ReplaceAllString(value, "$1"))), " ")
}

func legacyCell(values []string, index int) string {
	if index >= len(values) {
		return ""
	}
	return values[index]
}

func readLegacyBooks(root string) ([]catalogRecord, bool) {
	markdown, err := os.ReadFile(filepath.Join(root, "README.md"))
	if err != nil {
		return nil, false
	}
	tsv, _ := os.ReadFile(filepath.Join(root, "_catalogo", "biblioteca_pessoal_volume1.tsv"))
	extras := map[float64][]string{}
	for _, line := range strings.Split(strings.ReplaceAll(string(tsv), "\r\n", "\n"), "\n") {
		cells := strings.Split(line, "\t")
		if legacyDigits.MatchString(cells[0]) {
			number, _ := strconv.ParseFloat(cells[0], 64)
			extras[number] = cells
		}
	}
	books, seen := []catalogRecord{}, map[string]bool{}
	category, volume := "", ""
	v2, hq := float64(80), float64(0)
	for _, line := range strings.Split(strings.ReplaceAll(string(markdown), "\r\n", "\n"), "\n") {
		switch {
		case strings.HasPrefix(line, "## Volume 1"):
			volume = "1"
		case strings.HasPrefix(line, "## Volume 2"):
			volume = "2"
		case strings.HasPrefix(line, "## Quadrinhos"):
			volume = "hq"
		case strings.HasPrefix(line, "## "):
			volume = ""
		}
		if title, ok := strings.CutPrefix(line, "### "); ok {
			title, _, _ = strings.Cut(title, " →")
			category = cleanLegacy(legacyCategoryIndex.ReplaceAllString(title, ""))
		}
		if volume == "" || !strings.HasPrefix(line, "|") || !strings.ContainsAny(line, "⬜📥📖✅") {
			continue
		}
		cells := strings.Split(line, "|")
		cells = cells[1 : len(cells)-1]
		if len(cells) < 3 {
			return nil, false
		}
		for i := range cells {
			cells[i] = strings.TrimSpace(cells[i])
		}
		titleCol := 0
		if legacyDigits.MatchString(cells[0]) {
			titleCol = 1
		}
		title, author := cells[titleCol], cleanLegacy(cells[titleCol+1])
		var number float64
		var bookVolume any
		idPrefix, language := "", "pt"
		var meta []string
		bookCategory, difficulty, sourceText := category, "", ""
		switch volume {
		case "1":
			if len(cells) < 6 || !legacyDigits.MatchString(cells[0]) {
				return nil, false
			}
			number, _ = strconv.ParseFloat(cells[0], 64)
			bookVolume, idPrefix = float64(1), "v1-"
			meta = extras[number]
			bookCategory, difficulty, sourceText = cells[3], cells[4], cells[5]
		case "2":
			v2++
			number, bookVolume, idPrefix = v2, float64(2), "v2-"
			switch {
			case strings.Contains(category, "Francês"):
				language = "fr"
			case strings.Contains(category, "Mandarim"):
				language = "zh"
			}
		case "hq":
			hq++
			number, bookVolume, idPrefix = hq, "hq", "hq-"
		}
		if strings.Contains(title, "(EN)") {
			language = "en"
		}
		if item := legacyCell(meta, 5); item != "" {
			difficulty = item
		}
		if item := legacyCell(meta, 12); item != "" {
			sourceText = item
		}
		sourceSeen, sources := map[string]bool{}, []catalogRecord{}
		for _, address := range legacySourceURL.FindAllString(sourceText, -1) {
			if sourceSeen[address] {
				continue
			}
			sourceSeen[address] = true
			parsed, ok := whatwgURL(address)
			if !ok {
				return nil, false
			}
			sources = append(sources, catalogRecord{"url": address, "label": strings.TrimPrefix(parsed.Hostname(), "www.")})
		}
		status := "pending"
		statusCell := cells[len(cells)-1]
		switch {
		case strings.Contains(statusCell, "✅"):
			status = "read"
		case strings.Contains(statusCell, "📖"):
			status = "reading"
		case strings.Contains(statusCell, "📥"):
			status = "downloaded"
		}
		id := fmt.Sprintf("%s%.0f", idPrefix, number)
		if seen[id] {
			return nil, false
		}
		seen[id] = true
		original := cleanLegacy(title)
		books = append(books, catalogRecord{
			"id": id, "number": number, "volume": bookVolume, "originalTitle": original,
			"title":  strings.TrimSpace(legacyTitleNote.ReplaceAllString(original, "")),
			"author": author, "category": bookCategory, "collection": category,
			"difficulty": difficulty, "description": legacyCell(meta, 9), "edition": legacyCell(meta, 10),
			"access": legacyCell(meta, 11), "sources": sources,
			"priority":      strings.Contains(title, "⭐") || (volume == "1" && number <= 12),
			"initialStatus": status, "language": language,
		})
	}
	return books, len(books) > 0
}

func (g *AssetGateway) readLocalCatalog() (catalogSummary, bool) {
	summary, err := g.loadCatalog()
	return summary, err == nil
}

// loadCatalog reads the canonical JSON source, or the legacy README and TSV
// when no canonical source exists, and reports the hub's validation errors.
func (g *AssetGateway) loadCatalog() (catalogSummary, error) {
	filename := g.CatalogFile
	if filename == "" {
		filename = filepath.Join(g.LibraryRoot, "_catalogo", "biblioteca-unificada.json")
	}
	raw, err := os.ReadFile(filename)
	if err != nil {
		if g.CatalogFile != "" || !errors.Is(err, os.ErrNotExist) {
			return catalogSummary{}, fmt.Errorf("ENOENT: no such file or directory, open '%s'", filename)
		}
		if _, err := os.Stat(filepath.Join(g.LibraryRoot, "README.md")); err != nil {
			return catalogSummary{}, fmt.Errorf("ENOENT: no such file or directory, open '%s'", filepath.Join(g.LibraryRoot, "README.md"))
		}
		books, ok := readLegacyBooks(g.LibraryRoot)
		if !ok {
			return catalogSummary{}, errors.New("Catálogo inconsistente: a fonte deve conter obras com IDs únicos.")
		}
		groups, _ := deriveNativeGroups(nil, books, nil)
		return makeCatalogSummary(books, groups, []catalogRecord{}, []any{})
	}
	var document any
	if err := json.Unmarshal(raw, &document); err != nil {
		return catalogSummary{}, errors.New("Não foi possível ler o JSON do catálogo unificado. Confira a fonte antes de continuar.")
	}
	return g.nativeCatalog(objectValue(document))
}
