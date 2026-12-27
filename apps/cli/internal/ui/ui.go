package ui

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/briandowns/spinner"
	"github.com/fatih/color"
	"github.com/flowershow/publish/internal/api"
)

var (
	red    = color.New(color.FgRed).SprintFunc()
	green  = color.New(color.FgGreen).SprintFunc()
	yellow = color.New(color.FgYellow).SprintFunc()
	cyan   = color.New(color.FgCyan).SprintFunc()
	gray   = color.New(color.FgHiBlack).SprintFunc()
	bold   = color.New(color.Bold).SprintFunc()
)

// Spinner wraps briandowns/spinner with ora-like API.
type Spinner struct {
	s *spinner.Spinner
}

// NewSpinner creates and returns a new Spinner.
func NewSpinner() *Spinner {
	s := spinner.New(spinner.CharSets[14], 80*time.Millisecond, spinner.WithWriter(os.Stderr))
	return &Spinner{s: s}
}

// Start starts the spinner with a message.
func (sp *Spinner) Start(msg string) {
	sp.s.Suffix = " " + msg
	sp.s.FinalMSG = ""
	sp.s.Start()
}

// Succeed stops the spinner and prints a success message.
func (sp *Spinner) Succeed(msg string) {
	sp.s.FinalMSG = green("✓") + " " + msg + "\n"
	sp.s.Stop()
}

// Fail stops the spinner and prints a failure message.
func (sp *Spinner) Fail(msg string) {
	sp.s.FinalMSG = red("✗") + " " + msg + "\n"
	sp.s.Stop()
}

// Stop stops the spinner without printing anything.
func (sp *Spinner) Stop() {
	sp.s.FinalMSG = ""
	sp.s.Stop()
}

// PrintProgress prints an in-place progress line using \r.
// Call PrintProgressDone when finished to move to the next line.
func PrintProgress(description string, done, total int) {
	fmt.Fprintf(os.Stderr, "\r%s %s... %d/%d files", cyan("⣾"), description, done, total)
}

// PrintProgressDone ends an in-place progress line.
func PrintProgressDone() {
	fmt.Fprintln(os.Stderr)
}

// PrintError prints a formatted error message.
func PrintError(msg string) {
	fmt.Fprintf(os.Stderr, "\n%s %s\n\n", red("✗ Error:"), msg)
}

// PrintWarning prints a formatted warning message.
func PrintWarning(msg string) {
	fmt.Fprintf(os.Stderr, "\n%s %s\n\n", yellow("⚠️  Warning:"), msg)
}

// PrintSuccess prints a site URL after successful publish.
func PrintPublishSuccess(url string) {
	fmt.Printf("\n%s\n\n", cyan("💐 Visit your site at: "+url))
}

// input is shared by all prompts so buffered-but-unread input (e.g. piped
// answers) isn't lost between prompts.
var input *bufio.Reader

func reader() *bufio.Reader {
	if input == nil {
		input = bufio.NewReader(os.Stdin)
	}
	return input
}

// SetInput replaces the source prompts read from (nil restores os.Stdin).
// Intended for tests.
func SetInput(r io.Reader) {
	if r == nil {
		input = nil
		return
	}
	input = bufio.NewReader(r)
}

// PromptSiteName shows the proposed site name and lets the user change the name.
// Returns the confirmed site name (which may differ from the proposed one).
func PromptSiteName(proposed string) (string, error) {
	fmt.Printf("  Site name : %s\n\n", bold(proposed))
	fmt.Printf("%s ", yellow("Change name? (press Enter to confirm, or type a new name):"))

	line, err := reader().ReadString('\n')
	if err != nil {
		// EOF or closed stdin — treat as confirmation
		fmt.Println()
		return proposed, nil
	}
	name := strings.TrimSpace(line)
	if name == "" {
		return proposed, nil
	}
	return name, nil
}

// Confirm prompts the user for a yes/no answer (default: no).
func Confirm(prompt string) (bool, error) {
	fmt.Printf("%s [y/N]: ", yellow(prompt))
	line, err := reader().ReadString('\n')
	if err != nil {
		return false, err
	}
	line = strings.TrimSpace(strings.ToLower(line))
	return line == "y" || line == "yes", nil
}

// PromptText prints a prompt and returns the trimmed line the user typed.
// Returns an empty string on a blank line or closed stdin (EOF), so callers
// can treat empty as "cancel".
func PromptText(prompt string) (string, error) {
	fmt.Printf("%s ", yellow(prompt))
	line, _ := reader().ReadString('\n')
	return strings.TrimSpace(line), nil
}

// Header prints the command header.
func Header(subtitle string) {
	fmt.Printf("\n%s\n\n", bold("💐 Flowershow CLI - "+subtitle))
}

// FormatDate formats an ISO date string for display.
func FormatDate(dateStr string) string {
	t, err := time.Parse(time.RFC3339, dateStr)
	if err != nil {
		return dateStr
	}
	return t.Local().Format("2006-01-02 15:04:05")
}

// DashboardURL returns the dashboard URL for a site.
func DashboardURL(siteID string) string {
	return fmt.Sprintf("https://cloud.flowershow.app/site/%s/settings", siteID)
}

// SyncResult holds the outcome of WaitForSync. Pending files weren't confirmed
// before it gave up. Overtaken files were canceled by another publish or a
// deletion. NotDeleted files should be gone but are still on the site.
// Unknown means the status couldn't be read.
type SyncResult struct {
	Errors     []api.BlobStatus
	Pending    []api.BlobStatus
	Overtaken  []api.BlobStatus
	NotDeleted []string
	Unknown    bool
}

// OK reports whether every file is known to be processed without an error.
func (r SyncResult) OK() bool {
	return len(r.Errors) == 0 && len(r.Pending) == 0 && len(r.Overtaken) == 0 && len(r.NotDeleted) == 0 && !r.Unknown
}

