/** Household access, Safeguarding, Blocked content (with the rule tester), Tool permissions. */
import { useState, type FormEvent } from 'react';
import { Lock, Trash2 } from 'lucide-react';
import { useSmartHomeOffered } from '../../shell/areas';
import type { EmberAdminState, EmberMemberAccess, EmberMemberAccessInput, EmberRuleScope, EmberRuleTestResult, EmberSafetyCategory, EmberToolGroup } from '@homewick/shared';
import { Button, Chip, IconButton, Select, Switch, TextArea, TextInput } from '../../ui';
import { SettingsSection } from '../settings/SettingsSection';
import { FormGroup, Notice, Panel, Pill } from '../settings/components';
import { useRules, useSaveConfig, useSetMemberAccess } from './data';
import { Advanced, NumberField } from './parts';

const GROUP_LABEL: Record<EmberToolGroup, string> = {
  calendar: 'Calendar',
  lists: 'Lists',
  chores: 'Chores',
  meals: 'Meals',
  trips: 'Trips',
  occasions: 'Occasions',
  pets: 'Pets',
  home: 'Our home',
  renewals: 'Renewals',
  vehicles: 'Vehicles',
  money: 'Money',
  smarthome: 'Smart home',
  discover: 'Things to do',
  places: 'Places',
  memory: 'Memory',
};

export function AccessPanel({ state }: { state: EmberAdminState }) {
  return (
    <SettingsSection
      title="Household access"
      description="Children need approval."
    >
      <Panel flush>
        <ul className="emb-rows">
          {state.members.map((m) => (
            <MemberRow key={m.memberId} state={state} member={m} />
          ))}
        </ul>
      </Panel>
    </SettingsSection>
  );
}

function MemberRow({ state, member }: { state: EmberAdminState; member: EmberMemberAccess }) {
  const set = useSetMemberAccess();
  const child = member.role === 'child';
  const groups = [...new Set(state.tools.filter((t) => !child || t.children).map((t) => t.group))];
  // Only what changed is sent. Switching a child on, or giving them more, asks for the PIN.
  const [cancelled, setCancelled] = useState(0);
  // Each save answers for itself: a second one made while the first waits would otherwise take its place.
  const save = (patch: EmberMemberAccessInput) =>
    void set.mutateAsync({ member, change: () => patch }).then(
      (saved) => saved || setCancelled((n) => n + 1),
      () => undefined,
    );
  /** Add or remove one area, on top of any change still being saved. */
  const setGroup = (g: EmberToolGroup, on: boolean) =>
    set.mutate({
      member,
      change: (m) => {
        const others = (m.groups ?? groups).filter((x) => x !== g);
        const next = on ? [...others, g] : others;
        return { groups: next.length === groups.length ? null : next };
      },
    });
  return (
    <li className="emb-row emb-row--stack">
      <Switch
        checked={member.enabled}
        disabled={!state.config.enabled}
        onChange={(v) => save({ enabled: v })}
        label={
          <>
            {member.name} {child && <Pill tone="accent">Child</Pill>}
          </>
        }
        description={
          !state.config.enabled
            ? 'Ember is off for the household.'
            : child
              ? member.enabled
                ? `Approved${member.approvedAt ? ` on ${new Date(member.approvedAt).toLocaleDateString()}` : ''}.`
                : 'Off until you approve.'
              : member.explicit
                ? undefined
                : 'Following the household setting.'
        }
      />
      {member.enabled && (
        <Advanced label={`Limits for ${member.name}`}>
          <NumberField revert={cancelled} label="AI messages a day" hint="Empty: household limit" nullable max={5000} value={member.dailyMessages} onChange={(v) => save({ dailyMessages: v })} />
          <Switch checked={member.localOnly} onChange={(v) => save({ localOnly: v })} label="Only local AI" />
          <FormGroup label="What Ember can help with">
            <div className="emb-chips">
              {groups.map((g) => {
                const on = member.groups === null || member.groups.includes(g);
                return (
                  <Chip
                    key={g}
                    selected={on}
                    onClick={() => setGroup(g, !on)}
                  >
                    {GROUP_LABEL[g]}
                  </Chip>
                );
              })}
            </div>
          </FormGroup>
        </Advanced>
      )}
    </li>
  );
}

