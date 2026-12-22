import { useState, type FormEvent } from 'react';
import { Check, KeyRound } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { PlusButton } from '../../lib/licence';
import { Button, Card, Field, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { calls, useAct, useDvlaStatus } from './api';

/**
 * The optional DVLA look-up: with a free key from DVLA, Homewick can fill in a car's make, colour,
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
    if (!(await confirmDialog({ title: 'Remove the DVLA key?', body: 'Tax and MOT dates stop updating.', confirmLabel: 'Remove', danger: true }))) return;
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
                <Check size={14} aria-hidden /> Set up.
              </>
            ) : (
              'Tax and MOT dates from the registration.'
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
              <PlusButton feature="vehicles.manage" size="sm" onClick={() => setOpen(true)}>
                Set up
              </PlusButton>
            )}
      </div>

      {!configured && open && (
        <div className="veh-dvla__body">
          <p className="veh-footnote">
            <a href="https://developer-portal.driver-vehicle-licensing.api.gov.uk/apis/vehicle-enquiry-service/vehicle-enquiry-service-description.html" target="_blank" rel="noopener noreferrer">
              Get a free DVLA key
            </a>
            {isAdmin ? null : ', then ask an admin to add it.'}
          </p>
          {isAdmin ? (
            <form className="veh-dvla__form" onSubmit={submit}>
              <Field label="DVLA key">
                <TextInput value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" spellCheck={false} placeholder="Paste the key" />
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
        </div>
      )}
    </Card>
  );
}
