import { CircleArrowUp, ExternalLink, ShieldCheck, X } from 'lucide-react';
import type { AvailableUpdate } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { safeHref } from '../../lib/safeLink';
import { Button, Card, IconButton, toast } from '../../ui';
import { useOnboarding } from '../onboarding/api';
import { UPDATE_CHECK_PRIVACY, useCloseUpdate, useSetUpdateCheck, useUpdateCheck } from './updateCheck';
import './admin.css';

export const SECURITY_WORDS: Record<AvailableUpdate['security'], string> = {
  yes: 'Updating fixes a security problem, so please do it soon.',
  no: 'Updating brings no security fixes for the version you run.',
  unknown: "See what's new to find out whether it fixes a security problem.",
};

/** What changed, whether it is a security fix and how to get it. `summary` is text from outside: only ever shown as text. */
export function UpdateDetails({ update, running }: { update: AvailableUpdate; running: string }) {
  return (
    <>
      <span className="muted">
        This server runs {running}. {SECURITY_WORDS[update.security]}
      </span>
      {update.summary && <span className="muted">{update.summary}</span>}
      {update.command && (
        <>
          <span className="muted">To update, run this on the server, in the folder that holds compose.yaml:</span>
          <code className="adm-update__command">{update.command}</code>
          <span className="muted">If HOMEWICK_TAG in your .env file names a version, change it first.</span>
        </>
      )}
      <span className="adm-update__links">
        <a href={safeHref(update.notesUrl)} target="_blank" rel="noopener noreferrer">
          What's new <ExternalLink size={12} aria-hidden />
        </a>
        <a href={safeHref(update.guideUrl)} target="_blank" rel="noopener noreferrer">
          How to update <ExternalLink size={12} aria-hidden />
        </a>
      </span>
    </>
  );
}

export function UpdateView({ update, running, busy, onClose }: { update: AvailableUpdate; running: string; busy: boolean; onClose: () => void }) {
  return (
    <Card className="adm-update adm-update--tall">
      <span className="adm-update__icon" aria-hidden>
        {update.security === 'yes' ? <ShieldCheck size={20} /> : <CircleArrowUp size={20} />}
      </span>
      <div className="adm-update__main">
        <strong>
          Homewick {update.version} is available{update.security === 'yes' ? ': security fix' : ''}
        </strong>
        <UpdateDetails update={update} running={running} />
      </div>
      <IconButton label="Close" size="sm" disabled={busy} onClick={onClose}>
        <X size={18} />
      </IconButton>
    </Card>
  );
}

export function OfferView({ busy, onAnswer }: { busy: boolean; onAnswer: (enabled: boolean) => void }) {
  return (
    <Card className="adm-update adm-update--tall">
      <span className="adm-update__icon" aria-hidden>
        <CircleArrowUp size={20} />
      </span>
      <div className="adm-update__main">
        <strong>Would you like to know when there is a new version?</strong>
        <span className="muted">Admins would see a card here when there is an update or a security fix. {UPDATE_CHECK_PRIVACY}</span>
        <span className="adm-buttons">
          <Button size="sm" variant="primary" disabled={busy} onClick={() => onAnswer(true)}>
            Yes, tell me
          </Button>
          <Button size="sm" disabled={busy} onClick={() => onAnswer(false)}>
            No thanks
          </Button>
        </span>
      </div>
    </Card>
  );
}

/**
 * On Today, for admins only (a wall display never shows Today, and the server refuses it and children): a newer
 * version of Homewick, or, once, the question whether to look for one. The question waits until setting up is done.
 */
export function AvailableUpdateCard() {
  const { isAdmin } = useAuth();
  const s = useUpdateCheck(isAdmin).data;
  const setup = useOnboarding(isAdmin && Boolean(s?.offer)).data;
  const set = useSetUpdateCheck();
  const close = useCloseUpdate();
  if (!isAdmin || !s?.available) return null;
  const update = s.update;
  if (update && !s.closed) return <UpdateView update={update} running={s.running} busy={close.isPending} onClose={() => close.mutate(update.version)} />;
  if (!s.offer || !setup?.finished || setup.checklist) return null;
  return <OfferView busy={set.isPending} onAnswer={(enabled) => set.mutate(enabled, { onSuccess: () => toast(`${enabled ? 'Switched on' : 'Left off'}. Change it any time in Settings, under About Homewick.`) })} />;
}
