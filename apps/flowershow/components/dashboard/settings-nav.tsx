'use client';

import { useEffect, useMemo, useState } from 'react';

const allSections = [
  { name: 'General', id: 'general' },
  { name: 'Appearance', id: 'appearance' },
  { name: 'Navigation', id: 'navigation' },
  { name: 'Content', id: 'content' },
  { name: 'Features', id: 'features' },
  { name: 'Analytics', id: 'analytics' },
  { name: 'GitHub', id: 'github' },
  { name: 'Access & Domains', id: 'access' },
  { name: 'Billing', id: 'billing' },
  { name: 'Danger Zone', id: 'danger' },
];

const OWNER_ONLY = new Set(['github', 'billing', 'danger']);

export function navSectionsFor(
  isOwner: boolean,
): Array<{ name: string; id: string }> {
  return allSections.filter((s) => isOwner || !OWNER_ONLY.has(s.id));
}

interface SettingsNavProps {
  hasGhRepository?: boolean;
  isOwner?: boolean;
}

export default function SettingsNav({
  hasGhRepository: _,
  isOwner = false,
}: SettingsNavProps) {
  const navSections = useMemo(() => navSectionsFor(isOwner), [isOwner]);
  const [activeSection, setActiveSection] = useState('general');

  // The sections arrive after the loading page, too late for the browser to
  // jump to the one in the address (a link from another page to #billing).
  // Already scrolled means a reload or Back put the reader where they were.
  useEffect(() => {
    if (window.scrollY > 0) return;
    const id = window.location.hash.slice(1);
    if (id) document.getElementById(id)?.scrollIntoView();
  }, []);

  useEffect(() => {
    const handleScroll = () => {
      const threshold = window.innerHeight * 0.25;
      let current = navSections[0]?.id ?? 'general';
      for (const { id } of navSections) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= threshold) {
          current = id;
        }
      }
      setActiveSection(current);
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    handleScroll();
    return () => window.removeEventListener('scroll', handleScroll);
  }, [navSections]);

  return (
    <ul className="space-y-2 rounded-lg border border-stone-200 bg-white px-4 py-5 dark:border-zinc-700 dark:bg-zinc-950">
      {navSections.map((section) => (
        <li className="w-full" key={section.id}>
          <a
            href={`#${section.id}`}
            className={`block rounded-md px-2 py-2 text-sm font-medium transition-colors hover:bg-primary-faint/70 ${activeSection === section.id ? 'bg-primary-faint/70' : ''}`}
          >
            {section.name}
          </a>
        </li>
      ))}
    </ul>
  );
}
