/**
 * Sharing allergies and diets with Ember: each grown-up's own yes. Children's are never shared.
 * Shown in Meals → Who eats what (each person's card) and in Ember's own settings (for yourself). The words are in
 * packages/shared/src/ember-disclaimer.ts; the server decides who may agree or stop it
 * (server/src/modules/assistant/dietary-consent.ts).
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { emberDietaryConsent, type EmberDietaryPerson, type EmberDietaryState, type ID } from '@homewick/shared';
import { api } from '../../lib/api';
import { Button, Checkbox, Modal, Switch, toast, toastError } from '../../ui';
import '../ember-admin/ember-admin.css';
import { pathId } from '../../lib/apiPath';

/** Under the `assistant` topic, so the server's realtime "assistant" messages refresh it. */
export const dietarySharingKey = ['assistant', 'dietary-sharing'] as const;

export const useDietarySharing = (enabled = true) =>
  useQuery({ queryKey: dietarySharingKey, queryFn: () => api.get<EmberDietaryState>('/api/assistant/dietary-sharing'), enabled });

function useDietaryChange() {
  const qc = useQueryClient();
  const done = (state: EmberDietaryState) => qc.setQueryData(dietarySharingKey, state);
  return {
    give: useMutation({
      mutationFn: ({ memberId, version }: { memberId: ID; version: string }) =>
        api.post<EmberDietaryState>(`/api/assistant/dietary-sharing/${pathId(memberId)}`, { version, accept: true }),
      onSuccess: done,
      onError: toastError,
    }),
    stop: useMutation({
      mutationFn: (memberId: ID) => api.delete<EmberDietaryState>(`/api/assistant/dietary-sharing/${pathId(memberId)}`),
      onSuccess: (state) => {
        done(state);
        toast('Stopped. Nothing more is sent to Ember.', 'success');
      },
      onError: toastError,
    }),
  };
}

const when = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

/** The dialog: what is shared, with whom, why, that it is optional and how to stop. Only ever for yourself. */
function ConsentDialog({ state, meId, onClose }: { state: EmberDietaryState; meId: ID; onClose: () => void }) {
  const { give } = useDietaryChange();
  const [agree, setAgree] = useState(false);
  const d = emberDietaryConsent(state.hosting);
  // This page may be from before the wording changed: nobody agrees to words they have not been shown.
  const outdated = d.version !== state.version;
  return (
    <Modal
      open
      onClose={onClose}
      title={d.title}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Not now
          </Button>
          <Button variant="primary" disabled={!agree || outdated} loading={give.isPending} onClick={() => give.mutate({ memberId: meId, version: d.version }, { onSuccess: onClose })}>
            Share with Ember
          </Button>
        </>
      }
    >
      {outdated && <p role="alert">This has changed since the page was opened. Reload Homewick, then read it again.</p>}
      <div className="emb-note">
        <ul>
          {d.points.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </div>
      <Checkbox checked={agree} onChange={setAgree} label={d.confirm} />
    </Modal>
  );
}

function sharingLine(p: EmberDietaryPerson, state: EmberDietaryState): string {
  const r = p.record;
  if (p.sharing && r) return `Ember’s meal tools are told about these. You agreed on ${when(r.at)}.`;
  if (!state.allowed) return 'An admin has switched this off for the household.';
  if (r && !r.withdrawnAt) return 'Not shared any more: it needs agreeing again, as the wording or the set-up has changed.';
  return 'Off. Ember is not told, and reminds people to check ingredients.';
}

const CHILDREN = 'Children’s allergies and diets are never shared with Ember.';

/**
 * One person's line in Meals → Who eats what. Your own: a switch (off to on opens the consent dialog; on to off is one
 * tap and applies at once). A child: never shared. Someone else (only admins see others): yes or no.
 * Renders nothing when the person asking may not see it, or before Ember has been agreed to.
 */
export function DietarySharingSwitch({ memberId, meId, state }: { memberId: ID; meId: ID | undefined; state: EmberDietaryState }) {
  const { stop } = useDietaryChange();
  const [asking, setAsking] = useState(false);
  const p = state.people.find((x) => x.memberId === memberId);
  if (!p || !state.emberAgreed) return null;
  if (p.role === 'child') return <p className="muted">{CHILDREN}</p>;
  if (memberId !== meId || !meId) return <p className="muted">{p.sharing ? 'Shares their allergies and diets with Ember' : 'Allergies and diets not shared with Ember'}</p>;
  return (
    <>
      <Switch
        checked={p.sharing}
        disabled={p.sharing ? stop.isPending : !(p.canGive && state.allowed)}
        onChange={(on) => (on ? setAsking(true) : stop.mutate(memberId))}
        label="Share my allergies and diets with Ember"
        description={sharingLine(p, state)}
      />
      {asking && <ConsentDialog state={state} meId={meId} onClose={() => setAsking(false)} />}
    </>
  );
}

/** Ember's own settings: your own switch. */
export function MyDietarySharing({ meId }: { meId: ID | undefined }) {
  const q = useDietarySharing();
  if (!q.data || !meId || !q.data.emberAgreed || !q.data.people.some((p) => p.memberId === meId)) return null;
  return (
    <div className="ember-settings__item">
      <DietarySharingSwitch memberId={meId} meId={meId} state={q.data} />
    </div>
  );
}
