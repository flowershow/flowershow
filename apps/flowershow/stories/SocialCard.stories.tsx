import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { SocialCard, sitePalette } from '@/components/og/social-card';

const meta: Meta<typeof SocialCard> = {
  title: 'OG/SocialCard',
  component: SocialCard,
  args: {
    siteName: 'Ana’s Garden',
    logoSrc: null,
    title: 'Why I moved my notes from Obsidian to a public digital garden',
    section: 'Notes',
    domain: 'notes-ana.flowershow.me',
    showMark: true,
    markSrc: 'https://r2-assets.flowershow.app/logo.png',
    pictureSrc: null,
  },
};
export default meta;
type Story = StoryObj<typeof SocialCard>;

export const TextCard: Story = {};
export const PictureCard: Story = {
  args: {
    pictureSrc:
      'https://flowershow.app/assets/covers/hokusai-poppies-large-flowers-series.webp',
  },
};
export const Premium: Story = {
  args: {
    showMark: false,
    logoSrc: 'https://r2-assets.flowershow.app/logo.png',
    siteName: 'Flowershow',
  },
};
export const WithDescription: Story = {
  args: {
    description:
      'What changed when I stopped keeping my notes private, and the three habits that made publishing them easy.',
  },
};
export const PictureWithDescription: Story = {
  args: { ...PictureCard.args, ...WithDescription.args },
};
export const SiteColours: Story = {
  args: {
    ...WithDescription.args,
    palette: sitePalette({
      background: '#0f172a',
      foreground: '#cbd5e1',
      accent: '#38bdf8',
      dark: true,
    }),
  },
};
export const LongTitle: Story = { args: { title: 'h'.repeat(200) } };
export const NoSection: Story = { args: { section: null } };
export const SiteOnly: Story = {
  args: {
    title: 'Team Handbook',
    section: null,
    domain: 'handbook.example.org',
  },
};
