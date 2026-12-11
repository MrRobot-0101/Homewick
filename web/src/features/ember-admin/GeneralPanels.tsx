/** General, Models and routing, Usage limits, Privacy and memory, Conversation retention. */
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import type { EmberAdminState, EmberConfig, EmberLimits } from '@hearth/shared';
import { Button, IconButton, SegmentedControl, Select, Switch } from '../../ui';
import { SettingsSection } from '../settings/SettingsSection';
import { FormGroup, Notice, Panel } from '../settings/components';
import { CURRENCY_SYMBOL, useSaveConfig } from './data';
import { Advanced, ModelSelect, NumberField, modelOptions, refKey } from './parts';

type Change = (c: EmberConfig) => EmberConfig;

export function GeneralPanel({ state }: { state: EmberAdminState }) {
  const save = useSaveConfig();
  const c = state.config;
  const set = (change: Change) => save.mutate(change);
  return (
    <SettingsSection title="General" description="Ember is Homewick's AI helper. It can make mistakes, so check anything important.">
      <Panel>
        <Switch
          checked={c.enabled}
          onChange={(v) => set((x) => ({ ...x, enabled: v }))}
          label="Ember for this household"
          description="Off: Ember disappears for everyone, and every briefing and nudge stops, including on the wall display."
        />
        <Switch
          checked={c.access.adultsByDefault}
          onChange={(v) => set((x) => ({ ...x, access: { adultsByDefault: v } }))}
          label="Grown-ups can use Ember"
          description="Children never can until you approve each child under Household access."
        />
        <Switch
          checked={c.briefings.aiWritten}
          onChange={(v) => set((x) => ({ ...x, briefings: { aiWritten: v } }))}
          label="Let the AI write briefings"
          description="Off: briefings are written by Homewick's own rules, at no cost. On: they use the everyday model and count towards limits."
        />
        {!state.managed && (
          <FormGroup label="Currency for prices and limits">
            <SegmentedControl
              options={Object.keys(CURRENCY_SYMBOL).map((k) => ({ value: k, label: `${CURRENCY_SYMBOL[k]} ${k}` }))}
              value={c.currency}
              onChange={(v) => set((x) => ({ ...x, currency: v }))}
            />
          </FormGroup>
        )}
      </Panel>
    </SettingsSection>
  );
}

