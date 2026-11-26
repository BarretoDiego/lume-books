package kosync

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

// The Go binary embeds the JSON modules that the Node hub imports. They must
// stay byte-identical to the copies used by the scripts and the hub.
func TestBundledJSONMatchesHub(t *testing.T) {
	for embedded, source := range map[string]string{
		"xteink-firmware.json":   "../../../server/xteink-firmware.json",
		"simulator-runtime.json": "../../../server/simulator-runtime.json",
		"reader-defaults.json":   "../../../src/reader/defaults.json",
	} {
		want, err := os.ReadFile(filepath.FromSlash(source))
		if err != nil {
			t.Skipf("hub source not available: %v", err)
		}
		got, err := os.ReadFile(embedded)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(got, want) {
			t.Fatalf("%s differs from %s; copy the hub file into server-go/internal/kosync", embedded, source)
		}
	}
}
