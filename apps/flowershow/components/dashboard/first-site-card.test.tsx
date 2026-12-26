import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

vi.mock('@/components/dashboard/create-site-modal', () => ({
  default: ({ showModal }: { showModal: boolean }) =>
    showModal ? <div role="dialog" /> : null,
}));

import FirstSiteCard from './first-site-card';

it('says they can publish, and its button opens the create dialog', () => {
  render(<FirstSiteCard />);
  expect(screen.getByText('You can publish your own site too')).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(
    screen.getByRole('button', { name: 'Create your first site' }),
  );
  expect(screen.getByRole('dialog')).toBeTruthy();
});
