package cmd

import (
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/spf13/pflag"
)

func runUpgradeCLI(t *testing.T, args ...string) (string, error) {
	t.Helper()
	upgradeCmd.Flags().VisitAll(func(f *pflag.Flag) { _ = f.Value.Set(f.DefValue); f.Changed = false })
	rootCmd.SetArgs(append([]string{"upgrade"}, args...))
	defer rootCmd.SetArgs(nil)
	return captureStdout(t, rootCmd.Execute)
}

func billingAPI(f *fakeAPI, status int, body string) *string {
	got := new(string)
	f.extra = func(w http.ResponseWriter, r *http.Request) bool {
		if r.Method != "POST" || r.URL.Path != "/api/billing/checkout" {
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

const checkoutLink = `{"plan":"premium","interval":"month","siteId":"id-notes","alreadyPremium":false,"checkoutUrl":"https://checkout.test/x","amount":5,"currency":"USD","expiresAt":"2027-01-01T00:00:00.000Z"}`

func TestUpgrade_AsksForTheRightPlan(t *testing.T) {
	for _, tc := range []struct {
		args []string
		want string
	}{
		{nil, `{"plan":"premium","interval":"month","siteId":"id-notes"}`},
		{[]string{"--name", "notes", "--interval", "year"}, `{"plan":"premium","interval":"year","siteId":"id-notes"}`},
		{[]string{"--plan", "unlimited"}, `{"plan":"unlimited","interval":"month"}`},
	} {
		f := setupFakeAPI(t, true, "notes")
		body := billingAPI(f, 200, checkoutLink)
		out, err := runUpgradeCLI(t, append(tc.args, "--json")...)
		if err != nil {
			t.Fatal(err)
		}
		if *body != tc.want {
			t.Errorf("body = %s, want %s", *body, tc.want)
		}
		if got := decodeJSON(t, out); got["ok"] != true || got["checkoutUrl"] != "https://checkout.test/x" {
			t.Errorf("unexpected JSON %v", got)
		}
	}
}

func TestUpgrade_Text(t *testing.T) {
	f := setupFakeAPI(t, true, "notes")
	billingAPI(f, 200, checkoutLink)
	out, err := runUpgradeCLI(t)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"5.00 USD per month", "https://checkout.test/x", "Nothing has been charged", "Site: notes"} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in\n%s", want, out)
		}
	}
	billingAPI(f, 200, `{"plan":"premium","interval":"month","siteId":"id-notes","alreadyPremium":true,"checkoutUrl":null,"endsAt":"2027-03-01T00:00:00.000Z"}`)
	if out, err = runUpgradeCLI(t); err != nil || !strings.Contains(out, "Nothing to pay") || !strings.Contains(out, "ends on 2027-03-01") {
		t.Errorf("err=%v out=%s", err, out)
	}
}

func TestUpgrade_Errors(t *testing.T) {
	f := setupFakeAPI(t, true, "notes")
	body := billingAPI(f, 409, `{"error":"subscription_exists","message":"Fix it.","billingUrl":"https://cloud.test/billing"}`)
	for _, args := range [][]string{{"--plan", "gold"}, {"--interval", "week"}, {"--plan", "ultra", "--name", "notes"}} {
		out, err := runUpgradeCLI(t, append(args, "--json")...)
		if err == nil || decodeJSON(t, out)["code"] != "usage" {
			t.Errorf("%v: err=%v out=%s", args, err, out)
		}
	}
	if *body != "" {
		t.Errorf("a usage error must not reach the API, got %s", *body)
	}
	out, err := runUpgradeCLI(t, "--json")
	if got := decodeJSON(t, out); err == nil || got["code"] != "subscription_exists" || got["billingUrl"] != "https://cloud.test/billing" {
		t.Errorf("err=%v out=%s", err, out)
	}
}
