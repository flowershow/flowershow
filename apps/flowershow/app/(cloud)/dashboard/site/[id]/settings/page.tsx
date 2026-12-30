import { ExternalLinkIcon } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import Billing from '@/components/dashboard/billing';
import Form from '@/components/dashboard/form';
import DeleteSiteForm from '@/components/dashboard/form/delete-site-form';
import GitHubConnectionForm from '@/components/dashboard/form/github-connection-form';
import ImageUploadForm from '@/components/dashboard/form/image-upload-form';
import RepoAccessLostForm from '@/components/dashboard/form/repo-access-lost-form';
import JsonForm from '@/components/dashboard/json-form';
import SettingsNav from '@/components/dashboard/settings-nav';
import { accountPlansEnabled } from '@/lib/account-plans';
import { validDomainRegex } from '@/lib/domains';
import { Feature, isFeatureEnabled } from '@/lib/feature-flags';
import { getRepoFullName } from '@/lib/get-repo-full-name';
import { ownerSectionVisibility } from '@/lib/settings-sections';
import { roleAllows } from '@/lib/site-authz';
import { BANNER_TEXT_MAX_LENGTH } from '@/lib/site-config-schema';
import { PLANS } from '@/lib/stripe-plans';
import { OFFICIAL_THEMES } from '@/lib/themes';
import { SITE_NAME_MAX_LENGTH } from '@/lib/validate-site-name';
import type { SiteUpdateKey } from '@/server/api/types';
import { api } from '@/trpc/server';

