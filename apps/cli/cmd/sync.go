package cmd

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/flowershow/publish/internal/api"
	"github.com/flowershow/publish/internal/auth"
	"github.com/flowershow/publish/internal/config"
	"github.com/flowershow/publish/internal/files"
	"github.com/flowershow/publish/internal/localconfig"
	"github.com/flowershow/publish/internal/siteconfig"
	"github.com/flowershow/publish/internal/telemetry"
	"github.com/flowershow/publish/internal/ui"
	"github.com/spf13/cobra"
)

var syncCmd = &cobra.Command{
	Use:        "sync <path>",
	Short:      "Sync changes to an existing published site",
	Deprecated: "`fl sync` is deprecated. Use `fl` instead — it creates or syncs automatically.",
	Args:       cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		ui.Header("Sync")
		name, _ := cmd.Flags().GetString("name")
		dryRun, _ := cmd.Flags().GetBool("dry-run")
		verbose, _ := cmd.Flags().GetBool("verbose")
		overwriteGitHubSync, _ := cmd.Flags().GetBool("overwrite-github-sync")
		api.SetAllowGitHubSyncOverwrite(overwriteGitHubSync)
		return runSync(args[0], name, dryRun, verbose)
	},
}

func init() {
	syncCmd.Flags().String("name", "", "Specify site name if different from folder name")
	syncCmd.Flags().Bool("dry-run", false, "Show what would be synced without making changes")
	syncCmd.Flags().Bool("verbose", false, "Show detailed list of all files in each category")
	syncCmd.Flags().Bool("overwrite-github-sync", false, overwriteGitHubSyncUsage)
	rootCmd.AddCommand(syncCmd)
}

