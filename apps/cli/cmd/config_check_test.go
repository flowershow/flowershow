package cmd

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A config.json that can't be used must stop fl before it sends anything: going
// on without its rules would publish files it excludes.
func TestPublish_BrokenConfig_ChangesNothing(t *testing.T) {
	broken := func(t *testing.T, linkedTo string) string {
		dir := makeFolder(t, "notes", linkedTo)
		if err := os.WriteFile(filepath.Join(dir, "config.json"), []byte(`{"contentExclude": ["/drafts"]`), 0644); err != nil {
			t.Fatal(err)
		}
		return dir
	}
	check := func(t *testing.T, f *fakeAPI, out string, err error) {
		t.Helper()
		if err == nil || !strings.Contains(out, "config.json isn't valid JSON") || !strings.Contains(out, "Nothing was published") {
			t.Fatalf("want a clear failure, got err=%v:\n%s", err, out)
		}
		if n := len(f.syncIDs()) + len(f.claimCalls) + len(f.createdNames()) + f.anonCreateCount(); n != 0 {
			t.Fatalf("nothing may be sent to the server, got %d request(s)", n)
		}
	}
	t.Run("existing site", func(t *testing.T) {
		f := setupFakeAPI(t, true, "notes")
		dir := broken(t, "notes")
		out, err := captureOutput(t, func() error { return runPublish([]string{dir}, "", true, false, false) })
		check(t, f, out, err)
	})
	t.Run("new site", func(t *testing.T) {
		f := setupFakeAPI(t, true)
		dir := broken(t, "")
		out, err := captureOutput(t, func() error { return runPublish([]string{dir}, "", true, false, false) })
		check(t, f, out, err)
	})
	t.Run("anonymous, --json", func(t *testing.T) {
		f := setupFakeAPI(t, false)
		dir := broken(t, "")
		res, out, err := runJSON(t, []string{dir}, true)
		check(t, f, out, err)
		if res.OK || !strings.Contains(res.Error, "config.json") {
			t.Fatalf("want the reason in the JSON, got %+v", res)
		}
	})
	t.Run("fl sync", func(t *testing.T) {
		f := setupFakeAPI(t, true, "notes")
		dir := broken(t, "notes")
		out, err := captureOutput(t, func() error { return runSync(dir, "notes", false, false) })
		check(t, f, out, err)
	})
	t.Run("fl sync, empty path", func(t *testing.T) {
		f := setupFakeAPI(t, true, "notes")
		dir := broken(t, "notes")
		wd, err := os.Getwd()
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Chdir(dir); err != nil {
			t.Fatal(err)
		}
		defer func() { _ = os.Chdir(wd) }()
		out, err := captureOutput(t, func() error { return runSync("", "notes", false, false) })
		check(t, f, out, err)
	})
	t.Run("anonymous folder, logged in", func(t *testing.T) {
		f := setupFakeAPI(t, true)
		dir := makeAnonFolder(t, "notes", anonSiteID, "fs_claim_saved")
		if err := os.WriteFile(filepath.Join(dir, "config.json"), []byte("{"), 0644); err != nil {
			t.Fatal(err)
		}
		before, _ := os.ReadFile(filepath.Join(dir, ".flowershow"))
		out, err := captureOutput(t, func() error { return runPublish([]string{dir}, "", true, false, false) })
		check(t, f, out, err)
		if after, _ := os.ReadFile(filepath.Join(dir, ".flowershow")); string(after) != string(before) {
			t.Fatalf("the folder's link changed:\n%s\n%s", before, after)
		}
	})
}

func TestSync_SingleFile_IgnoresConfig(t *testing.T) {
	f := setupFakeAPI(t, true, "notes")
	dir := makeFolder(t, "whatever", "")
	if err := os.WriteFile(filepath.Join(dir, "page.md"), []byte("# Page"), 0644); err != nil {
		t.Fatal(err)
	}
	if out, err := captureOutput(t, func() error { return runSync(filepath.Join(dir, "page.md"), "notes", false, false) }); err != nil || !f.syncedTo("id-notes") {
		t.Fatalf("a single file should sync, got err=%v:\n%s", err, out)
	}
}
