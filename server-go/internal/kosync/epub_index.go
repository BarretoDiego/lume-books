package kosync

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/url"
	"path"
	"strings"
	"unicode/utf16"
)

// domNode is the small DOM used to reproduce @xmldom/xmldom and the
// shared text-locator normalization of the reader.
type domNode struct {
	text     bool
	value    string
	name     string
	attrs    map[string]string
	children []*domNode
}

var errXMLMismatch = errors.New("Opening and ending tag mismatch")

// parseXHTML parses like xmldom in application/xhtml+xml mode: HTML
// entities are decoded, unknown entities and bare ampersands stay as text,
// unquoted attributes are accepted and a mismatched end tag is fatal.
func parseXHTML(raw []byte) (*domNode, error) {
	raw = bytes.ToValidUTF8(raw, []byte("\uFFFD"))
	decoder := xml.NewDecoder(bytes.NewReader(raw))
	decoder.Strict = false
	decoder.Entity = xml.HTMLEntity
	decoder.CharsetReader = func(_ string, input io.Reader) (io.Reader, error) { return input, nil }
	root := &domNode{name: "#document"}
	stack := []*domNode{root}
	for {
		token, err := decoder.RawToken()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		parent := stack[len(stack)-1]
		switch token := token.(type) {
		case xml.StartElement:
			node := &domNode{name: token.Name.Local, attrs: map[string]string{}}
			for _, attr := range token.Attr {
				name := attr.Name.Local
				if attr.Name.Space != "" {
					name = attr.Name.Space + ":" + name
				}
				if _, exists := node.attrs[name]; !exists {
					node.attrs[name] = attr.Value
				}
			}
			parent.children = append(parent.children, node)
			stack = append(stack, node)
		case xml.EndElement:
			if len(stack) == 1 || parent.name != token.Name.Local {
				return nil, fmt.Errorf("%w: %q != %q", errXMLMismatch, parent.name, token.Name.Local)
			}
			stack = stack[:len(stack)-1]
		case xml.CharData:
			parent.children = append(parent.children, &domNode{text: true, value: string(token)})
		}
	}
	return root, nil
}

func (n *domNode) localName() string {
	return strings.ToLower(n.name)
}

func (n *domNode) elements(name string, out []*domNode) []*domNode {
	for _, child := range n.children {
		if child.text {
			continue
		}
		if child.localName() == name {
			out = append(out, child)
		}
		out = child.elements(name, out)
	}
	return out
}

var readingBlocks = map[string]bool{"address": true, "article": true, "aside": true, "blockquote": true, "br": true, "dd": true,
	"div": true, "dl": true, "dt": true, "figcaption": true, "figure": true, "h1": true, "h2": true, "h3": true, "h4": true,
	"h5": true, "h6": true, "hr": true, "li": true, "main": true, "nav": true, "ol": true, "p": true, "section": true,
	"table": true, "td": true, "th": true, "tr": true, "ul": true}
var readingIgnored = map[string]bool{"script": true, "style": true, "noscript": true, "iframe": true, "head": true}

// jsSpace is the JavaScript \s class over UTF-16 code units.
func jsSpace(unit uint16) bool {
	switch unit {
	case '\t', '\n', '\v', '\f', '\r', ' ', 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff:
		return true
	}
	return unit >= 0x2000 && unit <= 0x200a
}

// readingText mirrors shared/text-locator.mjs readingText and returns
// UTF-16 code units, the unit of every offset in the audio index.
func readingText(node *domNode) []uint16 {
	var raw []uint16
	var visit func(*domNode)
	visit = func(current *domNode) {
		if current.text {
			raw = append(raw, utf16.Encode([]rune(current.value))...)
			return
		}
		name := current.localName()
		if readingIgnored[name] || current.attrs["data-reader-skip"] == "true" {
			return
		}
		block := readingBlocks[name]
		if block {
			raw = append(raw, ' ')
		}
		for _, child := range current.children {
			visit(child)
		}
		if block {
			raw = append(raw, ' ')
		}
	}
	visit(node)
	out := make([]uint16, 0, len(raw))
	pending := false
	for _, unit := range raw {
		if jsSpace(unit) {
			pending = true
			continue
		}
		if pending && len(out) > 0 {
			out = append(out, ' ')
		}
		pending = false
		out = append(out, unit)
	}
	return out
}

func utf16String(units []uint16) string { return string(utf16.Decode(units)) }

type textPart struct{ start, end int }

