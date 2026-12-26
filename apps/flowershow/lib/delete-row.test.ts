import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteRow } from './delete-row';

const deadlock = new Error('code: "40P01", message: "deadlock detected"');

describe('deleteRow', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('tries again until the row is deleted', async () => {
    const remove = vi
      .fn()
      .mockRejectedValueOnce(deadlock)
      .mockRejectedValueOnce(deadlock)
      .mockResolvedValue({});
    const done = deleteRow(remove);
    await vi.runAllTimersAsync();
    await done;
    expect(remove).toHaveBeenCalledTimes(3);
  });

  it('is done when the row is already gone', async () => {
    const gone = Object.assign(new Error('not found'), { code: 'P2025' });
    const remove = vi.fn().mockRejectedValue(gone);
    await deleteRow(remove);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('gives up in the end, so the caller can report it', async () => {
    const remove = vi.fn().mockRejectedValue(deadlock);
    const done = expect(deleteRow(remove)).rejects.toThrow('deadlock');
    await vi.runAllTimersAsync();
    await done;
    expect(remove).toHaveBeenCalledTimes(6);
  });
});
