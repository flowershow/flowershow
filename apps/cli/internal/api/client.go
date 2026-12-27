package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/fatih/color"
	"github.com/flowershow/publish/internal/auth"
	"github.com/flowershow/publish/internal/config"
)

// Site represents a Flowershow site.
type Site struct {
	ID          string  `json:"id"`
	ProjectName string  `json:"projectName"`
	URL         string  `json:"url"`
	UserID      string  `json:"userId"`
	CreatedAt   string  `json:"createdAt"`
	UpdatedAt   *string `json:"updatedAt,omitempty"`
	FileCount   *int    `json:"fileCount,omitempty"`
	TotalSize   *int64  `json:"totalSize,omitempty"`
	Plan        string  `json:"plan,omitempty"`
	// Role is "owner" or "editor" (a site shared with you); Owner is the
	// site's owner. Both are set by servers that support site collaborators.
	Role  string     `json:"role,omitempty"`
	Owner *SiteOwner `json:"owner,omitempty"`
}

// SiteOwner is the account that owns a site.
type SiteOwner struct {
	Username string `json:"username"`
}

// IsShared reports whether the site belongs to someone else and was shared
// with the current user as an editor.
func (s Site) IsShared() bool { return s.Role == "editor" }

// DisplayName is "owner/name" for a shared site, else the bare project name.
func (s Site) DisplayName() string {
	if s.IsShared() && s.Owner != nil && s.Owner.Username != "" {
		return s.Owner.Username + "/" + s.ProjectName
	}
	return s.ProjectName
}

type CreateSiteResponse struct {
	Site Site `json:"site"`
}

type GetSitesResponse struct {
	Sites []Site `json:"sites"`
	Total int    `json:"total"`
}

type GetSiteResponse struct {
	Site Site `json:"site"`
}

type SiteDetail struct {
	ID                 string  `json:"id"`
	ProjectName        string  `json:"projectName"`
	GhRepository       *string `json:"ghRepository"`
	GhBranch           *string `json:"ghBranch"`
	CustomDomain       *string `json:"customDomain"`
	Subdomain          string  `json:"subdomain"`
	RootDir            *string `json:"rootDir"`
	Plan               string  `json:"plan"`
	PrivacyMode        string  `json:"privacyMode"`
	ShowComments       bool    `json:"showComments"`
	EnableSearch       bool    `json:"enableSearch"`
	ShowSidebar        bool    `json:"showSidebar"`
	SyntaxMode         string  `json:"syntaxMode"`
	AnnotationsEnabled bool    `json:"annotationsEnabled"`
	OpenAnnotations    int     `json:"openAnnotations"`
	URL                string  `json:"url"`
	FileCount          int     `json:"fileCount"`
	TotalSize          int64   `json:"totalSize"`
	UpdatedAt          string  `json:"updatedAt"`
	CreatedAt          string  `json:"createdAt"`
}

type GetSiteDetailResponse struct {
	Site SiteDetail `json:"site"`
}

type DeleteSiteResponse struct {
	Success      bool   `json:"success"`
	Message      string `json:"message"`
	DeletedFiles int    `json:"deletedFiles"`
}

type FileMetadata struct {
	Path string `json:"path"`
	Size int64  `json:"size"`
	SHA  string `json:"sha"`
}

type UploadURL struct {
	Path        string `json:"path"`
	UploadURL   string `json:"uploadUrl"`
	BlobID      string `json:"blobId"`
	ContentType string `json:"contentType"`
}

type SyncFilesResponse struct {
	ToUpload []UploadURL `json:"toUpload"`
	ToUpdate []UploadURL `json:"toUpdate"`
	Deleted  []string    `json:"deleted"`
	// DeleteFailed files should have been deleted but are still on the site.
	DeleteFailed []string `json:"deleteFailed,omitempty"`
	Unchanged    []string `json:"unchanged"`
	// Excluded files are left out by the site's Content Include / Content
	// Exclude settings.
	Excluded []string `json:"excluded,omitempty"`
	Summary  struct {
		ToUpload  int `json:"toUpload"`
		ToUpdate  int `json:"toUpdate"`
		Deleted   int `json:"deleted"`
		Unchanged int `json:"unchanged"`
	} `json:"summary"`
	DryRun    bool   `json:"dryRun,omitempty"`
	PublishId string `json:"publishId,omitempty"`
}

