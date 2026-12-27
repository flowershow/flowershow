import { GiscusProps } from '@giscus/react';

export interface NavLink {
  name: string;
  href: string;
}

export interface SocialLink extends NavLink {
  label?: SocialPlatform;
}

export type SocialPlatform =
  | 'bsky'
  | 'bluesky'
  | 'discord'
  | 'mail'
  | 'facebook'
  | 'github'
  | 'instagram'
  | 'linkedin'
  | 'mastodon'
  | 'pinterest'
  | 'reddit'
  | 'spotify'
  | 'substack'
  | 'telegram'
  | 'threads'
  | 'tiktok'
  | 'twitter'
  | 'whatsapp'
  | 'x'
  | 'youtube';

export interface NavDropdown {
  name: string;
  links: NavLink[];
}

export type NavItem = NavLink | NavDropdown;

export function isNavDropdown(item: NavItem): item is NavDropdown {
  return 'links' in item && !('href' in item);
}

/**
 * Navbar settings. A Premium site can replace the navbar content (logo, title,
 * links, social links, CTA) with `_navbar.html`.
 */
export interface NavConfig {
  title?: string;
  links?: NavItem[];
  cta?: NavLink;
  /** @deprecated Use root `logo` in SiteConfig instead */
  logo?: string;
  /** @deprecated Use root `social` in SiteConfig instead */
  social?: SocialLink[];
}

export interface FooterNavigationGroup {
  title: string;
  links: NavLink[];
}

/** Footer settings. A Premium site can replace the whole footer with `_footer.html`. */
export interface FooterConfig {
  navigation?: FooterNavigationGroup[];
}

/**
 * Announcement bar shown above the navbar on every page of the public site.
 */
export interface BannerConfig {
  /** Single line. Supports `**bold**`, `*italic*` and `[label](url)` only. */
  text?: string;
  /** Let visitors close the bar. Defaults to `true`. */
  dismissible?: boolean;
}

export interface SiteConfig {
  /** The site's brand/name — used as the SEO title suffix, navbar name (when not overridden by nav.title), footer publication name, and RSS channel title. */
  siteName?: string;
  /** @deprecated Use `siteName` instead. Still honored as a fallback for existing configs. */
  title?: string;
  description?: string;
  /** BCP 47 tag for listing dates, e.g. "de-DE". Default en-US. */
  locale?: string;
  image?: string;
  /**
   * Which part of `image` a social card keeps when it crops the picture to
   * its column: like CSS `object-position` ("left bottom", "30% 70%").
   */
  imagePosition?: string;
  logo?: string;
  /** `false` hides the navbar logo, including the default Flowershow logo. */
  showLogo?: boolean;
  favicon?: string;
  nav?: NavConfig;
  footer?: FooterConfig;
  /** Announcement bar above the navbar. */
  banner?: BannerConfig;
  social?: SocialLink[];
  analytics?: string;
  umami?: { websiteId: string; src?: string };
  head?: string;
  contentInclude?: string[];
  contentExclude?: string[];
  contentHide?: string[];
  layout?: 'docs' | 'reading';
  showSidebar?: boolean;
  sidebar?: {
    orderBy?: 'title' | 'path';
    paths?: string[];
  };
  showToc?: boolean;
  toc?: { style?: 'panel' | 'rail' };
  showKnowledgeGraph?: boolean;
  showEditLink?: boolean;
  /**
   * Show an estimated reading time ("8 min read") in the page header.
   * Off by default; a page can override it with `showReadingTime` in frontmatter.
   */
  showReadingTime?: boolean;
  /**
   * Show "Updated <date>" in the page header. Off by default; a page can
   * override it with `showLastUpdated`, and state the date with `updated`.
   */
  showLastUpdated?: boolean;
  /**
   * `false` hides the site navbar on every page. A page can override it with
   * `showNavbar` in frontmatter.
   */
  showNavbar?: boolean;
  /**
   * `false` hides the site footer on every page. A page can override it with
   * `showFooter` in frontmatter.
   */
  showFooter?: boolean;
  /**
   * Show a breadcrumb trail above the page title. On by default; a page can
   * override it with `showBreadcrumbs`, and set `section` to replace the
   * folder-derived trail.
   */
  showBreadcrumbs?: boolean;
  showComments?: boolean;
  /**
   * Let anyone who can view a Markdown page select text and leave an
   * annotation, with no account. Off by default. When off, it's off on every
   * page; when on, a page can opt out with `annotations: false` in frontmatter.
   */
  annotations?: boolean;
  showBacklinks?: boolean;
  /**
   * Controls the tags feature end-to-end: inline `#tag` pills in body content,
   * the frontmatter tag row in page headers, and the virtual `/tags` index and
   * `/tags/{tag}` listing pages. Defaults to `true`. When `false`, inline tags
   * render as plain text and the tag pages 404.
   */
  showTags?: boolean;
  giscus?: Partial<GiscusProps>;
  redirects?: Array<{
    from: string;
    to: string;
    permanent?: boolean;
  }>;
  theme?: string | ThemeConfig;
  enableSearch?: boolean;
  enableRss?: boolean;
  showBuiltWithButton?: boolean;
  showRawLink?: boolean;
  /**
   * Show a page actions menu beside the title of Markdown pages: copy the page
   * as Markdown, view its `.md` source, or open it in ChatGPT or Claude. Off by
   * default.
   */
  showPageActions?: boolean;
  /**
   * Serve an auto-generated `/llms.txt` listing the site's pages with links to
   * their Markdown source. Off by default; a published `llms.txt` always wins.
   * Never generated for anonymous or password-protected sites.
   */
  enableLlmsTxt?: boolean;
  syntaxMode?: 'auto' | 'md' | 'mdx';

  // Not configurable via dashboard — set in config.json only
  showHero?: boolean;
  hero?:
    | boolean
    | {
        title?: string;
        description?: string;
        image?: string;
        cta?: Array<{
          href: string;
          label: string;
        }>;
        imagelayout?: 'right' | 'full';
        /** Full-width image only: 'dark' (default) | 'light' | 'none'. */
        overlay?: 'dark' | 'light' | 'none';
      };
  cta?: Array<{
    href: string;
    label: string;
  }>;
}

export interface ThemeConfig {
  theme?: string; // name of the official theme to use
  defaultMode?: 'light' | 'dark' | 'system';
  showModeSwitch?: boolean;
}

export interface SiteAlias {
  origin: string;
  alias: string;
}

export interface AppConfig extends SiteConfig {
  logo: string;
  favicon: string;
  thumbnail: string;
  termsOfService: string;
  landingPageUrl: string;
  siteAliases?: SiteAlias[];
  dataVisComponentsEnabled?: boolean;
}
