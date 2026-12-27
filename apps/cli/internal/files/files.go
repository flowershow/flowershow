package files

import (
	"bufio"
	"crypto/sha1"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// GitHub sync uses this list too, without dist/, build/ and coverage/: see
// packages/core/src/default-skips.ts (a test there compares them).
var defaultIgnorePatterns = []string{
	".git/",
	".gitignore",
	".flowershow",
	"node_modules/",
	".DS_Store",
	"Thumbs.db",
	".env",
	".env.*",
	"*.log",
	".cache/",
	"dist/",
	"build/",
	".next/",
	".vercel/",
	".turbo/",
	"coverage/",
	".nyc_output/",
	// AI coding tools: settings, prompts, chat logs and sometimes keys.
	".agent/",
	".agents/",
	".aider*",
	".amazonq/",
	".augment/",
	".claude/",
	".cline/",
	".clinerules",
	".codex/",
	".continue/",
	".cursor/",
	".cursorrules",
	".factory/",
	".gemini/",
	".goose/",
	".junie/",
	".kiro/",
	".mcp.json",
	".opencode/",
	".qwen/",
	".roo/",
	".serena/",
	".specstory/",
	".trae/",
	".windsurf/",
	".windsurfrules",
}

// FileInfo holds metadata and content for a discovered file.
type FileInfo struct {
	OriginalPath string
	Path         string // normalized relative path (forward slashes)
	Size         int64
	SHA          string
	Extension    string
	Content      []byte
	ProjectName  string // only set on first file
}

// ignoreList is a compiled set of gitignore-style patterns.
type ignoreList struct {
	patterns []pattern
	// config.json's contentInclude, which can bring default-list files back.
	includes []string
	excludes []string
	// what only the default list left out, for the message after the scan
	skipped []string
}

type pattern struct {
	raw     string
	negate  bool
	dirOnly bool
	// segments after splitting on '/'
	parts []string
}

func compilePatterns(lines []string) *ignoreList {
	il := &ignoreList{}
	for _, line := range lines {
		line = strings.TrimRight(line, "\r")
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		negate := false
		if strings.HasPrefix(line, "!") {
			negate = true
			line = line[1:]
		}
		dirOnly := strings.HasSuffix(line, "/")
		if dirOnly {
			line = strings.TrimSuffix(line, "/")
		}
		parts := strings.Split(strings.Trim(line, "/"), "/")
		il.patterns = append(il.patterns, pattern{
			raw:     line,
			negate:  negate,
			dirOnly: dirOnly,
			parts:   parts,
		})
	}
	return il
}

// ignores reports whether relPath, or a folder it is in, is ignored. As in git, a
// negated line brings back only what it names, not ignored files inside it.
func (il *ignoreList) ignores(relPath string, isDir bool) bool {
	parts := strings.Split(normalizePath(relPath), "/")
	for i := range parts {
		if ignored, _ := il.verdict(parts[:i+1], i < len(parts)-1 || isDir); ignored {
			return true
		}
	}
	return false
}

// verdict is what the last line that names this very file or folder says.
// negated is false when that line is only a wildcard (`!*/`, `!*.*`): it names nothing.
func (il *ignoreList) verdict(parts []string, isDir bool) (ignored, negated bool) {
	for _, p := range il.patterns {
		if (p.dirOnly && !isDir) || !matchPattern(p, parts) {
			continue
		}
		ignored = !p.negate
		negated = p.negate && strings.Trim(p.parts[len(p.parts)-1], "*.") != ""
	}
	return ignored, negated
}

// Folders on the default list that GitHub sync publishes.
var buildOutput = []string{"dist", "build", "coverage"}

// skips reports whether relPath is left out, and notes it when only the default
// list is the reason. A contentInclude entry brings back what it names, but the
// list still applies to everything below it, as in GitHub sync.
func (il *ignoreList) skips(relPath string, isDir bool) bool {
	relPath = normalizePath(relPath)
	n := len(defaultIgnorePatterns)
	defaults, own := &ignoreList{patterns: il.patterns[:n]}, &ignoreList{patterns: il.patterns[n:]}
	if own.ignores(relPath, isDir) {
		return true
	}
	// How much of the path the longest entry names.
	named := 0
	for _, rule := range il.includes {
		rule = strings.Trim(rule, "/")
		if rule == "" {
			continue
		}
		if isDir && strings.HasPrefix(rule, relPath+"/") {
			return false // on the way to what the entry names
		}
		if relPath == rule || strings.HasPrefix(relPath, rule+"/") {
			named = max(named, strings.Count(rule, "/")+1)
		}
	}
	parts := strings.Split(relPath, "/")
	name, broughtBack := "", false
	for i, part := range parts {
		p, folder := strings.Join(parts[:i+1], "/"), i < len(parts)-1 || isDir
		if !defaults.ignores(part, folder) {
			continue
		}
		// A line such as !build/ in .gitignore wins.
		if _, negated := own.verdict(parts[:i+1], folder); negated {
			continue
		}
		if i < named {
			broughtBack = true
			continue
		}
		// A package named in node_modules is of little use without its dist/.
		if broughtBack && slices.Contains(buildOutput, part) {
			continue
		}
		name = p
		if folder {
			name += "/"
		}
		break
	}
	if name == "" {
		return false
	}
	switch filepath.Base(name) {
	case ".git", ".gitignore", ".flowershow", ".DS_Store", "Thumbs.db":
		// Not worth a mention.
	default:
		if IsPathVisible(relPath, il.includes, il.excludes) && !slices.Contains(il.skipped, name) {
			il.skipped = append(il.skipped, name)
		}
	}
	return true
}

// skippedNote is the line GitHub sync shows in the publish history.
func skippedNote(skipped []string) string {
	names, more := skipped, ""
	if len(names) > 5 {
		names, more = names[:5], fmt.Sprintf(" and %d more", len(skipped)-5)
	}
	return fmt.Sprintf("Skipped %d by default: %s%s. How to publish them: https://flowershow.app/docs/reference/content-filtering#skipped-files", len(skipped), strings.Join(names, ", "), more)
}

// matchPattern reports whether p matches the end of the path.
func matchPattern(p pattern, parts []string) bool {
	start := len(parts) - len(p.parts)
	if start < 0 {
		return false
	}
	for i, seg := range p.parts {
		if !globMatch(seg, parts[start+i]) {
			return false
		}
	}
	return true
}

// globMatch matches a single path segment against a glob pattern.
func globMatch(pattern, name string) bool {
	// Simple glob: only '*' wildcard supported within a segment
	if pattern == "*" {
		return true
	}
	if !strings.Contains(pattern, "*") {
		return pattern == name
	}
	// Use filepath.Match for glob within a segment
	matched, _ := filepath.Match(pattern, name)
	return matched
}

func loadIgnore(baseDir string) *ignoreList {
	patterns := make([]string, len(defaultIgnorePatterns))
	copy(patterns, defaultIgnorePatterns)

	gitignorePath := filepath.Join(baseDir, ".gitignore")
	if f, err := os.Open(gitignorePath); err == nil {
		defer f.Close()
		scanner := bufio.NewScanner(f)
		for scanner.Scan() {
			patterns = append(patterns, scanner.Text())
		}
	}

	il := compilePatterns(patterns)
	if data, err := os.ReadFile(filepath.Join(baseDir, "config.json")); err == nil {
		var cfg struct {
			ContentInclude []string `json:"contentInclude"`
			ContentExclude []string `json:"contentExclude"`
		}
		if json.Unmarshal(data, &cfg) == nil {
			il.includes, il.excludes = cfg.ContentInclude, cfg.ContentExclude
		}
	}
	return il
}

func sha1Hex(content []byte) string {
	h := sha1.New()
	// Git blob SHA format: "blob {size}\0{content}"
	fmt.Fprintf(h, "blob %d\x00", len(content))
	h.Write(content)
	return fmt.Sprintf("%x", h.Sum(nil))
}

func getExtension(path string) string {
	ext := filepath.Ext(path)
	if ext == "" {
		return ""
	}
	return strings.ToLower(ext[1:])
}

func normalizePath(path string) string {
	return strings.ReplaceAll(path, string(os.PathSeparator), "/")
}

// scanDirectory walks dirPath and returns the files to publish. Symlinks are
// followed: a symlink to a file is published as that file, and a symlink to a
// directory is walked as if it were a real directory. A directory that is
// already walked (a symlink cycle, or a second link to the same place) is
// skipped with a warning, as are broken symlinks.
func scanDirectory(dirPath, baseDir string, ig *ignoreList) ([]string, error) {
	var files []string

	realRoot, err := filepath.EvalSymlinks(dirPath)
	if err != nil {
		return nil, err
	}

	// Each real directory is walked at most once, which stops loops and
	// exponential blowup from several links to the same place.
	visited := map[string]bool{realRoot: true}
	var walk func(dir string) error
	walk = func(dir string) error {
		entries, err := os.ReadDir(dir)
		if err != nil {
			return err
		}
		for _, entry := range entries {
			path := filepath.Join(dir, entry.Name())
			relPath, err := filepath.Rel(baseDir, path)
			if err != nil {
				return err
			}

			// os.Stat follows symlinks, so isDir reflects the link target.
			info, err := os.Stat(path)
			if err != nil {
				if entry.Type()&os.ModeSymlink != 0 {
					if !ig.ignores(relPath, false) {
						fmt.Fprintf(os.Stderr, "Warning: skipping broken symlink %s\n", relPath)
					}
					continue
				}
				return err
			}
			isDir := info.IsDir()

			if ig.skips(relPath, isDir) {
				continue
			}

			if !isDir {
				if info.Mode().IsRegular() {
					files = append(files, path)
				}
				continue
			}

			real, err := filepath.EvalSymlinks(path)
			if err != nil {
				fmt.Fprintf(os.Stderr, "Warning: skipping %s: %v\n", relPath, err)
				continue
			}
			if visited[real] {
				fmt.Fprintf(os.Stderr, "Warning: skipping %s: already published from another path (symlink loop or duplicate link)\n", relPath)
				continue
			}
			visited[real] = true
			if err := walk(path); err != nil {
				return err
			}
		}
		return nil
	}

	if err := walk(dirPath); err != nil {
		return nil, err
	}
	if len(ig.skipped) > 0 {
		fmt.Fprintln(os.Stderr, skippedNote(ig.skipped))
	}
	return files, nil
}

// commonFileRoot returns the deepest directory that contains every individual
// file given on the command line (directories are published relative to
// themselves, so they don't take part). It is "" when there are no files or
// the paths can't be resolved.
func commonFileRoot(inputPaths []string) string {
	var root string
	count := 0
	for _, p := range inputPaths {
		info, err := os.Stat(p)
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		count++
		abs, err := filepath.Abs(p)
		if err != nil {
			return ""
		}
		dir := filepath.Dir(abs)
		if root == "" {
			root = dir
			continue
		}
		for {
			rel, err := filepath.Rel(root, dir)
			if err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
				break
			}
			parent := filepath.Dir(root)
			if parent == root {
				return ""
			}
			root = parent
		}
	}
	// Only keep folders when every file sits at or below the current folder.
	// Otherwise (e.g. `../README.md`, or unrelated trees) the common root would
	// leak local folder names into the site, so fall back to file names.
	if count < 2 {
		return ""
	}
	if cwd, err := os.Getwd(); err == nil && root != "" {
		rel, err := filepath.Rel(cwd, root)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
			return ""
		}
		// A root below cwd is fine only if it is cwd or an ancestor-free subfolder:
		// use cwd so `fl css/a.css css/b.css` keeps `css/`.
		return cwd
	}
	return root
}