// BlobStatus is one file of a publish, as returned by
// GET /api/sites/id/:id/status (PublishFileStatus in @flowershow/api-contract).
// Status is one of "uploading", "success", "error", "canceled", "expired".
type BlobStatus struct {
	ID        string  `json:"id"`
	Path      string  `json:"path"`
	Status    string  `json:"status"`
	Error     *string `json:"error"`
	Extension *string `json:"extension"`
}

type SiteStatusResponse struct {
	SiteID string `json:"siteId"`
	Status string `json:"status"`
	Files  struct {
		Total   int `json:"total"`
		Pending int `json:"pending"`
		Success int `json:"success"`
		Failed  int `json:"failed"`
	} `json:"files"`
	Blobs []BlobStatus `json:"blobs"`
}

type outdatedClientError struct {
	Error          string `json:"error"`
	Message        string `json:"message"`
	CurrentVersion string `json:"currentVersion"`
	MinimumVersion string `json:"minimumVersion"`
}

func handleOutdatedClient(resp *http.Response) {
	if resp.StatusCode != 426 {
		return
	}
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return
	}
	resp.Body = io.NopCloser(bytes.NewReader(body))

	var data outdatedClientError
	if json.Unmarshal(body, &data) != nil || data.Error != "client_outdated" {
		return
	}

	width := 56
	top := color.New(color.FgRed).Sprintf("╔%s╗", strings.Repeat("═", width))
	bottom := color.New(color.FgRed).Sprintf("╚%s╝", strings.Repeat("═", width))
	border := color.New(color.FgRed).Sprint("║")

	lines := []string{
		"",
		color.New(color.FgRed, color.Bold).Sprintf("  !  Your Flowershow CLI is outdated (v%s) ", data.CurrentVersion),
		"",
		fmt.Sprintf("  This version no longer works with the Flowershow API."),
		fmt.Sprintf("  Please upgrade to v%s or newer.", data.MinimumVersion),
		"",
		color.New(color.FgCyan).Sprint("  → go install github.com/flowershow/publish@latest"),
		"",
	}

	fmt.Println()
	fmt.Println(top)
	for _, line := range lines {
		stripped := stripANSI(line)
		padding := width - len(stripped)
		if padding < 0 {
			padding = 0
		}
		fmt.Printf("%s%s%s%s\n", border, line, strings.Repeat(" ", padding), border)
	}
	fmt.Println(bottom)
	fmt.Println()
	os.Exit(1)
}

// stripANSI removes ANSI escape codes from a string for length calculation.
func stripANSI(s string) string {
	result := strings.Builder{}
	inEscape := false
	for _, r := range s {
		if r == '\x1b' {
			inEscape = true
			continue
		}
		if inEscape {
			if r == 'm' {
				inEscape = false
			}
			continue
		}
		result.WriteRune(r)
	}
	return result.String()
}

// tokenOverride, when non-empty, replaces the user's token on every request
// (used for anonymous sites, which are authorised by a site-scoped claim token).
var tokenOverride string

// SetTokenOverride makes Request send token instead of the user's token.
// Pass "" to restore normal behaviour.
func SetTokenOverride(token string) {
	tokenOverride = token
}

// HTTPError is a non-2xx API response. Its message is the server's `message`
// field, or "HTTP <status>" if there is none; Code is its `error` field.
type HTTPError struct {
	StatusCode int
	Code       string
	Message    string
	// Links holds the response's *Url fields: pages where a person has to act,
	// such as installUrl or upgradeUrl.
	Links map[string]string
}