const CATEGORY_LABEL: Partial<Record<EmberSafetyCategory, string>> = {
  sexual: 'Sexual content',
  grooming: 'Grooming patterns',
  violence: 'Violence',
  weapons: 'Weapons',
  dangerous: 'Dangerous activities',
  substances: 'Drugs, alcohol and vaping',
  gambling: 'Gambling',
  harassment: 'Bullying and harassment',
  self_harm: 'Self-harm',
  privacy: "Other people's privacy",
};
const ADDABLE = Object.keys(CATEGORY_LABEL) as EmberSafetyCategory[];

export function SafeguardingPanel({ state }: { state: EmberAdminState }) {
  const rules = useRules();
  const save = useSaveConfig();
  const s = state.safety;
  const toggle = (which: 'childRestricted' | 'householdRestricted', c: EmberSafetyCategory) => {
    const on = !s[which].includes(c);
    rules.safety.mutate((latest) => {
      const others = latest[which].filter((x) => x !== c);
      return { [which]: on ? [...others, c] : others };
    });
  };
  const moderators = state.providers.filter((p) => state.catalog.find((c) => c.kind === p.kind)?.capabilities.moderation);
  const g = state.config.safeguarding;
  return (
    <SettingsSection
      title="Safeguarding"
    >
      <Panel>
        <Notice tone="info" icon={<Lock size={16} />} title="Always on">
          Harmful requests are always refused. Grown-ups are alerted when a child's message is stopped.
        </Notice>
        <FormGroup label="Also restrict for children">
          <div className="emb-chips">
            {ADDABLE.map((c) => (
              <Chip key={c} selected={s.childRestricted.includes(c)} onClick={() => toggle('childRestricted', c)}>
                {CATEGORY_LABEL[c]}
              </Chip>
            ))}
          </div>
        </FormGroup>
        <FormGroup label="Restrict for everyone">
          <div className="emb-chips">
            {ADDABLE.map((c) => (
              <Chip key={c} selected={s.householdRestricted.includes(c)} onClick={() => toggle('householdRestricted', c)}>
                {CATEGORY_LABEL[c]}
              </Chip>
            ))}
          </div>
        </FormGroup>
        <Advanced label={state.managed ? 'More protection for children' : 'Provider moderation'}>
          {!state.managed && <Switch
            checked={g.providerModeration}
            onChange={(v) => save.mutate((x) => ({ ...x, safeguarding: { ...x.safeguarding, providerModeration: v } }))}
            label="Also check messages with a moderation service"
            description={moderators.length ? undefined : 'Needs a provider with moderation.'}
            disabled={!moderators.length}
          />}
          {!state.managed && g.providerModeration && (
            <FormGroup label="Moderation service">
              <Select aria-label="Moderation service" value={g.moderationProviderId ?? ''} onChange={(e) => save.mutate((x) => ({ ...x, safeguarding: { ...x.safeguarding, moderationProviderId: e.target.value || null } }))}>
                <option value="">Choose…</option>
                {moderators.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </FormGroup>
          )}
          <Switch
            checked={g.requireModerationForChildren}
            onChange={(v) => save.mutate((x) => ({ ...x, safeguarding: { ...x.safeguarding, requireModerationForChildren: v } }))}
            label="Children only chat with AI when moderation works"
            description="Otherwise built-in answers only."
          />
        </Advanced>
      </Panel>
    </SettingsSection>
  );
}

export function BlockedContentPanel({ state }: { state: EmberAdminState }) {
  const rules = useRules();
  const [text, setText] = useState('');
  const [scope, setScope] = useState<EmberRuleScope>('children');
  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    rules.add.mutate({ text: text.trim(), scope }, { onSuccess: () => setText('') });
  };
  return (
    <SettingsSection title="Blocked words and phrases" description="Whole words only, so “ass” won’t block “class”.">
      <Panel>
        <form className="set-inline set-inline--grow" onSubmit={add}>
          <TextInput aria-label="Word or phrase" placeholder="A word or phrase" maxLength={80} value={text} onChange={(e) => setText(e.target.value)} />
          <Select aria-label="Who it applies to" value={scope} onChange={(e) => setScope(e.target.value as EmberRuleScope)}>
            <option value="children">Children</option>
            <option value="household">Everyone</option>
          </Select>
          <Button type="submit" disabled={!text.trim()} loading={rules.add.isPending}>
            Add
          </Button>
        </form>
        {state.rules.length > 0 && (
          <ul className="emb-list">
            {state.rules.map((r) => (
              <li key={r.id} className="emb-list__row">
                <span className="emb-list__main">{r.text}</span>
                <Pill tone={r.scope === 'children' ? 'accent' : 'neutral'}>{r.scope === 'children' ? 'Children' : 'Everyone'}</Pill>
                <IconButton label={`Remove ${r.text}`} onClick={() => rules.remove.mutate({ id: r.id, text: r.text })}>
                  <Trash2 size={16} />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
        <RuleTester />
      </Panel>
    </SettingsSection>
  );
}

const OUTCOME: Record<EmberRuleTestResult['outcome'], { label: string; tone: 'success' | 'warning' | 'accent' | 'danger' }> = {
  allow: { label: 'Answered', tone: 'success' },
  care: { label: 'Answered carefully', tone: 'warning' },
  support: { label: 'Support reply, not sent to AI', tone: 'accent' },
  block: { label: 'Refused', tone: 'danger' },
};

function RuleTester() {
  const rules = useRules();
  const [text, setText] = useState('');
  const [child, setChild] = useState(true);
  const result = rules.test.data;
  return (
    <div className="emb-tester">
      <div className="set-subhead">Try a message</div>
      <TextArea aria-label="Message to test" rows={2} maxLength={2000} placeholder="Type a message to see what Ember would do" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="set-buttons">
        <Switch checked={child} onChange={setChild} label="As a child" />
        <Button onClick={() => rules.test.mutate({ text, child })} disabled={!text.trim()} loading={rules.test.isPending}>
          Test
        </Button>
      </div>
      {result && (
        <p className="emb-tester__result" role="status">
          <Pill tone={OUTCOME[result.outcome].tone}>{OUTCOME[result.outcome].label}</Pill> {result.explanation}
          {result.matchedRules.length > 0 && <> Your rules: {result.matchedRules.join(', ')}.</>}
        </p>
      )}
      <p className="set-hint">Nothing typed here is saved.</p>
    </div>
  );
}

export function ToolsPanel({ state }: { state: EmberAdminState }) {
  const save = useSaveConfig();
  const c = state.config.tools;
  const smartHome = useSmartHomeOffered();
  const byGroup = new Map<EmberToolGroup, EmberAdminState['tools']>();
  for (const t of state.tools) if (t.group !== 'smarthome' || smartHome) byGroup.set(t.group, [...(byGroup.get(t.group) ?? []), t]);
  const setTool = (id: string, on: boolean) =>
    save.mutate((x) => {
      const others = x.tools.disabled.filter((d) => d !== id);
      return { ...x, tools: { ...x.tools, disabled: on ? others : [...others, id] } };
    });
  return (
    <SettingsSection
      title="Tool permissions"
    >
      <Panel>
        <Switch
          checked={c.money}
          onChange={(v) => save.mutate((x) => ({ ...x, tools: { ...x.tools, money: v } }))}
          label="Money"
          description="Grown-ups only."
        />
        {smartHome && (
          <Switch
            checked={c.smarthome}
            onChange={(v) => save.mutate((x) => ({ ...x, tools: { ...x.tools, smarthome: v } }))}
            label="Smart home"
            description="Lights, scenes and heating only."
          />
        )}
        <Advanced label="Every tool">
          {[...byGroup.entries()].map(([group, tools]) => (
            <div key={group} className="emb-toolgroup">
              <div className="set-subhead">{GROUP_LABEL[group]}</div>
              {tools.map((t) => (
                <div key={t.id} className="emb-tool">
                  <Switch
                    checked={!c.disabled.includes(t.id)}
                    disabled={(group === 'money' && !c.money) || (group === 'smarthome' && !c.smarthome)}
                    onChange={(v) => setTool(t.id, v)}
                    label={t.label}
                    description={
                      <span className="emb-tool__tags">
                        <Pill>{t.access === 'read' ? 'Looks up' : 'Changes things'}</Pill>
                        {t.confirm && <Pill tone="warning">Asks to confirm</Pill>}
                        {t.children ? <Pill tone="accent">Children too</Pill> : <Pill>Grown-ups</Pill>}
                      </span>
                    }
                  />
                </div>
              ))}
            </div>
          ))}
        </Advanced>
      </Panel>
    </SettingsSection>
  );
}
