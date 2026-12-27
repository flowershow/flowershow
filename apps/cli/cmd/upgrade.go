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
	upgradeName     string
	upgradePlan     string
	upgradeInterval string
	upgradeJSON     bool
)

var upgradeCmd = &cobra.Command{
	Use:   "upgrade",
	Short: "Get a payment link for Premium or an account plan",
	Long: `Get a payment link for a paid plan. This never charges anyone: open the link,
check the price on Stripe's page and confirm there.

Plans: premium covers one site; unlimited and ultra cover every site in your
account. Run the same command again after paying: it says when the plan is on.`,
	Example: `  fl upgrade --name my-notes
  fl upgrade --name my-notes --interval year --json
  fl upgrade --plan unlimited`,
	Args: cobra.NoArgs,
	RunE: func(cmd *cobra.Command, args []string) error {
		if upgradeJSON {
			return runWithJSON(os.Stdout, runUpgrade)
		}
		result, err := runUpgrade()
		if err != nil {
			return err
		}
		printCheckout(result.(*api.CheckoutResponse))
		return nil
	},
}

func init() {
	rootCmd.AddCommand(upgradeCmd)
	upgradeCmd.Flags().StringVar(&upgradeName, "name", "", "Site name, for premium (defaults to site in current directory)")
	upgradeCmd.Flags().StringVar(&upgradePlan, "plan", "premium", "premium (one site), unlimited or ultra (every site)")
	upgradeCmd.Flags().StringVar(&upgradeInterval, "interval", "month", "Pay per month or year")
	upgradeCmd.Flags().BoolVar(&upgradeJSON, "json", false, "Print the result as JSON on stdout; messages go to stderr")
}

func runUpgrade() (interface{}, error) {
	telemetry.Capture("command_started", map[string]interface{}{
		"command":     "upgrade",
		"cli_version": config.Version,
	})
	defer func() { telemetry.Flush() }()

	req := api.CheckoutRequest{Plan: upgradePlan, Interval: upgradeInterval}
	switch upgradePlan {
	case "premium":
	case "unlimited", "ultra":
		if upgradeName != "" {
			return nil, failCode("usage", "--name is only for --plan premium. "+upgradePlan+" covers every site in your account.")
		}
	default:
		return nil, failCode("usage", "--plan must be premium, unlimited or ultra.")
	}
	if upgradeInterval != "month" && upgradeInterval != "year" {
		return nil, failCode("usage", "--interval must be month or year.")
	}
	if err := requireLogin(); err != nil {
		return nil, err
	}
	if upgradePlan == "premium" {
		site, err := resolveSite(upgradeName)
		if err != nil {
			return nil, err
		}
		req.SiteID = site.ID
		fmt.Printf("Site: %s\n", site.ProjectName)
	}
	sp := ui.NewSpinner()
	sp.Start("Getting a payment link...")
	result, err := api.CreateCheckout(req)
	sp.Stop()
	if err != nil {
		return nil, failAPI(err)
	}
	return result, nil
}

func printCheckout(r *api.CheckoutResponse) {
	if r.AlreadyPremium || r.CheckoutURL == nil {
		fmt.Print("\nNothing to pay: this is already covered by a paid plan.\n")
		if r.EndsAt != nil {
			fmt.Printf("It was cancelled and ends on %.10s.\n", *r.EndsAt)
		}
		fmt.Println()
		return
	}
	price := ""
	if r.Amount != nil && r.Currency != nil {
		price = fmt.Sprintf(": %.2f %s per %s", *r.Amount, *r.Currency, r.Interval)
	}
	fmt.Printf("\n%s%s\n\n", ui.Bold(r.Plan), price)
	fmt.Printf("  %s\n\n", ui.Cyan(*r.CheckoutURL))
	fmt.Print("Nothing has been charged. Open the link to see the price and pay. It works for about an hour.\nRun this command again afterwards to check.\n\n")
}
