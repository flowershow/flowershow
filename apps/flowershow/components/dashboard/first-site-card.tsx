'use client';

import { PlusIcon } from 'lucide-react';
import { useState } from 'react';
import CreateSiteModal from '@/components/dashboard/create-site-modal';

/**
 * Under "Your sites" for someone who has only sites shared with them: most
 * came to read, and may not know they can publish too.
 */
export default function FirstSiteCard() {
  const [showModal, setShowModal] = useState(false);

  return (
    <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-dashed border-stone-300 p-5 dark:border-zinc-700">
      <div className="space-y-1">
        <p className="font-medium text-stone-900 dark:text-zinc-100">
          You can publish your own site too
        </p>
        <p className="text-sm text-stone-600 dark:text-zinc-400">
          Turn your notes, Markdown or docs into a website, free.
        </p>
      </div>
      <button
        type="button"
        onClick={() => setShowModal(true)}
        className="flex items-center gap-1 rounded-md border border-black bg-black px-3 py-1.5 text-sm font-medium text-white transition-all hover:bg-white hover:text-black dark:border-white dark:bg-white dark:text-black dark:hover:bg-zinc-200"
      >
        <PlusIcon className="h-4 w-4" />
        Create your first site
      </button>
      <CreateSiteModal showModal={showModal} setShowModal={setShowModal} />
    </div>
  );
}
