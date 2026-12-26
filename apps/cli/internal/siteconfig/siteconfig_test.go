package siteconfig

import (
	"os"
	"path/filepath"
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
	} {
		dir := t.TempDir()
		if err := os.WriteFile(filepath.Join(dir, FileName), []byte(body), 0644); err != nil {
			t.Fatal(err)
		}
		if cfg, err := Read(dir); err == nil {
			t.Errorf("expected an error for %q, got %+v", body, cfg)
		}
		if out, err := ApplyVisibility([]files.FileInfo{{Path: "a.md"}}, dir); err == nil || len(out) != 0 {
			t.Errorf("expected no files for %q, got %+v", body, out)
		}
	}
}

func TestRead_EmptyFileAndByteOrderMark(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, FileName)
	if err := os.WriteFile(path, []byte("\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if cfg, err := Read(dir); cfg != nil || err != nil {
		t.Fatalf("expected no config and no error for an empty file, got %+v, %v", cfg, err)
	}
	if err := os.WriteFile(path, []byte("\uFEFF{\"contentExclude\": [\"/privé\"]}"), 0644); err != nil {
		t.Fatal(err)
	}
	if cfg, err := Read(dir); err != nil || len(cfg.ContentExclude) != 1 || cfg.ContentExclude[0] != "/privé" {
		t.Fatalf("expected the byte order mark to be skipped, got %+v, %v", cfg, err)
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
	out, err := ApplyVisibility(discovered, dir)
	if err != nil {
		t.Fatal(err)
	}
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
	out, err := ApplyVisibility(discovered, dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(out) != 1 || out[0].Path != "index.md" || out[0].ProjectName != "myproject" {
		t.Fatalf("expected discovered to pass through unchanged, got %+v", out)
	}
}
