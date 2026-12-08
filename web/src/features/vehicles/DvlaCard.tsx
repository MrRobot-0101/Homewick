import { useState, type FormEvent } from 'react';
import { Check, KeyRound } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { Button, Card, Field, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { calls, useAct, useDvlaStatus } from './api';

/**
 * The optional DVLA look-up: with a free key from DVLA, Hearth can fill in a car's make, colour,
 * tax date and MOT date from its registration, and keep those dates up to date each week.
 * Everything works by hand without it.
 */
export function DvlaCard() {
  const { isAdmin } = useAuth();
  const status = useDvlaStatus();
  const save = useAct(calls.saveDvlaKey);
  const remove = useAct(calls.removeDvlaKey);
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('');
  const configured = status.data?.configured ?? false;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!key.trim()) return;
    save.mutate(key.trim(), {
      onSuccess: () => {
        setKey('');
        setOpen(false);
        toast('DVLA look-up is set up', 'success');
      },
      onError: toastError,
    });
  };

  const forget = async () => {
    if (!(await confirmDialog({ title: 'Remove the DVLA key?', body: 'Tax and MOT dates will stay as they are, but Homewick will stop checking them with DVLA.', confirmLabel: 'Remove', danger: true }))) return;
    remove.mutate(undefined, { onSuccess: () => toast('DVLA key removed'), onError: toastError });
  };

  return (
    <Card className="veh-dvla">
      <div className="veh-dvla__head">
        <span className="veh-dvla__icon">
          <KeyRound size={20} aria-hidden />
        </span>
        <div className="veh-dvla__titles">
          <strong>DVLA look-up</strong>
          <span>
            {configured ? (
              <>
                <Check size={14} aria-hidden /> Set up. Tax and MOT dates are checked with DVLA once a week.
              </>
            ) : (
              'Optional. Fills in a car from its registration and keeps its tax and MOT dates right.'
            )}
          </span>
        </div>
        {configured
          ? isAdmin && (
              <Button size="sm" variant="ghost" onClick={() => void forget()} loading={remove.isPending}>
                Remove
              </Button>
            )
          : !open && (
              <Button size="sm" onClick={() => setOpen(true)}>
                Set up
              </Button>
            )}
      </div>

      {!configured && open && (
        <div className="veh-dvla__body">
          <ol className="veh-steps">
            <li>
              Go to{' '}
              <a href="https://developer-portal.driver-vehicle-licensing.api.gov.uk/apis/vehicle-enquiry-service/vehicle-enquiry-service-description.html" target="_blank" rel="noopener noreferrer">
                DVLA's Vehicle Enquiry Service page
              </a>{' '}
              and choose “Register for an API key”. It is free.
            </li>
            <li>Fill in the short form (your name, email and what it is for — “personal use, checking my own vehicles” is fine).</li>
            <li>DVLA emails you the key, usually within a day or so. It is a long string of letters and numbers.</li>
            <li>{isAdmin ? 'Paste it in below.' : 'Ask whoever runs Homewick in your house to paste it in here.'}</li>
          </ol>
          {isAdmin ? (
            <form className="veh-dvla__form" onSubmit={submit}>
              <Field label="DVLA key" hint="Kept on your Homewick server and only ever sent to DVLA.">
                <TextInput value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" spellCheck={false} placeholder="Paste the key from DVLA's email" />
              </Field>
              <div className="veh-row-actions">
                <Button variant="ghost" onClick={() => setOpen(false)}>
                  Not now
                </Button>
                <Button variant="primary" type="submit" loading={save.isPending} disabled={!key.trim()}>
                  Save key
                </Button>
              </div>
            </form>
          ) : (
            <div className="veh-row-actions">
              <Button variant="ghost" onClick={() => setOpen(false)}>
                Close
              </Button>
            </div>
          )}
          <p className="veh-footnote">Without a key everything still works — you just type the dates in yourself.</p>
        </div>
      )}
    </Card>
  );
}