// GitHubSyncConflict is the `error` of the 409 the server returns for a
// publish to a site that syncs from GitHub, unless the user opted in.
const GitHubSyncConflict = "github_sync_conflict"

// GitHubSyncOverwriteHeader tells the server the user chose to publish to a
// site that syncs from GitHub, knowing the next sync overwrites it.
const GitHubSyncOverwriteHeader = "X-Flowershow-Allow-GitHub-Sync-Overwrite"

// gitHubSyncHint is added to the server's github_sync_conflict message.
const gitHubSyncHint = "To publish anyway, run again with --overwrite-github-sync."

var allowGitHubSyncOverwrite bool

// SetAllowGitHubSyncOverwrite makes every request send
// GitHubSyncOverwriteHeader (--overwrite-github-sync).
func SetAllowGitHubSyncOverwrite(allow bool) {
	allowGitHubSyncOverwrite = allow
}

func (e *HTTPError) Error() string { return e.Message }

// readClient is for GET requests. Without a timeout, a stalled connection would
// hang fl forever while it waits for files to be processed.
var readClient = &http.Client{Timeout: time.Minute}

// Request makes an authenticated API request.
func Request(method, endpoint string, body interface{}) (*http.Response, error) {
	return doRequest(method, endpoint, body, true)
}

// doRequest makes an API request, sending the override or user token only if
// authenticated is true.
func doRequest(method, endpoint string, body interface{}, authenticated bool) (*http.Response, error) {
	var reqBody io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reqBody = bytes.NewReader(b)
	}

	req, err := http.NewRequest(method, config.APIURL()+endpoint, reqBody)
	if err != nil {
		return nil, err
	}

	req.Header.Set("X-Flowershow-CLI-Version", config.Version)
	if allowGitHubSyncOverwrite {
		req.Header.Set(GitHubSyncOverwriteHeader, "true")
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	if authenticated {
		if tokenOverride != "" {
			req.Header.Set("Authorization", "Bearer "+tokenOverride)
		} else if tokenData, err := auth.GetToken(); err == nil && tokenData != nil && tokenData.Token != "" {
			req.Header.Set("Authorization", "Bearer "+tokenData.Token)
		}
	}

	client := http.DefaultClient
	if method == http.MethodGet {
		client = readClient
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}

	handleOutdatedClient(resp)

	return resp, nil
}

func apiError(resp *http.Response) error {
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	var errResp struct {
		Error   string `json:"error"`
		Message string `json:"message"`
	}
	if json.Unmarshal(body, &errResp) == nil && errResp.Message != "" {
		return &HTTPError{StatusCode: resp.StatusCode, Code: errResp.Error, Message: errResp.Message, Links: errorLinks(body)}
	}
	return &HTTPError{StatusCode: resp.StatusCode, Message: fmt.Sprintf("HTTP %s", resp.Status)}
}

// errorLinks picks the *Url string fields out of an error body.
func errorLinks(body []byte) map[string]string {
	var fields map[string]interface{}
	if json.Unmarshal(body, &fields) != nil {
		return nil
	}
	links := map[string]string{}
	for k, v := range fields {
		if s, ok := v.(string); ok && strings.HasSuffix(k, "Url") {
			links[k] = s
		}
	}
	return links
}

// AnonCreateSiteResponse is returned by POST /api/sites/anon.
type AnonCreateSiteResponse struct {
	SiteID      string `json:"siteId"`
	ProjectName string `json:"projectName"`
	LiveURL     string `json:"liveUrl"`
	ClaimToken  string `json:"claimToken"`
	ClaimURL    string `json:"claimUrl"`
	ExpiresAt   string `json:"expiresAt"`
}

// CreateAnonSite creates an empty anonymous site. It is unauthenticated: no
// user token is sent, even if the user is logged in.
func CreateAnonSite() (*AnonCreateSiteResponse, error) {
	resp, err := doRequest("POST", "/api/sites/anon", nil, false)
	if err != nil {
		return nil, fmt.Errorf("failed to create site: %w", err)
	}
	defer resp.Body.Close()
	if !isOK(resp) {
		return nil, fmt.Errorf("failed to create site: %w", apiError(resp))
	}
	var result AnonCreateSiteResponse
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, err
	}
	return &result, nil
}

