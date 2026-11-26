package kosync

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

const atomType = "application/atom+xml;profile=opds-catalog;kind=acquisition"
const opdsUpdated = "2026-11-16T00:00:00Z"

var escapeXML = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", "\"", "&quot;", "'", "&apos;").Replace

type OPDSBook struct {
	ID, Title, Author, Language, Description, Cover string
	Volume                                          json.RawMessage
	Index                                           int
}

type OPDSCatalog struct {
	Books     []OPDSBook
	PublicURL string
}

func normalized(value string) string {
	return strings.Map(func(r rune) rune {
		if unicode.Is(unicode.M, r) {
			return -1
		}
		return unicode.ToLower(r)
	}, norm.NFD.String(value))
}

func (b OPDSBook) matches(query, language, section string) bool {
	languageMatches := language == "all" || b.Language == language
	if language == "pt-BR" {
		languageMatches = strings.EqualFold(b.Language, "pt") || strings.EqualFold(b.Language, "pt-BR")
	}
	sectionMatches := section == "all"
	switch section {
	case "zero":
		sectionMatches = string(b.Volume) == `"technical"`
	case "hq":
		sectionMatches = string(b.Volume) == `"hq"`
	case "all":
	default:
		_, err := strconv.ParseFloat(string(b.Volume), 64)
		sectionMatches = err == nil
	}
	return languageMatches && sectionMatches && strings.Contains(normalized(b.Title+" "+b.Author), query)
}

func (c *Callback) OPDS(ctx context.Context, search bool) (OPDSCatalog, error) {
	var result OPDSCatalog
	err := c.call(ctx, "/opds", map[string]bool{"search": search}, &result)
	return result, err
}

func (g *AssetGateway) opdsCatalog(ctx context.Context, search bool) (OPDSCatalog, error) {
	catalog := OPDSCatalog{PublicURL: g.PublicURL}
	if search {
		return catalog, nil
	}
	if g.LibraryRoot != "" {
		summary, local := g.readLocalCatalog()
		if local && g.enrichBooks(ctx, summary.Books, nil) == nil {
			for _, book := range summary.Books {
				files, _ := book["files"].([]catalogRecord)
				for i, file := range files {
					if file["format"] != "EPUB" {
						continue
					}
					catalog.Books = append(catalog.Books, OPDSBook{
						ID: stringValue(book["id"]), Title: stringValue(book["title"]),
						Author: stringValue(book["author"]), Language: stringValue(book["language"]),
						Description: stringValue(book["description"]), Cover: stringValue(objectValue(book["cover"])["url"]),
						Volume: rawJSON(book["volume"]), Index: i,
					})
					break
				}
			}
			return catalog, nil
		}
	}
	if g.OPDS != nil {
		return g.OPDS(ctx, search)
	}
	return OPDSCatalog{}, fmt.Errorf("catálogo OPDS indisponível")
}

func (g *AssetGateway) handleOPDS(w http.ResponseWriter, r *http.Request) bool {
	if g == nil || (g.OPDS == nil && g.LibraryRoot == "") || r.Method != http.MethodGet {
		return false
	}
	search := r.URL.Path == "/opds/search.xml"
	if !search && r.URL.Path != "/opds" && r.URL.Path != "/opds/epub" {
		return false
	}
	catalog, err := g.opdsCatalog(r.Context(), search)
	if err != nil {
		sendJSON(w, 502, webMedia, map[string]string{"error": "Não foi possível listar o catálogo OPDS."})
		return true
	}
	publicURL := catalog.PublicURL
	if publicURL == "" {
		publicURL = "http://" + r.Host
		if r.TLS != nil {
			publicURL = "https://" + r.Host
		}
	}
	w.Header().Set("Vary", "Authorization, Cookie")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "same-origin")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Cache-Control", "no-store")
	if search {
		w.Header().Set("Content-Type", "application/opensearchdescription+xml; charset=utf-8")
		fmt.Fprintf(w, `<?xml version="1.0"?><OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/"><ShortName>Minha biblioteca</ShortName><Description>Buscar EPUBs por título e autoria</Description><Url type="application/atom+xml" template="%s/opds/epub?q={searchTerms}"/></OpenSearchDescription>`, escapeXML(publicURL))
		return true
	}
	base, err := url.Parse(publicURL)
	if err != nil || base.Host == "" {
		sendJSON(w, 502, webMedia, map[string]string{"error": "Endereço do catálogo OPDS inválido."})
		return true
	}
	w.Header().Set("Content-Type", atomType+"; charset=utf-8")
	writeOPDS(w, base.ResolveReference(r.URL), catalog.Books)
	return true
}

func writeOPDS(w http.ResponseWriter, requested *url.URL, books []OPDSBook) {
	origin := (&url.URL{Scheme: requested.Scheme, Host: requested.Host}).String()
	query := requested.Query()
	language, section := query.Get("lang"), query.Get("section")
	if language == "" {
		language = "all"
	}
	if section == "" {
		section = "all"
	}
	filter := normalized(query.Get("q"))
	matches := make([]OPDSBook, 0, len(books))
	for _, b := range books {
		if b.matches(filter, language, section) {
			matches = append(matches, b)
		}
	}
	page, _ := strconv.ParseFloat(strings.TrimSpace(query.Get("page")), 64)
	if math.IsNaN(page) {
		page = 1
	}
	page = max(1, min(10000, page))
	const size = 24
	first, last := min(len(matches), int((page-1)*size)), min(len(matches), int(page*size))
	fmt.Fprintf(w, `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:opds="http://opds-spec.org/2010/catalog" xmlns:os="http://a9.com/-/spec/opensearch/1.1/"><id>urn:biblioteca:xteink</id><title>Minha biblioteca — EPUBs</title><updated>%s</updated><link rel="self" type="%s" href="%s"/><link rel="start" type="%s" href="%s/opds/epub"/><link rel="search" type="application/opensearchdescription+xml" href="%s/opds/search.xml"/><os:totalResults>%d</os:totalResults>`, opdsUpdated, atomType, escapeXML(requested.String()), atomType, escapeXML(origin), escapeXML(origin), len(matches))
	link := func(relation string, number float64) {
		next := *requested
		query.Set("page", strconv.FormatFloat(number, 'f', -1, 64))
		next.RawQuery = query.Encode()
		fmt.Fprintf(w, `<link rel="%s" type="application/atom+xml" href="%s"/>`, relation, escapeXML(next.String()))
	}
	if page*size < float64(len(matches)) {
		link("next", page+1)
	}
	if page > 1 {
		link("previous", page-1)
	}
	for _, b := range matches[first:last] {
		fmt.Fprintf(w, `<entry><id>urn:biblioteca:%s</id><title>%s</title><author><name>%s</name></author><updated>%s</updated><dcterms:language>%s</dcterms:language><content type="text">%s</content>`, escapeXML(b.ID), escapeXML(b.Title), escapeXML(b.Author), opdsUpdated, escapeXML(b.Language), escapeXML(b.Description))
		if cover, err := url.Parse(b.Cover); err == nil && b.Cover != "" {
			base := url.URL{Scheme: requested.Scheme, Host: requested.Host}
			fmt.Fprintf(w, `<link rel="http://opds-spec.org/image/thumbnail" type="image/jpeg" href="%s"/>`, escapeXML(base.ResolveReference(cover).String()))
		}
		fmt.Fprintf(w, `<link rel="http://opds-spec.org/acquisition" type="application/epub+zip" href="%s/api/files/%s?index=%d"/></entry>`, escapeXML(origin), escapeXML(b.ID), b.Index)
	}
	fmt.Fprint(w, "</feed>")
}
