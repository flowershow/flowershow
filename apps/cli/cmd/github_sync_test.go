package cmd

import (
	"strings"
	"testing"

	"github.com/flowershow/publish/internal/api"
)

func TestPublish_GitHubSyncedSite_RefusedWithHint(t *testing.T) {
	f := setupFakeAPI(t, true, "blog")
	f.githubSynced["id-blog"] = "alice/notes"
	dir := makeFolder(t, "blog", "blog")

	out, err := captureOutput(t, func() error {
		return runPublish([]string{dir}, "", true, false, false)
	})
	if err == nil {
		t.Fatal("expected the publish to be refused")
	}
	for _, want := range []string{fakeGitHubSyncMsg, "--overwrite-github-sync"} {
		if !strings.Contains(out, want) {
			t.Errorf("output missing %q:\n%s", want, out)
		}
	}
	if strings.Contains(out, "failed to sync files") {
		t.Errorf("the refusal should be shown as is, without the generic prefix:\n%s", out)
	}
	if len(f.syncOptIn) == 0 || f.syncOptIn[0] != "" {
		t.Errorf("sent the opt-in header without the flag: %q", f.syncOptIn)
	}
}

func TestPublish_GitHubSyncedSite_OverwriteFlagSendsOptIn(t *testing.T) {
	f := setupFakeAPI(t, true, "blog")
	f.githubSynced["id-blog"] = "alice/notes"
	dir := makeFolder(t, "blog", "blog")
	api.SetAllowGitHubSyncOverwrite(true)
	t.Cleanup(func() { api.SetAllowGitHubSyncOverwrite(false) })

	if _, err := captureOutput(t, func() error {
		return runPublish([]string{dir}, "", true, false, false)
	}); err != nil {
		t.Fatalf("publish with --overwrite-github-sync failed: %v", err)
	}
	if len(f.syncOptIn) == 0 || f.syncOptIn[0] != "true" {
		t.Fatalf("opt-in header not sent: %v", f.syncOptIn)
	}
}

func TestOverwriteGitHubSyncFlag_Registered(t *testing.T) {
	if rootCmd.Flags().Lookup("overwrite-github-sync") == nil {
		t.Error("fl has no --overwrite-github-sync flag")
	}
	if syncCmd.Flags().Lookup("overwrite-github-sync") == nil {
		t.Error("fl sync has no --overwrite-github-sync flag")
	}
}