// WaitTimes are the timings of WaitForSync.
type WaitTimes struct {
	Poll     time.Duration // between status requests
	SlowPoll time.Duration // the same, once Notice has passed
	Notice   time.Duration // when to say that it is still waiting
	GiveUp   time.Duration // how long to wait without any file finishing
}

// ProcessingWait is a variable so that tests can shorten it. The worker retries
// a failed file for about 2.5 minutes before it marks it as failed
// (RETRY_DELAYS in apps/cloudflare-worker/src/queue-consumer.js), so GiveUp must
// be well above that.
var ProcessingWait = WaitTimes{
	Poll:     500 * time.Millisecond,
	SlowPoll: 2 * time.Second,
	Notice:   30 * time.Second,
	GiveUp:   4 * time.Minute,
}

// WaitForSync waits until the files of a publish are processed, showing an inline
// status line, and lists the files that failed. It keeps waiting as long as
// files keep finishing. notDeleted are the files the server couldn't delete.
func WaitForSync(siteID, publishID, siteURL string, notDeleted []string) SyncResult {
	start := time.Now()
	lastProgress := start
	initialPending, lastPending := -1, -1
	poll := ProcessingWait.Poll
	noticed := false
	result := SyncResult{Unknown: true, NotDeleted: notDeleted}

	for {
		status, err := api.GetSiteStatus(siteID, publishID)
		var refused *api.HTTPError
		if errors.As(err, &refused) && refused.StatusCode >= 400 && refused.StatusCode < 500 && refused.StatusCode != 408 && refused.StatusCode != 429 {
			result.Unknown = true // asking again won't help
			break
		}
		// Without a list of files only "complete" is good news: "pending" means
		// the server doesn't know this publish (yet), and "error" is the public
		// answer, given when the login is no longer valid.
		if err == nil && len(status.Blobs) == 0 && status.Status == "error" {
			result.Unknown = true
			break
		}
		if err == nil && (len(status.Blobs) > 0 || status.Status == "complete") {
			result = SyncResult{NotDeleted: notDeleted}
			for _, b := range status.Blobs {
				switch b.Status {
				case "uploading":
					result.Pending = append(result.Pending, b)
				case "error", "expired":
					if slices.Contains(notDeleted, b.Path) {
						continue
					}
					result.Errors = append(result.Errors, b)
				case "canceled":
					result.Overtaken = append(result.Overtaken, b)
				}
			}
			pending := len(result.Pending)
			if initialPending == -1 {
				initialPending = pending
			}
			if pending != lastPending {
				lastPending, lastProgress = pending, time.Now()
			}
			if initialPending > 0 {
				fmt.Fprintf(os.Stderr, "\r%s Processing... %d/%d files", cyan("⣾"), initialPending-pending, initialPending)
			}
			if pending == 0 {
				if initialPending > 0 {
					fmt.Fprintln(os.Stderr)
				}
				if len(status.Blobs) > 0 && len(result.Errors) == 0 && len(result.Overtaken) == 0 && len(notDeleted) == 0 {
					fmt.Printf("\n%s All files processed successfully\n", green("✓"))
				}
				break
			}
		}
		if time.Since(lastProgress) >= ProcessingWait.GiveUp {
			break
		}
		if !noticed && time.Since(start) >= ProcessingWait.Notice {
			noticed = true
			poll = ProcessingWait.SlowPoll
			fmt.Printf("\n%s Not all files are confirmed as published yet; still waiting.\n"+
				"  Your files are uploaded, so stopping this command doesn't stop the publish.\n"+
				"  Site: %s\n", yellow("⚠️"), cyan(siteURL))
		}
		time.Sleep(poll)
	}

	if len(result.Errors) > 0 {
		fmt.Printf("\n%s %d file(s) had errors:\n", yellow("⚠️"), len(result.Errors))
		for _, b := range result.Errors {
			errMsg := "unknown error"
			if b.Error != nil {
				errMsg = *b.Error
			}
			fmt.Printf("  %s %s: %s\n", yellow("-"), b.Path, errMsg)
		}
	}
	if len(notDeleted) > 0 {
		fmt.Printf("\n%s %d file(s) could not be deleted and are still on your site:\n", yellow("⚠️"), len(notDeleted))
		for _, path := range notDeleted {
			fmt.Printf("  %s %s\n", yellow("-"), path)
		}
	}
	if len(result.Pending) > 0 {
		fmt.Printf("\n%s %d file(s) still processing:\n", yellow("⚠️"), len(result.Pending))
		for _, b := range result.Pending {
			fmt.Printf("  %s %s\n", yellow("-"), b.Path)
		}
	}
	if len(result.Overtaken) > 0 {
		fmt.Printf("\n%s %d file(s) overtaken by another publish or a deletion:\n", yellow("⚠️"), len(result.Overtaken))
		for _, b := range result.Overtaken {
			fmt.Printf("  %s %s\n", yellow("-"), b.Path)
		}
	}
	return result
}

// PublishHeading is the heading of a publish summary: done, or, unless every
// file is confirmed, that it isn't.
func PublishHeading(r SyncResult, done string) string {
	if r.OK() {
		return done
	}
	return yellow("⚠️") + " Not all changes are confirmed as published"
}

// Cyan returns a cyan-colored string.
func Cyan(s string) string { return cyan(s) }

// Green returns a green-colored string.
func Green(s string) string { return green(s) }

// Gray returns a gray-colored string.
func Gray(s string) string { return gray(s) }

// Yellow returns a yellow-colored string.
func Yellow(s string) string { return yellow(s) }

// Bold returns a bold string.
func Bold(s string) string { return bold(s) }
