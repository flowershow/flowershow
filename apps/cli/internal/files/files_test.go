package files

import (
	"encoding/json"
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

func TestMultipleFilesKeepPathsRelativeToCommonRoot(t *testing.T) {
	root := t.TempDir()
	write(t, filepath.Join(root, "index.html"), "<p>")
	write(t, filepath.Join(root, "css", "style.css"), "p{}")
	cwd, _ := os.Getwd()
	defer os.Chdir(cwd)
	if err := os.Chdir(root); err != nil {
		t.Fatal(err)
	}
	got, err := DiscoverFiles([]string{"index.html", "css/style.css"})
	if err != nil {
		t.Fatal(err)
	}
	var paths []string
	for _, f := range got {
		paths = append(paths, f.Path)
	}
	if want := []string{"index.html", "css/style.css"}; !reflect.DeepEqual(paths, want) {
		t.Fatalf("got %v want %v", paths, want)
	}
}

func TestFilesOutsideCwdUseBaseNames(t *testing.T) {
	root := t.TempDir()
	write(t, filepath.Join(root, "site", "index.html"), "<p>")
	write(t, filepath.Join(root, "README.md"), "r")
	cwd, _ := os.Getwd()
	defer os.Chdir(cwd)
	if err := os.Chdir(filepath.Join(root, "site")); err != nil {
		t.Fatal(err)
	}
	got, err := DiscoverFiles([]string{"index.html", "../README.md"})
	if err != nil {
		t.Fatal(err)
	}
	var paths []string
	for _, f := range got {
		paths = append(paths, f.Path)
	}
	if want := []string{"index.html", "README.md"}; !reflect.DeepEqual(paths, want) {
		t.Fatalf("got %v want %v", paths, want)
	}
}

func TestSingleFileUsesBaseName(t *testing.T) {
	root := t.TempDir()
	write(t, filepath.Join(root, "sub", "a.md"), "a")
	got, err := DiscoverFiles([]string{filepath.Join(root, "sub", "a.md")})
	if err != nil || len(got) != 1 || got[0].Path != "a.md" {
		t.Fatalf("got %v err %v", got, err)
	}
}

func TestHasContentFile(t *testing.T) {
	cases := []struct {
		name  string
		paths []string
		want  bool
	}{
		{"markdown", []string{"index.md"}, true},
		{"mdx", []string{"post.mdx"}, true},
		{"html", []string{"index.html"}, true},
		{"pdf only", []string{"report.pdf"}, true},
		{"docx only", []string{"notes.docx"}, true},
		{"csv only", []string{"data.csv"}, true},
		{"tsv only", []string{"data.tsv"}, true},
		{"upper-case pdf", []string{"REPORT.PDF"}, true},
		{"mixed-case csv", []string{"Data.Csv"}, true},
		{"nested pdf", []string{"docs/report.pdf"}, true},
		{"images and css only", []string{"logo.png", "style.css"}, false},
		{"no files", nil, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := hasContentFile(tc.paths); got != tc.want {
				t.Fatalf("hasContentFile(%v) = %v, want %v", tc.paths, got, tc.want)
			}
		})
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

func TestDefaultListCanBeBroughtBack(t *testing.T) {
	dir := t.TempDir()
	for _, p := range []string{"index.md", ".env", "own.log", "docs/build/a.md", "node_modules/a/x.js", "node_modules/b/x.js", "node_modules/loose.js", "drafts/a.log", ".claude/settings.json", ".claude/skills/a.md", ".aider.input.history", "AGENTS.md"} {
		write(t, filepath.Join(dir, p), "x")
	}
	write(t, filepath.Join(dir, ".gitignore"), "own.log\n")

	write(t, filepath.Join(dir, "config.json"), `{"contentExclude": ["/drafts"]}`)
	ig := loadIgnore(dir)
	if _, err := scanDirectory(dir, dir, ig); err != nil {
		t.Fatal(err)
	}
	// own.log and drafts are the user's choice, and .gitignore is not worth a mention.
	if want := []string{".aider.input.history", ".claude/", ".env", "docs/build/", "node_modules/"}; !reflect.DeepEqual(ig.skipped, want) {
		t.Fatalf("skipped %v want %v", ig.skipped, want)
	}

	write(t, filepath.Join(dir, "config.json"), `{"contentInclude": ["/", "/.env", "/docs/build", "/node_modules/a", "/own.log", "/.claude/skills"]}`)
	want := []string{".claude/skills/a.md", ".env", "AGENTS.md", "config.json", "docs/build/a.md", "index.md", "node_modules/a/x.js"}
	if got := discovered(t, dir); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
}

func TestCheckFolder(t *testing.T) {
	const page = ".claude/skills/a.md"
	for _, tc := range []struct {
		name  string
		files map[string]string
		stops bool
	}{
		{"only agent pages", map[string]string{page: "x", "config.json": "{}", "package.json": "{}", "LICENSE.txt": "x", "404.md": "x", "_footer.html": "x"}, true},
		{"a canvas left", map[string]string{page: "x", "index.canvas": "{}"}, false},
		{"a page left", map[string]string{page: "x", "index.md": "x"}, false},
		{"the page left is excluded", map[string]string{page: "x", "index.md": "x", "config.json": `{"contentExclude": ["/index.md"]}`}, true},
		{"agent folder without pages", map[string]string{".claude/settings.json": "{}", "logo.png": "x"}, false},
		{"nothing skipped", map[string]string{"config.json": "{}", "install": "x"}, false},
		{"pages fl never published", map[string]string{"node_modules/a/README.md": "x", "node_modules/a/.claude/b.md": "x", "logo.png": "x"}, false},
		{"agent folder excluded", map[string]string{page: "x", "logo.png": "x", "config.json": `{"contentExclude": ["/.claude"]}`}, false},
		{"agent folder in .gitignore", map[string]string{page: "x", "logo.png": "x", ".gitignore": ".claude/\n"}, false},
		{"agent folder included", map[string]string{page: "x", "config.json": `{"contentInclude": ["/.claude/skills"]}`}, false},
	} {
		dir := t.TempDir()
		for p, content := range tc.files {
			write(t, filepath.Join(dir, p), content)
		}
		infos, err := DiscoverFiles([]string{dir})
		if err != nil {
			t.Fatal(err)
		}
		ig := loadIgnore(dir)
		infos = FilterVisible(infos, ig.includes, ig.excludes)
		if err := CheckFolder(dir, infos); (err != nil) != tc.stops {
			t.Errorf("%s: got %v", tc.name, err)
		}
	}
}

func TestCheckFolderFollowsLinks(t *testing.T) {
	root := t.TempDir()
	write(t, filepath.Join(root, "shared/skills/a.md"), "x")
	write(t, filepath.Join(root, "site/logo.png"), "x")
	for link, target := range map[string]string{"site/.claude": "shared", "link": "site"} {
		if err := os.Symlink(filepath.Join(root, target), filepath.Join(root, link)); err != nil {
			t.Skip("no symlinks here")
		}
	}
	if err := CheckFolder(filepath.Join(root, "link"), []FileInfo{{Path: "logo.png"}}); err == nil {
		t.Fatal("agent pages behind a link not found")
	}
}

func TestGitignoreBringsBackAnAgentFolder(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, ".claude/skills/a.md"), "x")
	write(t, filepath.Join(dir, ".gitignore"), "!.claude/\n")
	if got := discovered(t, dir); !reflect.DeepEqual(got, []string{".claude/skills/a.md"}) {
		t.Fatalf("got %v", got)
	}
}

