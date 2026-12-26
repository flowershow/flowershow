package cmd

import (
	"errors"
	"io"
	"os"

	"github.com/flowershow/publish/internal/config"
	"github.com/flowershow/publish/internal/updater"
	"github.com/spf13/cobra"
)

var rootCmd = &cobra.Command{
	Use:   "fl [paths...]",
	Short: "Publish files to Flowershow",
	Long: `Publish markdown files or folders to Flowershow.

Pass one or more file paths or a directory to publish. On first run a new
site is created; subsequent runs sync only the changed files.`,
	Example: `  fl .                     publish the current directory
  fl ~/notes               publish a folder
  fl file1.md file2.md     publish specific files`,
	Version: config.Version,
	// Args and RunE are set in publish.go via init()
	// Errors are printed by Execute (commands print their own friendly
	// messages and return a reportedError), so cobra must not print them.
	SilenceErrors: true,
	PersistentPreRun: func(cmd *cobra.Command, args []string) {
		// Flag/arg parsing succeeded; runtime failures shouldn't dump usage.
		cmd.SilenceUsage = true
	},
	PersistentPostRun: func(cmd *cobra.Command, args []string) {
		updater.PrintIfAvailable(config.Version)
	},
}

// Execute runs the root command.
func Execute() {
	if code := execute(os.Args[1:], os.Stdout, os.Stderr); code != 0 {
		os.Exit(code)
	}
}

func execute(args []string, stdout, stderr io.Writer) int {
	rootCmd.SetArgs(args)
	err := rootCmd.Execute()
	// Wrong flags or arguments fail before a command runs, so its --json
	// handling never saw them.
	var reported *reportedError
	if err != nil && !errors.As(err, &reported) && wantsJSON(args) {
		_ = runWithJSON(stdout, func() (interface{}, error) {
			return nil, &reportedError{msg: err.Error(), code: "usage"}
		})
	}
	return exitCode(err, stderr)
}

func wantsJSON(args []string) bool {
	for _, a := range args {
		if a == "--" {
			return false
		}
		if a == "--json" || a == "--json=true" {
			return true
		}
	}
	return false
}

func init() {
	// Disable the default completion command
	rootCmd.CompletionOptions.DisableDefaultCmd = true
}