// ClaimSiteResponse is returned by POST /api/sites/id/:siteId/claim.
type ClaimSiteResponse struct {
	Site struct {
		ID          string `json:"id"`
		ProjectName string `json:"projectName"`
		URL         string `json:"url"`
	} `json:"site"`
	// AlreadyClaimed is true if the site was already in the user's account.
	AlreadyClaimed bool `json:"alreadyClaimed"`
}

// ClaimSite claims the anonymous site siteID into the logged-in user's
// account, proving the right to it with its claim token. Errors from the
// server are *HTTPError (409 claimed by another account, 410 expired, 404
// deleted, 403 token not valid for this site).
func ClaimSite(siteID, claimToken string) (*ClaimSiteResponse, error) {
	resp, err := Request("POST", fmt.Sprintf("/api/sites/id/%s/claim", url.PathEscape(siteID)), map[string]string{
		"claimToken": claimToken,
	})
	if err != nil {
		return nil, fmt.Errorf("failed to claim site: %w", err)
	}
	defer resp.Body.Close()
	if !isOK(resp) {
		return nil, apiError(resp)
	}
	var result ClaimSiteResponse
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, err
	}
	return &result, nil
}

func CreateSite(projectName string, overwrite bool) (*CreateSiteResponse, error) {
	resp, err := Request("POST", "/api/sites", map[string]interface{}{
		"projectName": projectName,
		"overwrite":   overwrite,
	})
	if err != nil {
		return nil, fmt.Errorf("failed to create site: %w", err)
	}
	defer resp.Body.Close()
	if !isOK(resp) {
		return nil, fmt.Errorf("failed to create site: %w", apiError(resp))
	}
	var result CreateSiteResponse
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, err
	}
	return &result, nil
}

func GetSites() (*GetSitesResponse, error) {
	resp, err := Request("GET", "/api/sites?includeShared=true", nil)
	if err != nil {
		return nil, fmt.Errorf("failed to fetch sites: %w", err)
	}
	defer resp.Body.Close()
	if !isOK(resp) {
		return nil, fmt.Errorf("failed to fetch sites: %w", apiError(resp))
	}
	var result GetSitesResponse
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, err
	}
	return &result, nil
}

func GetSiteByName(username, siteName string) (*GetSiteResponse, error) {
	resp, err := Request("GET", fmt.Sprintf("/api/sites/%s/%s", url.PathEscape(username), url.PathEscape(siteName)), nil)
	if err != nil {
		return nil, fmt.Errorf("failed to fetch site: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == 404 {
		return nil, nil
	}
	if !isOK(resp) {
		return nil, fmt.Errorf("failed to fetch site: %w", apiError(resp))
	}
	var result GetSiteResponse
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, err
	}
	return &result, nil
}

func GetSiteByID(siteID string) (*GetSiteDetailResponse, error) {
	resp, err := Request("GET", fmt.Sprintf("/api/sites/id/%s", siteID), nil)
	if err != nil {
		return nil, fmt.Errorf("failed to fetch site: %w", err)
	}
	defer resp.Body.Close()
	if !isOK(resp) {
		return nil, fmt.Errorf("failed to fetch site: %w", apiError(resp))
	}
	var result GetSiteDetailResponse
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, err
	}
	return &result, nil
}

func DeleteSite(siteID string) (*DeleteSiteResponse, error) {
	resp, err := Request("DELETE", fmt.Sprintf("/api/sites/id/%s", siteID), nil)
	if err != nil {
		return nil, fmt.Errorf("failed to delete site: %w", err)
	}
	defer resp.Body.Close()
	if !isOK(resp) {
		return nil, fmt.Errorf("failed to delete site: %w", apiError(resp))
	}
	var result DeleteSiteResponse
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, err
	}
	return &result, nil
}

