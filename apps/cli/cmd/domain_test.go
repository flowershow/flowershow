package cmd

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
)

// captureStdout returns only what fn writes to stdout.
func captureStdout(t *testing.T, fn func() error) (string, error) {
	t.Helper()
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	orig := os.Stdout
	os.Stdout = w
	runErr := fn()
	os.Stdout = orig
	w.Close()
	b, _ := io.ReadAll(r)
	return string(b), runErr
}

// runCLI runs fl with args, as a user would, and resets the flags it sets.
func runCLI(t *testing.T, args ...string) error {
	t.Helper()
	domainName, domainJSON = "", false
	rootCmd.SetArgs(args)
	defer rootCmd.SetArgs(nil)
	return rootCmd.Execute()
}

func decodeJSON(t *testing.T, out string) map[string]interface{} {
	t.Helper()
	var got map[string]interface{}
	if err := json.Unmarshal([]byte(out), &got); err != nil {
		t.Fatalf("stdout is not one JSON object: %v\n%s", err, out)
	}
	return got
}

const pendingDomain = `{"siteId":"id-notes","domain":"docs.example.com","status":"pending_dns","message":"Add the DNS records below.","verified":true,"dnsConfigured":false,"live":false,"url":"https://notes-alice.flowershow.me","records":[{"type":"CNAME","name":"docs","host":"docs.example.com","value":"cname.example.net.","purpose":"routing","required":true}]}`

// domainAPI answers the domain endpoint and records "<method> <path> <body>".
func domainAPI(f *fakeAPI, status int, body string) *[]string {
	calls := &[]string{}
	f.extra = func(w http.ResponseWriter, r *http.Request) bool {
		if !strings.HasSuffix(r.URL.Path, "/domain") {
			return false
		}
		b, _ := io.ReadAll(r.Body)
		*calls = append(*calls, strings.TrimSpace(r.Method+" "+r.URL.Path+" "+string(b)))
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
		return true
	}
	return calls
}

func TestDomain_CallsTheAPI(t *testing.T) {
	for _, tc := range []struct {
		args []string
		want string
	}{
		{[]string{"domain", "set", "docs.example.com"}, `PUT /api/sites/id/id-notes/domain {"domain":"docs.example.com"}`},
		{[]string{"domain", "status"}, "GET /api/sites/id/id-notes/domain"},
		{[]string{"domain", "remove"}, "DELETE /api/sites/id/id-notes/domain"},
	} {
		f := setupFakeAPI(t, true, "notes", "other")
		calls := domainAPI(f, 200, pendingDomain)
		out, err := captureStdout(t, func() error { return runCLI(t, append(tc.args, "--name", "notes", "--json")...) })
		if err != nil {
			t.Fatalf("%v: %v", tc.args, err)
		}
		if len(*calls) != 1 || (*calls)[0] != tc.want {
			t.Errorf("%v: calls = %v, want %q", tc.args, *calls, tc.want)
		}
		got := decodeJSON(t, out)
		if got["ok"] != true || got["status"] != "pending_dns" || len(got["records"].([]interface{})) != 1 {
			t.Errorf("%v: unexpected JSON %v", tc.args, got)
		}
	}
}

func TestDomain_TextShowsTheRecords(t *testing.T) {
	f := setupFakeAPI(t, true, "notes")
	domainAPI(f, 200, pendingDomain)
	out, err := captureStdout(t, func() error { return runCLI(t, "domain", "status") })
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"docs.example.com", "pending_dns", "CNAME", "cname.example.net."} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in\n%s", want, out)
		}
	}
}

func TestDomain_NoDomainPrintsNoRecords(t *testing.T) {
	f := setupFakeAPI(t, true, "notes")
	domainAPI(f, 200, `{"siteId":"id-notes","domain":null,"status":"none","message":"This site has no custom domain.","verified":false,"dnsConfigured":false,"live":false,"url":"https://x","records":[]}`)
	out, err := captureStdout(t, func() error { return runCLI(t, "domain", "remove") })
	if err != nil || !strings.Contains(out, "no custom domain") || strings.Contains(out, "Type") {
		t.Errorf("err=%v out=%s", err, out)
	}
}

func TestDomain_ServerErrorKeepsCodeAndLink(t *testing.T) {
	f := setupFakeAPI(t, true, "notes")
	domainAPI(f, 403, `{"error":"premium_required","message":"Needs Premium.","upgradeUrl":"https://cloud.test/upgrade"}`)
	out, err := captureStdout(t, func() error { return runCLI(t, "domain", "set", "a.com", "--json") })
	if err == nil {
		t.Fatal("want an error, so fl exits 1")
	}
	got := decodeJSON(t, out)
	if got["ok"] != false || got["code"] != "premium_required" || got["error"] != "Needs Premium." || got["upgradeUrl"] != "https://cloud.test/upgrade" {
		t.Errorf("unexpected JSON %v", got)
	}

	text, _ := captureOutput(t, func() error { return runCLI(t, "domain", "set", "a.com") })
	if !strings.Contains(text, "https://cloud.test/upgrade") || !strings.Contains(text, "fl upgrade --name notes") {
		t.Errorf("the link should be printed:\n%s", text)
	}
}

func TestDomain_LocalErrorsHaveCodes(t *testing.T) {
	for _, tc := range []struct {
		name     string
		loggedIn bool
		sites    []string
		args     []string
		want     string
	}{
		{"logged out", false, nil, nil, "not_authenticated"},
		{"unknown site", true, []string{"notes"}, []string{"--name", "nope"}, "site_not_found"},
		{"several sites", true, []string{"a", "b"}, nil, "site_name_required"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			setupFakeAPI(t, tc.loggedIn, tc.sites...)
			out, err := captureStdout(t, func() error {
				return runCLI(t, append([]string{"domain", "status", "--json"}, tc.args...)...)
			})
			if err == nil {
				t.Fatal("want an error")
			}
			if got := decodeJSON(t, out); got["code"] != tc.want || got["ok"] != false {
				t.Errorf("got %v, want code %s", got, tc.want)
			}
		})
	}
}

func TestDomain_UsageErrorsAreJSONToo(t *testing.T) {
	for _, args := range [][]string{
		{"domain", "set", "--json"},
		{"domain", "status", "extra", "--json"},
		{"domain", "status", "--json", "--bogus"},
		{"domain", "bogus", "--json"},
		{"domain", "--json"},
	} {
		domainName, domainJSON = "", false
		var out, errOut bytes.Buffer
		if code := execute(args, &out, &errOut); code != 1 {
			t.Errorf("%v: exit code %d, want 1", args, code)
		}
		if got := decodeJSON(t, out.String()); got["ok"] != false || got["code"] != "usage" || got["error"] == "" {
			t.Errorf("%v: got %v", args, got)
		}
	}
	rootCmd.SetArgs(nil)
}