func runSync(inputPath, siteName string, dryRun, verbose bool) error {
	startTime := time.Now()
	telemetry.Capture("command_started", map[string]interface{}{
		"command":     "sync",
		"cli_version": config.Version,
	})
	defer func() { telemetry.Flush() }()

	// Checked before anything changes, here or on the server.
	var siteCfg *siteconfig.Config
	if absPath, err := filepath.Abs(inputPath); err == nil { // "" is the current folder
		if info, err := os.Stat(absPath); err == nil && info.IsDir() {
			if siteCfg, err = siteconfig.Read(absPath); err != nil {
				return fail(err.Error())
			}
		}
	}

	// A folder published with --anon is linked to an anonymous site, which
	// `fl sync` (account sites only) can't update.
	if absPath, err := filepath.Abs(inputPath); err == nil {
		if cfg := loadLink(absPath); cfg.IsAnon() {
			msg := fmt.Sprintf("This folder was published without an account, so `fl sync` can't update it.\n"+
				"Run `fl --anon %s` to update it", shellQuoteAll([]string{inputPath}))
			if cfg.ClaimURL != "" {
				msg += fmt.Sprintf(", or claim it to keep it (%s) and then `fl login`", cfg.ClaimURL)
			} else {
				msg += ", or claim it and then `fl login`"
			}
			return fail(msg + ".")
		}
	}

	// `fl sync` only knows your own sites. A shared-site link (or --name
	// owner/name) must go through `fl`, never into a same-named site of yours.
	ref := siteName
	if ref == "" {
		if absPath, err := filepath.Abs(inputPath); err == nil {
			if cfg := localconfig.Read(absPath); cfg != nil && !cfg.IsAnon() {
				ref = cfg.SiteName
			}
		}
	}
	if owner, _ := parseSiteRef(ref); owner != "" {
		return fail(fmt.Sprintf("%q is an owner/name reference, which `fl sync` doesn't support.\nNothing was synced. Use `fl --name %s %s` instead.", ref, shellQuoteAll([]string{ref}), shellQuoteAll([]string{inputPath})))
	}

	sp := ui.NewSpinner()

	// Authenticate
	sp.Start("Checking authentication...")
	tokenData, err := auth.GetToken()
	if err != nil || tokenData == nil {
		sp.Fail("Not authenticated")
		return fail("You must be authenticated to use this command.\nRun `fl login` to authenticate.")
	}
	userInfo, err := auth.GetUserInfo(config.APIURL(), tokenData.Token)
	if err != nil {
		sp.Fail("Authentication failed")
		return fail("You must be authenticated to use this command.\nRun `fl login` to authenticate.")
	}
	sp.Succeed(fmt.Sprintf("Syncing as: %s", userInfo.DisplayName()))

	// Discover files
	sp.Start("Discovering files...")
	absPath, err := filepath.Abs(inputPath)
	if err != nil || !pathExists(absPath) {
		sp.Fail("Path not found")
		return fail(fmt.Sprintf("Path not found: %s", inputPath))
	}

	discovered, err := files.DiscoverFiles([]string{absPath})
	if err != nil {
		sp.Fail("Discovery failed")
		ui.PrintError(err.Error())
		telemetry.Capture("command_failed", map[string]interface{}{
			"command":       "sync",
			"cli_version":   config.Version,
			"duration_ms":   time.Since(startTime).Milliseconds(),
			"error_type":    fmt.Sprintf("%T", err),
			"error_message": err.Error(),
		})
		return failSilently(err.Error())
	}
	// Apply config.json's contentInclude/contentExclude, matching the
	// visibility rules the GitHub-sync build applies to the same config.json.
	discovered = siteconfig.ApplyVisibility(discovered, siteCfg)

	if err := files.ValidateFiles(discovered); err != nil {
		sp.Fail("Validation failed")
		return fail(err.Error())
	}
	if err := files.CheckFolder(absPath, discovered); err != nil {
		sp.Fail("Validation failed")
		return fail(err.Error())
	}

	projectName := siteName
	if projectName == "" {
		projectName, err = files.GetProjectName(discovered)
		if err != nil {
			return fail(err.Error())
		}
	}
	sp.Succeed(fmt.Sprintf("Found %d file(s) in %s", len(discovered), inputPath))

	// Check site exists
	existingSite, err := api.GetSiteByName(userInfo.Username, projectName)
	if err != nil {
		return fail(err.Error())
	}
	if existingSite == nil {
		return fail(fmt.Sprintf(
			"Site '%s' not found.\n"+
				"It may have been renamed — check its current name in your dashboard\n"+
				"(https://cloud.flowershow.app) and pass it with --name.",
			projectName,
		))
	}

	// Get sync plan
	sp.Start("Analyzing changes...")
	var fileMetadata []api.FileMetadata
	for _, f := range discovered {
		fileMetadata = append(fileMetadata, api.FileMetadata{
			Path: f.Path,
			Size: f.Size,
			SHA:  f.SHA,
		})
	}
	syncPlan, err := api.SyncFiles(existingSite.Site.ID, fileMetadata, dryRun)
	if err != nil {
		sp.Fail("Failed to analyze changes")
		return fail(err.Error())
	}
	sp.Stop()
	printExcluded(syncPlan)

	// Check for changes
	if syncPlan.Summary.ToUpload == 0 && syncPlan.Summary.ToUpdate == 0 && syncPlan.Summary.Deleted == 0 && len(syncPlan.DeleteFailed) == 0 {
		fmt.Printf("\n%s Already in sync!\n", ui.Green("✅"))
		fmt.Printf("%s All %d file(s) are up to date.\n", ui.Gray(""), syncPlan.Summary.Unchanged)
		fmt.Printf("%s Site: https://my.flowershow.app/@%s/%s\n", ui.Gray(""), userInfo.DisplayName(), projectName)
		return nil
	}

	// Display sync summary
	displaySyncSummary(syncPlan, projectName, verbose)

	if dryRun || syncPlan.DryRun {
		fmt.Printf("\n%s Dry run complete - no changes were made to your site\n", ui.Yellow("🔍"))
		fmt.Printf("%s Run without --dry-run to apply these changes\n", ui.Gray(""))
		return nil
	}

	// Upload new/modified files
	allToUpload := append(syncPlan.ToUpload, syncPlan.ToUpdate...)
	if len(allToUpload) > 0 {
		fileByPath := make(map[string]*files.FileInfo, len(discovered))
		for i := range discovered {
			fileByPath[discovered[i].Path] = &discovered[i]
		}

		total := len(allToUpload)
		var failedUploads []string
		for i, uploadInfo := range allToUpload {
			ui.PrintProgress("Uploading", i+1, total)
			f := fileByPath[uploadInfo.Path]
			if f == nil {
				failedUploads = append(failedUploads, uploadInfo.Path+" (not found locally)")
				continue
			}
			if err := api.UploadToR2(uploadInfo.UploadURL, f.Content, uploadInfo.ContentType, syncPlan.PublishId); err != nil {
				failedUploads = append(failedUploads, uploadInfo.Path+": "+err.Error())
			}
		}
		ui.PrintProgressDone()

		if len(failedUploads) > 0 {
			fmt.Printf("%s %d file(s) failed to upload\n", ui.Yellow("⚠️"), len(failedUploads))
			for _, f := range failedUploads {
				fmt.Printf("  - %s\n", f)
			}
			return fail(fmt.Sprintf("%d file(s) failed to upload. Re-run the same command to retry.", len(failedUploads)))
		} else {
			if syncPlan.Summary.ToUpload > 0 {
				fmt.Printf("%s Uploaded %d new file(s)\n", ui.Green("✓"), syncPlan.Summary.ToUpload)
			}
			if syncPlan.Summary.ToUpdate > 0 {
				fmt.Printf("%s Updated %d file(s)\n", ui.Green("✓"), syncPlan.Summary.ToUpdate)
			}
		}
	}

	if len(syncPlan.Deleted) > 0 {
		fmt.Printf("%s Deleted %d file(s)\n", ui.Green("✓"), len(syncPlan.Deleted))
	}

	processed := ui.WaitForSync(existingSite.Site.ID, syncPlan.PublishId, existingSite.Site.URL, syncPlan.DeleteFailed)

	telemetry.Capture("command_succeeded", map[string]interface{}{
		"command":     "sync",
		"cli_version": config.Version,
		"duration_ms": time.Since(startTime).Milliseconds(),
	})

	fmt.Printf("\n%s\n", ui.PublishHeading(processed, ui.Green("✅")+" Publish complete!"))
	fmt.Printf("   Site: %s\n", ui.Cyan(fmt.Sprintf("https://my.flowershow.app/@%s/%s", userInfo.DisplayName(), projectName)))
	fmt.Printf("   %s\n", ui.Gray(fmt.Sprintf(
		"New: %d | Updated: %d | Deleted: %d | Unchanged: %d",
		syncPlan.Summary.ToUpload,
		syncPlan.Summary.ToUpdate,
		syncPlan.Summary.Deleted,
		syncPlan.Summary.Unchanged,
	)))
	return processingError(processed)
}

