import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { CircleCheck, ExternalLink, Plus, Rss, Trash2 } from 'lucide-react';
import type { HouseholdSettings, IntegrationSettings } from '@homewick/shared';
import { useUpdateSettings } from '../../lib/hooks';
import { Button, EmptyState, Field, IconButton, LoadingBlock, Switch, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { SettingsSection } from './SettingsSection';
import { ErrorNote, Notice, Panel, Pill, SecretInput } from './components';
import { useSettingsQuery } from './HouseholdSection';
import { GoogleCalendarSetup } from './home/GoogleCalendarSetup';
import { IntegrationHealthList } from '../admin/IntegrationHealthList';
import { ProvidersPanel, useProviders } from './ProvidersPanel';
import { isRefusal } from '../../lib/api';

/** Outside services: data providers, Ticketmaster, Anthropic, Google Calendar and deal feeds. Admins only (the shell enforces that). */
export function IntegrationsSection() {
  const settings = useSettingsQuery();
  const providers = useProviders();
  const ticketmaster = providers.data?.providers.find((p) => p.id === 'ticketmaster');
  if (settings.isLoading) return <LoadingBlock />;
  if (!settings.data || isRefusal(settings.error)) return <ErrorNote message={settings.error?.message} onRetry={() => settings.refetch()} />;
  const s = settings.data;
  const cloud = s.integrationStatus.providedByCloud;
  return (
    <>
      <IntegrationHealthList />
      <ProvidersPanel />
      {/* Homewick Cloud fetches event and offer listings centrally and runs Ember through its own AI gateway:
          a Cloud household has no Ticketmaster or Anthropic key to add. */}
      {!cloud && (
        <>
          <KeyPanel
            title="Ticketmaster"
            notice={ticketmaster && ticketmaster.state !== 'active' && ticketmaster.state !== 'needs-setup' ? ticketmaster.stateMessage : null}
            field="ticketmasterApiKey"
            configured={s.integrationStatus.ticketmaster}
            current={s.integrations.ticketmasterApiKey}
            unlocks="Local events in Discover."
            how={
              <a href="https://developer.ticketmaster.com" target="_blank" rel="noopener noreferrer">
                developer.ticketmaster.com <ExternalLink size={13} aria-hidden />
              </a>
            }
            placeholder="Consumer key"
            note="Event pictures load straight from Ticketmaster’s picture servers, which can see your home’s internet address. You can hide them under Event and deal pictures."
          />
          <KeyPanel
            title="Anthropic"
            field="anthropicApiKey"
            configured={s.integrationStatus.ai}
            current={s.integrations.anthropicApiKey}
            unlocks="Powers Ember. More options in Settings → Ember AI."
            how={
              <a href="https://console.anthropic.com" target="_blank" rel="noopener noreferrer">
                console.anthropic.com <ExternalLink size={13} aria-hidden />
              </a>
            }
            placeholder="sk-ant-…"
          />
        </>
      )}
      <GoogleCalendarSetup clientId={s.integrations.googleClientId} clientSecret={s.integrations.googleClientSecret} />
      <DealFeedsPanel settings={s} />
      <OutsidePicturesPanel settings={s} />
    </>
  );
}

/* ───────── One API key ───────── */

function KeyPanel({
  title,
  field,
  configured,
  current,
  unlocks,
  how,
  placeholder,
  notice,
  note,
}: {
  notice?: string | null;
  /** A short privacy note, under the key box. */
  note?: string;
  title: string;
  field: keyof Pick<IntegrationSettings, 'ticketmasterApiKey' | 'anthropicApiKey'>;
  configured: boolean;
  current: string;
  unlocks: string;
  how: ReactNode;
  placeholder: string;
}) {
  const update = useUpdateSettings();
  const [value, setValue] = useState(current);
  // Follow the saved key (e.g. another admin changed it) unless this one is mid-edit.
  const [seen, setSeen] = useState(current);
  if (current !== seen) {
    if (value === seen) setValue(current);
    setSeen(current);
  }

  const trimmed = value.trim();
  const dirty = trimmed !== current;
  const error = /\s/.test(trimmed) ? "Keys don't contain spaces." : null;

  function save(next: string, message: string) {
    update.mutate(
      { integrations: { [field]: next } },
      {
        onSuccess: (saved) => {
          setValue(saved.integrations[field]);
          // The server falls back to a key from its own environment when none is saved here.
          if (!next && saved.integrations[field]) toast(`Still using the ${title} key set on the server`, 'info');
          else toast(message, 'success');
        },
        onError: toastError,
      },
    );
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!dirty || error) return;
    save(trimmed, trimmed ? `${title} key saved` : `${title} key removed`);
  }

  async function remove() {
    const ok = await confirmDialog({ title: `Remove the ${title} key?`, confirmLabel: 'Remove key', danger: true });
    if (ok) save('', `${title} key removed`);
  }

  return (
    <SettingsSection
      title={title}
      description={unlocks}
      actions={
        configured ? (
          <Pill tone="success" icon={<CircleCheck size={14} />}>
            Connected
          </Pill>
        ) : (
          <Pill>Not set up</Pill>
        )
      }
    >
      <Panel>
        {notice && (
          <Notice tone="warning" title="Not running on this server">
            {notice}
          </Notice>
        )}
        <form className="set-form" onSubmit={submit} noValidate>
          <Field label="API key" hint={how} error={error}>
            <SecretInput value={value} onChange={setValue} placeholder={placeholder} />
          </Field>
          {note && <Notice>{note}</Notice>}
          <div className="set-buttons set-buttons--end">
            {current && (
              <Button variant="ghost" onClick={remove} disabled={update.isPending}>
                Remove key
              </Button>
            )}
            <Button type="submit" variant="primary" loading={update.isPending} disabled={!dirty || Boolean(error)}>
              Save key
            </Button>
          </div>
        </form>
      </Panel>
    </SettingsSection>
  );
}

