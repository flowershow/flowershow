import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import PlanBadge from './plan-badge';

afterEach(cleanup);

describe('PlanBadge', () => {
  it('links to Billing when given a place to go', () => {
    render(<PlanBadge href="#billing" />);
    expect(
      screen
        .getByRole('link', { name: 'Available on premium plan' })
        .getAttribute('href'),
    ).toBe('#billing');
  });

  it('is plain text without one, with the label it is given', () => {
    render(<PlanBadge label="Requires GitHub integration" />);
    expect(screen.getByText('Requires GitHub integration')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });
});
