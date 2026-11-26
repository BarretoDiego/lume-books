package kosync

import (
	"context"
	"encoding/json"
	"math"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
)

var technicalPackage = regexp.MustCompile(`^/api/offline/technical/(?:all|epub|pdf)\.zip$`)

func (g *AssetGateway) resolveAsset(ctx context.Context, pathname, query string) (Asset, error) {
	if asset, ok := g.resolveLocalAsset(ctx, pathname, query); ok {
		return asset, nil
	}
	if g.Resolve == nil {
		return Asset{Missing: "Arquivo local não encontrado."}, nil
	}
	return g.Resolve(ctx, pathname, query)
}

func (g *AssetGateway) resolveLocalAsset(ctx context.Context, pathname, query string) (Asset, bool) {
	if publicCover.MatchString(pathname) {
		return localAsset(g.AppRoot, "public"+pathname, []string{"public/covers"}, false, "Capa não encontrada."), true
	}
	if technicalPackage.MatchString(pathname) {
		return localAsset(g.LibraryRoot, "_catalogo/pacotes/biblioteca-zero-"+path.Base(pathname), []string{"_catalogo/pacotes"}, true, "Pacote ainda não preparado."), true
	}
	fileID, file := strings.CutPrefix(pathname, "/api/files/")
	coverID, cover := strings.CutPrefix(pathname, "/api/covers/")
	if !file && !cover {
		return Asset{}, false
	}
	id := fileID
	if cover {
		id = coverID
	}
	canonicalID, err := url.PathUnescape(id)
	if err != nil {
		return Asset{}, false
	}
	summary, ok := g.readLocalCatalog()
	if !ok {
		return Asset{}, false
	}
	var book catalogRecord
	for _, candidate := range summary.Books {
		if candidate["id"] == canonicalID {
			book = candidate
			break
		}
	}
	if cover {
		if book == nil {
			return Asset{Missing: "Obra não encontrada."}, true
		}
		index, _, err := downloadIndex(g.LibraryRoot)
		if err != nil {
			return Asset{}, false
		}
		for _, item := range index[canonicalID] {
			if coverPath := pick(item["coverPath"]); coverPath != nil {
				return localAsset(g.LibraryRoot, coverPath, []string{"_catalogo/capas"}, false, "Capa local não encontrada."), true
			}
		}
		return Asset{Missing: "Capa local não encontrada."}, true
	}
	stateRaw, err := readLibraryState(g.TrackingFile)
	if err != nil {
		return Asset{}, false
	}
	var state catalogRecord
	if json.Unmarshal(stateRaw, &state) != nil {
		return Asset{}, false
	}
	if book == nil {
		return Asset{Missing: "Arquivo local não encontrado."}, true
	}
	params := url.Values{}
	if query != "" {
		params, err = url.ParseQuery(query)
		if err != nil {
			return Asset{}, false
		}
	}
	var index float64
	if raw := strings.TrimSpace(params.Get("index")); raw != "" {
		index, err = strconv.ParseFloat(raw, 64)
		if err != nil {
			return Asset{}, false
		}
	}
	if err := g.enrichBooks(ctx, []catalogRecord{book}, state); err != nil {
		return Asset{}, false
	}
	files, _ := book["files"].([]catalogRecord)
	if math.IsNaN(index) || math.Trunc(index) != index || index < 0 || index >= float64(len(files)) {
		return Asset{Missing: "Arquivo local não encontrado."}, true
	}
	asset := files[int(index)]
	return Asset{
		Relative:   stringValue(asset["path"]),
		Attachment: !(asset["format"] == "PDF" && params.Get("inline") == "1"),
	}, true
}

func localAsset(root string, filename any, folders []string, attachment bool, missing string) Asset {
	relative, info := safeMetadata(root, filename, folders)
	if info == nil {
		return Asset{Missing: missing}
	}
	return Asset{Relative: relative, Attachment: attachment}
}