func SyncFiles(siteID string, files []FileMetadata, dryRun bool) (*SyncFilesResponse, error) {
	endpoint := fmt.Sprintf("/api/sites/id/%s/sync", siteID)
	if dryRun {
		endpoint += "?dryRun=true"
	}
	resp, err := Request("POST", endpoint, map[string]interface{}{
		"files": files,
	})
	if err != nil {
		return nil, fmt.Errorf("failed to sync files: %w", err)
	}
	defer resp.Body.Close()
	if !isOK(resp) {
		err := apiError(resp)
		var he *HTTPError
		if errors.As(err, &he) && he.Code == GitHubSyncConflict {
			// Already a full explanation: show it as is, plus how to opt in.
			he.Message += "\n" + gitHubSyncHint
			return nil, he
		}
		return nil, fmt.Errorf("failed to sync files: %w", err)
	}
	var result SyncFilesResponse
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, err
	}
	return &result, nil
}

func UploadToR2(uploadURL string, content []byte, contentType string, publishId string) error {
	req, err := http.NewRequest("PUT", uploadURL, bytes.NewReader(content))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", contentType)
	if publishId != "" {
		req.Header.Set("x-amz-meta-publish-id", publishId)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return fmt.Errorf("failed to upload file: %w", err)
	}
	defer resp.Body.Close()
	if !isOK(resp) {
		return fmt.Errorf("failed to upload file: %s", resp.Status)
	}
	return nil
}

// GetSiteStatus reads the status of one publish of a site, or of its newest one
// if publishID is empty.
func GetSiteStatus(siteID, publishID string) (*SiteStatusResponse, error) {
	path := fmt.Sprintf("/api/sites/id/%s/status", siteID)
	if publishID != "" {
		path += "?publishId=" + url.QueryEscape(publishID)
	}
	resp, err := Request("GET", path, nil)
	if err != nil {
		return nil, fmt.Errorf("failed to get site status: %w", err)
	}
	defer resp.Body.Close()
	if !isOK(resp) {
		return nil, fmt.Errorf("failed to get site status: %w", apiError(resp))
	}
	var result SiteStatusResponse
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, err
	}
	return &result, nil
}

func isOK(resp *http.Response) bool {
	return resp.StatusCode >= 200 && resp.StatusCode < 300
}

// AnnotationSelector is a W3C TextQuote + TextPosition selector.
type AnnotationSelector struct {
	Exact  string `json:"exact"`
	Prefix string `json:"prefix"`
	Suffix string `json:"suffix"`
	Start  int    `json:"start"`
	End    int    `json:"end"`
}

// Annotation is a note a visitor left on a published page. PageEdited means
// the page was edited or removed after the note was left.
type Annotation struct {
	ID         string             `json:"id"`
	SiteID     string             `json:"siteId"`
	Path       string             `json:"path"`
	PageURL    *string            `json:"pageUrl"`
	Selector   AnnotationSelector `json:"selector"`
	Note       string             `json:"note"`
	AuthorName *string            `json:"authorName"`
	Status     string             `json:"status"`
	PageEdited bool               `json:"pageEdited"`
	CreatedAt  string             `json:"createdAt"`
	ResolvedBy *string            `json:"resolvedBy"`
	Replies    []AnnotationReply  `json:"replies"`
}

// AnnotationReply is a reply in a note's thread. ByOwner means it was posted
// with the site owner's login (or token), so it is the site author speaking.
type AnnotationReply struct {
	ID         string  `json:"id"`
	Note       string  `json:"note"`
	AuthorName *string `json:"authorName"`
	ByOwner    bool    `json:"byOwner"`
	CreatedAt  string  `json:"createdAt"`
}

type ListAnnotationsResponse struct {
	Annotations []Annotation `json:"annotations"`
}