export function RoutingPanel({ state }: { state: EmberAdminState }) {
  const save = useSaveConfig();
  const c = state.config;
  const options = modelOptions(state);
  const set = (change: (r: EmberConfig['routing']) => EmberConfig['routing']) => save.mutate((x) => ({ ...x, routing: change(x.routing) }));
  const isLocal = (key: string) => options.find((o) => o.key === key)?.local ?? false;
  const primaryLocal = isLocal(refKey(c.routing.economy)) || isLocal(refKey(c.routing.advanced));
  if (state.managed) {
    // Homewick Cloud chooses the model: only the built-in answers switch is the household's.
    return (
      <SettingsSection title="Models and routing" description="Routine questions are answered from Homewick itself where possible. Homewick Cloud chooses the AI model for the rest.">
        <Panel>
          <Switch
            checked={c.routing.builtInFirst}
            onChange={(v) => set((x) => ({ ...x, builtInFirst: v }))}
            label="Answer routine questions without AI"
            description={'"What\'s on today?", lists, bin day and the weather come straight from Homewick, free.'}
          />
        </Panel>
      </SettingsSection>
    );
  }
  return (
    <SettingsSection title="Models and routing" description="Routine questions are answered from Homewick itself where possible. The everyday model handles most of the rest; the advanced one is kept for planning and longer requests.">
      <Panel>
        {options.length === 0 && <Notice tone="info" title="Add a provider first">Then pick its models here.</Notice>}
        <FormGroup label="Everyday model" hint="Used for most questions. A small, inexpensive model is usually right.">
          <ModelSelect label="Everyday model" state={state} value={c.routing.economy} onChange={(r) => set((x) => ({ ...x, economy: r }))} />
        </FormGroup>
        <FormGroup label="Advanced model" hint="Planning, writing and multi-part questions. Leave empty to use the everyday model for everything.">
          <ModelSelect label="Advanced model" state={state} value={c.routing.advanced} onChange={(r) => set((x) => ({ ...x, advanced: r }))} />
        </FormGroup>
        <Switch
          checked={c.routing.builtInFirst}
          onChange={(v) => set((x) => ({ ...x, builtInFirst: v }))}
          label="Answer routine questions without AI"
          description={'"What\'s on today?", lists, bin day and the weather come straight from Homewick, free.'}
        />
        <Advanced>
          <FormGroup label="Which model answers">
            <SegmentedControl
              options={[
                { value: 'auto', label: 'Automatic' },
                { value: 'economy', label: 'Always everyday' },
                { value: 'advanced', label: 'Always advanced' },
              ]}
              value={c.routing.mode}
              onChange={(v) => set((x) => ({ ...x, mode: v }))}
            />
          </FormGroup>
          <FormGroup
            label="If a model fails, try"
            hint={primaryLocal ? 'Your chosen model is local: only local models are tried after it, so nothing is ever sent to a cloud service without you choosing that.' : 'Tried in this order, only when the first one fails before replying.'}
          >
            <div className="emb-list">
              {c.routing.fallbacks.map((f, i) => (
                <div className="emb-list__row" key={refKey(f) + i}>
                  <span className="emb-list__main">{options.find((o) => o.key === refKey(f))?.label ?? f.model}</span>
                  <IconButton label="Move up" disabled={i === 0} onClick={() => set((x) => ({ ...x, fallbacks: swap(x.fallbacks, i, i - 1) }))}>
                    <ArrowUp size={16} />
                  </IconButton>
                  <IconButton label="Move down" disabled={i === c.routing.fallbacks.length - 1} onClick={() => set((x) => ({ ...x, fallbacks: swap(x.fallbacks, i, i + 1) }))}>
                    <ArrowDown size={16} />
                  </IconButton>
                  <IconButton label="Remove" onClick={() => set((x) => ({ ...x, fallbacks: x.fallbacks.filter((_, j) => j !== i) }))}>
                    <Trash2 size={16} />
                  </IconButton>
                </div>
              ))}
              {c.routing.fallbacks.length < 5 && options.length > 0 && (
                <Select
                  aria-label="Add a fallback model"
                  value=""
                  onChange={(e) => {
                    const o = options.find((x) => x.key === e.target.value);
                    if (o) set((x) => ({ ...x, fallbacks: [...x.fallbacks, o.ref] }));
                  }}
                >
                  <option value="">Add a fallback…</option>
                  {options.map((o) => (
                    <option key={o.key} value={o.key}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              )}
            </div>
          </FormGroup>
        </Advanced>
      </Panel>
    </SettingsSection>
  );
}

function swap<T>(list: T[], a: number, b: number): T[] {
  const out = [...list];
  [out[a], out[b]] = [out[b], out[a]];
  return out;
}

export function LimitsPanel({ state }: { state: EmberAdminState }) {
  const save = useSaveConfig();
  const l = state.config.limits;
  const sym = CURRENCY_SYMBOL[state.config.currency] ?? '';
  const set = (patch: Partial<EmberLimits>) => save.mutate((x) => ({ ...x, limits: { ...x.limits, ...patch } }));
  const unpriced = modelOptions(state).filter((o) => !o.priced);
  return (
    <SettingsSection title="Spending and limits" description="Hard limits: when one is reached, Ember stops using AI (built-in answers carry on). Costs are estimates from the prices you enter, unless the provider reports them.">
      <Panel>
        {state.managed && (
          <Notice tone="info" title="Homewick Cloud sets the allowance">
            These limits can only make Ember stricter for this household.
          </Notice>
        )}
        <div className="set-grid2">
          {!state.managed && <NumberField label="Monthly spending limit" prefix={sym} nullable step={0.5} value={l.monthlySpend} onChange={(v) => set({ monthlySpend: v })} />}
          {!state.managed && <NumberField label="Daily spending limit" prefix={sym} nullable step={0.1} value={l.dailySpend} onChange={(v) => set({ dailySpend: v })} />}
          <NumberField label="AI messages a day, whole household" nullable max={10000} value={l.dailyMessages} onChange={(v) => set({ dailyMessages: v })} />
          <NumberField label="AI messages a day, each person" max={5000} value={l.memberDailyMessages} onChange={(v) => set({ memberDailyMessages: v ?? 0 })} />
        </div>
        {!state.managed && (l.monthlySpend !== null || l.dailySpend !== null) && unpriced.length > 0 && (
          <Notice tone="warning" title="Some cloud models have no price">
            While a spending limit is set, these can't be used, because their cost can't be counted: {unpriced.map((o) => o.label).join(', ')}. Add prices under AI providers.
          </Notice>
        )}
        <Advanced>
          <div className="set-grid2">
            <NumberField label="Warn at (% of a limit)" min={10} max={100} value={l.warnAtPercent} onChange={(v) => set({ warnAtPercent: v ?? 80 })} />
            <NumberField label="Most input tokens per request" min={1000} max={1000000} step={1000} value={l.maxInputTokens} onChange={(v) => set({ maxInputTokens: v ?? 24000 })} />
            <NumberField label="Most output tokens per reply" min={200} max={64000} step={100} value={l.maxOutputTokens} onChange={(v) => set({ maxOutputTokens: v ?? 1500 })} />
            <NumberField label="Messages of a chat Ember re-reads" min={2} max={30} value={l.maxConversationMessages} onChange={(v) => set({ maxConversationMessages: v ?? 20 })} />
            <NumberField label="Background AI requests a day" hint="Briefings written by AI" max={1000} value={l.backgroundDailyRequests} onChange={(v) => set({ backgroundDailyRequests: v ?? 0 })} />
            <NumberField label="Tool steps per reply" min={1} max={8} value={l.maxToolRounds} onChange={(v) => set({ maxToolRounds: v ?? 6 })} />
            <NumberField label="Requests at the same time" min={1} max={20} value={l.maxConcurrent} onChange={(v) => set({ maxConcurrent: v ?? 3 })} />
          </div>
        </Advanced>
      </Panel>
    </SettingsSection>
  );
}

const RETENTION: { value: string; label: string }[] = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '180', label: '6 months' },
  { value: '365', label: 'A year' },
  { value: 'keep', label: 'Until deleted' },
];

export function PrivacyPanel({ state }: { state: EmberAdminState }) {
  const save = useSaveConfig();
  const p = state.config.privacy;
  const set = (patch: Partial<EmberConfig['privacy']>) => save.mutate((x) => ({ ...x, privacy: { ...x.privacy, ...patch } }));
  return (
    <>
      <SettingsSection title="Privacy and memory" description="Ember only sends a provider what it needs to answer: the question, a short summary of the household, and what its tools look up. Nothing is sent anywhere else, and Homewick sends no telemetry.">
        <Panel>
          <Switch
            checked={p.allowCloud}
            onChange={(v) => set({ allowCloud: v })}
            label="Allow cloud AI providers"
            description="Off: only providers on your own network are used. Ember never switches from a local model to a cloud one by itself."
          />
          <Switch
            checked={p.memory}
            onChange={(v) => set({ memory: v })}
            label="Ember's memory"
            description="Things people ask Ember to remember. Each person can see, edit and delete their own; Ember never saves passwords, health details or locations."
          />
        </Panel>
      </SettingsSection>
      <SettingsSection title="Conversation retention" description="Conversations are private to the person who had them. Admins can't read them.">
        <Panel>
          <FormGroup label="Keep conversations for">
            <SegmentedControl
              options={RETENTION}
              value={p.retentionDays === null ? 'keep' : String(p.retentionDays)}
              onChange={(v) => set({ retentionDays: v === 'keep' ? null : Number(v) })}
            />
          </FormGroup>
        </Panel>
      </SettingsSection>
    </>
  );
}

export function AddRow({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button icon={<Plus size={16} />} onClick={onClick}>
      {label}
    </Button>
  );
}
