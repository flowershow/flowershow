package files

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// agentNames are folders and files where AI coding tools keep settings,
// prompts, chat logs and sometimes keys. GitHub sync and the dashboard have the
// same list in packages/core/src/agent-paths.ts.
var agentNames = map[string]bool{
	".agent":         true,
	".agents":        true,
	".amazonq":       true,
	".augment":       true,
	".claude":        true,
	".cline":         true,
	".clinerules":    true,
	".codex":         true,
	".continue":      true,
	".cursor":        true,
	".cursorrules":   true,
	".factory":       true,
	".gemini":        true,
	".goose":         true,
	".junie":         true,
	".kiro":          true,
	".mcp.json":      true,
	".opencode":      true,
	".qwen":          true,
	".roo":           true,
	".serena":        true,
	".specstory":     true,
	".trae":          true,
	".windsurf":      true,
	".windsurfrules": true,
}

// agentFilter skips the files of AI coding tools in one published folder.
type agentFilter struct {
	// contentInclude entries that name such a path, which publishes it
	allowed []string
	// config.json's rules, to tell whether a file will be published
	includes, excludes []string
	// what was skipped, for the message
	skipped []string
}

// newAgentFilter reads contentInclude and contentExclude from baseDir's config.json. A config.json
// that can't be used allows nothing here.
func newAgentFilter(baseDir string) *agentFilter {
	f := &agentFilter{}
	data, err := os.ReadFile(filepath.Join(baseDir, "config.json"))
	if err != nil {
		return f
	}
	var cfg struct {
		ContentInclude []string `json:"contentInclude"`
		ContentExclude []string `json:"contentExclude"`
	}
	if json.Unmarshal(bytes.TrimPrefix(data, []byte("\xef\xbb\xbf")), &cfg) != nil {
		return f
	}
	f.includes, f.excludes = cfg.ContentInclude, cfg.ContentExclude
	for _, entry := range cfg.ContentInclude {
		if rule := strings.Trim(entry, "/"); hasAgentName(rule) {
			f.allowed = append(f.allowed, rule)
		}
	}
	return f
}

// skips reports whether relPath is left out, and remembers it. A folder is kept
// when a rule allows something inside it.
func (f *agentFilter) skips(relPath string, isDir bool) bool {
	p := normalizePath(relPath)
	if !hasAgentName(p) {
		return false
	}
	for _, rule := range f.allowed {
		if p == rule || strings.HasPrefix(p, rule+"/") || (isDir && strings.HasPrefix(rule, p+"/")) {
			return false
		}
	}
	f.skipped = append(f.skipped, p)
	return true
}

func hasAgentName(path string) bool {
	for _, name := range strings.Split(path, "/") {
		if agentNames[name] || strings.HasPrefix(name, ".aider") {
			return true
		}
	}
	return false
}

// reportSkippedAgentPaths says what was left out. It returns an error when
// that leaves nothing but settings files: publishing would then delete every
// page already online.
func reportSkippedAgentPaths(skipped []string, kept []FileInfo) error {
	if len(skipped) == 0 {
		return nil
	}
	const help = "To publish them on purpose, see https://flowershow.app/docs/reference/content-filtering#ai-agent-files"
	list := strings.Join(skipped, ", ")
	if len(skipped) > 5 {
		list = fmt.Sprintf("%s and %d more", strings.Join(skipped[:5], ", "), len(skipped)-5)
	}
	for _, f := range kept {
		if f.Path != "config.json" && f.Path != "custom.css" {
			fmt.Fprintf(os.Stderr, "Skipped AI agent files: %s. %s\n", list, help)
			return nil
		}
	}
	return fmt.Errorf("nothing to publish except AI agent files, which are skipped: %s\n%s", list, help)
}