// BulkAnnotationsRequest resolves, reopens or deletes annotations: IDs or All.
type BulkAnnotationsRequest struct {
	Action string   `json:"action"`
	IDs    []string `json:"ids,omitempty"`
	All    bool     `json:"all,omitempty"`
	Path   string   `json:"path,omitempty"`
}

// AnnotationSettings is the site-level setting and the open count.
type AnnotationSettings struct {
	AnnotationsEnabled bool `json:"annotationsEnabled"`
	OpenAnnotations    int  `json:"openAnnotations"`
	// PrivacyMode is empty from servers that don't send it yet.
	PrivacyMode string `json:"privacyMode"`
}

func annotationsEndpoint(siteID, suffix string) string {
	return fmt.Sprintf("/api/sites/id/%s/annotations%s", url.PathEscape(siteID), suffix)
}

func decodeOK(resp *http.Response, what string, into interface{}) error {
	defer resp.Body.Close()
	if !isOK(resp) {
		return fmt.Errorf("failed to %s: %w", what, apiError(resp))
	}
	return json.NewDecoder(resp.Body).Decode(into)
}

// GetAnnotations lists a site's annotations (open only unless includeResolved).
func GetAnnotations(siteID, path string, includeResolved bool) (*ListAnnotationsResponse, error) {
	q := url.Values{}
	if path != "" {
		q.Set("path", path)
	}
	if !includeResolved {
		q.Set("status", "open")
	}
	suffix := ""
	if len(q) > 0 {
		suffix = "?" + q.Encode()
	}
	resp, err := Request("GET", annotationsEndpoint(siteID, suffix), nil)
	if err != nil {
		return nil, fmt.Errorf("failed to fetch annotations: %w", err)
	}
	var result ListAnnotationsResponse
	if err := decodeOK(resp, "fetch annotations", &result); err != nil {
		return nil, err
	}
	return &result, nil
}

// BulkAnnotations applies req to a site's annotations and returns how many changed.
func BulkAnnotations(siteID string, req BulkAnnotationsRequest) (int, error) {
	resp, err := Request("POST", annotationsEndpoint(siteID, "/bulk"), req)
	if err != nil {
		return 0, fmt.Errorf("failed to update annotations: %w", err)
	}
	var result struct {
		Count int `json:"count"`
	}
	if err := decodeOK(resp, "update annotations", &result); err != nil {
		return 0, err
	}
	return result.Count, nil
}

// CreateAnnotationReply posts a reply to an annotation as the logged-in owner.
func CreateAnnotationReply(siteID, annotationID, note string) (*AnnotationReply, error) {
	resp, err := Request("POST", annotationsEndpoint(siteID, "/"+url.PathEscape(annotationID)+"/replies"), map[string]string{"note": note})
	if err != nil {
		return nil, fmt.Errorf("failed to post reply: %w", err)
	}
	var result struct {
		Reply AnnotationReply `json:"reply"`
	}
	if err := decodeOK(resp, "post reply", &result); err != nil {
		return nil, err
	}
	return &result.Reply, nil
}

// GetAnnotationSettings returns the site's annotations setting and open count.
func GetAnnotationSettings(siteID string) (*AnnotationSettings, error) {
	resp, err := Request("GET", annotationsEndpoint(siteID, "/settings"), nil)
	if err != nil {
		return nil, err
	}
	var result AnnotationSettings
	if err := decodeOK(resp, "fetch annotation settings", &result); err != nil {
		return nil, err
	}
	return &result, nil
}

// SetAnnotations turns the site-level annotations setting on or off.
func SetAnnotations(siteID string, enabled bool) (*AnnotationSettings, error) {
	resp, err := Request("PATCH", annotationsEndpoint(siteID, "/settings"), map[string]bool{"annotations": enabled})
	if err != nil {
		return nil, fmt.Errorf("failed to update annotations setting: %w", err)
	}
	var result AnnotationSettings
	if err := decodeOK(resp, "update annotations setting", &result); err != nil {
		return nil, err
	}
	return &result, nil
}
