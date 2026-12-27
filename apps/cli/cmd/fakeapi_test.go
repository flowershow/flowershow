package cmd

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/flowershow/publish/internal/api"
	"github.com/flowershow/publish/internal/localconfig"
)

const testUser = "alice"
const testToken = "test-token"

// Values returned by the fake POST /api/sites/anon.
const (
	anonSiteID     = "anon-site-1"
	anonClaimToken = "fs_claim_test"
	anonLiveURL    = "https://quiet-otter-anon.flowershow.me"
	anonClaimURL   = "https://cloud.flowershow.app/claim?siteId=anon-site-1#token=fs_claim_test"
	anonExpiresAt  = "2026-10-07T12:00:00.000Z"
)

// fakeGoneServerMsg is the error message the fake returns for a forced
// siteStatus.
const fakeGoneServerMsg = "fake server: site unavailable"

// fakePremiumLapsedMsg is what the fake returns for a forced 403 on a shared
// site's ID (the server's premium_required message).
const fakePremiumLapsedMsg = "This site is shared with you, but its Premium plan has lapsed. Ask the site owner to renew it."

// fakeAPI is an in-memory stand-in for the Flowershow API, so publish tests
// never talk to production. It records every mutating call.
type fakeAPI struct {
	mu           sync.Mutex
	sites        map[string]api.Site // by project name
	shared       map[string]api.Site // sites shared with the user, by "owner/name"
	listQueries  []string            // raw query of each GET /api/sites
	omitFromList map[string]bool     // site IDs left out of GET /api/sites (a lapsed shared site)
	noRoles      bool                // list rows carry no role/owner (an old server)
	publicOnly   map[string]bool     // "owner/name" -> GET returns public fields only (caller can't manage it)
	syncCalls    []string            // site IDs that received a sync request
	created      []string            // project names created via POST /api/sites
	server       *httptest.Server

	anonCreates     int               // calls to POST /api/sites/anon
	anonCreateAuth  []string          // Authorization header of each anon create
	syncAuth        []string          // Authorization header of each sync request
	anonRateLimited bool              // POST /api/sites/anon returns 429
	uploadFails     bool              // PUT /upload/... returns 500
	siteStatus      map[string]int    // site ID -> forced HTTP status for sync/status (e.g. 410)
	claimTokens     map[string]string // claim token -> the one site ID it authorises
	claimCalls      []string          // "<Authorization> <claimToken>" of each POST .../claim
	claimStatus     int               // forced HTTP status for POST .../claim (e.g. 409)

	annotations      []api.Annotation // returned by GET /api/sites/id/:id/annotations
	annotationsQuery []string         // raw query of each annotations request
	bulkRequests     []api.BulkAnnotationsRequest
	replyRequests    []string          // "<annotationId>|<note>" of each reply POST
	replyStatus      int               // forced HTTP status for reply POSTs
	annotationsOn    map[string]bool   // site ID -> annotationsEnabled
	openAnnotations  map[string]int    // site ID -> openAnnotations
	privacyMode      map[string]string // site ID -> privacyMode
	syncAllUnchanged bool              // POST sync reports every file unchanged ("Already in sync")

	deleteFailed []string                 // paths an unchanged sync reports as not deleted
	statusBlobs  []map[string]interface{} // files returned by GET /api/sites/id/:id/status

	// extra, when set, answers authenticated requests first; it reports whether it did.
	extra func(w http.ResponseWriter, r *http.Request) bool

	githubSynced map[string]string // site ID -> GitHub repo it syncs from (non-dry-run sync without the opt-in header gets 409)
	syncOptIn    []string          // X-Flowershow-Allow-GitHub-Sync-Overwrite header of each sync request
}

// fakeGitHubSyncMsg is the message the fake returns with a github_sync_conflict 409.
const fakeGitHubSyncMsg = "This site syncs from GitHub (alice/notes), and the next sync would overwrite what you publish."

// share adds a site owned by owner that the test user can edit.
func (f *fakeAPI) share(owner, name string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.shared[owner+"/"+name] = api.Site{ID: "id-" + owner + "-" + name, ProjectName: name, Role: "editor", Owner: &api.SiteOwner{Username: owner}}
}

// isSharedID reports whether id is a shared site's ID.
func (f *fakeAPI) isSharedID(id string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, s := range f.shared {
		if s.ID == id {
			return true
		}
	}
	return false
}

