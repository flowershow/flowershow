package cmd

import (
	"errors"
	"fmt"
	"os"

	"github.com/flowershow/publish/internal/api"
	"github.com/flowershow/publish/internal/config"
	"github.com/flowershow/publish/internal/telemetry"
	"github.com/flowershow/publish/internal/ui"
	"github.com/spf13/cobra"
)

var (
	domainName string
	domainJSON bool
)

var domainCmd = &cobra.Command{
	Use:   "domain",
	Short: "Set, check or remove a site's custom domain",
	Long: `Set, check or remove a site's custom domain.

Custom domains need a Premium site. The DNS records are added where the domain
is managed, not by fl: set the domain, add the records it prints, then check
the status until it is active.`,
	// With RunE set, cobra rejects unknown subcommands instead of printing help
	// and exiting 0.
	Args: cobra.NoArgs,
	RunE: func(cmd *cobra.Command, args []string) error {
		if domainJSON {
			return errors.New("give a subcommand: set, status or remove")
		}
		return cmd.Help()
	},
}

var domainSetCmd = &cobra.Command{
	Use:   "set <domain>",
	Short: "Set the custom domain and print the DNS records to add",
	Args:  cobra.ExactArgs(1),
	Example: `  fl domain set docs.example.com --name my-notes
  fl domain set example.com --name my-notes --json`,
	RunE: func(cmd *cobra.Command, args []string) error {
		return runDomain("set", func(siteID string) (*api.SiteDomain, error) {
			return api.SetSiteDomain(siteID, args[0])
		})
	},
}

var domainStatusCmd = &cobra.Command{
	Use:   "status",
	Short: "Check the custom domain now, with the DNS records it needs",
	Args:  cobra.NoArgs,
	RunE: func(cmd *cobra.Command, args []string) error {
		return runDomain("status", api.GetSiteDomain)
	},
}

var domainRemoveCmd = &cobra.Command{
	Use:   "remove",
	Short: "Remove the custom domain (the site stays at its Flowershow address)",
	Args:  cobra.NoArgs,
	RunE: func(cmd *cobra.Command, args []string) error {
		return runDomain("remove", api.RemoveSiteDomain)
	},
}

func init() {
	rootCmd.AddCommand(domainCmd)
	domainCmd.AddCommand(domainSetCmd, domainStatusCmd, domainRemoveCmd)
	domainCmd.PersistentFlags().StringVar(&domainName, "name", "", "Site name (defaults to site in current directory)")
	domainCmd.PersistentFlags().BoolVar(&domainJSON, "json", false, "Print the result as JSON on stdout; messages go to stderr")
}

// runDomain resolves the site, calls the API and prints the domain's state.
func runDomain(action string, call func(siteID string) (*api.SiteDomain, error)) error {
	run := func() (interface{}, error) {
		telemetry.Capture("command_started", map[string]interface{}{
			"command":     "domain " + action,
			"cli_version": config.Version,
		})
		defer func() { telemetry.Flush() }()

		if err := requireLogin(); err != nil {
			return nil, err
		}
		site, err := resolveSite(domainName)
		if err != nil {
			return nil, err
		}
		sp := ui.NewSpinner()
		sp.Start("Checking the domain...")
		result, err := call(site.ID)
		sp.Stop()
		if err != nil {
			err = failAPI(err)
			// Only the owner gets an upgradeUrl, and only the owner can pay.
			var he *api.HTTPError
			if errors.As(err, &he) && he.Links["upgradeUrl"] != "" {
				fmt.Printf("Or get a payment link with: fl upgrade --name %s\n", site.ProjectName)
			}
			return nil, err
		}
		return result, nil
	}
	if domainJSON {
		return runWithJSON(os.Stdout, run)
	}
	result, err := run()
	if err != nil {
		return err
	}
	printDomain(result.(*api.SiteDomain))
	return nil
}

func printDomain(d *api.SiteDomain) {
	if d.Domain == nil {
		fmt.Printf("\n%s\n  %s %s\n\n", d.Message, ui.Gray("URL:"), ui.Cyan(d.URL))
		return
	}
	fmt.Printf("\n%s\n\n", ui.Bold(*d.Domain))
	fmt.Printf("  %s %s\n", ui.Gray("Status:"), d.Status)
	fmt.Printf("  %s %s\n\n", ui.Gray("URL:   "), ui.Cyan(d.URL))
	fmt.Printf("%s\n\n", d.Message)
	if len(d.Records) == 0 {
		return
	}
	nameWidth := len("Name")
	for _, r := range d.Records {
		if len(r.Name) > nameWidth {
			nameWidth = len(r.Name)
		}
	}
	fmt.Printf("  %s\n", ui.Gray(fmt.Sprintf("%-6s %-*s Value", "Type", nameWidth, "Name")))
	for _, r := range d.Records {
		note := ""
		if !r.Required {
			note = ui.Gray("  (optional: redirects " + r.Host + ")")
		}
		fmt.Printf("  %-6s %-*s %s%s\n", r.Type, nameWidth, r.Name, r.Value, note)
	}
	fmt.Println()
}
