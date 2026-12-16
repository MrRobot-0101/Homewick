/**
 * Ember's privacy note, and agreeing to it. One copy of the words (packages/shared/src/ember-disclaimer.ts), shown
 * in the guided setup and in Settings → Ember AI. Ember is switched on, and allergies and diets are shared with it,
 * only from here: the server refuses the plain switches.
 */
import { useEffect, useState } from 'react';
import { emberDietaryConsent, emberDisclaimer, type EmberAdminState, type EmberConsentState } from '@homewick/shared';
import { Button, Checkbox, Modal, Switch } from '../../ui';
import { Notice, Panel } from '../settings/components';
import { SettingsSection } from '../settings/SettingsSection';
import { useAgreeToDietary, useAgreeToEmber, useSaveConfig } from './data';

/** The note itself. */
export function EmberDisclaimerText({ hosting }: { hosting: EmberConsentState['hosting'] }) {
  const d = emberDisclaimer(hosting);
  return (
    <div className="emb-note">
      <p>{d.intro}</p>
      {d.sections.map((s) => (
        <section key={s.heading}>
          <h3 className="emb-note__heading">{s.heading}</h3>
          <ul>
            {s.points.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </section>
      ))}
      <p>
        {d.privacyLine}{' '}
        <a href={d.privacyUrl} target="_blank" rel="noreferrer noopener">
          homewick.app/privacy
        </a>
      </p>
    </div>
  );
}

/**
 * Read, tick, agree. `enable` switches Ember on as well; without it the admin is only recording that they have
 * read the note (a set-up carried over from before 0.9.2, or a note that has changed).
 */
export function EmberConsentDialog({ open, onClose, consent, enable }: { open: boolean; onClose: () => void; consent: EmberConsentState; enable: boolean }) {
  const agree = useAgreeToEmber();
  const [ticked, setTicked] = useState(false);
  useEffect(() => {
    if (open) setTicked(false);
  }, [open]);
  const d = emberDisclaimer(consent.hosting);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={enable ? d.title : 'Ember’s privacy note'}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {enable ? 'Keep Ember off' : 'Not now'}
          </Button>
          <Button variant="primary" disabled={!ticked} loading={agree.isPending} onClick={() => agree.mutate({ version: consent.disclaimerVersion, enable }, { onSuccess: onClose })}>
            {enable ? 'Switch Ember on' : 'I have read this'}
          </Button>
        </>
      }
    >
      <EmberDisclaimerText hosting={consent.hosting} />
      <Checkbox checked={ticked} onChange={setTicked} label={enable ? d.confirm : 'I have read this and agree to Ember staying on for this household'} />
      <p className="muted emb-note__small">Homewick records which admin agreed and when. It is kept on your Homewick server.</p>
    </Modal>
  );
}

export function DietaryConsentDialog({ open, onClose, consent }: { open: boolean; onClose: () => void; consent: EmberConsentState }) {
  const agree = useAgreeToDietary();
  const [ticked, setTicked] = useState(false);
  useEffect(() => {
    if (open) setTicked(false);
  }, [open]);
  const d = emberDietaryConsent();
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={d.title}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Keep it off
          </Button>
          <Button variant="primary" disabled={!ticked} loading={agree.isPending} onClick={() => agree.mutate({ version: consent.dietaryVersion }, { onSuccess: onClose })}>
            Share them with Ember
          </Button>
        </>
      }
    >
      <div className="emb-note">
        <ul>
          {d.points.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </div>
      <Checkbox checked={ticked} onChange={setTicked} label={d.confirm} />
    </Modal>
  );
}

const when = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

/** Who agreed and when, in words. */
export function consentLine(c: EmberConsentState): string {
  const r = c.record;
  if (!r) return 'Nobody has agreed yet, so Ember uses no AI.';
  if (r.kind === 'demo') return 'This is a demo: Ember’s replies are simulated and nothing is sent.';
  if (r.kind === 'existing-setup') return 'Ember was set up before this note existed. An admin has not read it yet.';
  return `${r.memberName ?? 'An admin'} agreed on ${when(r.at)} (version ${r.version}).`;
}

/**
 * The household switch. Off to on always shows the note first; on to off is one tap.
 * Used in Settings → Ember AI and in the guided setup's Ember step.
 */
export function EmberSwitch({ state }: { state: EmberAdminState }) {
  const save = useSaveConfig();
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Switch
        checked={state.config.enabled}
        onChange={(v) => (v ? setAsking(true) : save.mutate((x) => ({ ...x, enabled: false })))}
        label="Ember for this household"
        description={state.config.enabled ? consentLine(state.consent) : 'Off. You read a short privacy note before it is switched on.'}
      />
      <EmberConsentDialog open={asking} onClose={() => setAsking(false)} consent={state.consent} enable />
    </>
  );
}

/** At the top of Settings → Ember AI: a note still to read, and the record of who agreed. */
export function ConsentPanel({ state }: { state: EmberAdminState }) {
  const c = state.consent;
  const [reading, setReading] = useState(false);
  const [enabling, setEnabling] = useState(false);
  // Ember is on (built-in answers) but nobody has agreed: an AI provider would wait for this.
  const waiting = c.needed && state.config.enabled;
  if (!c.notice && !waiting && !c.record) return null;
  return (
    <SettingsSection title="Privacy note">
      {(c.notice || waiting) && (
        <Notice tone="warning" title={waiting ? 'Ember’s AI is waiting for an admin to agree' : 'Please read Ember’s privacy note'}>
          {waiting
            ? 'Ember answers from Homewick itself for now. No AI is used until an admin has read the privacy note and agreed.'
            : c.record?.kind === 'existing-setup'
              ? 'Ember carries on as you set it up. The note says what is sent to your AI provider, and what has changed in this version.'
              : 'The note has changed since an admin agreed to it.'}
        </Notice>
      )}
      <Panel>
        <p className="emb-note__record">{consentLine(c)}</p>
        <div>
          <Button onClick={() => (waiting ? setEnabling(true) : setReading(true))}>{waiting ? 'Read and agree' : 'Read the privacy note'}</Button>
        </div>
      </Panel>
      <EmberConsentDialog open={reading} onClose={() => setReading(false)} consent={c} enable={false} />
      <EmberConsentDialog open={enabling} onClose={() => setEnabling(false)} consent={c} enable />
    </SettingsSection>
  );
}

/** Settings → Ember AI → Privacy: "Let Ember see allergies and diets". On only through its own explicit yes. */
export function DietarySwitch({ state }: { state: EmberAdminState }) {
  const save = useSaveConfig();
  const [asking, setAsking] = useState(false);
  const d = state.consent.dietary;
  return (
    <>
      <Switch
        checked={state.config.privacy.shareDietary}
        onChange={(v) => (v ? setAsking(true) : save.mutate((x) => ({ ...x, privacy: { ...x.privacy, shareDietary: false } })))}
        label="Let Ember see allergies and diets"
        description={
          state.config.privacy.shareDietary && d
            ? `Health information. ${d.memberName ?? 'An admin'} agreed on ${when(d.at)}.`
            : 'Off: Ember is not told about them and reminds people to check ingredients.'
        }
        disabled={state.consent.needed}
      />
      <DietaryConsentDialog open={asking} onClose={() => setAsking(false)} consent={state.consent} />
    </>
  );
}
