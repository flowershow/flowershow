import { beforeEach, describe, expect, it, vi } from 'vitest';

const { createMock, addToSegmentMock } = vi.hoisted(() => ({
  createMock: vi.fn(),
  addToSegmentMock: vi.fn(),
}));

vi.mock('@/lib/email', () => ({
  resend: {
    contacts: { create: createMock, segments: { add: addToSegmentMock } },
  },
}));

import { addNewsletterContact } from '@/lib/newsletter';

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('addNewsletterContact', () => {
  it('creates the contact in the newsletter segment with their name', async () => {
    createMock.mockResolvedValue({ data: { id: 'c1' }, error: null });

    await addNewsletterContact({
      email: 'ada@example.com',
      name: 'Ada King Lovelace',
    });

    expect(createMock).toHaveBeenCalledWith({
      email: 'ada@example.com',
      firstName: 'Ada',
      lastName: 'King Lovelace',
      segments: [{ id: 'test-newsletter-segment' }],
    });
    expect(addToSegmentMock).not.toHaveBeenCalled();
  });

  it('adds an existing contact to the segment when create fails', async () => {
    createMock.mockResolvedValue({
      data: null,
      error: { name: 'validation_error', message: 'Contact already exists' },
    });
    addToSegmentMock.mockResolvedValue({
      data: { id: 'test-newsletter-segment' },
      error: null,
    });

    await addNewsletterContact({ email: 'ada@example.com', name: null });

    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({ firstName: undefined, lastName: undefined }),
    );
    expect(addToSegmentMock).toHaveBeenCalledWith({
      email: 'ada@example.com',
      segmentId: 'test-newsletter-segment',
    });
    expect(console.error).not.toHaveBeenCalled();
  });

  it('logs and does not throw when Resend fails', async () => {
    createMock.mockRejectedValue(new Error('network down'));

    await expect(
      addNewsletterContact({ email: 'ada@example.com' }),
    ).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalled();
  });
});