export default async function SiteSettingsPage(props: {
  params: Promise<{ id: string }>;
}) {
  const params = await props.params;
  const siteId = decodeURIComponent(params.id);

  const site = await api.site.getById.query({ id: siteId });
  if (!site) notFound();

  // Rendering only; the server enforces the role on every call. The layout
  // already 404s for non-admins; this keeps the page safe on its own.
  const { role } = await api.siteMember.myRole.query({ siteId: site.id });
  if (!roleAllows(role, 'admin')) notFound();
  const isOwner = role === 'owner';
  // Only the owner has a Billing section to go to.
  const upgradeHref = isOwner ? '#billing' : undefined;
  const showOwnerSections = ownerSectionVisibility(role);

  const plansEnabled = accountPlansEnabled();
  const [siteConfig, subscription, bundleInfo, billingStatus] =
    await Promise.all([
      api.site.getDbConfig.query({ siteId: site.id }).catch(() => null),
      isOwner
        ? api.stripe.getSiteSubscription.query({ siteId: site.id })
        : null,
      isOwner ? api.stripe.getBundleInfo.query() : null,
      plansEnabled && isOwner
        ? api.stripe.getSiteBillingStatus.query({ siteId: site.id })
        : null,
    ]);

  const repoFullName = getRepoFullName(site);
  const isRepoAccessLost =
    isOwner && !site.installationRepository && !!site.ghRepository;
  let hasInstallationForRepo = false;
  if (isRepoAccessLost) {
    try {
      const installations = await api.github.listInstallations.query();
      hasInstallationForRepo = installations.some((installation) =>
        installation.repositories.some(
          (repo) => repo.repositoryFullName === site.ghRepository,
        ),
      );
    } catch {
      // ignore
    }
  }

  const themeConfig =
    typeof siteConfig?.theme === 'object' ? siteConfig.theme : undefined;

  // Server actions

  const updateSite = async ({
    id,
    key,
    value,
  }: {
    id: string;
    key: SiteUpdateKey;
    value: string;
  }) => {
    'use server';
    await api.site.update.mutate({ id, key, value });
  };

  const renameSite = async ({ id, value }: { id: string; value: string }) => {
    'use server';
    await api.site.renameSite.mutate({ id, name: value });
  };

  const updateDbConfig = async ({
    id,
    key,
    value,
  }: {
    id: string;
    key: string;
    value: string;
  }) => {
    'use server';
    const parsed = value === 'true' ? true : value === 'false' ? false : value;
    const configValue = parsed === '' ? null : parsed;
    await api.site.updateDbConfig.mutate({
      siteId: id,
      config: { [key]: configValue },
    });
  };

  const updateThemeConfig = async ({
    id,
    key,
    value,
  }: {
    id: string;
    key: string;
    value: string;
  }) => {
    'use server';
    const parsed = value === 'true' ? true : value === 'false' ? false : value;
    const configValue = parsed === '' ? null : parsed;
    await api.site.updateDbConfig.mutate({
      siteId: id,
      config: { theme: { [key]: configValue } },
    });
  };

  const updateNavConfig = async ({
    id,
    key,
    value,
  }: {
    id: string;
    key: string;
    value: string;
  }) => {
    'use server';
    await api.site.updateDbConfig.mutate({
      siteId: id,
      config: { nav: { [key]: value || null } },
    });
  };

  const updateBannerConfig = async ({
    id,
    key,
    value,
  }: {
    id: string;
    key: string;
    value: string;
  }) => {
    'use server';
    const configValue =
      key === 'dismissible' ? value === 'true' : value || null;
    await api.site.updateDbConfig.mutate({
      siteId: id,
      config: { banner: { [key]: configValue } },
    });
  };

  const updateNavLinks = async (id: string, value: unknown) => {
    'use server';
    await api.site.updateDbConfig.mutate({
      siteId: id,
      config: { nav: { links: value as never } },
    });
  };

  const updateSocial = async (id: string, value: unknown) => {
    'use server';
    await api.site.updateDbConfig.mutate({
      siteId: id,
      config: { social: value as never },
    });
  };

  const updateFooterNavigation = async (id: string, value: unknown) => {
    'use server';
    await api.site.updateDbConfig.mutate({
      siteId: id,
      config: { footer: { navigation: value as never } },
    });
  };

  const updateSidebarConfig = async ({
    id,
    key,
    value,
  }: {
    id: string;
    key: string;
    value: string;
  }) => {
    'use server';
    await api.site.updateDbConfig.mutate({
      siteId: id,
      config: { sidebar: { [key]: value || undefined } },
    });
  };

  const updateSidebarPaths = async (id: string, value: unknown) => {
    'use server';
    await api.site.updateDbConfig.mutate({
      siteId: id,
      config: { sidebar: { paths: value as never } },
    });
  };

  const updateContentInclude = async (id: string, value: unknown) => {
    'use server';
    await api.site.updateDbConfig.mutate({
      siteId: id,
      config: { contentInclude: value as never },
    });
  };

  const updateContentExclude = async (id: string, value: unknown) => {
    'use server';
    await api.site.updateDbConfig.mutate({
      siteId: id,
      config: { contentExclude: value as never },
    });
  };

  const updateContentHide = async (id: string, value: unknown) => {
    'use server';
    await api.site.updateDbConfig.mutate({
      siteId: id,
      config: { contentHide: value as never },
    });
  };

  const updateRedirects = async (id: string, value: unknown) => {
    'use server';
    await api.site.updateDbConfig.mutate({
      siteId: id,
      config: { redirects: value as never },
    });
  };

  const updateGiscusConfig = async ({
    id,
    key,
    value,
  }: {
    id: string;
    key: string;
    value: string;
  }) => {
    'use server';
    await api.site.updateDbConfig.mutate({
      siteId: id,
      config: { giscus: { [key]: value || null } },
    });
  };

  const updateUmamiWebsiteId = async ({
    id,
    value,
  }: {
    id: string;
    key: string;
    value: string;
  }) => {
    'use server';
    const configValue = value === '' ? null : { websiteId: value };
    await api.site.updateDbConfig.mutate({
      siteId: id,
      config: { umami: configValue },
    });
  };

  const updateUmamiSrc = async ({
    id,
    value,
  }: {
    id: string;
    key: string;
    value: string;
  }) => {
    'use server';
    await api.site.updateDbConfig.mutate({
      siteId: id,
      config: { umami: { src: value === '' ? null : value } },
    });
  };

  return (
    <div className="sm:grid sm:grid-cols-12 sm:space-x-6">
      <div className="sticky top-[5rem] col-span-2 hidden self-start sm:col-span-3 sm:block lg:col-span-2">
        <SettingsNav hasGhRepository={!!repoFullName} isOwner={isOwner} />
      </div>

      <div className="col-span-10 flex flex-col space-y-12 sm:col-span-9 lg:col-span-10">
        {/* General */}
        <section id="general" className="scroll-mt-24 flex flex-col space-y-6">
          <div>
            <h2 className="text-xl font-semibold text-stone-800 dark:text-zinc-100">
              General
            </h2>
          </div>
          {isOwner && (
            <Form
              title="Name"
              description="The name of your site. Shown in the navbar and footer, and appended as a suffix to every page title (browser tabs, search results, social shares, and bookmarks)."
              inputAttrs={{
                name: 'projectName',
                type: 'text',
                defaultValue: site.projectName,
                placeholder: 'My Notes',
                maxLength: SITE_NAME_MAX_LENGTH,
                // Must contain at least one letter or number and no "/".
                pattern: '^(?=.*[a-zA-Z0-9])[^/]+$',
              }}
              handleSubmit={renameSite}
              helpText={
                <>
                  It must contain at least one letter or number and cannot
                  contain &quot;/&quot;. Renaming does not change your
                  site&apos;s URL. Maximum {SITE_NAME_MAX_LENGTH} characters.{' '}
                  <a
                    className="underline"
                    href="https://flowershow.app/docs/reference/seo-social-metadata"
                  >
                    Learn more
                    <ExternalLinkIcon className="inline h-4" />
                  </a>
                </>
              }
            />
          )}
          <Form
            title="Description"
            description="Default description used in search results and social previews when a page has no description of its own."
            helpText={
              <>
                Max 500 characters.{' '}
                <a
                  className="underline"
                  href="https://flowershow.app/docs/reference/seo-social-metadata"
                >
                  Learn more
                  <ExternalLinkIcon className="inline h-4" />
                </a>
              </>
            }
            inputAttrs={{
              name: 'description',
              type: 'text',
              defaultValue: siteConfig?.description ?? '',
              placeholder: 'A site about...',
              maxLength: 500,
            }}
            handleSubmit={updateDbConfig}
          />
          <ImageUploadForm
            title="Favicon"
            description="Image shown as the browser tab icon. Upload a PNG, JPG, WebP, or SVG — or set an emoji via config.json."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/custom-favicon"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            field="favicon"
            configKey="favicon"
            currentValue={siteConfig?.favicon ?? null}
            disabled={site.plan !== 'PREMIUM'}
            upgradeHref={upgradeHref}
          />
          <ImageUploadForm
            title="Social Image"
            description="Default image shown when sharing links on social media."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/seo-social-metadata"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            field="image"
            configKey="image"
            currentValue={siteConfig?.image ?? null}
            disabled={site.plan !== 'PREMIUM'}
            upgradeHref={upgradeHref}
          />
        </section>

        <hr className="border-stone-200 dark:border-zinc-700" />

        {/* Appearance */}
        <section
          id="appearance"
          className="scroll-mt-24 flex flex-col space-y-6"
        >
          <div>
            <h2 className="text-xl font-semibold text-stone-800 dark:text-zinc-100">
              Appearance
            </h2>
          </div>
          <Form
            title="Theme"
            description="Name of the theme to apply to your site."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/themes"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            inputAttrs={{
              name: 'theme',
              type: 'select',
              defaultValue:
                (typeof siteConfig?.theme === 'string'
                  ? siteConfig.theme
                  : themeConfig?.theme) ?? '',
              required: false,
              options: [{ value: '', label: 'Default' }, ...OFFICIAL_THEMES],
            }}
            handleSubmit={updateThemeConfig}
          />
          <Form
            title="Default Color Mode"
            description="The default color mode for your site."
            helpText={
              <>
                Dark mode support varies by theme.{' '}
                <a
                  className="underline"
                  href="https://flowershow.app/docs/reference/dark-mode"
                >
                  Learn more
                  <ExternalLinkIcon className="inline h-4" />
                </a>
              </>
            }
            inputAttrs={{
              name: 'defaultMode',
              type: 'select',
              defaultValue: themeConfig?.defaultMode ?? 'system',
              options: [
                { value: 'system', label: 'System' },
                { value: 'light', label: 'Light' },
                { value: 'dark', label: 'Dark' },
              ],
            }}
            handleSubmit={updateThemeConfig}
          />
          <Form
            title="Show Mode Switch"
            description="Show a toggle that lets visitors switch between light and dark mode."
            helpText={
              <>
                Dark mode support varies by theme.{' '}
                <a
                  className="underline"
                  href="https://flowershow.app/docs/reference/dark-mode"
                >
                  Learn more
                  <ExternalLinkIcon className="inline h-4" />
                </a>
              </>
            }
            inputAttrs={{
              name: 'showModeSwitch',
              type: 'text',
              defaultValue: Boolean(themeConfig?.showModeSwitch).toString(),
            }}
            handleSubmit={updateThemeConfig}
          />
          <Form
            title="Flowershow Branding"
            description="Show 'Built with Flowershow' button on your site."
            disabled={!isFeatureEnabled(Feature.NoBranding, site)}
            upgradeHref={upgradeHref}
            inputAttrs={{
              name: 'showBuiltWithButton',
              type: 'text',
              defaultValue: isFeatureEnabled(Feature.NoBranding, site)
                ? Boolean(siteConfig?.showBuiltWithButton).toString()
                : 'true',
            }}
            handleSubmit={updateDbConfig}
          />
        </section>

        <hr className="border-stone-200 dark:border-zinc-700" />

        {/* Navigation */}
        <section
          id="navigation"
          className="scroll-mt-24 flex flex-col space-y-6"
        >
          <div>
            <h2 className="text-xl font-semibold text-stone-800 dark:text-zinc-100">
              Navigation
            </h2>
          </div>
          <ImageUploadForm
            title="Logo"
            description="Logo image shown in the navigation bar."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/navbar"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            field="logo"
            configKey="logo"
            currentValue={siteConfig?.logo ?? null}
          />
          <Form
            title="Show Logo"
            description="Show a logo in the navigation bar. Without a logo of your own, the Flowershow logo is shown."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/navbar"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            inputAttrs={{
              name: 'showLogo',
              type: 'text',
              defaultValue: (siteConfig?.showLogo !== false).toString(),
            }}
            handleSubmit={updateDbConfig}
          />
          <Form
            title="Announcement Banner"
            description="A message shown in a bar above the navbar on every page, e.g. to announce a launch or a notice."
            helpText={
              <>
                Supports **bold**, *italic* and [label](url). One line only.{' '}
                <a
                  className="underline"
                  href="https://flowershow.app/docs/reference/banner"
                >
                  Learn more
                  <ExternalLinkIcon className="inline h-4" />
                </a>
              </>
            }
            inputAttrs={{
              name: 'text',
              type: 'text',
              defaultValue: siteConfig?.banner?.text ?? '',
              placeholder: 'We just launched **v2**! [Read more](/blog/v2)',
              maxLength: BANNER_TEXT_MAX_LENGTH,
              required: false,
            }}
            handleSubmit={updateBannerConfig}
          />
          <Form
            title="Banner Dismissible"
            description="Let visitors close the announcement banner. If they do, it stays closed until you change the text."
            inputAttrs={{
              name: 'dismissible',
              type: 'text',
              defaultValue: (
                siteConfig?.banner?.dismissible !== false
              ).toString(),
            }}
            handleSubmit={updateBannerConfig}
          />
          <Form
            title="Nav Title"
            description="The title shown in the site navigation bar."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/navbar"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            inputAttrs={{
              name: 'title',
              type: 'text',
              defaultValue:
                (typeof siteConfig?.nav === 'object'
                  ? siteConfig.nav?.title
                  : undefined) ?? '',
              placeholder: 'My Site',
              required: false,
            }}
            handleSubmit={updateNavConfig}
          />
          <JsonForm
            title="Nav Links"
            description="Navigation items shown in the header."
            helpText={
              <>
                {
                  "Each item needs 'name' and 'href'. Dropdowns use 'name' and 'links' (array of {name, href})."
                }{' '}
                <a
                  className="underline"
                  href="https://flowershow.app/docs/reference/navbar"
                >
                  Learn more
                  <ExternalLinkIcon className="inline h-4" />
                </a>
              </>
            }
            placeholder={'[{"name":"Blog","href":"/blog"}]'}
            fieldName="nav.links"
            defaultValue={siteConfig?.nav?.links ?? null}
            handleSubmit={updateNavLinks}
          />
          <JsonForm
            title="Social Links"
            description="Social platform links shown in the nav and footer."
            helpText={
              <>
                {
                  'Each item needs "name", "href", and optionally "label" (platform, e.g. "github", "twitter").'
                }{' '}
                <a
                  className="underline"
                  href="https://flowershow.app/docs/reference/navbar"
                >
                  Learn more
                  <ExternalLinkIcon className="inline h-4" />
                </a>
              </>
            }
            placeholder={
              '[{"name":"GitHub","href":"https://github.com/you","label":"github"}]'
            }
            fieldName="social"
            defaultValue={siteConfig?.social ?? null}
            handleSubmit={updateSocial}
          />
          <JsonForm
            title="Footer Navigation"
            description="Navigation groups in the footer."
            helpText={
              <>
                {
                  'Each group needs "title" and "links" (array of {name, href}).'
                }{' '}
                <a
                  className="underline"
                  href="https://flowershow.app/docs/reference/footer"
                >
                  Learn more
                  <ExternalLinkIcon className="inline h-4" />
                </a>
              </>
            }
            placeholder={
              '[{"title":"Docs","links":[{"name":"Getting Started","href":"/docs"}]}]'
            }
            fieldName="footer.navigation"
            defaultValue={siteConfig?.footer?.navigation ?? null}
            handleSubmit={updateFooterNavigation}
          />
        </section>

        <hr className="border-stone-200 dark:border-zinc-700" />

        {/* Content */}
        <section id="content" className="scroll-mt-24 flex flex-col space-y-6">
          <div>
            <h2 className="text-xl font-semibold text-stone-800 dark:text-zinc-100">
              Content
            </h2>
          </div>
          <Form
            title="Markdown or MDX"
            description="Choose how to process your markdown files: Markdown (md), MDX (mdx), or auto-detect based on file extension (auto)."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/syntax-mode"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            inputAttrs={{
              name: 'syntaxMode',
              type: 'select',
              defaultValue: siteConfig?.syntaxMode ?? 'auto',
              options: [
                { value: 'auto', label: 'Auto-detect' },
                { value: 'md', label: 'Markdown (md)' },
                { value: 'mdx', label: 'MDX (mdx)' },
              ],
            }}
            handleSubmit={updateDbConfig}
          />
          <Form
            title="Show Sidebar"
            description="Show the file-tree sidebar on your site."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/sidebar"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            inputAttrs={{
              name: 'showSidebar',
              type: 'text',
              defaultValue: Boolean(siteConfig?.showSidebar).toString(),
            }}
            handleSubmit={updateDbConfig}
          />
          <Form
            title="Sidebar Order"
            description="How to order items in the file-tree sidebar."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/sidebar"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            inputAttrs={{
              name: 'orderBy',
              type: 'select',
              defaultValue: siteConfig?.sidebar?.orderBy ?? 'path',
              options: [
                { value: 'path', label: 'Path (default)' },
                { value: 'title', label: 'Title' },
              ],
            }}
            handleSubmit={updateSidebarConfig}
          />
          <JsonForm
            title="Sidebar Paths"
            description="Limit the sidebar to specific subpaths. Leave empty to show all content."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/sidebar"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            placeholder={'["docs/","guides/"]'}
            fieldName="sidebar.paths"
            defaultValue={siteConfig?.sidebar?.paths ?? null}
            handleSubmit={updateSidebarPaths}
          />
          <Form
            title="Show Table of Contents"
            description="Show a table of contents on pages that have headings."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/table-of-contents"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            inputAttrs={{
              name: 'showToc',
              type: 'text',
              defaultValue: Boolean(siteConfig?.showToc).toString(),
            }}
            handleSubmit={updateDbConfig}
          />
          <Form
            title="Show Reading Time"
            description="Show an estimated reading time (e.g. “8 min read”) in the page header. Individual pages can override this with showReadingTime in their frontmatter."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/page-headers#reading-time"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            inputAttrs={{
              name: 'showReadingTime',
              type: 'text',
              defaultValue: Boolean(siteConfig?.showReadingTime).toString(),
            }}
            handleSubmit={updateDbConfig}
          />
          <Form
            title="Show Last Updated"
            description="Show when each page was last updated in its header. Set the date with updated in frontmatter; otherwise it appears once a page's content changes. Pages can override this with showLastUpdated."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/page-headers#last-updated"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            inputAttrs={{
              name: 'showLastUpdated',
              type: 'text',
              defaultValue: Boolean(siteConfig?.showLastUpdated).toString(),
            }}
            handleSubmit={updateDbConfig}
          />
          <Form
            title="Show Breadcrumbs"
            description="Show a breadcrumb trail (e.g. “Guides / Install”) above the page title. Individual pages can override this with showBreadcrumbs, or set section to group pages on flat sites."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/page-headers#breadcrumbs"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            inputAttrs={{
              name: 'showBreadcrumbs',
              type: 'text',
              defaultValue: (siteConfig?.showBreadcrumbs ?? true).toString(),
            }}
            handleSubmit={updateDbConfig}
          />
          <Form
            title="Show Knowledge Graph"
            description="Show a knowledge graph on each page, visualising connections between notes."
            inputAttrs={{
              name: 'showKnowledgeGraph',
              type: 'text',
              defaultValue: (
                siteConfig?.showKnowledgeGraph ?? false
              ).toString(),
            }}
            handleSubmit={updateDbConfig}
          />
          <JsonForm
            title="Content Include"
            description="Paths to include in the site (e.g. directories or specific files). Leave empty to include everything. Applies the next time the site is published or syncs."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/content-filtering"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            placeholder={'["notes/","blog/"]'}
            fieldName="contentInclude"
            defaultValue={siteConfig?.contentInclude ?? null}
            handleSubmit={updateContentInclude}
          />
          <JsonForm
            title="Content Exclude"
            description="Paths to exclude from the site entirely (directories or specific files). Exclude rules take precedence over include rules. Applies the next time the site is published or syncs."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/content-filtering"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            placeholder={'["drafts/","private/"]'}
            fieldName="contentExclude"
            defaultValue={siteConfig?.contentExclude ?? null}
            handleSubmit={updateContentExclude}
          />
          <JsonForm
            title="Content Hide"
            description="Paths to hide from sidebar and search, but still published and accessible by URL."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/content-filtering"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            placeholder={'["authors/"]'}
            fieldName="contentHide"
            defaultValue={siteConfig?.contentHide ?? null}
            handleSubmit={updateContentHide}
          />
          <JsonForm
            title="Redirects"
            description='URL redirects. Each entry needs "from" and "to" paths, and optionally "permanent" (true for 301, false for 302).'
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/redirects"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            placeholder={
              '[{"from":"/old-page","to":"/new-page","permanent":true}]'
            }
            fieldName="redirects"
            defaultValue={siteConfig?.redirects ?? null}
            handleSubmit={updateRedirects}
          />
        </section>

        <hr className="border-stone-200 dark:border-zinc-700" />

        {/* Features */}
        <section id="features" className="scroll-mt-24 flex flex-col space-y-6">
          <div>
            <h2 className="text-xl font-semibold text-stone-800 dark:text-zinc-100">
              Features
            </h2>
          </div>
          <Form
            title="Full-Text Search"
            description="Enable full-text search functionality for your site."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/blog/announcing-full-text-search"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            disabled={!isFeatureEnabled(Feature.Search, site)}
            upgradeHref={upgradeHref}
            inputAttrs={{
              name: 'enableSearch',
              type: 'text',
              defaultValue: isFeatureEnabled(Feature.Search, site)
                ? Boolean(siteConfig?.enableSearch).toString()
                : 'false',
            }}
            handleSubmit={updateDbConfig}
          />
          <Form
            title="RSS Feed"
            description="Enable an RSS feed for your site. Only pages with a date field in the frontmatter will be included."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/rss-feed"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            inputAttrs={{
              name: 'enableRss',
              type: 'text',
              defaultValue: Boolean(siteConfig?.enableRss).toString(),
            }}
            handleSubmit={updateDbConfig}
          />
          <Form
            title="Comments"
            description="Show comments at the bottom of your site's pages. Individual pages can override this with showComments in their frontmatter."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/comments"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            inputAttrs={{
              name: 'showComments',
              type: 'text',
              defaultValue: Boolean(siteConfig?.showComments).toString(),
            }}
            handleSubmit={updateDbConfig}
          />
          {siteConfig?.showComments && (
            <>
              <Form
                title="Giscus Repository"
                description="The public GitHub repository that stores your comments, as owner/repo."
                helpText="Leave empty to use the GitHub repository your site is connected to. Required if you publish from Obsidian, the CLI or by upload."
                inputAttrs={{
                  name: 'repo',
                  type: 'text',
                  defaultValue: siteConfig?.giscus?.repo ?? '',
                  placeholder: 'username/my-site-comments',
                  pattern: '[A-Za-z0-9_.\\-]+/[A-Za-z0-9_.\\-]+',
                  required: false,
                }}
                handleSubmit={updateGiscusConfig}
              />
              <Form
                title="Giscus Repository ID"
                description="The ID of your GitHub repository for Giscus."
                helpText="You can find this in your Giscus configuration at https://giscus.app. After selecting your repository, the Repository ID will be shown in the configuration section. It starts with 'R_'."
                inputAttrs={{
                  name: 'repoId',
                  type: 'text',
                  defaultValue: siteConfig?.giscus?.repoId ?? '',
                  placeholder: 'R_kgDOxxxxxx',
                  required: false,
                }}
                handleSubmit={updateGiscusConfig}
              />
              <Form
                title="Giscus Category ID"
                description="The ID of the discussion category in your repository."
                helpText="You can find this in your Giscus configuration at https://giscus.app. After selecting your discussion category, the Category ID will be shown in the configuration section. It starts with 'DIC_'."
                inputAttrs={{
                  name: 'categoryId',
                  type: 'text',
                  defaultValue: siteConfig?.giscus?.categoryId ?? '',
                  placeholder: 'DIC_kwDOxxxxxx',
                  required: false,
                }}
                handleSubmit={updateGiscusConfig}
              />
            </>
          )}
          <Form
            title="Annotations"
            description="Let anyone who can view your pages select text and leave a note, with no account. If only invited people can open your site, they need to be a commenter or above, and sign in. Off by default. When off, it's off on every page; when on, a page can opt out with annotations: false in its frontmatter. Pages with annotations on aren't indexed by search engines. Manage notes in the Annotations tab."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/annotations"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            inputAttrs={{
              name: 'annotations',
              type: 'text',
              defaultValue: Boolean(siteConfig?.annotations).toString(),
            }}
            handleSubmit={updateDbConfig}
          />
          <Form
            title="Show Edit Link"
            description="Show a link at the bottom of each page for readers to edit the source on GitHub."
            disabled={!site.ghRepository}
            disabledLabel="Requires GitHub integration"
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/edit-this-page"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            inputAttrs={{
              name: 'showEditLink',
              type: 'text',
              defaultValue: site.ghRepository
                ? Boolean(siteConfig?.showEditLink).toString()
                : 'false',
            }}
            handleSubmit={updateDbConfig}
          />
          <Form
            title="Show Raw Markdown Link"
            description="Show a 'View raw markdown' link at the bottom of each page, linking to the raw Markdown source."
            inputAttrs={{
              name: 'showRawLink',
              type: 'text',
              defaultValue: Boolean(siteConfig?.showRawLink).toString(),
            }}
            handleSubmit={updateDbConfig}
          />
          <Form
            title="Page Actions Menu"
            description="Show a menu beside the title of each page to copy the page as Markdown, view its Markdown source, or open it in ChatGPT or Claude."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/page-actions"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            inputAttrs={{
              name: 'showPageActions',
              type: 'text',
              defaultValue: Boolean(siteConfig?.showPageActions).toString(),
            }}
            handleSubmit={updateDbConfig}
          />
          <Form
            title="llms.txt"
            description="Serve an auto-generated /llms.txt that lists your pages with links to their Markdown, so AI assistants can find and read your content. Not available on password-protected sites. A published llms.txt file is used instead."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/llms-txt"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            inputAttrs={{
              name: 'enableLlmsTxt',
              type: 'text',
              defaultValue: Boolean(siteConfig?.enableLlmsTxt).toString(),
            }}
            handleSubmit={updateDbConfig}
          />
          <Form
            title="Show Backlinks"
            description="Show a list of pages that link to the current page at the bottom of each page."
            inputAttrs={{
              name: 'showBacklinks',
              type: 'text',
              defaultValue: (siteConfig?.showBacklinks ?? true).toString(),
            }}
            handleSubmit={updateDbConfig}
          />
          <Form
            title="Show Tags"
            description="Render tags across your site: inline #tag pills in your notes, the tag row in page headers, and the /tags pages. Turn off to hide them all — inline #tags become plain text and the /tags pages return 404."
            inputAttrs={{
              name: 'showTags',
              type: 'text',
              defaultValue: (siteConfig?.showTags ?? true).toString(),
            }}
            handleSubmit={updateDbConfig}
          />
        </section>

        <hr className="border-stone-200 dark:border-zinc-700" />

        {/* Analytics */}
        <section
          id="analytics"
          className="scroll-mt-24 flex flex-col space-y-6"
        >
          <div>
            <h2 className="text-xl font-semibold text-stone-800 dark:text-zinc-100">
              Analytics
            </h2>
          </div>
          <Form
            title="Google Analytics"
            description="Google Analytics measurement ID."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/analytics"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            inputAttrs={{
              name: 'analytics',
              type: 'text',
              defaultValue: siteConfig?.analytics ?? '',
              placeholder: 'G-XXXXXXXXXX',
              required: false,
            }}
            handleSubmit={updateDbConfig}
          />
          <Form
            title="Umami Analytics"
            description="Umami website ID for privacy-friendly analytics."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/analytics"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            inputAttrs={{
              name: 'umami',
              type: 'text',
              defaultValue: siteConfig?.umami?.websiteId ?? '',
              placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
              required: false,
            }}
            handleSubmit={updateUmamiWebsiteId}
          />
          <Form
            title="Umami Script URL"
            description="Custom script URL for self-hosted Umami instances. Leave blank to use the default Umami Cloud script."
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/analytics"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            inputAttrs={{
              name: 'umamiSrc',
              type: 'url',
              defaultValue: siteConfig?.umami?.src ?? '',
              placeholder: 'https://your-umami.example.com/script.js',
              required: false,
            }}
            handleSubmit={updateUmamiSrc}
          />
          <Form
            title="Custom Head Code"
            description="Raw HTML injected into the <head> of every page — third-party scripts, widget loaders (e.g. Tally, Mailchimp), site-verification <meta> tags, etc."
            disabled={!isFeatureEnabled(Feature.CustomHead, site)}
            upgradeHref={upgradeHref}
            helpText={
              <a
                className="underline"
                href="https://flowershow.app/docs/reference/custom-head"
              >
                Learn more
                <ExternalLinkIcon className="inline h-4" />
              </a>
            }
            inputAttrs={{
              name: 'head',
              type: 'text',
              defaultValue: siteConfig?.head ?? '',
              placeholder:
                '<script defer src="https://tally.so/widgets/embed.js"></script>',
              required: false,
            }}
            handleSubmit={updateDbConfig}
          />
        </section>

        <hr className="border-stone-200 dark:border-zinc-700" />

        {isOwner && (
          <>
            {/* GitHub */}
            <section
              id="github"
              className="scroll-mt-24 flex flex-col space-y-6"
            >
              <div>
                <h2 className="text-xl font-semibold text-stone-800 dark:text-zinc-100">
                  GitHub
                </h2>
              </div>
              {isRepoAccessLost && (
                <RepoAccessLostForm
                  siteId={site.id}
                  repositoryName={site.ghRepository ?? ''}
                  hasInstallation={hasInstallationForRepo}
                />
              )}
              <GitHubConnectionForm
                siteId={site.id}
                ghRepository={repoFullName}
                ghBranch={site.ghBranch}
                rootDir={site.rootDir}
              />
            </section>

            <hr className="border-stone-200 dark:border-zinc-700" />
          </>
        )}

        {/* Access & Domains */}
        <section id="access" className="scroll-mt-24 flex flex-col space-y-6">
          <div>
            <h2 className="text-xl font-semibold text-stone-800 dark:text-zinc-100">
              Access &amp; Domains
            </h2>
          </div>
          {isOwner && (
            <Form
              title="Custom Domain"
              description="The custom domain for your site."
              disabled={!isFeatureEnabled(Feature.CustomDomain, site)}
              upgradeHref={upgradeHref}
              helpText={
                <a
                  className="underline"
                  href="https://flowershow.app/docs/reference/custom-domain"
                >
                  Learn more
                  <ExternalLinkIcon className="inline h-4" />
                </a>
              }
              inputAttrs={{
                name: 'customDomain',
                type: 'text',
                defaultValue: isFeatureEnabled(Feature.CustomDomain, site)
                  ? (site.customDomain ?? '')
                  : '',
                placeholder: 'yourdomain.com',
                maxLength: 64,
                pattern: validDomainRegex.source,
              }}
              handleSubmit={updateSite}
            />
          )}
          <p className="text-sm text-stone-600 dark:text-zinc-300">
            Who can read your site, the password and invited people are on the{' '}
            <Link className="underline" href={`/site/${site.id}/access`}>
              Access tab
            </Link>
            .
          </p>
        </section>

        {showOwnerSections.billing && (
          <>
            <hr className="border-stone-200 dark:border-zinc-700" />

            {/* Billing */}
            <section
              id="billing"
              className="scroll-mt-24 flex flex-col space-y-6"
            >
              <div>
                <h2 className="text-xl font-semibold text-stone-800 dark:text-zinc-100">
                  Billing
                </h2>
              </div>
              <Billing
                siteId={site.id}
                siteName={site.projectName}
                subscription={subscription}
                plans={PLANS}
                bundleInfo={bundleInfo ?? undefined}
                sitePlan={site.plan}
                planSource={billingStatus?.planSource ?? null}
                manualGrantEndsAt={billingStatus?.manualGrantEndsAt ?? null}
                accountPlansEnabled={plansEnabled}
                accountPlan={billingStatus?.accountPlan ?? null}
              />
            </section>

            <hr className="border-stone-200 dark:border-zinc-700" />

            {/* Danger Zone */}
            <section
              id="danger"
              className="scroll-mt-24 flex flex-col space-y-6"
            >
              <div>
                <h2 className="text-xl font-semibold text-red-700 dark:text-red-400">
                  Danger Zone
                </h2>
              </div>
              <DeleteSiteForm siteName={site.projectName} />
            </section>
          </>
        )}
      </div>
    </div>
  );
}
