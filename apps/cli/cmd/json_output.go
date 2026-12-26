package cmd

import (
	"encoding/json"
	"errors"
	"io"
	"os"

	"github.com/flowershow/publish/internal/api"
)

// runWithJSON runs a command body for --json. Everything it prints for people
// goes to stderr, and out gets exactly one JSON object: the fields of what
// run returns plus "ok": true, or "ok": false with "error" (the message),
// "code" (a stable code, when there is one) and any link the server sent for a
// step only a person can take.
func runWithJSON(out io.Writer, run func() (interface{}, error)) error {
	realStdout := os.Stdout
	os.Stdout = os.Stderr
	result, err := run()
	os.Stdout = realStdout

	fields := map[string]interface{}{}
	if err == nil {
		b, marshalErr := json.Marshal(result)
		if marshalErr != nil {
			return marshalErr
		}
		if err := json.Unmarshal(b, &fields); err != nil {
			return err
		}
	} else {
		fields["error"] = err.Error()
		var he *api.HTTPError
		var re *reportedError
		if errors.As(err, &he) {
			for k, v := range he.Links {
				fields[k] = v
			}
			if he.Code != "" {
				fields["code"] = he.Code
			}
		} else if errors.As(err, &re) && re.code != "" {
			fields["code"] = re.code
		}
	}
	fields["ok"] = err == nil

	enc := json.NewEncoder(out)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	_ = enc.Encode(fields)
	return err
}

// failAPI reports an API error, adding the link a person has to open, if any.
func failAPI(err error) error {
	var he *api.HTTPError
	if errors.As(err, &he) {
		msg := he.Message
		for _, link := range he.Links {
			msg += "\n" + link
		}
		if he.Code == "premium_required" {
			msg += "\nOr get a payment link with: fl upgrade"
		}
		_ = fail(msg)
		return &reportedError{msg: he.Message, cause: he}
	}
	return failWith(err)
}
