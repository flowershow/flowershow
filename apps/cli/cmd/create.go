package cmd

import (
	"fmt"
	"os"

	"github.com/flowershow/publish/internal/api"
	"github.com/flowershow/publish/internal/config"
	"github.com/flowershow/publish/internal/telemetry"
	"github.com/flowershow/publish/internal/ui"
	"github.com/spf13/cobra"
)

var (
	createFromGitHub string
	createBranch     string
	createRootDir    string
	createName       string
	createPrivate    bool
	createJSON       bool
)

var createCmd = &cobra.Command{
	Use:   "create --from-github <owner/repo>",
	Short: "Create a site that syncs from a GitHub repository",
	Long: `Create a site that syncs from a GitHub repository.

The Flowershow GitHub App must be able to read the repository. If it can't, the
error has a link that a person opens once; then run the same command again.
Running it again for an existing site is safe: it starts a new sync.

To publish a local folder instead, run: fl <folder>`,
	Example: `  fl create --from-github octocat/notes
  fl create --from-github octocat/app --branch main --root-dir docs --name app-docs --json`,
	Args: cobra.NoArgs,
	RunE: runCreate,
}

func init() {
	rootCmd.AddCommand(createCmd)
	createCmd.Flags().StringVar(&createFromGitHub, "from-github", "", "Repository to publish, as owner/repo (required)")
	createCmd.Flags().StringVar(&createBranch, "branch", "", "Branch to publish (default: the repository's default branch)")
	createCmd.Flags().StringVar(&createRootDir, "root-dir", "", "Folder to publish (default: the whole repository)")
	createCmd.Flags().StringVar(&createName, "name", "", "Site name (default: the repository name)")
	createCmd.Flags().BoolVar(&createPrivate, "publish-private", false, "Confirm that a private repository's files may go on a public site")
	createCmd.Flags().BoolVar(&createJSON, "json", false, "Print the result as JSON on stdout; messages go to stderr")
	_ = createCmd.MarkFlagRequired("from-github")
}

func runCreate(cmd *cobra.Command, args []string) error {
	run := func() (interface{}, error) {
		telemetry.Capture("command_started", map[string]interface{}{
			"command":     "create",
			"cli_version": config.Version,
		})
		defer func() { telemetry.Flush() }()

		if err := requireLogin(); err != nil {
			return nil, err
		}
		req := api.GitHubSiteRequest{Repository: createFromGitHub, Branch: createBranch, Name: createName, PublishPrivate: createPrivate}
		if cmd.Flags().Changed("root-dir") {
			req.RootDir = &createRootDir
		}
		sp := ui.NewSpinner()
		sp.Start("Connecting the repository...")
		result, err := api.CreateSiteFromGitHub(req)
		sp.Stop()
		if err != nil {
			return nil, failAPI(err)
		}
		return result, nil
	}
	if createJSON {
		return runWithJSON(os.Stdout, run)
	}
	result, err := run()
	if err != nil {
		return err
	}
	printCreated(result.(*api.GitHubSiteResponse))
	return nil
}

func printCreated(r *api.GitHubSiteResponse) {
	source := r.Site.Repository + " (" + r.Site.Branch
	if r.Site.RootDir != nil {
		source += ", folder " + *r.Site.RootDir
	}
	source += ")"
	heading := "Site created"
	if !r.Created {
		heading = "Site already exists; syncing again"
	}
	fmt.Printf("\n%s\n\n", ui.Bold(heading))
	fmt.Printf("  %s %s\n", ui.Gray("Name:  "), r.Site.ProjectName)
	fmt.Printf("  %s %s\n", ui.Gray("Source:"), source)
	fmt.Printf("  %s %s\n\n", ui.Gray("URL:   "), ui.Cyan(r.Site.URL))
	fmt.Print("The first sync can take a minute. Later pushes to the branch publish by themselves.\n\n")
}
