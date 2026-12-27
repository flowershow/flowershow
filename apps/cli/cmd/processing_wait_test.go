package cmd

import (
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/flowershow/publish/internal/ui"
)

// flowershow-uh6q: a publish is reported as done only when every file is.

// fastWait shrinks the processing wait so tests run in milliseconds.
func fastWait(t *testing.T) {
	t.Helper()
	old := ui.ProcessingWait
	ui.ProcessingWait = ui.WaitTimes{Poll: 2 * time.Millisecond, SlowPoll: 2 * time.Millisecond, Notice: 10 * time.Millisecond, GiveUp: 300 * time.Millisecond}
	t.Cleanup(func() { ui.ProcessingWait = old })
}

func blob(path, status string) map[string]interface{} {
	b := map[string]interface{}{"id": path, "path": path, "status": status, "error": nil, "extension": "md"}
	if status == "error" {
		b["error"] = "it broke"
	}
	return b
}

// serveStatus answers each status request with what next returns for the
// request's number, starting at 1. nil means a server error.
func serveStatus(f *fakeAPI, next func(n int) []map[string]interface{}) {
	var n atomic.Int64
	f.extra = func(w http.ResponseWriter, r *http.Request) bool {
		if r.Method != "GET" || !strings.HasSuffix(r.URL.Path, "/status") {
			return false
		}
		blobs := next(int(n.Add(1)))
		if blobs == nil {
			writeJSON(w, 500, map[string]string{"message": "down"})
			return true
		}
		writeJSON(w, 200, map[string]interface{}{"siteId": "x", "status": "pending", "blobs": blobs})
		return true
	}
}

func TestPublish_StillProcessing_Fails(t *testing.T) {
	fastWait(t)
	f := setupFakeAPI(t, true, "notes")
	dir := makeFolder(t, "whatever", "notes")
	serveStatus(f, func(int) []map[string]interface{} {
		return []map[string]interface{}{blob("slow.md", "uploading"), blob("bad.md", "error"), blob("ok.md", "success")}
	})

	out, err := captureOutput(t, func() error { return runPublish([]string{dir}, "", true, false, false) })

	if err == nil {
		t.Fatalf("a publish that isn't confirmed must fail, got:\n%s", out)
	}
	for _, want := range []string{"slow.md", "bad.md: it broke", "still waiting", "Not all changes are confirmed"} {
		if !strings.Contains(out, want) {
			t.Errorf("output should contain %q, got:\n%s", want, out)
		}
	}
	if strings.Contains(out, "Publish complete!") {
		t.Errorf("must not claim success, got:\n%s", out)
	}
}

func TestPublish_LateFailure_Fails(t *testing.T) {
	fastWait(t)
	f := setupFakeAPI(t, true, "notes")
	dir := makeFolder(t, "whatever", "notes")
	start := time.Now()
	serveStatus(f, func(int) []map[string]interface{} {
		if time.Since(start) < 30*time.Millisecond {
			return []map[string]interface{}{blob("late.md", "uploading")}
		}
		return []map[string]interface{}{blob("late.md", "error")}
	})

	out, err := captureOutput(t, func() error { return runPublish([]string{dir}, "", true, false, false) })

	if err == nil || !strings.Contains(out, "late.md: it broke") {
		t.Fatalf("a late failure must be reported, got err=%v:\n%s", err, out)
	}
}

func TestPublish_SlowButProgressing_Succeeds(t *testing.T) {
	fastWait(t)
	f := setupFakeAPI(t, true, "notes")
	dir := makeFolder(t, "whatever", "notes")
	start := time.Now()
	const files, each = 6, 100 * time.Millisecond // 600 ms in all, past GiveUp
	serveStatus(f, func(int) []map[string]interface{} {
		done := int(time.Since(start) / each)
		blobs := []map[string]interface{}{}
		for i := 0; i < files; i++ {
			status := "uploading"
			if i < done {
				status = "success"
			}
			blobs = append(blobs, blob(string(rune('a'+i))+".md", status))
		}
		return blobs
	})

	out, err := captureOutput(t, func() error { return runPublish([]string{dir}, "", true, false, false) })

	if err != nil {
		t.Fatalf("files kept finishing, so fl should wait: %v\n%s", err, out)
	}
}