// The cases GitHub sync's list is tested with.
func TestDefaultListSharedCases(t *testing.T) {
	data, err := os.ReadFile("../../../../packages/core/src/default-skips.cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases [][]json.RawMessage
	if err := json.Unmarshal(data, &cases); err != nil || len(cases) == 0 {
		t.Fatalf("%d cases, %v", len(cases), err)
	}
	for _, c := range cases {
		var path string
		var want *string
		ig := loadIgnore(t.TempDir())
		for i, target := range []any{&path, &ig.includes, &want} {
			if err := json.Unmarshal(c[i], target); err != nil {
				t.Fatal(err)
			}
		}
		skipped := ig.skips(path, false)
		if skipped != (want != nil) || (skipped && !reflect.DeepEqual(ig.skipped, []string{*want})) {
			t.Errorf("%s: got %v %v", c, skipped, ig.skipped)
		}
	}
}

func TestListedFilesInsideANamedFolderStayOut(t *testing.T) {
	dir := t.TempDir()
	for _, p := range []string{"index.md", ".claude/settings.json", ".claude/skills/a.md", ".claude/skills/.env", ".claude/skills/a/run.log", ".claude/skills/a/node_modules/b/x.md", "node_modules/mermaid/dist/mermaid.min.js", "node_modules/mermaid/node_modules/d3/x.js"} {
		write(t, filepath.Join(dir, p), "x")
	}
	write(t, filepath.Join(dir, "config.json"), `{"contentInclude": ["/", "/.claude/skills", "/node_modules/mermaid"]}`)
	want := []string{".claude/skills/a.md", "config.json", "index.md", "node_modules/mermaid/dist/mermaid.min.js"}
	if got := discovered(t, dir); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
	write(t, filepath.Join(dir, "config.json"), `{"contentInclude": ["/", "/.claude/skills/.env"]}`)
	want = []string{".claude/skills/.env", "config.json", "index.md"}
	if got := discovered(t, dir); !reflect.DeepEqual(got, want) {
		t.Fatalf("named file: got %v want %v", got, want)
	}
}

// A negated line brings back what it names, not listed files inside it.
func TestGitignoreNegations(t *testing.T) {
	const include = `{"contentInclude": ["/", "/.claude/skills"]}`
	for _, tc := range []struct {
		gitignore, config string
		want              []string
	}{
		{".env\n*.log\n.claude/*\n!.claude/skills\n", include, []string{".claude/skills/a.md"}},
		{".claude/*\n!.claude/skills/\n", include, []string{".claude/skills/a.md"}},
		{"!.claude/skills\n", include, []string{".claude/skills/a.md"}},
		{"!.claude/skills/\n", include, []string{".claude/skills/a.md"}},
		{"!.claude\n", "{}", []string{".claude/b.md", ".claude/skills/a.md"}},
		{"!.claude/\n", "{}", []string{".claude/b.md", ".claude/skills/a.md"}},
		{"!build\n", "{}", []string{"build/a.md"}},
		{"!build/\n", "{}", []string{"build/a.md"}},
		{"!build\n!build/.env\n", "{}", []string{"build/.env", "build/a.md"}},
		{"build/a.md\n!build\n", "{}", nil},
		{"*.md\n!index.md\n", "{}", nil},
		{"*\n!*/\n!*.md\n!config.json\n", "{}", nil},
		{"*\n!*/\n!*.*\n", "{}", nil},
		{"!.*\n", "{}", nil},
		{"!.env\n", include, []string{".claude/skills/.env", ".claude/skills/a.md"}},
	} {
		dir := t.TempDir()
		for _, p := range []string{"index.md", "build/a.md", "build/.env", "build/node_modules/k.md", ".claude/b.md", ".claude/.cursor/c.md", ".claude/skills/a.md", ".claude/skills/.env", ".claude/skills/run.log", ".claude/skills/node_modules/k.md"} {
			write(t, filepath.Join(dir, p), "x")
		}
		write(t, filepath.Join(dir, ".gitignore"), tc.gitignore)
		write(t, filepath.Join(dir, "config.json"), tc.config)
		want := append(tc.want, "config.json", "index.md")
		sort.Strings(want)
		if got := discovered(t, dir); !reflect.DeepEqual(got, want) {
			t.Errorf("%q: got %v want %v", tc.gitignore, got, want)
		}
	}
}
