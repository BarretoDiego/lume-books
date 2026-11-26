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
	folders map[string]*os.Root
}

func openCatalogMetadata(root string, folders ...string) *catalogMetadata {
	canonical, err := filepath.EvalSymlinks(root)
	if err != nil {
		return &catalogMetadata{}
	}
	base, err := os.OpenRoot(canonical)
	if err != nil {
		return &catalogMetadata{}
	}
	defer base.Close()
	paths := &catalogMetadata{root: canonical, folders: make(map[string]*os.Root, len(folders))}
	for _, folder := range folders {
		scope, err := base.OpenRoot(filepath.FromSlash(folder))
		if err == nil {
			paths.folders[folder] = scope
		}
	}
	return paths
}

func (m *catalogMetadata) close() {
	for _, folder := range m.folders {
		_ = folder.Close()
	}
}

func (m *catalogMetadata) file(relative any, folders []string) (string, fs.FileInfo) {
	name, ok := relative.(string)
	if len(m.folders) == 0 || !ok || name == "" || filepath.IsAbs(name) {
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
		scope := m.folders[folder]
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
