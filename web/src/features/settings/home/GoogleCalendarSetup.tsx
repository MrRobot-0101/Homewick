import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CircleCheck, ExternalLink } from 'lucide-react';
import { useUpdateSettings } from '../../../lib/hooks';
import { Button, Field, TextInput, confirmDialog, toast, toastError } from '../../../ui';
import { SettingsSection } from '../SettingsSection';
import { CopyLink, FormGroup, Notice, Panel, Pill, SecretInput } from '../components';
import { REDIRECT_PROBLEM_TEXT, redirectProblem, useGoogleStatus } from './googleData';
import './home.css';

const GOOGLE_CONSOLE = 'https://console.cloud.google.com/apis/credentials';

/**
 * Settings → Integrations → Google Calendar (admins): the household's own
 * Google "OAuth client" — the two values Google issues, and the address Google
 * must be told to send people back to. Each adult then connects their own
 * account under Settings → Calendars.
 */
export function GoogleCalendarSetup({ clientId, clientSecret }: { clientId: string; clientSecret: string }) {
  const update = useUpdateSettings();
  const qc = useQueryClient();
  const status = useGoogleStatus();
  const [id, setId] = useState(clientId);
  const [secret, setSecret] = useState(clientSecret);
  // Follow the saved values (e.g. another admin changed them) unless these are mid-edit.
  const [seen, setSeen] = useState({ clientId, clientSecret });
  if (clientId !== seen.clientId || clientSecret !== seen.clientSecret) {
    if (id === seen.clientId) setId(clientId);
    if (secret === seen.clientSecret) setSecret(clientSecret);
    setSeen({ clientId, clientSecret });
  }

  const nextId = id.trim();
  const nextSecret = secret.trim();
  const configured = Boolean(clientId && clientSecret);
  const dirty = nextId !== clientId || nextSecret !== clientSecret;
  const idError = /\s/.test(nextId) ? "Client IDs don't contain spaces." : null;
  const secretError = /\s/.test(nextSecret) ? "Client secrets don't contain spaces." : null;
  const incomplete = Boolean(nextId) !== Boolean(nextSecret);
  const idHint = nextId && !idError && !nextId.endsWith('.apps.googleusercontent.com') ? 'Usually ends in .apps.googleusercontent.com' : undefined;

  const redirectUri = status.data?.redirectUri ?? '';
  const blocked = redirectUri ? redirectProblem(redirectUri) : null;

  function save(googleClientId: string, googleClientSecret: string, message: string) {
    update.mutate(
      { integrations: { googleClientId, googleClientSecret } },
      {
        onSuccess: (saved) => {
          setId(saved.integrations.googleClientId);
          setSecret(saved.integrations.googleClientSecret);
          // The Google Calendar card (Settings → Calendars) reads whether this is set up.
          qc.invalidateQueries({ queryKey: ['feeds'] });
          toast(message, 'success');
        },
        onError: toastError,
      },
    );
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!dirty || idError || secretError || incomplete) return;
    save(nextId, nextSecret, nextId ? 'Google Calendar details saved' : 'Google Calendar details removed');
  }

  async function remove() {
    const ok = await confirmDialog({
      title: 'Remove the Google Calendar details?',
      body: 'Google Calendar sync stops for everyone.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (ok) save('', '', 'Google Calendar details removed');
  }

  return (
    <SettingsSection
      title="Google Calendar"
      description="Each adult then connects in Settings → Calendars."
      actions={
        configured ? (
          <Pill tone="success" icon={<CircleCheck size={14} />}>
            Ready
          </Pill>
        ) : (
          <Pill>Not set up</Pill>
        )
      }
    >
      <Panel>
        <form className="set-form" onSubmit={submit} noValidate>
          <Field label="Client ID" hint={idHint} error={idError}>
            <TextInput value={id} onChange={(e) => setId(e.target.value)} placeholder="1234567890-abc….apps.googleusercontent.com" autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
          </Field>
          <Field label="Client secret" error={secretError ?? (incomplete ? 'Both are needed.' : null)}>
            <SecretInput value={secret} onChange={setSecret} placeholder="GOCSPX-…" />
          </Field>
          <FormGroup label="Authorised redirect URI" hint="Add this in Google exactly as shown.">
            {redirectUri ? <CopyLink url={redirectUri} label="Authorised redirect URI" /> : <span className="muted">{status.isError ? "Couldn't load — reload the page." : 'Loading…'}</span>}
          </FormGroup>
          {blocked && (
            <Notice tone="warning" title="Google won't accept this address">
              {REDIRECT_PROBLEM_TEXT[blocked]} Set PUBLIC_URL on the server.
            </Notice>
          )}
          <div className="set-buttons set-buttons--end">
            {configured && (
              <Button variant="ghost" onClick={remove} disabled={update.isPending}>
                Remove
              </Button>
            )}
            <Button type="submit" variant="primary" loading={update.isPending} disabled={!dirty || Boolean(idError) || Boolean(secretError) || incomplete}>
              Save
            </Button>
          </div>
        </form>
      </Panel>
      <p className="muted">
        <a href={GOOGLE_CONSOLE} target="_blank" rel="noopener noreferrer">
          Google Cloud console <ExternalLink size={13} aria-hidden />
        </a>{' '}
        · Web application OAuth client, Calendar API on, consent screen published. Full steps in <code>docs/INTEGRATIONS.md</code>.
      </p>
    </SettingsSection>
  );
}
