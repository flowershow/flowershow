package cmd

import (
	"net/http"
	"strings"
	"testing"
)

// flowershow-5cr.5: fl reports the publish it started, not the site's newest.

// ownPublishID is the publish that the fake API's sync starts.
const ownPublishID = "publish-own"

// serveNewerPublish answers a status request for fl's own publish with own, and
// any other with a newer publish in which everything went well.
func serveNewerPublish(f *fakeAPI, own ...map[string]interface{}) {
	f.extra = func(w http.ResponseWriter, r *http.Request) bool {
		if !strings.HasSuffix(r.URL.Path, "/status") {
			return false
		}
		blobs := []map[string]interface{}{blob("other.md", "success")}
		if r.URL.Query().Get("publishId") == ownPublishID {
			blobs = own
		}
		writeJSON(w, 200, map[string]interface{}{"siteId": "x", "status": "complete", "blobs": blobs})
		return true
	}
}

func TestPublish_NewerPublish_ReportsOwnResult(t *testing.T) {
	for name, run := range map[string]func(t *testing.T) (*fakeAPI, func() error){
		"existing site": func(t *testing.T) (*fakeAPI, func() error) {
			f := setupFakeAPI(t, true, "notes")
			dir := makeFolder(t, "whatever", "notes")
			return f, func() error { return runPublish([]string{dir}, "", true, false, false) }
		},
		"new site": func(t *testing.T) (*fakeAPI, func() error) {
			f := setupFakeAPI(t, true)
			dir := makeFolder(t, "notes", "")
			return f, func() error { return runPublish([]string{dir}, "", true, false, false) }
		},
		"sync": func(t *testing.T) (*fakeAPI, func() error) {
			f := setupFakeAPI(t, true, "notes")
			dir := makeFolder(t, "notes", "")
			return f, func() error { return runSync(dir, "", false, false) }
		},
		"anonymous": func(t *testing.T) (*fakeAPI, func() error) {
			f := setupFakeAPI(t, false)
			dir := makeFolder(t, "notes", "")
			return f, func() error { return runPublish([]string{dir}, "", true, false, true) }
		},
	} {
		t.Run(name, func(t *testing.T) {
			fastWait(t)
			f, publish := run(t)
			serveNewerPublish(f, blob("bad.md", "error"))
			out, err := captureOutput(t, publish)
			if err == nil || !strings.Contains(out, "bad.md: it broke") || strings.Contains(out, "processed successfully") {
				t.Fatalf("want fl's own failure, got err=%v:\n%s", err, out)
			}
		})
	}
}

func TestPublish_Overtaken_IsNotConfirmed(t *testing.T) {
	fastWait(t)
	f := setupFakeAPI(t, true, "notes")
	dir := makeFolder(t, "whatever", "notes")
	serveNewerPublish(f, blob("ok.md", "success"), blob("page.md", "canceled"))

	out, err := captureOutput(t, func() error { return runPublish([]string{dir}, "", true, false, false) })

	if err == nil || strings.Contains(out, "processed successfully") || strings.Contains(out, "Publish complete!") {
		t.Fatalf("a file that another publish overtook isn't confirmed, got err=%v:\n%s", err, out)
	}
	if !strings.Contains(out, "- page.md") || strings.Contains(out, "- ok.md") {
		t.Errorf("only the overtaken file should be named, got:\n%s", out)
	}
	if !strings.Contains(out, "Check your site before you publish again") {
		t.Errorf("should say what to do, got:\n%s", out)
	}
}

func TestPublishJSON_Overtaken_IsNotOK(t *testing.T) {
	fastWait(t)
	f := setupFakeAPI(t, false)
	dir := makeFolder(t, "notes", "")
	serveNewerPublish(f, blob("page.md", "canceled"))

	res, _, err := runJSON(t, []string{dir}, true)

	if err == nil || res.OK || !strings.Contains(res.Error, "another publish") || res.ClaimURL != anonClaimURL {
		t.Fatalf("want ok false with the reason and the claim link, got err=%v %+v", err, res)
	}
}
