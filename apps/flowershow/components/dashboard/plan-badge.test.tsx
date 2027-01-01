import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import PlanBadge from './plan-badge';

afterEach(cleanup);

describe('PlanBadge', () => {
  it('links to Billing when given a place to go', () => {
    render(<PlanBadge upgrade={{ href: '#billing' }} />);
    expect(
      screen
        .getByRole('link', { name: 'Get this with Premium' })
        .getAttribute('href'),
    ).toBe('#billing');
  });

  it('says it needs Premium, without a link, to someone who cannot buy it', () => {
    render(<PlanBadge />);
    expect(screen.getByText('Available on premium plan')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('is plain text without one, with the label it is given', () => {
    render(<PlanBadge label="Requires GitHub integration" />);
    expect(screen.getByText('Requires GitHub integration')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });
});
