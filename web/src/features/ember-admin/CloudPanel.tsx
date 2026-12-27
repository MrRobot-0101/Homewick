/** Homewick Cloud: Ember is provided by Homewick Cloud, which picks the model and sets the allowance. */
import type { EmberAdminState, EmberCloudAllowance } from '@homewick/shared';
import { useTimeFormatter } from '../../lib/hooks';
import { LoadingBlock } from '../../ui';
import { SettingsSection } from '../settings/SettingsSection';
import { Notice, Panel } from '../settings/components';
import { useCloudAllowance } from './data';
import { readFailed } from '../../lib/api';

const dateText = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

export function LimitedNotice({ period }: { period: EmberCloudAllowance['limitPeriod'] }) {
  if (period === 'day') return <Notice tone="warning" title="Today's allowance has been used">AI chat resumes when it resets.</Notice>;
  if (period === 'month') return <Notice tone="warning" title="This month's allowance has been used">AI chat resumes when it resets.</Notice>;
  return (
    <Notice tone="warning" title="The allowance has been used for now">
      AI chat resumes when it resets, tomorrow at the earliest.
    </Notice>
  );
}

/** What is left, in words: money as money, messages as messages, anything else as a share of the whole. */
export function allowanceLeft(a: Pick<EmberCloudAllowance, 'remaining' | 'limit' | 'unit'>): string | null {
  if (a.remaining === null || a.limit === null || a.limit <= 0) return null;
  const left = Math.max(0, a.remaining);
  if (a.unit === 'gbp_pence') return `£${(left / 100).toFixed(2)} of £${(a.limit / 100).toFixed(2)}`;
  if (a.unit === 'requests') return `${Math.round(left).toLocaleString('en-GB')} of ${Math.round(a.limit).toLocaleString('en-GB')} messages`;
  // Rounded up, so that a little left never reads as nothing.
  return `${Math.min(100, Math.ceil((left / a.limit) * 100))}%`;
}

export function CloudPanel({ state }: { state: EmberAdminState }) {
  const q = useCloudAllowance(state.managed);
  const time = useTimeFormatter();
  const a = q.data;
  const left = a?.available ? allowanceLeft(a) : null;
  return (
    <SettingsSection title="Your Ember allowance" description="Ember is included with Homewick Cloud.">
      <Panel>
        {q.isLoading ? (
          <LoadingBlock />
        ) : (
          <>
            {a?.status === 'limited' && <LimitedNotice period={a.limitPeriod} />}
            {a?.status === 'suspended' && <Notice tone="danger" title="Ember is paused for this household">Check your Homewick Cloud account, or contact support.</Notice>}
            <dl className="set-facts">
              {left && (
                <div className="set-facts__row">
                  <dt>Allowance left</dt>
                  <dd>{left}</dd>
                </div>
              )}
              {a?.available && a.periodEnd && (
                <div className="set-facts__row">
                  <dt>Resets</dt>
                  {/* The daily allowance starts again at a set moment, which may not be midnight here. */}
                  <dd>{a.limitPeriod === 'day' ? `${time(a.periodEnd)} on ${dateText(a.periodEnd)}` : dateText(a.periodEnd)}</dd>
                </div>
              )}
            </dl>
            {(readFailed(q) || (a && !a.available)) && (
              <p className="set-hint">{a?.message ?? 'Allowance unavailable right now.'}</p>
            )}
          </>
        )}
      </Panel>
    </SettingsSection>
  );
}
