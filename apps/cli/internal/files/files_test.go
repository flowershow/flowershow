package files

import (
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"testing"
)

func write(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func symlink(t *testing.T, target, link string) {
	t.Helper()
	if err := os.Symlink(target, link); err != nil {
		t.Skip("symlinks unsupported:", err)
	}
}

func discovered(t *testing.T, dir string) []string {
	t.Helper()
	got, err := DiscoverFiles([]string{dir})
	if err != nil {
		t.Fatalf("DiscoverFiles: %v", err)
	}
	var out []string
	for _, f := range got {
		out = append(out, f.Path)
	}
	sort.Strings(out)
	return out
}

func TestDirectorySymlinkIsFollowed(t *testing.T) {
	root := t.TempDir()
	site := filepath.Join(root, "site")
	write(t, filepath.Join(site, "index.md"), "# hi")
	write(t, filepath.Join(root, "shared", "note.md"), "note")
	write(t, filepath.Join(root, "shared", "sub", "deep.md"), "deep")
	symlink(t, filepath.Join(root, "shared"), filepath.Join(site, "linked"))

	want := []string{"index.md", "linked/note.md", "linked/sub/deep.md"}
	if got := discovered(t, site); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
}

func TestFileSymlinkIsFollowed(t *testing.T) {
	root := t.TempDir()
	site := filepath.Join(root, "site")
	write(t, filepath.Join(site, "index.md"), "# hi")
	write(t, filepath.Join(root, "other.md"), "x")
	symlink(t, filepath.Join(root, "other.md"), filepath.Join(site, "link.md"))

	want := []string{"index.md", "link.md"}
	if got := discovered(t, site); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
}

func TestSymlinkCycleDoesNotLoop(t *testing.T) {
	root := t.TempDir()
	site := filepath.Join(root, "site")
	write(t, filepath.Join(site, "index.md"), "# hi")
	write(t, filepath.Join(site, "a", "page.md"), "p")
	symlink(t, site, filepath.Join(site, "a", "up"))
	symlink(t, filepath.Join(site, "a"), filepath.Join(site, "a", "self"))

	want := []string{"a/page.md", "index.md"}
	if got := discovered(t, site); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
}

func TestDuplicateLinksWalkedOnce(t *testing.T) {
	root := t.TempDir()
	site := filepath.Join(root, "site")
	write(t, filepath.Join(site, "docs", "a.md"), "a")
	symlink(t, filepath.Join(site, "docs"), filepath.Join(site, "latest"))

	want := []string{"docs/a.md"}
	if got := discovered(t, site); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
}

func TestBrokenSymlinkIsSkipped(t *testing.T) {
	root := t.TempDir()
	site := filepath.Join(root, "site")
	write(t, filepath.Join(site, "index.md"), "# hi")
	symlink(t, filepath.Join(root, "missing"), filepath.Join(site, "dead"))

	want := []string{"index.md"}
	if got := discovered(t, site); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
}
