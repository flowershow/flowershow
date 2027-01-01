'use client';

import { Switch } from '@headlessui/react';
import clsx from 'clsx';
import { useParams, useRouter } from 'next/navigation';
import { type FormEvent, type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import LoadingDots from '@/components/icons/loading-dots';
import { isReservedDomain } from '@/lib/domains';
import type { UpgradeTarget } from '@/lib/upgrade-events';
import type { SiteUpdateKey } from '@/server/api/types';
import PlanBadge from '../plan-badge';
import DomainConfiguration from './domain-configuration';
import DomainStatus from './domain-status';

export default function Form({
  title,
  description,
  disabled = false,
  disabledLabel,
  upgrade,
  helpText,
  inputAttrs,
  handleSubmit,
}: {
  title: string;
  description: string;
  disabled?: boolean;
  disabledLabel?: string;
  /** Where the disabled label links: the site's Billing section, for its owner. */
  upgrade?: UpgradeTarget;
  helpText?: string | ReactNode;
  inputAttrs: {
    name: string;
    type: string;
    defaultValue: string;
    required?: boolean;
    placeholder?: string;
    maxLength?: number;
    pattern?: string;
    disallowed?: string[];
    options?: Array<{ value: string; label: string }>;
  };
  handleSubmit: ({
    id,
    key,
    value,
  }: {
    id: string;
    key: SiteUpdateKey;
    value: string;
  }) => Promise<void>;
}) {
  const { id } = useParams() as { id: string };
  const router = useRouter();

  const required = inputAttrs.required ?? true;

  const isToggleField = [
    'showComments',
    'enableSearch',
    'enableRss',
    'showBuiltWithButton',
    'showRawLink',
    'showPageActions',
    'enableLlmsTxt',
    'showSidebar',
    'showToc',
    'showReadingTime',
    'showLastUpdated',
    'showBreadcrumbs',
    'showEditLink',
    'showModeSwitch',
    'showBacklinks',
    'showKnowledgeGraph',
    'showTags',
    'showLogo',
    'annotations',
    'dismissible',
  ].includes(inputAttrs.name);

  // Controlled value for all non-toggle inputs (text, textarea, select)
  const [value, setValue] = useState(inputAttrs.defaultValue ?? '');

  // Controlled value for toggle switches
  const [toggleValue, setToggleValue] = useState(
    inputAttrs.defaultValue === 'true',
  );

  // Manual pending state (replaces useFormStatus)
  const [pending, setPending] = useState(false);

  const onFormSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (disabled || isToggleField) return;

    // An empty value bypasses the pattern check so it can reach the server,
    // which treats it as a request to clear the field (e.g. remove a custom
    // domain). The server still rejects empty values where they aren't allowed.
    if (
      inputAttrs.pattern &&
      value.trim() !== '' &&
      !RegExp(inputAttrs.pattern).test(value)
    ) {
      if (inputAttrs.name === 'customDomain') {
        toast.error('Please enter a valid domain (e.g. yourdomain.com)');
      } else if (inputAttrs.name === 'projectName') {
        toast.error(
          'Error: Site name must contain at least one letter or number and cannot contain "/"',
        );
      }
      return;
    }

    if (
      inputAttrs.name === 'customDomain' &&
      value.trim() !== '' &&
      isReservedDomain(value)
    ) {
      toast.error(
        'This domain is not available. Please enter a domain you own.',
      );
      return;
    }

    try {
      setPending(true);
      await handleSubmit({
        id,
        key: inputAttrs.name as SiteUpdateKey,
        value,
      });

      router.refresh();
    } catch (error: any) {
      toast.error(`Error: ${error?.message ?? 'Failed to update setting.'}`);
    } finally {
      setPending(false);
    }
  };

  const onToggleChange = async () => {
    if (disabled) return;

    const newValue = !toggleValue;

    try {
      setPending(true);
      await handleSubmit({
        id,
        key: inputAttrs.name as SiteUpdateKey,
        value: newValue.toString(),
      });

      setToggleValue(newValue);
      router.refresh();

      toast.success(`Successfully updated ${inputAttrs.name}!`);
    } catch {
      toast.error(
        inputAttrs.name === 'enableComments'
          ? 'Failed to enable comments.'
          : 'Failed to enable search.',
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <form
      data-testid={`config-${inputAttrs.name}`}
      onSubmit={onFormSubmit}
      /* no `action={...}` to prevent reset issues in select field (bug: https://github.com/facebook/react/issues/30580#issuecomment-2822605921)  */
      className={clsx(
        'isolate rounded-lg border border-stone-200 dark:border-zinc-700',
        disabled ? 'bg-stone-50 dark:bg-zinc-950' : 'bg-white dark:bg-zinc-950',
      )}
    >
      <div className="relative flex flex-col space-y-4 p-5 sm:p-10">
        <div className="flex flex-wrap justify-between gap-2">
          <h2 id={inputAttrs.name} className="font-dashboard-heading text-xl">
            {title}
          </h2>
          {disabled && (
            <PlanBadge
              label={disabledLabel}
              upgrade={upgrade}
              setting={inputAttrs.name}
            />
          )}
        </div>

        <p className="text-sm text-stone-500 dark:text-zinc-400">
          {description}
        </p>

        {isToggleField ? (
          <span className={disabled || pending ? 'cursor-not-allowed' : ''}>
            <Switch
              disabled={disabled || pending}
              checked={toggleValue}
              onChange={onToggleChange}
              className={clsx(
                !disabled && !pending && toggleValue
                  ? 'bg-indigo-600'
                  : 'bg-gray-200 dark:bg-zinc-700',
                'relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-indigo-600 focus:ring-offset-2',
                (disabled || pending) && 'pointer-events-none opacity-70',
              )}
            >
              <span className="sr-only">Use setting</span>
              <span
                aria-hidden="true"
                className={clsx(
                  toggleValue ? 'translate-x-5' : 'translate-x-0',
                  'pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out',
                )}
              />
            </Switch>
          </span>
        ) : inputAttrs.name === 'customDomain' ? (
          <div className="relative flex w-full max-w-md">
            <input
              name={inputAttrs.name}
              type={inputAttrs.type}
              placeholder={inputAttrs.placeholder}
              maxLength={inputAttrs.maxLength}
              pattern={inputAttrs.pattern}
              disabled={disabled || pending}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              className="z-10 flex-1 rounded-md border border-stone-300 dark:border-zinc-700 text-sm text-stone-900 dark:text-zinc-100 placeholder-stone-300 dark:placeholder-zinc-500 focus:border-stone-500 dark:focus:border-zinc-400 focus:outline-none focus:ring-stone-500 dark:focus:ring-zinc-400"
            />
            {!disabled && value && (
              <div className="absolute right-3 z-10 flex h-full items-center">
                <DomainStatus domain={value} />
              </div>
            )}
          </div>
        ) : inputAttrs.name === 'description' || inputAttrs.name === 'head' ? (
          // Rendered as a controlled textarea: React escapes `value`, so custom
          // head HTML is shown as text and never executed in the dashboard origin.
          <textarea
            name={inputAttrs.name}
            placeholder={inputAttrs.placeholder}
            maxLength={inputAttrs.maxLength}
            required={required}
            disabled={disabled || pending}
            rows={inputAttrs.name === 'head' ? 8 : 3}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className={clsx(
              'w-full max-w-xl rounded-md border border-stone-300 dark:border-zinc-700 text-sm text-stone-900 dark:text-zinc-100 placeholder-stone-300 dark:placeholder-zinc-500 focus:border-stone-500 dark:focus:border-zinc-400 focus:outline-none focus:ring-stone-500 dark:focus:ring-zinc-400',
              inputAttrs.name === 'head' && 'font-mono',
            )}
          />
        ) : inputAttrs.options ? (
          <select
            name={inputAttrs.name}
            required={required}
            disabled={disabled || pending}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="w-full max-w-md rounded-md border border-stone-300 dark:border-zinc-700 text-sm text-stone-900 dark:text-zinc-100 focus:border-stone-500 dark:focus:border-zinc-400 focus:outline-none focus:ring-stone-500 dark:focus:ring-zinc-400"
          >
            {inputAttrs.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        ) : (
          <input
            name={inputAttrs.name}
            type={inputAttrs.type}
            placeholder={inputAttrs.placeholder}
            maxLength={inputAttrs.maxLength}
            pattern={inputAttrs.pattern}
            required={required}
            disabled={disabled || pending}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="w-full max-w-md rounded-md border border-stone-300 dark:border-zinc-700 text-sm text-stone-900 dark:text-zinc-100 placeholder-stone-300 dark:placeholder-zinc-500 focus:border-stone-500 dark:focus:border-zinc-400 focus:outline-none focus:ring-stone-500 dark:focus:ring-zinc-400"
          />
        )}
      </div>

      {inputAttrs.name === 'customDomain' && value && (
        <DomainConfiguration domain={value} />
      )}

      {(helpText || (!isToggleField && !disabled)) && (
        <div className="flex flex-col items-center justify-center space-y-4 rounded-b-lg border-t border-stone-200 dark:border-zinc-700 bg-stone-50 dark:bg-zinc-950 px-5 py-3 sm:flex-row sm:justify-between sm:space-x-4 sm:space-y-0 sm:px-10">
          <div className="w-full text-sm text-stone-500 dark:text-zinc-400">
            {helpText}
          </div>
          {!isToggleField && !disabled && (
            <FormButton name={inputAttrs.name} pending={pending} />
          )}
        </div>
      )}
    </form>
  );
}

function FormButton({ name, pending }: { name: string; pending: boolean }) {
  return (
    <button
      type="submit"
      className={clsx(
        'flex h-8 w-32 shrink-0 items-center justify-center space-x-2 rounded-md border px-2 py-1 text-sm transition-all focus:outline-none sm:h-10',
        pending
          ? 'cursor-not-allowed border-stone-200 dark:border-zinc-700 bg-stone-100 dark:bg-zinc-800 text-stone-400 dark:text-zinc-500'
          : 'border-black bg-black text-white hover:bg-white hover:text-black dark:border-white dark:bg-white dark:text-black dark:hover:bg-zinc-200',
      )}
      disabled={pending}
      data-testid={`save-${name}`}
    >
      {pending ? <LoadingDots color="#808080" /> : <p>Save Changes</p>}
    </button>
  );
}
