package cmd

import (
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/spf13/pflag"
)

func runCreateCLI(t *testing.T, args ...string) error {
	t.Helper()
	createCmd.Flags().VisitAll(func(f *pflag.Flag) {
		_ = f.Value.Set(f.DefValue)
		f.Changed = false
	})
	rootCmd.SetArgs(append([]string{"create"}, args...))
	defer rootCmd.SetArgs(nil)
	return rootCmd.Execute()
}

func createAPI(f *fakeAPI, status int, body string) *string {
	got := new(string)
	f.extra = func(w http.ResponseWriter, r *http.Request) bool {
		if r.Method != "POST" || r.URL.Path != "/api/sites/github" {
			return false
		}
		b, _ := io.ReadAll(r.Body)
		*got = strings.TrimSpace(string(b))
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
		return true
	}
	return got
}

const createdSite = `{"site":{"id":"s1","projectName":"notes","url":"https://notes-al.flowershow.me","plan":"FREE","repository":"Acme/notes","branch":"main","rootDir":null},"created":true}`

func TestCreate_SendsOnlyWhatWasGiven(t *testing.T) {
	for _, tc := range []struct {
		args []string
		want string
	}{
		{nil, `{"repository":"acme/notes"}`},
		{[]string{"--root-dir", ""}, `{"repository":"acme/notes","rootDir":""}`},
		{[]string{"--publish-private"}, `{"repository":"acme/notes","publishPrivate":true}`},
		{[]string{"--branch", "dev", "--root-dir", "docs", "--name", "x"}, `{"repository":"acme/notes","branch":"dev","rootDir":"docs","name":"x"}`},
	} {
		f := setupFakeAPI(t, true)
		body := createAPI(f, 201, createdSite)
		out, err := captureStdout(t, func() error {
			return runCreateCLI(t, append([]string{"--from-github", "acme/notes", "--json"}, tc.args...)...)
		})
		if err != nil {
			t.Fatal(err)
		}
		if *body != tc.want {
			t.Errorf("body = %s, want %s", *body, tc.want)
		}
		got := decodeJSON(t, out)
		if got["ok"] != true || got["created"] != true || got["site"].(map[string]interface{})["id"] != "s1" {
			t.Errorf("unexpected JSON %v", got)
		}
	}
}

func TestCreate_Text(t *testing.T) {
	f := setupFakeAPI(t, true)
	createAPI(f, 201, createdSite)
	out, err := captureStdout(t, func() error { return runCreateCLI(t, "--from-github", "acme/notes") })
	if err != nil || !strings.Contains(out, "Site created") || !strings.Contains(out, "https://notes-al.flowershow.me") {
		t.Errorf("err=%v out=%s", err, out)
	}
}

func TestCreate_MissingGitHubAppGivesTheLink(t *testing.T) {
	f := setupFakeAPI(t, true)
	createAPI(f, 409, `{"error":"github_app_not_installed","message":"Install it.","installUrl":"https://cloud.test/install"}`)
	out, err := captureStdout(t, func() error { return runCreateCLI(t, "--from-github", "acme/notes", "--json") })
	if err == nil {
		t.Fatal("want an error, so fl exits 1")
	}
	got := decodeJSON(t, out)
	if got["ok"] != false || got["code"] != "github_app_not_installed" || got["installUrl"] != "https://cloud.test/install" {
		t.Errorf("unexpected JSON %v", got)
	}
}

func TestCreate_NeedsLoginAndRepository(t *testing.T) {
	setupFakeAPI(t, false)
	out, err := captureStdout(t, func() error { return runCreateCLI(t, "--from-github", "acme/notes", "--json") })
	if err == nil || decodeJSON(t, out)["code"] != "not_authenticated" {
		t.Errorf("err=%v out=%s", err, out)
	}
	if err := runCreateCLI(t); err == nil || !strings.Contains(err.Error(), "from-github") {
		t.Errorf("want a missing-flag error, got %v", err)
	}
}

func TestCreate_UsageErrorsAreJSONToo(t *testing.T) {
	for _, args := range [][]string{
		{"create", "--json"},
		{"create", "--from-github", "a/b", "extra", "--json"},
	} {
		createCmd.Flags().VisitAll(func(f *pflag.Flag) { _ = f.Value.Set(f.DefValue); f.Changed = false })
		var out, errOut strings.Builder
		if code := execute(args, &out, &errOut); code != 1 {
			t.Errorf("%v: exit code %d, want 1", args, code)
		}
		if got := decodeJSON(t, out.String()); got["code"] != "usage" {
			t.Errorf("%v: got %v", args, got)
		}
	}
	rootCmd.SetArgs(nil)
}
