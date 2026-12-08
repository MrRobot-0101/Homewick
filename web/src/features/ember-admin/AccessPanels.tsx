/** Household access, Safeguarding, Blocked content (with the rule tester), Tool permissions. */
import { useState, type FormEvent } from 'react';
import { Lock, Trash2 } from 'lucide-react';
import type { EmberAdminState, EmberMemberAccess, EmberRuleScope, EmberRuleTestResult, EmberSafetyCategory, EmberToolGroup } from '@hearth/shared';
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
      description="Children can only use Ember once you approve them here, and always with the children's safeguards: no money, no one's location, no browsing, nothing destructive, no settings."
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
  const save = (patch: Partial<EmberMemberAccess>) =>
    set.mutate({ id: member.memberId, input: { enabled: patch.enabled ?? member.enabled, dailyMessages: patch.dailyMessages ?? member.dailyMessages, groups: patch.groups !== undefined ? patch.groups : member.groups, localOnly: patch.localOnly ?? member.localOnly } });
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
                ? `Approved${member.approvedAt ? ` on ${new Date(member.approvedAt).toLocaleDateString()}` : ''}. You can read their chats below, in Children’s chats.`
                : 'Off until you approve.'
              : member.explicit
                ? undefined
                : 'Following the household setting.'
        }
      />
      {member.enabled && (
        <Advanced label={`Limits for ${member.name}`}>
          <NumberField label="AI messages a day" hint="Empty: the household's per-person limit" nullable max={5000} value={member.dailyMessages} onChange={(v) => save({ dailyMessages: v })} />
          <Switch checked={member.localOnly} onChange={(v) => save({ localOnly: v })} label="Only local AI" description="Nothing this person types is sent to a cloud provider." />
          <FormGroup label="What Ember can help with" hint="Unselect areas Ember shouldn't touch for this person.">
            <div className="emb-chips">
              {groups.map((g) => {
                const on = member.groups === null || member.groups.includes(g);
                return (
                  <Chip
                    key={g}
                    selected={on}
                    onClick={() => {
                      const current = member.groups ?? groups;
                      const next = on ? current.filter((x) => x !== g) : [...current, g];
                      save({ groups: next.length === groups.length ? null : next });
                    }}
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
    const list = s[which].includes(c) ? s[which].filter((x) => x !== c) : [...s[which], c];
    rules.safety.mutate({ ...s, [which]: list });
  };
  const moderators = state.providers.filter((p) => state.catalog.find((c) => c.kind === p.kind)?.capabilities.moderation);
  const g = state.config.safeguarding;
  return (
    <SettingsSection
      title="Safeguarding"
      description="Ember's own checks run on every message, on what its tools read and on every reply, whichever provider answers. They can't be switched off: what you set here only adds to them."
    >
      <Panel>
        <Notice tone="info" icon={<Lock size={16} />} title="Always on">
          Sexual content involving children, grooming, weapons and dangerous instructions, threats, attempts to get round Ember's rules, and requests for keys or passwords are always refused.
          Anyone mentioning self-harm gets a kind reply with where to find help. Children are kept from sexual content, drugs, alcohol, gambling and graphic violence, and a child asking for help is
          pointed to a trusted adult and Childline. Admins can read children's chats word for word, and every grown-up is alerted when Ember stops something a child sent. Grown-ups'
          chats stay private.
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
        <FormGroup label="Restrict for everyone" hint="For example gambling, for the whole household. Learning about a subject is still answered, carefully.">
          <div className="emb-chips">
            {ADDABLE.map((c) => (
              <Chip key={c} selected={s.householdRestricted.includes(c)} onClick={() => toggle('householdRestricted', c)}>
                {CATEGORY_LABEL[c]}
              </Chip>
            ))}
          </div>
        </FormGroup>
        <Advanced label="Provider moderation">
          <Switch
            checked={g.providerModeration}
            onChange={(v) => save.mutate((x) => ({ ...x, safeguarding: { ...x.safeguarding, providerModeration: v } }))}
            label="Also check messages with a moderation service"
            description={moderators.length ? 'Adds a second check before a message reaches the AI.' : 'Needs a provider with moderation, such as OpenAI.'}
            disabled={!moderators.length}
          />
          {g.providerModeration && (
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
            description="If the moderation service can't be reached, children get built-in answers only."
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
    <SettingsSection title="Blocked words and phrases" description="Your own additions. Matching ignores capitals, accents, look-alike letters, spacing and number swaps (s3x), and only matches whole words, so “ass” won’t block “class”.">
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
                <IconButton label={`Remove ${r.text}`} onClick={() => rules.remove.mutate(r.id)}>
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
  const byGroup = new Map<EmberToolGroup, EmberAdminState['tools']>();
  for (const t of state.tools) byGroup.set(t.group, [...(byGroup.get(t.group) ?? []), t]);
  const setTool = (id: string, on: boolean) => save.mutate((x) => ({ ...x, tools: { ...x.tools, disabled: on ? x.tools.disabled.filter((d) => d !== id) : [...x.tools.disabled, id] } }));
  return (
    <SettingsSection
      title="Tool permissions"
      description="What Ember can look up and change. It always acts as the person asking, with their own permissions. Significant changes wait for that person to tap Confirm."
    >
      <Panel>
        <Switch
          checked={c.money}
          onChange={(v) => save.mutate((x) => ({ ...x, tools: { ...x.tools, money: v } }))}
          label="Money"
          description="Let Ember read budgets and log spending for grown-ups. Off by default."
        />
        <Switch
          checked={c.smarthome}
          onChange={(v) => save.mutate((x) => ({ ...x, tools: { ...x.tools, smarthome: v } }))}
          label="Smart home"
          description="Lights, scenes and heating, after confirming. Locks, alarms and garage doors are never available to Ember."
        />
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
