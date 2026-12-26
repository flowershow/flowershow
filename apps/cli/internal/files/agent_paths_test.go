package files

import (
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// The same cases as packages/core/src/agent-paths.test.ts, without the accent
// one: like the rest of fl, this compares names as they are spelled.
func TestAgentPaths(t *testing.T) {
	cases := []struct {
		path     string
		includes string
		skipped  bool
	}{
		{".claude/settings.json", `[]`, true},
		{"app/.cursor/rules/a.mdc", `[]`, true},
		{".mcp.json", `[]`, true},
		{".aider.chat.history.md", `[]`, true},
		{"CLAUDE.md", `[]`, false},
		{"AGENTS.md", `[]`, false},
		{"skills/a/SKILL.md", `[]`, false},
		{"claude/notes.md", `[]`, false},
		{".claude-notes/a.md", `[]`, false},
		{".well-known/security.txt", `[]`, false},
		{".claude/settings.json", `["/"]`, true},
		{".claude/skills/a.md", `["/", "/.claude/skills"]`, false},
		{".claude/skills/a.md", `[".claude/skills/"]`, false},
		{".claude/settings.json", `["/", "/.claude/skills"]`, true},
		{".claude/skills-old/a.md", `["/index.md", "/.claude/skills"]`, true},
		{"app/.claude/a.md", `["/app", "/index.md"]`, true},
	}
	for _, c := range cases {
		dir := t.TempDir()
		write(t, filepath.Join(dir, "index.md"), "# hi")
		write(t, filepath.Join(dir, "config.json"), `{"contentInclude": `+c.includes+`}`)
		write(t, filepath.Join(dir, c.path), "x")
		found := false
		for _, p := range discovered(t, dir) {
			found = found || p == c.path
		}
		if found == c.skipped {
			t.Errorf("%s with contentInclude %s: published %v, want %v", c.path, c.includes, found, !c.skipped)
		}
	}
}

func TestAgentFolderItselfIsPublished(t *testing.T) {
	dir := filepath.Join(t.TempDir(), ".claude", "skills")
	write(t, filepath.Join(dir, "a.md"), "x")
	if got := discovered(t, dir); !reflect.DeepEqual(got, []string{"a.md"}) {
		t.Fatalf("got %v", got)
	}
	file := filepath.Join(dir, "a.md")
	if got := discovered(t, file); !reflect.DeepEqual(got, []string{"a.md"}) {
		t.Fatalf("got %v", got)
	}
}

func TestOnlyAgentFilesStopsThePublish(t *testing.T) {
	for _, config := range []string{`{}`, `{"contentExclude": ["/drafts"]}`} {
		dir := t.TempDir()
		write(t, filepath.Join(dir, "config.json"), config)
		write(t, filepath.Join(dir, ".claude", "a.md"), "x")
		if strings.Contains(config, "drafts") {
			write(t, filepath.Join(dir, "drafts", "a.md"), "x")
		}
		_, err := DiscoverFiles([]string{dir})
		if err == nil || !strings.Contains(err.Error(), "AI agent files") {
			t.Fatalf("config %s: got %v", config, err)
		}
	}
}

// A skipped link must not count as the first path to the folder it points to.
func TestSkippedAgentLinkDoesNotHideTheFolder(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, "skills", "a.md"), "x")
	write(t, filepath.Join(dir, ".claude", "settings.json"), "{}")
	symlink(t, filepath.Join(dir, "skills"), filepath.Join(dir, ".agents"))
	symlink(t, filepath.Join(dir, "skills"), filepath.Join(dir, ".claude", "skills"))
	if got := discovered(t, dir); !reflect.DeepEqual(got, []string{"skills/a.md"}) {
		t.Fatalf("got %v", got)
	}
}