// filePublishPath is the site path for an individual file: relative to the
// common root of all given files, so `fl index.html css/style.css` keeps
// css/style.css. It falls back to the file name.
func filePublishPath(inputPath, root string) string {
	if root != "" {
		if abs, err := filepath.Abs(inputPath); err == nil {
			if rel, err := filepath.Rel(root, abs); err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
				return normalizePath(rel)
			}
		}
	}
	return normalizePath(filepath.Base(inputPath))
}

// DiscoverFiles discovers files from one or more paths (files or directories).
func DiscoverFiles(inputPaths []string) ([]FileInfo, error) {
	if len(inputPaths) == 0 {
		return nil, fmt.Errorf("no paths provided")
	}

	var allFiles []FileInfo
	var projectName string
	fileRoot := commonFileRoot(inputPaths)

	for i, inputPath := range inputPaths {
		info, err := os.Stat(inputPath)
		if err != nil {
			return nil, fmt.Errorf("cannot access path %s: %w", inputPath, err)
		}

		isFirst := i == 0

		if info.Mode().IsRegular() {
			content, err := os.ReadFile(inputPath)
			if err != nil {
				return nil, err
			}
			base := filepath.Base(inputPath)
			ext := getExtension(inputPath)
			if isFirst {
				projectName = strings.TrimSuffix(base, filepath.Ext(base))
			}
			allFiles = append(allFiles, FileInfo{
				OriginalPath: inputPath,
				Path:         filePublishPath(inputPath, fileRoot),
				Size:         info.Size(),
				SHA:          sha1Hex(content),
				Extension:    ext,
				Content:      content,
			})
		} else if info.IsDir() {
			if isFirst && projectName == "" {
				projectName = filepath.Base(inputPath)
			}
			ig := loadIgnore(inputPath)
			filePaths, err := scanDirectory(inputPath, inputPath, ig)
			if err != nil {
				return nil, err
			}
			for _, filePath := range filePaths {
				content, err := os.ReadFile(filePath)
				if err != nil {
					return nil, err
				}
				fi, err := os.Stat(filePath)
				if err != nil {
					return nil, err
				}
				relPath, _ := filepath.Rel(inputPath, filePath)
				allFiles = append(allFiles, FileInfo{
					OriginalPath: filePath,
					Path:         normalizePath(relPath),
					Size:         fi.Size(),
					SHA:          sha1Hex(content),
					Extension:    getExtension(filePath),
					Content:      content,
				})
			}
		} else {
			return nil, fmt.Errorf("invalid path: %s is neither a file nor a directory", inputPath)
		}
	}

	if len(allFiles) > 0 && projectName != "" {
		allFiles[0].ProjectName = projectName
	}

	return allFiles, nil
}