func (f *fakeAPI) anonCreateCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.anonCreates
}

func (f *fakeAPI) syncIDs() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.syncCalls...)
}

func (f *fakeAPI) syncedTo(siteID string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, id := range f.syncCalls {
		if id == siteID {
			return true
		}
	}
	return false
}

func (f *fakeAPI) createdNames() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.created...)
}

func writeJSON(w http.ResponseWriter, status int, v interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func (f *fakeAPI) handler(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Path
	authz := r.Header.Get("Authorization")
	authed := authz == "Bearer "+testToken
	// A claim token authorises sync/status for its one anonymous site only.
	if strings.HasPrefix(authz, "Bearer fs_claim_") {
		f.mu.Lock()
		id, ok := f.claimTokens[strings.TrimPrefix(authz, "Bearer ")]
		f.mu.Unlock()
		if ok && strings.HasPrefix(path, "/api/sites/id/"+id+"/") {
			authed = true
		}
	}
	if strings.HasPrefix(path, "/api/sites/id/") {
		rest := strings.TrimPrefix(path, "/api/sites/id/")
		id := strings.SplitN(rest, "/", 2)[0]
		f.mu.Lock()
		status, forced := f.siteStatus[id]
		f.mu.Unlock()
		if forced {
			if status == 403 && f.isSharedID(id) {
				writeJSON(w, 403, map[string]string{"error": "premium_required", "message": fakePremiumLapsedMsg})
				return
			}
			writeJSON(w, status, map[string]string{"message": fakeGoneServerMsg})
			return
		}
	}

	switch {
	case strings.HasPrefix(path, "/upload/") && r.Method == "PUT":
		f.mu.Lock()
		failUpload := f.uploadFails
		f.mu.Unlock()
		if failUpload {
			w.WriteHeader(500)
			return
		}
		w.WriteHeader(200)
		return
	case path == "/api/sites/anon" && r.Method == "POST":
		f.mu.Lock()
		f.anonCreates++
		f.anonCreateAuth = append(f.anonCreateAuth, authz)
		limited := f.anonRateLimited
		f.mu.Unlock()
		if limited {
			writeJSON(w, 429, map[string]string{"error": "rate_limited", "message": "Too many anonymous sites from this network. Try again later, or run `fl login`."})
			return
		}
		writeJSON(w, 200, map[string]string{
			"siteId":      anonSiteID,
			"projectName": "quiet-otter",
			"liveUrl":     anonLiveURL,
			"claimToken":  anonClaimToken,
			"claimUrl":    anonClaimURL,
			"expiresAt":   anonExpiresAt,
		})
		return
	case !authed:
		writeJSON(w, 401, map[string]string{"message": "unauthorized"})
		return
	case f.extra != nil && f.extra(w, r):
		return
	case strings.HasPrefix(path, "/api/sites/id/") && strings.HasSuffix(path, "/annotations") && r.Method == "GET":
		f.mu.Lock()
		f.annotationsQuery = append(f.annotationsQuery, r.URL.RawQuery)
		list := []api.Annotation{}
		for _, a := range f.annotations {
			p, s := r.URL.Query().Get("path"), r.URL.Query().Get("status")
			if (p == "" || a.Path == p) && (s == "" || a.Status == s) {
				list = append(list, a)
			}
		}
		f.mu.Unlock()
		writeJSON(w, 200, map[string]interface{}{"annotations": list})
	case strings.HasPrefix(path, "/api/sites/id/") && strings.HasSuffix(path, "/replies") && r.Method == "POST":
		var body struct {
			Note string `json:"note"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		parts := strings.Split(path, "/")
		f.mu.Lock()
		f.replyRequests = append(f.replyRequests, parts[len(parts)-2]+"|"+body.Note)
		status := f.replyStatus
		f.mu.Unlock()
		if status != 0 {
			writeJSON(w, status, map[string]string{"message": "nope"})
			return
		}
		writeJSON(w, 201, map[string]interface{}{"reply": map[string]interface{}{"id": "r1", "note": body.Note, "authorName": nil, "byOwner": true, "createdAt": "2026-11-07T10:00:00.000Z"}})
	case strings.HasPrefix(path, "/api/sites/id/") && strings.HasSuffix(path, "/annotations/bulk") && r.Method == "POST":
		var body api.BulkAnnotationsRequest
		_ = json.NewDecoder(r.Body).Decode(&body)
		f.mu.Lock()
		f.bulkRequests = append(f.bulkRequests, body)
		count := len(body.IDs)
		if body.All {
			count = len(f.annotations)
		}
		f.mu.Unlock()
		writeJSON(w, 200, map[string]int{"count": count})
	case strings.HasPrefix(path, "/api/sites/id/") && strings.HasSuffix(path, "/annotations/settings"):
		id := strings.TrimSuffix(strings.TrimPrefix(path, "/api/sites/id/"), "/annotations/settings")
		f.mu.Lock()
		if r.Method == "PATCH" {
			var body struct {
				Annotations bool `json:"annotations"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			f.annotationsOn[id] = body.Annotations
		}
		resp := map[string]interface{}{"annotationsEnabled": f.annotationsOn[id], "openAnnotations": f.openAnnotations[id], "privacyMode": f.privacyMode[id]}
		f.mu.Unlock()
		writeJSON(w, 200, resp)
	case path == "/api/user" && r.Method == "GET":
		writeJSON(w, 200, map[string]string{"username": testUser})
	case path == "/api/sites" && r.Method == "GET":
		f.mu.Lock()
		f.listQueries = append(f.listQueries, r.URL.RawQuery)
		list := []api.Site{}
		for _, site := range f.sites {
			if !f.noRoles {
				site.Role = "owner"
				site.Owner = &api.SiteOwner{Username: testUser}
			}
			list = append(list, site)
		}
		if r.URL.Query().Get("includeShared") == "true" {
			for _, site := range f.shared {
				if !f.omitFromList[site.ID] {
					list = append(list, site)
				}
			}
		}
		f.mu.Unlock()
		writeJSON(w, 200, map[string]interface{}{"sites": list, "total": len(list)})
	case path == "/api/sites" && r.Method == "POST":
		var body struct {
			ProjectName string `json:"projectName"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		f.mu.Lock()
		site := api.Site{ID: "id-" + body.ProjectName, ProjectName: body.ProjectName, URL: "https://example.test/@" + testUser + "/" + body.ProjectName}
		f.sites[body.ProjectName] = site
		f.created = append(f.created, body.ProjectName)
		f.mu.Unlock()
		writeJSON(w, 200, map[string]interface{}{"site": site})
	case strings.HasPrefix(path, "/api/sites/"+testUser+"/") && r.Method == "GET":
		name := strings.TrimPrefix(path, "/api/sites/"+testUser+"/")
		f.mu.Lock()
		site, ok := f.sites[name]
		f.mu.Unlock()
		if !ok {
			writeJSON(w, 404, map[string]string{"message": "not found"})
			return
		}
		writeJSON(w, 200, map[string]interface{}{"site": site})
	case strings.HasPrefix(path, "/api/sites/") && !strings.HasPrefix(path, "/api/sites/id/") && strings.Count(strings.TrimPrefix(path, "/api/sites/"), "/") == 1 && r.Method == "GET":
		// GET /api/sites/{owner}/{name} for someone else's site: extended data
		// (with role and owner) if it is shared with the user, else 404.
		key := strings.TrimPrefix(path, "/api/sites/")
		f.mu.Lock()
		site, ok := f.shared[key]
		status := f.siteStatus[site.ID]
		publicOnly := f.publicOnly[key]
		f.mu.Unlock()
		switch {
		case !ok:
			writeJSON(w, 404, map[string]string{"message": "not found"})
		case status == 403:
			writeJSON(w, 403, map[string]string{"error": "premium_required", "message": fakePremiumLapsedMsg})
		case publicOnly:
			// A caller who can't manage the site gets public fields only.
			writeJSON(w, 200, map[string]interface{}{"id": site.ID, "projectName": site.ProjectName, "subdomain": site.ProjectName})
		default:
			writeJSON(w, 200, map[string]interface{}{"site": site})
		}
	case strings.HasPrefix(path, "/api/sites/id/") && !strings.Contains(strings.TrimPrefix(path, "/api/sites/id/"), "/") && r.Method == "GET":
		// Mirrors GET /api/sites/id/:id: 200 for the user's own site, 403 for
		// someone else's (an anonymous site is owned by the anonymous user),
		// 404 if it doesn't exist.
		id := strings.TrimPrefix(path, "/api/sites/id/")
		f.mu.Lock()
		var found *api.Site
		for _, site := range f.sites {
			if site.ID == id {
				site := site
				found = &site
			}
		}
		for _, site := range f.shared {
			if site.ID == id {
				site := site
				found = &site
			}
		}
		var annOn bool
		var annOpen int
		var privacy string
		if found != nil {
			annOn, annOpen = f.annotationsOn[found.ID], f.openAnnotations[found.ID]
			privacy = f.privacyMode[found.ID]
		}
		anonOwned := false
		for _, siteID := range f.claimTokens {
			if siteID == id {
				anonOwned = true
			}
		}
		f.mu.Unlock()
		switch {
		case found != nil:
			writeJSON(w, 200, map[string]interface{}{"site": map[string]interface{}{
				"id": found.ID, "projectName": found.ProjectName, "subdomain": found.ProjectName, "url": found.URL,
				"annotationsEnabled": annOn, "openAnnotations": annOpen, "privacyMode": privacy,
			}})
		case anonOwned:
			writeJSON(w, 403, map[string]string{"error": "forbidden", "message": "You do not have access to this site"})
		default:
			writeJSON(w, 404, map[string]string{"error": "not_found", "message": "Site not found"})
		}
	case strings.HasPrefix(path, "/api/sites/id/") && strings.HasSuffix(path, "/claim") && r.Method == "POST":
		// Mirrors POST /api/sites/id/:id/claim: the user's token plus the
		// site's claim token moves an anonymous site into the account.
		id := strings.TrimSuffix(strings.TrimPrefix(path, "/api/sites/id/"), "/claim")
		var body struct {
			ClaimToken string `json:"claimToken"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		f.mu.Lock()
		defer f.mu.Unlock()
		f.claimCalls = append(f.claimCalls, authz+" "+body.ClaimToken)
		if authz != "Bearer "+testToken {
			writeJSON(w, 401, map[string]string{"error": "unauthorized", "message": "Not authenticated"})
			return
		}
		if f.claimStatus != 0 {
			writeJSON(w, f.claimStatus, map[string]string{"error": "x", "message": fakeGoneServerMsg})
			return
		}
		if f.claimTokens[body.ClaimToken] != id {
			writeJSON(w, 403, map[string]string{"error": "forbidden", "message": "This claim token is not valid for this site"})
			return
		}
		delete(f.claimTokens, body.ClaimToken)
		site := api.Site{ID: id, ProjectName: "quiet-otter-anon", URL: anonLiveURL}
		f.sites[site.ProjectName] = site
		writeJSON(w, 200, map[string]interface{}{
			"site":           map[string]string{"id": id, "projectName": site.ProjectName, "url": site.URL},
			"alreadyClaimed": false,
		})
	case strings.HasPrefix(path, "/api/sites/id/") && strings.HasSuffix(path, "/sync") && r.Method == "POST":
		id := strings.TrimSuffix(strings.TrimPrefix(path, "/api/sites/id/"), "/sync")
		var body struct {
			Files []api.FileMetadata `json:"files"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		f.mu.Lock()
		f.syncCalls = append(f.syncCalls, id)
		f.syncAuth = append(f.syncAuth, authz)
		optIn := r.Header.Get("X-Flowershow-Allow-GitHub-Sync-Overwrite")
		f.syncOptIn = append(f.syncOptIn, optIn)
		repo := f.githubSynced[id]
		f.mu.Unlock()
		if repo != "" && r.URL.Query().Get("dryRun") != "true" && optIn != "true" {
			writeJSON(w, 409, map[string]string{"error": "github_sync_conflict", "message": fakeGitHubSyncMsg, "repository": repo})
			return
		}
		f.mu.Lock()
		unchangedOnly := f.syncAllUnchanged
		f.mu.Unlock()
		if unchangedOnly {
			unchanged := []string{}
			for _, file := range body.Files {
				unchanged = append(unchanged, file.Path)
			}
			writeJSON(w, 200, map[string]interface{}{
				"toUpload": []api.UploadURL{}, "toUpdate": []api.UploadURL{}, "deleted": []string{}, "unchanged": unchanged,
				"summary":      map[string]int{"toUpload": 0, "toUpdate": 0, "deleted": 0, "unchanged": len(unchanged)},
				"deleteFailed": f.deleteFailed,
				"publishId":    ownPublishID,
			})
			return
		}
		var uploads []api.UploadURL
		for _, file := range body.Files {
			uploads = append(uploads, api.UploadURL{Path: file.Path, UploadURL: f.server.URL + "/upload/" + file.Path, ContentType: "text/markdown"})
		}
		resp := map[string]interface{}{
			"toUpload":  uploads,
			"toUpdate":  []api.UploadURL{},
			"deleted":   []string{"remote-only.md"},
			"unchanged": []string{},
			"publishId": ownPublishID,
			"summary":   map[string]int{"toUpload": len(uploads), "toUpdate": 0, "deleted": 1, "unchanged": 0},
		}
		writeJSON(w, 200, resp)
	case strings.HasPrefix(path, "/api/sites/id/") && strings.HasSuffix(path, "/status"):
		// Mirrors StatusResponse in @flowershow/api-contract.
		f.mu.Lock()
		blobs := f.statusBlobs
		f.mu.Unlock()
		if blobs == nil {
			blobs = []map[string]interface{}{}
		}
		writeJSON(w, 200, map[string]interface{}{"siteId": "x", "status": "complete", "blobs": blobs})
	default:
		writeJSON(w, 404, map[string]string{"message": "no route " + r.Method + " " + path})
	}
}

// setupFakeAPI points the CLI at a fake API server and an isolated HOME.
// If loggedIn is true, a token file is written so the CLI is authenticated.
// existing lists project names that already exist on the server.
func setupFakeAPI(t *testing.T, loggedIn bool, existing ...string) *fakeAPI {
	t.Helper()
	f := &fakeAPI{
		sites:         map[string]api.Site{},
		shared:        map[string]api.Site{},
		publicOnly:    map[string]bool{},
		omitFromList:  map[string]bool{},
		siteStatus:    map[string]int{},
		claimTokens:   map[string]string{anonClaimToken: anonSiteID},
		annotationsOn: map[string]bool{}, openAnnotations: map[string]int{}, privacyMode: map[string]string{},
		githubSynced: map[string]string{},
	}
	for _, name := range existing {
		f.sites[name] = api.Site{ID: "id-" + name, ProjectName: name, URL: "https://example.test/@" + testUser + "/" + name}
	}
	f.server = httptest.NewServer(http.HandlerFunc(f.handler))
	t.Cleanup(f.server.Close)

	home := t.TempDir()
	t.Setenv("HOME", home)
	// os.UserConfigDir (claims store) uses XDG_CONFIG_HOME on Linux.
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	t.Setenv("API_URL", f.server.URL)
	t.Setenv("FLOWERSHOW_TELEMETRY_DISABLED", "1")
	t.Setenv("FLOWERSHOW_NO_UPDATE_CHECK", "1")
	// Never let a developer's real env token leak into tests.
	t.Setenv("FLOWERSHOW_TOKEN", "")
	t.Cleanup(func() { api.SetTokenOverride("") })

	if loggedIn {
		dir := filepath.Join(home, ".flowershow")
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		tok, _ := json.Marshal(map[string]string{"token": testToken, "username": testUser})
		if err := os.WriteFile(filepath.Join(dir, "token.json"), tok, 0600); err != nil {
			t.Fatal(err)
		}
	}
	return f
}

// makeFolder creates a content folder called name containing one markdown file.
// If linkedTo is non-empty a .flowershow link file pointing at that site is written.
func makeFolder(t *testing.T, name, linkedTo string) string {
	t.Helper()
	dir := filepath.Join(t.TempDir(), name)
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "index.md"), []byte("# Hello\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if linkedTo != "" {
		if err := localconfig.Write(dir, &localconfig.Config{SiteName: linkedTo}); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

// captureOutput runs fn with os.Stdout and os.Stderr redirected to a pipe and
// returns everything written to either, plus fn's error.
func captureOutput(t *testing.T, fn func() error) (string, error) {
	t.Helper()
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	origOut, origErr := os.Stdout, os.Stderr
	os.Stdout, os.Stderr = w, w
	done := make(chan string)
	go func() {
		b, _ := io.ReadAll(r)
		done <- string(b)
	}()
	runErr := fn()
	os.Stdout, os.Stderr = origOut, origErr
	w.Close()
	out := <-done
	r.Close()
	return out, runErr
}