// printExcluded lists the files the site's own settings keep off the site.
func printExcluded(plan *api.SyncFilesResponse) {
	if len(plan.Excluded) == 0 {
		return
	}
	fmt.Printf("\n%s %d file(s) not published, because of the site's Content Include / Content Exclude settings:\n", ui.Yellow("⚠️"), len(plan.Excluded))
	for _, p := range plan.Excluded {
		fmt.Printf("    %s %s\n", ui.Yellow("-"), p)
	}
	for _, f := range append(slices.Clone(plan.ToUpload), plan.ToUpdate...) {
		if f.Path == siteconfig.FileName {
			fmt.Println("  config.json changed in this publish. If its own rules allow these files, run the command again to publish them.")
		}
	}
}

func displaySyncSummary(plan *api.SyncFilesResponse, projectName string, verbose bool) {
	fmt.Printf("\n%s\n", ui.Bold(fmt.Sprintf("Publish Summary for '%s':", projectName)))

	if plan.Summary.ToUpload > 0 {
		fmt.Printf("  %s New files to upload: %d\n", ui.Cyan("📝"), plan.Summary.ToUpload)
		for _, f := range plan.ToUpload {
			fmt.Printf("    %s %s\n", ui.Cyan("+"), f.Path)
		}
	}
	if plan.Summary.ToUpdate > 0 {
		fmt.Printf("  %s Files to update: %d\n", ui.Cyan("🔄"), plan.Summary.ToUpdate)
		for _, f := range plan.ToUpdate {
			fmt.Printf("    %s %s\n", ui.Cyan("~"), f.Path)
		}
	}
	if plan.Summary.Deleted > 0 {
		fmt.Printf("  %s Files to delete: %d\n", ui.Yellow("🗑️"), plan.Summary.Deleted)
		for _, p := range plan.Deleted {
			fmt.Printf("    %s %s\n", ui.Yellow("-"), p)
		}
	}
	if plan.Summary.Unchanged > 0 {
		if verbose {
			fmt.Printf("  %s Files unchanged: %d\n", ui.Green("✅"), plan.Summary.Unchanged)
			for _, p := range plan.Unchanged {
				fmt.Printf("    %s %s\n", ui.Gray("•"), p)
			}
		} else {
			fmt.Printf("  %s Files unchanged: %d\n", ui.Green("✓"), plan.Summary.Unchanged)
		}
	}
}
