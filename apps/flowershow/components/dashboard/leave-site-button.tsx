'use client';

import { useState } from 'react';
import { toast } from 'sonner';

import type { MemberActionResult } from '@/lib/member-action-result';

const buttonClass =
  'rounded-md border border-stone-300 px-3 py-1 text-sm hover:bg-stone-50 disabled:opacity-50 dark:border-zinc-600 dark:hover:bg-zinc-900';

/** Lets a member (not the owner) leave a site; sends them home afterwards. */
export default function LeaveSiteButton({
  leave,
}: {
  leave: () => Promise<MemberActionResult>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onClick = async () => {
    if (!window.confirm('Leave this site? You will lose access.')) return;
    setBusy(true);
    setError(null);
    let result: MemberActionResult;
    try {
      result = await leave();
    } catch {
      result = { error: 'Something went wrong. Please try again.' };
    } finally {
      setBusy(false);
    }
    if (result.error) {
      setError(result.error);
      return;
    }
    toast.success('You left the site');
    window.location.assign('/');
  };

  return (
    <div className="flex flex-col space-y-2">
      <div>
        <button
          type="button"
          className={buttonClass}
          disabled={busy}
          onClick={onClick}
        >
          Leave site
        </button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}
