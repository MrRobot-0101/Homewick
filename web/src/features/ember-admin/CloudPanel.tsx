/** Homewick Cloud: Ember is provided by Homewick Cloud, which picks the model and sets the allowance. */
import type { EmberAdminState, EmberCloudAllowance } from '@hearth/shared';
import { LoadingBlock } from '../../ui';
import { SettingsSection } from '../settings/SettingsSection';
import { Notice, Panel, Pill } from '../settings/components';
import { useCloudAllowance } from './data';

const dateText = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

/** An allowance figure in its own unit: tokens, requests or pounds. */
function amount(n: number, unit: EmberCloudAllowance['unit']): string {
  if (unit === 'gbp_pence') return `£${(Math.max(0, n) / 100).toFixed(2)}`;
  const whole = Math.max(0, Math.round(n)).toLocaleString('en-GB');
  return unit === 'requests' ? `${whole} request${n === 1 ? '' : 's'}` : `${whole} tokens`;
}

export function CloudPanel({ state }: { state: EmberAdminState }) {
  const q = useCloudAllowance(state.managed);
  const a = q.data;
  const model = a?.model ?? state.providers[0]?.models[0]?.id ?? null;
  return (
    <SettingsSection title="Homewick Cloud" description="Ember is provided by Homewick Cloud. Homewick Cloud chooses the AI model and sets this household's allowance, so there is no API key or spending limit to set here.">
      <Panel>
        {q.isLoading ? (
          <LoadingBlock />
        ) : (
          <>
            {a?.status === 'limited' && <Notice tone="warning" title="This month's allowance has been used">Built-in answers still work. AI chat starts again when the allowance resets.</Notice>}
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
                  <dd>{dateText(a.periodEnd)}</dd>
                </div>
              )}
            </dl>
            {(q.isError || (a && !a.available)) && (
              <p className="set-hint">{a?.message ?? 'Allowance unavailable right now.'}</p>
            )}
          </>
        )}
      </Panel>
    </SettingsSection>
  );
}
