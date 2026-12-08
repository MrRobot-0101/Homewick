import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Send, Settings } from 'lucide-react';
import clsx from 'clsx';
import type { AssistantPrefs, Briefing } from '@hearth/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Button, Card, EmptyState, LoadingBlock, SectionTitle, Switch, TextInput, toast, toastError } from '../../ui';
import { Ember } from './Ember';
import { MarkdownLite } from './MarkdownLite';
import { assistantKeys, briefingKindNow, firstName, useAssistantStatus } from './data';
import { PersonalSettings } from './PersonalSettings';
import './settings.css';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A time field that saves once the value is a complete, valid HH:mm (and not on every keystroke). */
function TimeRow({ label, value, onCommit }: { label: string; value: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  const timer = useRef<number>();
  useEffect(() => setDraft(value), [value]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const change = (v: string) => {
    setDraft(v);
    window.clearTimeout(timer.current);
    if (HHMM.test(v) && v !== value) timer.current = window.setTimeout(() => onCommit(v), 600);
  };
  const blur = () => {
    window.clearTimeout(timer.current);
    if (HHMM.test(draft)) {
      if (draft !== value) onCommit(draft);
    } else setDraft(value);
  };

  return (
    <label className="ember-settings__time">
      <span>{label}</span>
      <TextInput type="time" value={draft} step={300} onChange={(e) => change(e.target.value)} onBlur={blur} />
    </label>
  );
}

/** Per-member Ember preferences, shown inside Settings → Ember. */
export function AssistantSettings() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { me, isAdmin } = useAuth();
  const status = useAssistantStatus();
  const available = status.data?.available === true;
  const prefsQuery = useQuery({
    queryKey: assistantKeys.prefs,
    queryFn: () => api.get<AssistantPrefs>('/api/assistant/prefs'),
    enabled: available,
  });
  const [sample, setSample] = useState<Briefing | null>(null);

  const save = useMutation({
    mutationFn: (next: AssistantPrefs) => api.put<AssistantPrefs>('/api/assistant/prefs', next),
    onMutate: async (next) => {
      await qc.cancelQueries({ queryKey: assistantKeys.prefs });
      const before = qc.getQueryData<AssistantPrefs>(assistantKeys.prefs);
      qc.setQueryData(assistantKeys.prefs, next);
      return { before };
    },
    onError: (err, _next, ctx) => {
      if (ctx?.before) qc.setQueryData(assistantKeys.prefs, ctx.before);
      toastError(err);
    },
    onSuccess: (saved) => qc.setQueryData(assistantKeys.prefs, saved),
  });

  const sendNow = useMutation({
    mutationFn: () =>
      api.post<Briefing>('/api/assistant/briefing/generate', {
        kind: briefingKindNow(),
        scope: 'me',
      }),
    onSuccess: (b) => {
      setSample(b);
      qc.setQueryData(assistantKeys.briefing('me'), b);
      toast('Briefing ready. It’s on your Today page too', 'success');
    },
    onError: toastError,
  });

  const prefs = prefsQuery.data;
  const set = (patch: Partial<AssistantPrefs>) => {
    const current = qc.getQueryData<AssistantPrefs>(assistantKeys.prefs) ?? prefs;
    if (current) save.mutate({ ...current, ...patch });
  };

  const napping = status.data?.available === false;
  const builtInOnly = available && status.data?.chat === false;
  const name = firstName(me?.name);

  return (
    <div className="ember-settings">
      <Card className="ember-settings__hello">
        <Ember size={84} mood={napping ? 'sleepy' : sendNow.isPending ? 'thinking' : sample ? 'happy' : 'idle'} />
        <div className="ember-settings__speech">
          <p className="ember-settings__hi">
            {name ? `Hello, ${name}.` : 'Hello.'} I’m {status.data?.name || 'Ember'}.
          </p>
          <p className="muted">I keep an eye on the calendar, the weather and the bins, and send you a short briefing when it’s useful.</p>
          {status.data && (
            <p className={clsx('ember-settings__status', napping ? 'is-off' : 'is-on')}>
              <span className="ember-settings__dot" />
              {napping ? 'Ember is off for you' : builtInOnly ? 'Simple answers only' : 'Chat is on'}
            </p>
          )}
        </div>
      </Card>

      {(napping || builtInOnly) && (
        <Card className="ember-settings__nap">
          <div>
            <strong>{napping ? 'Ember isn’t switched on for you' : 'Chat needs an AI provider'}</strong>
            <p className="muted">
              {napping
                ? status.data?.reason
                : isAdmin
                  ? 'Ember answers simple questions from Homewick for now. Set up an AI provider for everything else.'
                  : 'Ember answers simple questions from Homewick for now. A family admin can set up more in Settings → Ember AI.'}
            </p>
          </div>
          {isAdmin && (
            <Button variant="primary" icon={<Settings size={18} />} onClick={() => navigate('/settings/ember-admin')}>
              Ember settings
            </Button>
          )}
        </Card>
      )}

      {napping ? null : (
        <>
          <SectionTitle>Briefings</SectionTitle>
          {prefsQuery.isPending ? (
            <Card>
              <LoadingBlock label="Fetching your preferences…" />
            </Card>
          ) : !prefs ? (
            <Card>
              <EmptyState
                title="Couldn't load your Ember preferences"
                body={prefsQuery.error instanceof Error ? prefsQuery.error.message : undefined}
                action={
                  <Button onClick={() => prefsQuery.refetch()} loading={prefsQuery.isRefetching}>
                    Try again
                  </Button>
                }
              />
            </Card>
          ) : (
            <>
              <Card className="ember-settings__group">
                <div className="ember-settings__item">
                  <Switch checked={prefs.morningBriefing} onChange={(v) => set({ morningBriefing: v })} label="Morning briefing" description="The day ahead: what’s on, the weather, anything to remember" />
                  {prefs.morningBriefing && <TimeRow label="Send it at" value={prefs.morningTime} onCommit={(v) => set({ morningTime: v })} />}
                </div>
                <div className="ember-settings__item">
                  <Switch checked={prefs.eveningBriefing} onChange={(v) => set({ eveningBriefing: v })} label="Evening briefing" description="Tomorrow at a glance, so nothing catches you out" />
                  {prefs.eveningBriefing && <TimeRow label="Send it at" value={prefs.eveningTime} onCommit={(v) => set({ eveningTime: v })} />}
                </div>
                <div className="ember-settings__item">
                  <Switch checked={prefs.weeklyPreview} onChange={(v) => set({ weeklyPreview: v })} label="Weekly preview" description="A look at the week ahead, every Sunday evening" />
                </div>
                <div className="ember-settings__item">
                  <Switch
                    checked={prefs.proactiveNudges}
                    onChange={(v) => set({ proactiveNudges: v })}
                    label="Helpful nudges"
                    description="Let Ember speak up when it matters, like rain before football or two things clashing"
                  />
                </div>
              </Card>

              <Card className="ember-settings__now">
                <div className="ember-settings__now-row">
                  <div>
                    <strong>Try it out</strong>
                    <p className="muted">Ember will put together a briefing for you right now.</p>
                  </div>
                  <Button icon={<Send size={16} />} onClick={() => sendNow.mutate()} loading={sendNow.isPending}>
                    Send me a briefing now
                  </Button>
                </div>
                {sample && (
                  <div className="ember-settings__sample" aria-live="polite">
                    {sample.headline && <p className="ember-settings__headline">{sample.headline}</p>}
                    <MarkdownLite text={sample.text} />
                  </div>
                )}
              </Card>
            </>
          )}
          {status.data && <PersonalSettings status={status.data} />}
        </>
      )}
    </div>
  );
}
