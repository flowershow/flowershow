package siteconfig

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/flowershow/publish/internal/files"
)

func TestRead_ParsesContentExcludeAndInclude(t *testing.T) {
	dir := t.TempDir()
	body := `{"title": "fl exclude test", "contentExclude": ["/secret"], "contentInclude": ["/public"]}`
	if err := os.WriteFile(filepath.Join(dir, FileName), []byte(body), 0644); err != nil {
		t.Fatal(err)
	}
	cfg, err := Read(dir)
	if err != nil || cfg == nil {
		t.Fatalf("expected config to be parsed, got %v", err)
	}
	if len(cfg.ContentExclude) != 1 || cfg.ContentExclude[0] != "/secret" {
		t.Fatalf("unexpected ContentExclude: %v", cfg.ContentExclude)
	}
	if len(cfg.ContentInclude) != 1 || cfg.ContentInclude[0] != "/public" {
		t.Fatalf("unexpected ContentInclude: %v", cfg.ContentInclude)
	}
}

func TestRead_MissingFile(t *testing.T) {
	dir := t.TempDir()
	if cfg, err := Read(dir); cfg != nil || err != nil {
		t.Fatalf("expected no config and no error for missing file, got %+v, %v", cfg, err)
	}
}

func TestRead_FolderNamedConfigJSON(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, FileName), 0755); err != nil {
		t.Fatal(err)
	}
	if cfg, err := Read(dir); cfg != nil || err != nil {
		t.Fatalf("expected a folder to be ignored, got %+v, %v", cfg, err)
	}
}

func TestRead_UnusableFile(t *testing.T) {
	for _, body := range []string{
		"{not json",
		`{"contentExclude": "/secret"}`,
		`["/secret"]`,
		"null",
		"{\"contentExclude\": [\"/priv\xe9\"]}",
		// Ignored by older versions, so it must not start to work.
		"\uFEFF{\"contentExclude\": [\"/secret\"]}",
		"\u00a0{\"contentExclude\": [\"/secret\"]}",
		"{\"contentExclude\": [\"/secret\"]}\u00a0",
		"{\"contentExclude\": [\"/secret\"]}\u2028",
		"\f{\"contentExclude\": [\"/secret\"]}",
	} {
		dir := t.TempDir()
		if err := os.WriteFile(filepath.Join(dir, FileName), []byte(body), 0644); err != nil {
			t.Fatal(err)
		}
		if cfg, err := Read(dir); err == nil {
			t.Errorf("expected an error for %q, got %+v", body, cfg)
		}
	}
}

func TestRead_EmptyFile(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, FileName), []byte("\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if cfg, err := Read(dir); cfg != nil || err != nil {
		t.Fatalf("expected no config and no error for an empty file, got %+v, %v", cfg, err)
	}
}

func TestApplyVisibility_FiltersAndPreservesProjectName(t *testing.T) {
	dir := t.TempDir()
	body := `{"contentExclude": ["/secret"]}`
	if err := os.WriteFile(filepath.Join(dir, FileName), []byte(body), 0644); err != nil {
		t.Fatal(err)
	}
	discovered := []files.FileInfo{
		{Path: "secret/page.md", ProjectName: "myproject"},
		{Path: "public/page.md"},
	}
	cfg, err := Read(dir)
	if err != nil {
		t.Fatal(err)
	}
	out := ApplyVisibility(discovered, cfg)
	if len(out) != 1 || out[0].Path != "public/page.md" {
		t.Fatalf("expected only public/page.md to survive, got %+v", out)
	}
	if out[0].ProjectName != "myproject" {
		t.Fatalf("expected ProjectName to be carried over to the new first element, got %q", out[0].ProjectName)
	}
}

func TestApplyVisibility_NoConfigReturnsUnchanged(t *testing.T) {
	dir := t.TempDir()
	discovered := []files.FileInfo{{Path: "index.md", ProjectName: "myproject"}}
	cfg, err := Read(dir)
	if err != nil {
		t.Fatal(err)
	}
	out := ApplyVisibility(discovered, cfg)
	if len(out) != 1 || out[0].Path != "index.md" || out[0].ProjectName != "myproject" {
		t.Fatalf("expected discovered to pass through unchanged, got %+v", out)
	}
}

func TestRead_SaysWhatIsWrong(t *testing.T) {
	for body, want := range map[string]string{
		"{\n  \"title\": \"a\",\n  \"contentExclude\": [\"/a\",]\n}": "Line 3",
		`{"contentExclude": "/a"}`:                                   "contentExclude in config.json must be a list of paths",
	} {
		dir := t.TempDir()
		if err := os.WriteFile(filepath.Join(dir, FileName), []byte(body), 0644); err != nil {
			t.Fatal(err)
		}
		if _, err := Read(dir); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("want %q in the message, got: %v", want, err)
		}
	}
}

func TestRead_LinkToMissingFile(t *testing.T) {
	dir := t.TempDir()
	if err := os.Symlink(filepath.Join(dir, "gone.json"), filepath.Join(dir, FileName)); err != nil {
		t.Skip(err)
	}
	if cfg, err := Read(dir); err == nil {
		t.Fatalf("expected an error, got %+v", cfg)
	}
}