/* ───────── Deal feeds ───────── */

/** Tidy a typed feed address; returns an error message when it can't be used. */
function parseFeedUrl(input: string, existing: string[]): { url: string } | { error: string } {
  const raw = input.trim();
  if (!raw) return { error: 'Paste the address of a feed.' };
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:/i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return { error: "That doesn't look like a web address." };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { error: 'The address needs to start with https:// or http://.' };
  if (!url.hostname.includes('.') && url.hostname !== 'localhost') return { error: "That doesn't look like a web address." };
  if (url.username || url.password) return { error: "Addresses with a username or password in them aren't supported." };
  const href = url.toString();
  if (existing.some((e) => e.replace(/\/$/, '').toLowerCase() === href.replace(/\/$/, '').toLowerCase())) return { error: 'That feed is already on the list.' };
  return { url: href };
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function DealFeedsPanel({ settings }: { settings: HouseholdSettings }) {
  const update = useUpdateSettings();
  const feeds = settings.integrations.dealFeeds;
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setError(null), [input]);

  function saveFeeds(next: string[], message: string, after?: () => void) {
    update.mutate(
      { integrations: { dealFeeds: next } },
      {
        onSuccess: () => {
          toast(message, 'success');
          after?.();
        },
        onError: toastError,
      },
    );
  }

  function add(e: FormEvent) {
    e.preventDefault();
    const parsed = parseFeedUrl(input, feeds);
    if ('error' in parsed) {
      setError(parsed.error);
      return;
    }
    saveFeeds([...feeds, parsed.url], 'Feed added', () => setInput(''));
  }

  async function remove(url: string) {
    const ok = await confirmDialog({ title: 'Remove this feed?', body: hostOf(url), confirmLabel: 'Remove', danger: true });
    if (ok) saveFeeds(feeds.filter((f) => f !== url), 'Feed removed');
  }

  return (
    <SettingsSection
      title="Deal feeds"
      description="RSS or Atom feeds, shown in Discover."
      actions={feeds.length > 0 ? <Pill tone="success">{feeds.length === 1 ? '1 feed' : `${feeds.length} feeds`}</Pill> : <Pill>None yet</Pill>}
    >
      <Panel>
        {feeds.length === 0 ? (
          <EmptyState icon={<Rss size={36} />} title="No feeds yet" />
        ) : (
          <ul className="set-rows">
            {feeds.map((url) => (
              <li key={url} className="set-row">
                <span className="set-row__icon">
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
                  <IconButton label={`Remove ${hostOf(url)}`} disabled={update.isPending} onClick={() => remove(url)}>
                    <Trash2 size={18} />
                  </IconButton>
                </div>
              </li>
            ))}
          </ul>
        )}
        <form className="set-form" onSubmit={add} noValidate>
          <Field label="Add a feed" error={error}>
            <span className="set-inline set-inline--grow">
              <TextInput type="url" inputMode="url" value={input} onChange={(e) => setInput(e.target.value)} placeholder="https://example.com/deals/feed" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
              <Button type="submit" variant="primary" icon={<Plus size={18} />} loading={update.isPending} disabled={!input.trim()}>
                Add
              </Button>
            </span>
          </Field>
          <Notice>Deal pictures load straight from the website that hosts them, which can see your home’s internet address. You can hide them under Event and deal pictures.</Notice>
        </form>
      </Panel>
    </SettingsSection>
  );
}

/* ───────── Pictures from outside websites ───────── */

export function OutsidePicturesPanel({ settings }: { settings: HouseholdSettings }) {
  const update = useUpdateSettings();
  return (
    <SettingsSection title="Event and deal pictures">
      <Panel>
        <Switch
          checked={!settings.hideOutsidePictures}
          disabled={update.isPending}
          onChange={(show) =>
            update.mutate(
              { hideOutsidePictures: !show },
              { onSuccess: () => toast(show ? 'Pictures are shown' : 'Pictures are hidden', 'success'), onError: toastError },
            )
          }
          label="Show pictures from outside websites"
          description="Off: cards in Discover show an icon instead, on everyone’s phone. Wall displays never show these pictures."
        />
      </Panel>
    </SettingsSection>
  );
}
