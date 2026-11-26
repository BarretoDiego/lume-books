package kosync

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// catalogMetadata reuses directory descriptors during one catalog read. It
// resolves and opens every file anew and keeps lookups confined to the
// specific allowed folder, even if a symlink changes after resolution.
type catalogMetadata struct {
	root    string
	base    *os.Root
	folders map[string]*os.Root
}

func openCatalogMetadata(root string) *catalogMetadata {
	canonical, err := filepath.EvalSymlinks(root)
	if err != nil {
		return &catalogMetadata{}
	}
	base, err := os.OpenRoot(canonical)
	if err != nil {
		return &catalogMetadata{}
	}
	return &catalogMetadata{
		root: canonical, base: base, folders: make(map[string]*os.Root),
	}
}

func (m *catalogMetadata) close() {
	for _, folder := range m.folders {
		if folder != nil {
			_ = folder.Close()
		}
	}
	if m.base != nil {
		_ = m.base.Close()
	}
}

func (m *catalogMetadata) file(relative any, folders []string) (string, fs.FileInfo) {
	name, ok := relative.(string)
	if m.base == nil || !ok || name == "" || filepath.IsAbs(name) {
		return "", nil
	}
	canonical, err := canonicalAssetPath(m.root, name)
	if err != nil {
		return "", nil
	}
	for _, folder := range folders {
		dir := filepath.FromSlash(folder)
		inside, ok := strings.CutPrefix(canonical, dir+string(filepath.Separator))
		if !ok || !filepath.IsLocal(inside) {
			continue
		}
		scope, known := m.folders[folder]
		if !known {
			scope, _ = m.base.OpenRoot(dir)
			m.folders[folder] = scope
		}
		if scope == nil {
			return "", nil
		}
		f, info := openRegularAsset(scope, inside)
		if f == nil {
			return "", nil
		}
		_ = f.Close()
		return canonical, info
	}
	return "", nil
}
