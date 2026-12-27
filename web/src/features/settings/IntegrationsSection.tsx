import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { CalendarDays, CircleAlert, House, KeyRound, MapPinned, Plus, Rss, Tag, Ticket, Trash2, type LucideIcon } from 'lucide-react';
import type { ConnectionState, HouseholdConnection, HouseholdSettings, IntegrationsView, LookupId, OptionalSource, OptionalSourceId } from '@homewick/shared';
import { isRefusal } from '../../lib/api';
import { useUpdateSettings } from '../../lib/hooks';
import { Button, Field, IconButton, LoadingBlock, Switch, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { useSettingsQuery } from './HouseholdSection';
import { SettingsSection } from './SettingsSection';
import { ErrorNote, Notice, Panel, Pill, type Tone } from './components';
import { useIntegrationActions, useIntegrations } from './integrations';

/**
 * Settings → Integrations (admins; the shell enforces that): what this household can connect and choose. The server
 * sends only what is on offer here, so there is nothing to hide: a part with nothing in it is not shown.
 */
export function IntegrationsSection() {
  const q = useIntegrations();
  if (q.isLoading) return <LoadingBlock />;
  if (!q.data || isRefusal(q.error)) return <ErrorNote message={q.error?.message} onRetry={() => q.refetch()} />;
  const v = q.data;
  return (
    <>
      <Issues view={v} />
      {v.connections.length > 0 && (
        <SettingsSection title="Connected services">
          <Panel>
            <ul className="set-rows">
              {v.connections.map((c) => (
                <ConnectionRow key={c.id} c={c} />
              ))}
            </ul>
          </Panel>
        </SettingsSection>
      )}
      {v.sources.length > 0 && (
        <SettingsSection title="Optional sources" description="More things to do and offers, in Discover.">
          {v.sources.map((s) => (s.kind === 'addresses' ? <AddressSource key={s.id} s={s} /> : null))}
          {v.sources.some((s) => s.kind === 'switch') && <SwitchSources sources={v.sources.filter((s) => s.kind === 'switch')} />}
        </SettingsSection>
      )}
      <Privacy view={v} />
      {v.savedKeys.length > 0 && <SavedKeys keys={v.savedKeys} />}
      <p className="muted int-links">
        <Link to="/settings/about/sources">Sources and acknowledgements</Link>
        {v.diagnostics && (
          <>
            {' · '}
            <Link to="/settings/integrations/diagnostics">Server diagnostics</Link>
          </>
        )}
      </p>
    </>
  );
}

/* ───────── What needs attention ───────── */

function Issues({ view }: { view: IntegrationsView }) {
  if (!view.issues.length) return null;
  return (
    <div className="int-issues" role="status">
      {view.issues.map((i) => (
        <Notice key={i.id} tone="warning">
          {i.message}
          {i.action && (
            <>
              {' '}
              <Link to={i.action.to}>{i.action.label}</Link>
            </>
          )}
        </Notice>
      ))}
    </div>
  );
}

const STATE: Record<ConnectionState, { label: string; tone: Tone }> = {
  connected: { label: 'Connected', tone: 'success' },
  'not-connected': { label: 'Not connected', tone: 'neutral' },
  attention: { label: 'Needs attention', tone: 'warning' },
  unavailable: { label: 'Temporarily unavailable', tone: 'warning' },
};

/* ───────── Connections ───────── */

const CONNECTION_ICON: Record<HouseholdConnection['id'], LucideIcon> = { 'google-calendar': CalendarDays, 'home-assistant': House };
const CONNECTION_ACTION: Record<ConnectionState, string> = { connected: 'Manage', 'not-connected': 'Connect', attention: 'Reconnect', unavailable: 'Manage' };

function ConnectionRow({ c }: { c: HouseholdConnection }) {
  const Icon = CONNECTION_ICON[c.id];
  const action = CONNECTION_ACTION[c.state];
  return (
    <li className="set-row">
      <span className="set-row__icon" aria-hidden>
        <Icon size={20} />
      </span>
      <div className="set-row__main">
        <div className="set-row__title">
          <span>{c.name}</span>
          {c.state !== 'not-connected' && <Pill tone={STATE[c.state].tone}>{STATE[c.state].label}</Pill>}
        </div>
        {c.detail && (
          <div className="set-row__meta">
            <span className="set-meta int-detail">{c.detail}</span>
          </div>
        )}
      </div>
      <div className="set-row__actions int-action">
        <Link className={`h-btn h-btn--sm ${c.state === 'connected' ? 'h-btn--ghost' : 'h-btn--secondary'}`} to={c.to} aria-label={`${action} ${c.name}`}>
          <span>{action}</span>
        </Link>
      </div>
    </li>
  );
}

/* ───────── Sources with a switch ───────── */

const SOURCE_ICON: Record<OptionalSourceId, LucideIcon> = { 'community-calendars': CalendarDays, 'deal-feeds': Tag, 'nearby-places': MapPinned, ticketmaster: Ticket, skiddle: Ticket, awin: Tag };

function SwitchSources({ sources }: { sources: OptionalSource[] }) {
  const { source } = useIntegrationActions();
  return (
    <Panel>
      <ul className="set-rows">
        {sources.map((s) => {
          const Icon = SOURCE_ICON[s.id];
          return (
            <li key={s.id} className="set-row">
              <span className="set-row__icon" aria-hidden>
                <Icon size={20} />
              </span>
              <div className="set-row__main">
                <Switch
                  checked={s.on}
                  disabled={source.isPending && source.variables?.id === s.id}
                  onChange={(on) => source.mutate({ id: s.id, patch: { on } }, { onSuccess: () => toast(`${s.name} switched ${on ? 'on' : 'off'}`, 'success') })}
                  label={s.name}
                  description={s.state === 'unavailable' ? `${s.description} Temporarily unavailable.` : s.description}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

/* ───────── Sources the household adds itself ───────── */

const ADDRESS_WORDS: Partial<Record<OptionalSourceId, { add: string; label: string; placeholder: string; note?: string }>> = {
  'community-calendars': { add: 'Add calendar', label: 'Calendar address', placeholder: 'https://example.org/events.ics' },
  'deal-feeds': { add: 'Add feed', label: 'Feed address', placeholder: 'https://example.com/deals/feed', note: 'Pictures load straight from the website, which can see your home’s internet address. You can hide them below.' },
};

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** Tidy a typed address; returns an error in words when it can't be used. The server checks it again. */
export function parseAddress(input: string, existing: string[]): { url: string } | { error: string } {
  const raw = input.trim().replace(/^webcals?:\/\//i, 'https://');
  if (!raw) return { error: 'Paste an address first.' };
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:/i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return { error: "That doesn't look like a web address." };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { error: 'The address needs to start with https://.' };
  if (!url.hostname.includes('.')) return { error: "That doesn't look like a web address." };
  if (url.username || url.password) return { error: "Addresses with a username or password in them can't be used." };
  const href = url.toString();
  const same = (a: string) => a.replace(/\/$/, '').toLowerCase();
  if (existing.some((e) => same(e) === same(href))) return { error: 'That one is already on the list.' };
  return { url: href };
}

function AddressSource({ s }: { s: OptionalSource }) {
  const { source } = useIntegrationActions();
  const words = ADDRESS_WORDS[s.id]!;
  const [adding, setAdding] = useState(false);
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const Icon = SOURCE_ICON[s.id];
  // An earlier version had a switch for the calendars. Off stays off until someone says otherwise.
  const off = s.addresses.length > 0 && !s.on;

  const save = (addresses: string[], message: string, after?: () => void) =>
    source.mutate(
      { id: s.id, patch: { addresses } },
      {
        onSuccess: () => {
          toast(message, 'success');
          after?.();
        },
      },
    );

  function add(e: FormEvent) {
    e.preventDefault();
    const parsed = parseAddress(input, s.addresses);
    if ('error' in parsed) return setError(parsed.error);
    save([...s.addresses, parsed.url], 'Added', () => {
      setInput('');
      setAdding(false);
    });
  }

  async function remove(url: string) {
    if (await confirmDialog({ title: `Remove ${hostOf(url)}?`, confirmLabel: 'Remove', danger: true })) save(s.addresses.filter((a) => a !== url), 'Removed');
  }

  return (
    <Panel>
      <div className="set-row">
        <span className="set-row__icon" aria-hidden>
          <Icon size={20} />
        </span>
        <div className="set-row__main">
          <div className="set-row__title">
            <span>{s.name}</span>
            {s.state === 'attention' && <Pill tone="warning">Needs attention</Pill>}
            {off && <Pill>Switched off</Pill>}
          </div>
          <div className="set-row__meta">
            <span className="set-meta int-detail">{s.description}</span>
          </div>
        </div>
        {off && s.canAdd && (
          <div className="set-row__actions">
            <Button size="sm" loading={source.isPending} onClick={() => source.mutate({ id: s.id, patch: { on: true } }, { onSuccess: () => toast(`${s.name} switched on`, 'success') })}>
              Switch on
            </Button>
          </div>
        )}
      </div>
      {s.addresses.length > 0 && (
        <ul className="set-rows int-addresses" aria-label={s.name}>
          {s.addresses.map((url) => (
            <li key={url} className="set-row">
              <span className="set-row__icon" aria-hidden>
                <Rss size={18} />
              </span>
              <div className="set-row__main">
                <div className="set-row__title">
                  <span>{hostOf(url)}</span>
                </div>
                <div className="set-row__meta">
                  <span className="set-meta set-meta--url">{url}</span>
                </div>
              </div>
              <div className="set-row__actions">
                <IconButton label={`Remove ${hostOf(url)}`} disabled={source.isPending} onClick={() => void remove(url)}>
                  <Trash2 size={18} />
                </IconButton>
              </div>
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <form className="set-form" onSubmit={add} noValidate>
          <Field label={words.label} error={error} hint={words.note}>
            <TextInput
              type="url"
              inputMode="url"
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                setError(null);
              }}
              placeholder={words.placeholder}
              autoFocus
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
            />
          </Field>
          <div className="set-buttons set-buttons--end">
            <Button variant="ghost" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={source.isPending} disabled={!input.trim()}>
              Add
            </Button>
          </div>
        </form>
      ) : (
        s.canAdd && (
          <div className="set-buttons">
            <Button size="sm" icon={<Plus size={18} />} onClick={() => setAdding(true)}>
              {words.add}
            </Button>
          </div>
        )
      )}
    </Panel>
  );
}

/* ───────── Privacy and preferences ───────── */

const LOOKUP_WORDS: Record<LookupId, { label: string; description: string }> = {
  weather: { label: 'Weather forecast', description: 'Uses your home’s location, rounded to about 1 km.' },
  maps: { label: 'Maps', description: 'Shows a map when you choose a place. The map service sees the area shown, not who is looking.' },
  'place-search': { label: 'Address and postcode search', description: 'Sends the words you search for, or the spot you tap on the map. Never who is searching.' },
  'bank-holidays': { label: 'Bank holidays', description: 'From GOV.UK. Nothing about your home is sent.' },
};

function Privacy({ view }: { view: IntegrationsView }) {
  const settings = useSettingsQuery().data;
  const { lookup } = useIntegrationActions();
  if (!view.lookups.length && !view.pictures) return null;
  return (
    <SettingsSection title="Privacy and preferences" description="What Homewick may look up online for your home.">
      <Panel>
        <ul className="set-rows">
          {view.pictures && settings && (
            <li className="set-row">
              <div className="set-row__main">
                <OutsidePictures settings={settings} />
              </div>
            </li>
          )}
          {view.lookups.map((l) => (
            <li key={l.id} className="set-row">
              <div className="set-row__main">
                <Switch
                  checked={l.on}
                  disabled={lookup.isPending && lookup.variables?.id === l.id}
                  onChange={(on) => lookup.mutate({ id: l.id, on }, { onSuccess: () => toast(`${LOOKUP_WORDS[l.id].label} switched ${on ? 'on' : 'off'}`, 'success') })}
                  label={LOOKUP_WORDS[l.id].label}
                  description={LOOKUP_WORDS[l.id].description}
                />
              </div>
            </li>
          ))}
        </ul>
      </Panel>
    </SettingsSection>
  );
}

export function OutsidePictures({ settings }: { settings: HouseholdSettings }) {
  const update = useUpdateSettings();
  return (
    <Switch
      checked={!settings.hideOutsidePictures}
      disabled={update.isPending}
      onChange={(show) =>
        update.mutate({ hideOutsidePictures: !show }, { onSuccess: () => toast(show ? 'Pictures are shown' : 'Pictures are hidden', 'success'), onError: toastError })
      }
      label="Show pictures from outside websites"
      description="On event and offer cards. Those websites can see your home’s internet address. Wall displays never show these pictures."
    />
  );
}

/* ───────── Keys saved by an earlier version ───────── */

function SavedKeys({ keys }: { keys: IntegrationsView['savedKeys'] }) {
  const { removeKey } = useIntegrationActions();
  async function remove(k: IntegrationsView['savedKeys'][number]) {
    const ok = await confirmDialog({
      title: `Remove the saved ${k.name} key?`,
      body: k.reconnect
        ? 'Your server has a different Google client. Without this one, everyone will have to connect Google Calendar again.'
        : k.onServer ? 'Homewick will use the one set on your server instead.' : `${k.name} will stop working, because your server has no key of its own.`,
      confirmLabel: 'Remove key',
      danger: true,
    });
    if (ok) removeKey.mutate(k.id, { onSuccess: () => toast('Key removed', 'success') });
  }
  return (
    <SettingsSection title="Saved keys" description="Added in an earlier version, and still working. New keys are now set where Homewick is installed.">
      <Panel>
        <ul className="set-rows">
          {keys.map((k) => (
            <li key={k.id} className="set-row">
              <span className="set-row__icon" aria-hidden>
                {k.onServer && !k.reconnect ? <KeyRound size={20} /> : <CircleAlert size={20} />}
              </span>
              <div className="set-row__main">
                <div className="set-row__title">
                  <span>{k.name}</span>
                </div>
                <div className="set-row__meta">
                  <span className="set-meta int-detail">{k.reconnect ? 'Your server has a different Google client. If you remove this one, everyone connects Google Calendar again.' : k.onServer ? 'Your server has its own key too, so this one can go.' : 'Set it on your server before you remove it here.'}</span>
                </div>
              </div>
              <div className="set-row__actions">
                <Button size="sm" variant="ghost" disabled={removeKey.isPending} onClick={() => void remove(k)}>
                  Remove
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </Panel>
    </SettingsSection>
  );
}
