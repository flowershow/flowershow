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
func Read(dirPath string) (*Config, error) {
	path := filepath.Join(dirPath, FileName)
	info, err := os.Stat(path)
	if errors.Is(err, fs.ErrNotExist) || (err == nil && info.IsDir()) {
		return nil, nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("couldn't read config.json, so nothing was published: %w", err)
	}
	// json.Unmarshal silently replaces invalid UTF-8, and such a path matches no file.
	if !utf8.Valid(data) {
		return nil, errors.New("config.json is not saved as UTF-8, so nothing was published. Fix it and run the command again")
	}
	// Older versions ignored the rules in such a file. Applying them now would
	// remove pages the owner sees on the site, so ask for the file to be fixed.
	if bytes.HasPrefix(data, []byte("\uFEFF")) {
		return nil, errors.New("config.json starts with a byte order mark (BOM), so nothing was published. Save it as UTF-8 without BOM and run the command again")
	}
	data = bytes.TrimSpace(data)
	if len(data) == 0 {
		return nil, nil
	}
	if data[0] != '{' {
		return nil, errors.New("config.json must contain a JSON object, so nothing was published. Fix it and run the command again")
	}
	var cfg Config
	if err := json.Unmarshal(data, &cfg); err != nil {
		return nil, fmt.Errorf("config.json is not valid, so nothing was published. Fix it and run the command again.\n%w", err)
	}
	return &cfg, nil
}

// ApplyVisibility reads config.json from dirPath (if present) and filters
// discovered down to the files visible under its contentInclude/contentExclude
// rules, matching the GitHub-sync build's behavior for the same config.json.
// Without a config.json, discovered is returned unchanged.
func ApplyVisibility(discovered []files.FileInfo, dirPath string) ([]files.FileInfo, error) {
	cfg, err := Read(dirPath)
	if err != nil {
		return nil, err
	}
	if cfg == nil {
		return discovered, nil
	}
	var projectName string
	if len(discovered) > 0 {
		projectName = discovered[0].ProjectName
	}
	filtered := files.FilterVisible(discovered, cfg.ContentInclude, cfg.ContentExclude)
	if len(filtered) > 0 {
		filtered[0].ProjectName = projectName
	}
	return filtered, nil
}
