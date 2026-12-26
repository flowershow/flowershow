package api

import (
	"encoding/json"
	"fmt"
)

// GitHubSiteRequest asks for a site that syncs from a GitHub repository.
// RootDir is a pointer because "" (the whole repository) differs from not given.
type GitHubSiteRequest struct {
	Repository string  `json:"repository"`
	Branch     string  `json:"branch,omitempty"`
	RootDir    *string `json:"rootDir,omitempty"`
	Name       string  `json:"name,omitempty"`
	// PublishPrivate confirms that a private repository may go on a public site.
	PublishPrivate bool `json:"publishPrivate,omitempty"`
}

// GitHubSiteResponse is CreateSiteFromGitHubResponse in @flowershow/api-contract.
// Created is false when the site already existed and was only synced again.
type GitHubSiteResponse struct {
	Site struct {
		ID          string  `json:"id"`
		ProjectName string  `json:"projectName"`
		URL         string  `json:"url"`
		Plan        string  `json:"plan"`
		Repository  string  `json:"repository"`
		Branch      string  `json:"branch"`
		RootDir     *string `json:"rootDir"`
	} `json:"site"`
	Created bool `json:"created"`
}

// CreateSiteFromGitHub creates a site connected to a repository and starts its
// first sync. When a person has to install the GitHub App first, the error is
// an *HTTPError with an installUrl in Links.
func CreateSiteFromGitHub(req GitHubSiteRequest) (*GitHubSiteResponse, error) {
	resp, err := Request("POST", "/api/sites/github", req)
	if err != nil {
		return nil, fmt.Errorf("could not reach Flowershow: %w", err)
	}
	defer resp.Body.Close()
	if !isOK(resp) {
		return nil, apiError(resp)
	}
	var result GitHubSiteResponse
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, err
	}
	return &result, nil
}
