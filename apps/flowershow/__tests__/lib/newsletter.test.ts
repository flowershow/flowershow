import { beforeEach, describe, expect, it, vi } from 'vitest';

const { createMock, addToSegmentMock, envMock } = vi.hoisted(() => ({
  createMock: vi.fn(),
  addToSegmentMock: vi.fn(),
  envMock: {
    RESEND_NEWSLETTER_SEGMENT_ID: 'test-newsletter-segment' as
      | string
      | undefined,
  },
}));

vi.mock('@/env.mjs', () => ({ env: envMock }));

vi.mock('@/lib/email', () => ({
  resend: {
    contacts: { create: createMock, segments: { add: addToSegmentMock } },
  },
}));

import { addNewsletterContact } from '@/lib/newsletter';

beforeEach(() => {
  vi.clearAllMocks();
  envMock.RESEND_NEWSLETTER_SEGMENT_ID = 'test-newsletter-segment';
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

  it('logs both errors and does not throw when Resend fails', async () => {
    // The SDK resolves network and HTTP failures as `{ error }`; it does not reject.
    const createError = {
      name: 'application_error',
      statusCode: null,
      message: 'Unable to fetch data.',
    };
    const addError = {
      name: 'not_found',
      statusCode: 404,
      message: 'Contact not found',
    };
    createMock.mockResolvedValue({ data: null, error: createError });
    addToSegmentMock.mockResolvedValue({ data: null, error: addError });

    await expect(
      addNewsletterContact({ email: 'ada@example.com' }),
    ).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalledWith(
      expect.any(String),
      createError,
      addError,
    );
  });

  it('does nothing while no newsletter segment is configured', async () => {
    envMock.RESEND_NEWSLETTER_SEGMENT_ID = undefined;

    await addNewsletterContact({ email: 'ada@example.com' });

    expect(createMock).not.toHaveBeenCalled();
    expect(addToSegmentMock).not.toHaveBeenCalled();
  });
});
