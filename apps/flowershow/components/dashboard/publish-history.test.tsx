import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import PublishHistory from './publish-history';

const file = (path: string, changeType: string, error: string | null) => ({
  id: path,
  path,
  changeType,
  status: 'error',
  error,
});
const YAML_ERROR =
  'Invalid YAML frontmatter, so the page was published without it: bad indentation of a mapping entry (2:9)';

vi.mock('@/trpc/react', () => ({
  api: {
    site: {
      getPublishHistory: {
        useQuery: () => ({
          isLoading: false,
          data: [
            {
              id: 'p1',
              startedAt: new Date('2026-12-26T10:00:00Z'),
              source: 'cli',
              gitCommitSha: null,
              gitCommitMessage: null,
              isInProgress: false,
              legacy: false,
              counts: {
                added: 0,
                updated: 0,
                deleted: 0,
                errors: 2,
                canceled: 0,
              },
              files: [
                file('page.md', 'updated', YAML_ERROR),
                file('old.md', 'deleted', null),
              ],
            },
          ],
        }),
      },
    },
  },
}));

afterEach(cleanup);

it('shows the whole error of a failed file, and one for a failed deletion', () => {
  render(<PublishHistory siteId="site-1" ghRepository={null} />);
  fireEvent.click(screen.getByRole('button'));
  expect(screen.getByText(YAML_ERROR)).not.toHaveClass('truncate');
  expect(screen.getByText(/couldn't be deleted/)).toBeInTheDocument();
});