// GetProjectName returns the project name derived from the first file.
func GetProjectName(files []FileInfo) (string, error) {
	if len(files) == 0 {
		return "", fmt.Errorf("no files discovered")
	}
	if files[0].ProjectName == "" {
		return "", fmt.Errorf("project name not found in files")
	}
	return files[0].ProjectName, nil
}

// CheckFolder stops a publish of the folder dir that would leave a site without
// pages because the only ones are in files of AI coding tools. fl 2.12.0 and
// older published those; a folder publish removes what isn't sent. The rest of
// the default list was never published, so it doesn't count.
func CheckFolder(dir string, discovered []FileInfo) error {
	for _, f := range discovered {
		switch f.Path {
		case "404.md", "404.mdx", "_footer.html", "_navbar.html":
			continue
		}
		if hasContentFile([]string{f.Path}) {
			return nil
		}
	}
	older := compilePatterns(defaultIgnorePatterns[:slices.Index(defaultIgnorePatterns, ".agent/")])
	ig := loadIgnore(dir)
	own := &ignoreList{patterns: ig.patterns[len(defaultIgnorePatterns):]}
	// Follows links like the scan does. What can't be read is not a page.
	visited := map[string]bool{}
	var walk func(folder string)
	walk = func(folder string) {
		real, err := filepath.EvalSymlinks(filepath.Join(dir, folder))
		if err != nil || visited[real] {
			return
		}
		visited[real] = true
		entries, _ := os.ReadDir(real)
		for _, entry := range entries {
			rel := filepath.Join(folder, entry.Name())
			info, err := os.Stat(filepath.Join(dir, rel))
			if err != nil || older.ignores(rel, info.IsDir()) || own.ignores(rel, info.IsDir()) {
				continue
			}
			if info.IsDir() {
				walk(rel)
			} else if hasContentFile([]string{rel}) {
				ig.skips(rel, false)
			}
		}
	}
	walk("")
	if len(ig.skipped) == 0 {
		return nil
	}
	return fmt.Errorf("the only pages here are skipped by default (%s), so nothing was changed. To publish them, name them in contentInclude in config.json. To leave them out, name them in contentExclude. See https://flowershow.app/docs/reference/content-filtering#publish-a-skipped-file", strings.Join(ig.skipped, ", "))
}

// ValidateFiles checks that files were discovered and warns if no page-producing file is found.
func ValidateFiles(files []FileInfo) error {
	if len(files) == 0 {
		return fmt.Errorf("no files found to publish")
	}
	paths := make([]string, 0, len(files))
	for _, f := range files {
		paths = append(paths, f.Path)
	}
	if !hasContentFile(paths) {
		fmt.Fprintln(os.Stderr, "Warning: No pages found (Markdown, HTML, Word, PDF or CSV). The site will be empty.")
	}
	return nil
}

// hasContentFile reports whether any path is a file that becomes a site page:
// Markdown, HTML, Word, PDF, CSV or TSV (extension match is case-insensitive).
func hasContentFile(paths []string) bool {
	for _, p := range paths {
		switch getExtension(p) {
		case "md", "mdx", "html", "canvas", "docx", "pdf", "csv", "tsv":
			return true
		}
	}
	return false
}
