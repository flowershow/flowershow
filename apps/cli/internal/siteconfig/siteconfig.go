package siteconfig

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"unicode/utf8"

	"github.com/flowershow/publish/internal/files"
)

const FileName = "config.json"

// Config holds the subset of config.json fields the CLI needs to replicate
// GitHub-sync's content visibility rules.
type Config struct {
	ContentInclude []string `json:"contentInclude"`
	ContentExclude []string `json:"contentExclude"`
}

// Read reads config.json from dirPath. It returns nil if there is no such file
// or it is empty, and an error if the file is there but can't be used: going on
// without its rules would publish files it excludes.
//
// A file that older versions of fl ignored must give an error here, never start
// to work: its rules would then remove pages the owner sees on the site.
func Read(dirPath string) (*Config, error) {
	path := filepath.Join(dirPath, FileName)
	if _, err := os.Lstat(path); errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	info, err := os.Stat(path)
	if err == nil && info.IsDir() {
		return nil, nil
	}
	data, err := os.ReadFile(path) // also fails for a link to a missing file
	if err != nil {
		return nil, unusable("config.json can't be read: %s", err)
	}
	// json.Unmarshal silently replaces invalid UTF-8, and such a path matches no file.
	if !utf8.Valid(data) {
		return nil, unusable("config.json isn't saved as UTF-8. Save it as UTF-8")
	}
	if bytes.HasPrefix(data, []byte("\uFEFF")) {
		return nil, unusable("config.json starts with a byte order mark (BOM), an invisible character. Save it as UTF-8 without BOM")
	}
	data = bytes.TrimRight(data, " \t\r\n")
	if len(data) == 0 {
		return nil, nil
	}
	if bytes.TrimLeft(data, " \t\r\n")[0] != '{' {
		return nil, unusable("config.json must start with {")
	}
	var cfg Config
	err = json.Unmarshal(data, &cfg)
	var syntaxErr *json.SyntaxError
	var typeErr *json.UnmarshalTypeError
	switch {
	case errors.As(err, &syntaxErr):
		line := 1 + bytes.Count(data[:max(0, min(int(syntaxErr.Offset)-1, len(data)))], []byte("\n"))
		return nil, unusable("config.json isn't valid JSON. Line %d: %s", line, syntaxErr)
	case errors.As(err, &typeErr):
		return nil, unusable("%s in config.json must be a list of paths, like [\"/drafts\"]", typeErr.Field)
	case err != nil:
		return nil, unusable("config.json isn't valid: %s", err)
	}
	return &cfg, nil
}

func unusable(format string, args ...any) error {
	return fmt.Errorf(format+".\nNothing was published. Fix the file and run the command again.", args...)
}

// ApplyVisibility filters discovered down to the files visible under cfg's
// contentInclude/contentExclude rules, matching the GitHub-sync build's behavior
// for the same config.json. With no config, discovered is returned unchanged.
func ApplyVisibility(discovered []files.FileInfo, cfg *Config) []files.FileInfo {
	if cfg == nil {
		return discovered
	}
	var projectName string
	if len(discovered) > 0 {
		projectName = discovered[0].ProjectName
	}
	filtered := files.FilterVisible(discovered, cfg.ContentInclude, cfg.ContentExclude)
	if len(filtered) > 0 {
		filtered[0].ProjectName = projectName
	}
	return filtered
}
