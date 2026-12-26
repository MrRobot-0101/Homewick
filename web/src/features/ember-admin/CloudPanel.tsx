/** Homewick Cloud: Ember is provided by Homewick Cloud, which picks the model and sets the allowance. */
import type { EmberAdminState, EmberCloudAllowance } from '@homewick/shared';
import { useTimeFormatter } from '../../lib/hooks';
import { LoadingBlock } from '../../ui';
import { SettingsSection } from '../settings/SettingsSection';
import { Notice, Panel, Pill } from '../settings/components';
import { useCloudAllowance } from './data';
import { readFailed } from '../../lib/api';

const dateText = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

export function LimitedNotice({ period }: { period: EmberCloudAllowance['limitPeriod'] }) {
  if (period === 'day') return <Notice tone="warning" title="Today's allowance has been used">AI chat resumes when it resets.</Notice>;
  if (period === 'month') return <Notice tone="warning" title="This month's allowance has been used">AI chat resumes when it resets.</Notice>;
  return (
    <Notice tone="warning" title="The allowance has been used for now">
      Homewick Cloud also has limits that aren't shown here. If it is the daily one, AI chat resumes tomorrow.
    </Notice>
  );
}

/** An allowance figure in its own unit: tokens, requests or pounds. */
function amount(n: number, unit: EmberCloudAllowance['unit']): string {
  if (unit === 'gbp_pence') return `£${(Math.max(0, n) / 100).toFixed(2)}`;
  const whole = Math.max(0, Math.round(n)).toLocaleString('en-GB');
  return unit === 'requests' ? `${whole} request${n === 1 ? '' : 's'}` : `${whole} tokens`;
}

export function CloudPanel({ state }: { state: EmberAdminState }) {
  const q = useCloudAllowance(state.managed);
  const time = useTimeFormatter();
  const a = q.data;
  const model = a?.model ?? state.providers[0]?.models[0]?.id ?? null;
  return (
    <SettingsSection title="Homewick Cloud">
      <Panel>
        {q.isLoading ? (
          <LoadingBlock />
        ) : (
          <>
            {a?.status === 'limited' && <LimitedNotice period={a.limitPeriod} />}
            {a?.status === 'suspended' && <Notice tone="danger" title="Homewick Cloud has paused Ember for this household">Check the household's Homewick Cloud account.</Notice>}
            <dl className="set-facts">
              <div className="set-facts__row">
                <dt>Provider</dt>
                <dd>
                  Homewick Cloud {a?.status === 'ok' && <Pill tone="success">Working</Pill>}
                </dd>
              </div>
              <div className="set-facts__row">
                <dt>Model</dt>
                <dd className="set-facts__mono">{model && model !== 'homewick-cloud' ? model : 'Not known yet'}</dd>
              </div>
              {a?.available && a.remaining !== null && a.limit !== null && (
                <div className="set-facts__row">
                  <dt>Allowance left</dt>
                  <dd>
                    {amount(a.remaining, a.unit)} of {amount(a.limit, a.unit)}
                  </dd>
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