func TestPublish_StatusUnreadable_Fails(t *testing.T) {
	fastWait(t)
	f := setupFakeAPI(t, true, "notes")
	dir := makeFolder(t, "whatever", "notes")
	serveStatus(f, func(int) []map[string]interface{} { return nil })

	out, err := captureOutput(t, func() error { return runPublish([]string{dir}, "", true, false, false) })

	if err == nil {
		t.Fatalf("an unreadable status isn't a confirmed publish, got:\n%s", out)
	}
}

func TestPublish_NoFilesKnown_Fails(t *testing.T) {
	fastWait(t)
	f := setupFakeAPI(t, true, "notes")
	dir := makeFolder(t, "whatever", "notes")
	serveStatus(f, func(int) []map[string]interface{} { return []map[string]interface{}{} })

	if out, err := captureOutput(t, func() error { return runPublish([]string{dir}, "", true, false, false) }); err == nil {
		t.Fatalf("a status without any files doesn't confirm the publish, got:\n%s", out)
	}
}

func TestPublish_StatusRefused_FailsAtOnce(t *testing.T) {
	f := setupFakeAPI(t, true, "notes") // real timings: it must not wait for them
	dir := makeFolder(t, "whatever", "notes")
	f.extra = func(w http.ResponseWriter, r *http.Request) bool {
		if !strings.HasSuffix(r.URL.Path, "/status") {
			return false
		}
		writeJSON(w, 404, map[string]string{"message": "Site not found"})
		return true
	}
	start := time.Now()

	out, err := captureOutput(t, func() error { return runPublish([]string{dir}, "", true, false, false) })

	if err == nil || time.Since(start) > 5*time.Second {
		t.Fatalf("want a prompt failure, got err=%v after %s:\n%s", err, time.Since(start), out)
	}
}

func TestPublishJSON_StillProcessing_KeepsLinks(t *testing.T) {
	fastWait(t)
	f := setupFakeAPI(t, false)
	dir := makeFolder(t, "notes", "")
	serveStatus(f, func(int) []map[string]interface{} {
		return []map[string]interface{}{blob("slow.md", "uploading")}
	})

	res, stderr, err := runJSON(t, []string{dir}, true)

	if err == nil || res.OK || res.Error == "" {
		t.Fatalf("want ok false with an error, got %+v", res)
	}
	if strings.Contains(stderr, "Published (no account)") {
		t.Errorf("must not claim success, got:\n%s", stderr)
	}
	if res.URL != anonLiveURL || res.ClaimURL != anonClaimURL {
		t.Fatalf("the links must not be lost, got %+v", res)
	}
}

// With a login that is no longer valid the server gives its public answer,
// which has no list of files.
func TestPublish_StatusErrorWithoutFiles_Fails(t *testing.T) {
	fastWait(t)
	f := setupFakeAPI(t, true, "notes")
	dir := makeFolder(t, "whatever", "notes")
	f.extra = func(w http.ResponseWriter, r *http.Request) bool {
		if !strings.HasSuffix(r.URL.Path, "/status") {
			return false
		}
		writeJSON(w, 200, map[string]interface{}{"status": "error", "errors": []map[string]string{{"path": "a.md", "error": "it broke"}}})
		return true
	}

	out, err := captureOutput(t, func() error { return runPublish([]string{dir}, "", true, false, false) })

	if err == nil || strings.Contains(out, "Publish complete!") {
		t.Fatalf("want a failure, got err=%v:\n%s", err, out)
	}
}

func TestPublish_DeleteFailed_Fails(t *testing.T) {
	fastWait(t)
	f := setupFakeAPI(t, true, "notes")
	dir := makeFolder(t, "whatever", "notes")
	f.syncAllUnchanged = true
	f.deleteFailed = []string{"old.md"}
	f.statusBlobs = []map[string]interface{}{blob("old.md", "error")}

	out, err := captureOutput(t, func() error { return runPublish([]string{dir}, "", true, false, false) })

	if err == nil || strings.Contains(out, "Already in sync") || strings.Contains(out, "may be missing") || strings.Contains(out, "processed successfully") {
		t.Fatalf("a file that couldn't be deleted is still public, got err=%v:\n%s", err, out)
	}
	if !strings.Contains(out, "old.md") {
		t.Errorf("the file should be named, got:\n%s", out)
	}
}
