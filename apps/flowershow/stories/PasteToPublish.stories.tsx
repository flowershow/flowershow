import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import PublishPage from '@/app/(cloud)/dragndrop/page';
import PasteMarkdownModal from '@/components/dashboard/onboarding/paste-markdown-modal';
import Nav from '@/components/public/nav';
import '@/styles/dashboard.css';
import '@/styles/default-theme.css';
import {
  fontBrand,
  fontDashboardBody,
  fontDashboardHeading,
} from '@/styles/fonts-dashboard';
import { TRPCReactProvider } from '@/trpc/react';

// The app sets these on <html> (app/(cloud)/layout.tsx).
for (const font of [fontBrand, fontDashboardBody, fontDashboardHeading]) {
  document.documentElement.classList.add(font.variable);
}

const meta: Meta = {
  title: 'Paste to publish',
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <TRPCReactProvider>
        <Story />
      </TRPCReactProvider>
    ),
  ],
};
export default meta;

/** flowershow.app/dragndrop */
export const PublicPage: StoryObj = {
  render: () => (
    <div className="site-layout">
      <Nav
        url="/"
        title="Flowershow"
        links={[
          { href: '/docs', name: 'Docs' },
          { href: '/changelog', name: 'Changelog' },
          { href: '/pricing', name: 'Pricing' },
        ]}
        cta={{ name: 'Sign In', href: '/login' }}
        showThemeSwitch={false}
      />
      <div className="site-body">
        <PublishPage />
      </div>
    </div>
  ),
};

/** "Paste a page" on a site that already has content */
export const PasteAPage: StoryObj = {
  render: () => (
    <PasteMarkdownModal
      target="page"
      siteId="demo"
      siteUrl="https://demo.flowershow.me"
      showModal
      setShowModal={() => {}}
    />
  ),
};