// segmentText mirrors shared/text-locator.mjs segmentText.
func segmentText(text []uint16, maxLength int) []textPart {
	isStop := func(unit uint16) bool { return unit == '.' || unit == '!' || unit == '?' || unit == ';' || unit == ':' }
	result := []textPart{}
	start := 0
	for start < len(text) {
		end := min(len(text), start+maxLength)
		if end < len(text) {
			slice := text[start:end]
			candidate := -1
			for i := 0; i+1 < len(slice); i++ {
				if isStop(slice[i]) && jsSpace(slice[i+1]) {
					candidate = i
				}
			}
			if candidate >= 0 && float64(candidate) > float64(maxLength)*0.35 {
				end = start + candidate + 1
			} else {
				space := -1
				for i := len(slice) - 1; i >= 0; i-- {
					if slice[i] == ' ' {
						space = i
						break
					}
				}
				if space > 0 {
					end = start + space
				}
			}
		}
		result = append(result, textPart{start, end})
		start = end
		for start < len(text) && jsSpace(text[start]) {
			start++
		}
	}
	return result
}

func zipEntry(files map[string]*zip.File, name string) ([]byte, bool, error) {
	file := files[name]
	if file == nil {
		return nil, false, nil
	}
	reader, err := file.Open()
	if err != nil {
		return nil, true, err
	}
	defer reader.Close()
	data, err := io.ReadAll(io.LimitReader(reader, 64<<20))
	return data, true, err
}

// extractEpubIndex reproduces audio.mjs extractEpubIndex.
func extractEpubIndex(absolute, fileKey string) (map[string]any, error) {
	archive, err := zip.OpenReader(absolute)
	if err != nil {
		return nil, fmt.Errorf("Can't find end of central directory : is this a zip file ?")
	}
	defer archive.Close()
	files := map[string]*zip.File{}
	for _, file := range archive.File {
		if _, exists := files[file.Name]; !exists {
			files[file.Name] = file
		}
	}
	containerRaw, found, err := zipEntry(files, "META-INF/container.xml")
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, errors.New("source is not a string")
	}
	container, err := parseXHTML(containerRaw)
	if err != nil {
		return nil, err
	}
	rootfiles := container.elements("rootfile", nil)
	opfPath := ""
	if len(rootfiles) > 0 {
		opfPath = rootfiles[0].attrs["full-path"]
	}
	if opfPath == "" || files[opfPath] == nil {
		return nil, badRequest("Estrutura EPUB não reconhecida.")
	}
	opfRaw, _, err := zipEntry(files, opfPath)
	if err != nil {
		return nil, err
	}
	opf, err := parseXHTML(opfRaw)
	if err != nil {
		return nil, err
	}
	manifest := map[string]*domNode{}
	for _, item := range opf.elements("item", nil) {
		manifest[item.attrs["id"]] = item
	}
	spine := opf.elements("itemref", nil)
	if len(spine) > 2000 {
		return nil, badRequest("EPUB grande demais para indexar.")
	}
	chapters, segments := []any{}, []any{}
	total := 0
	for spineIndex, itemref := range spine {
		if itemref.attrs["linear"] == "no" {
			continue
		}
		item := manifest[itemref.attrs["idref"]]
		if item == nil {
			continue
		}
		href := item.attrs["href"]
		target, _, _ := strings.Cut(href, "#")
		decoded, err := url.PathUnescape(target)
		if err != nil {
			return nil, errors.New("URI malformed")
		}
		entry := path.Clean(path.Join(path.Dir(opfPath), decoded))
		raw, found, err := zipEntry(files, entry)
		if err != nil {
			return nil, err
		}
		if !found {
			continue
		}
		if len(utf16.Encode([]rune(string(raw)))) > 5000000 {
			return nil, badRequest("Capítulo grande demais para indexar.")
		}
		doc, err := parseXHTML(raw)
		if err != nil {
			return nil, err
		}
		bodies := doc.elements("body", nil)
		if len(bodies) == 0 {
			continue
		}
		text := readingText(bodies[0])
		title := fmt.Sprintf("Seção %d", spineIndex+1)
		found = false
		for _, name := range []string{"h1", "h2", "h3"} {
			for _, heading := range doc.elements(name, nil) {
				if value := readingText(heading); len(value) > 0 {
					title = utf16String(value[:min(len(value), 200)])
					found = true
					break
				}
			}
			if found {
				break
			}
		}
		chapters = append(chapters, map[string]any{"spineIndex": spineIndex, "href": href, "title": title, "characters": len(text), "start": total})
		for _, part := range segmentText(text, 320) {
			segments = append(segments, map[string]any{
				"index": len(segments), "spineIndex": spineIndex, "href": href, "chapter": title,
				"charStart": part.start, "charEnd": part.end, "globalStart": total + part.start, "globalEnd": total + part.end,
				"text": utf16String(text[part.start:part.end]),
			})
		}
		total += len(text)
	}
	if len(segments) == 0 {
		return nil, badRequest("Não há texto extraível neste EPUB. Livros digitalizados e DRM precisam de outra edição.")
	}
	return map[string]any{"version": 1, "fileKey": fileKey, "totalCharacters": total, "chapters": chapters, "segments": segments}, nil
}
