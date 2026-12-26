import type { PlatformRetention } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { Field, Select, toast, toastError } from '../../ui';
import { useRetention, useUpdateRetention } from './api';
import './activity.css';

const CHOICES: Record<keyof PlatformRetention, { value: number; label: string }[]> = {
  activityDays: [
    { value: 30, label: '1 month' },
    { value: 90, label: '3 months' },
    { value: 180, label: '6 months' },
    { value: 365, label: '1 year' },
    { value: 730, label: '2 years' },
    { value: 1825, label: '5 years' },
  ],
  trashDays: [
    { value: 7, label: '1 week' },
    { value: 14, label: '2 weeks' },
    { value: 30, label: '30 days' },
    { value: 60, label: '60 days' },
    { value: 90, label: '90 days' },
  ],
};

const LABELS: Record<keyof PlatformRetention, { summary: string; label: string; hint?: string; saved: string }> = {
  activityDays: { summary: 'How long to keep the activity log', label: 'Keep the activity log for', saved: 'Activity will be kept for' },
  trashDays: { summary: 'How long to keep deleted things', label: 'Keep deleted things for', hint: 'Then they’re removed for good, with their files.', saved: 'Deleted things will be kept for' },
};

/** A fold-out for admins, named for what it holds: how long this kind of history is kept. Hidden from everyone else. */
export function RetentionOptions({ field }: { field: keyof PlatformRetention }) {
  const { isAdmin } = useAuth();
  const retention = useRetention(isAdmin);
  const update = useUpdateRetention();
  if (!isAdmin) return null;
  const current = retention.data?.[field];
  const choices = CHOICES[field];
  const options = current !== undefined && !choices.some((c) => c.value === current) ? [...choices, { value: current, label: `${current} days` }].sort((a, b) => a.value - b.value) : choices;
  const text = LABELS[field];
  return (
    <details className="act-more">
      <summary>{text.summary}</summary>
      <div className="act-more__body">
        <Field label={text.label} hint={text.hint}>
          <Select
            value={current ?? ''}
            disabled={current === undefined || update.isPending}
            onChange={(e) => {
              const value = Number(e.target.value);
              update.mutate(
                { [field]: value },
                {
                  onSuccess: (data) => {
                    if (data) toast(`${text.saved} ${options.find((o) => o.value === value)?.label ?? `${value} days`}`, 'success');
                  },
                  onError: toastError,
                },
              );
            }}
          >
            {current === undefined && <option value="">Loading…</option>}
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
      </div>
    </details>
  );
}
