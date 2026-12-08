import { useEffect, useState, type FormEvent } from 'react';
import { Lock, MapPin, Pencil, Phone, Plus } from 'lucide-react';
import { PLACEHOLDERS, type HouseDisplayAddress, type HouseEmergencyNumber, type HousePlace } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { Button, Card, EmptyState, IconButton, LoadingBlock, Modal, SectionTitle, Switch, confirmDialog } from '../../ui';
import { houseApi, useAct, useEmergency, useHouseSettings } from './api';
import { looksPrivate, telHref } from './format';
import { HousePage, LoadError, MoreDetails, NotesField, SelectField, SheetFooter, TextField, useFields } from './parts';

/**
 * The "only grown-ups" switch. On a new line it follows the label until the adult flips it: a label
 * that sounds private (alarm, code, key, safe, password, PIN) starts hidden, and says why.
 */
function GrownUpsSwitch({ isNew, label, value, onChange, description }: { isNew: boolean; label: string; value: boolean; onChange: (v: boolean) => void; description: string }) {
  const [touched, setTouched] = useState(false);
  const auto = isNew && !touched && looksPrivate(label);
  useEffect(() => {
    if (isNew && !touched) onChange(looksPrivate(label));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isNew, touched, label]);
  return (
    <Switch
      checked={value}
      onChange={(v) => {
        setTouched(true);
        onChange(v);
      }}
      label="Only grown-ups can see this"
      description={auto ? 'Switched on because this sounds private — children and the wall display will not see it. Switch off to show everyone.' : description}
    />
  );
}

function NumberSheet({ target, onClose }: { target: { number?: HouseEmergencyNumber } | null; onClose: () => void }) {
  const n = target?.number;
  const { run, busy } = useAct();
  const [f, set, setAll] = useFields({ label: '', number: '', note: '', adultsOnly: false as boolean });
  useEffect(() => {
    if (target) setAll({ label: n?.label ?? '', number: n?.number ?? '', note: n?.note ?? '', adultsOnly: n?.adultsOnly ?? false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(target), n?.id]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const input = { label: f.label.trim(), number: f.number.trim(), note: f.note.trim(), adultsOnly: f.adultsOnly };
    if (await run(() => (n ? houseApi.updateNumber(n.id, input) : houseApi.createNumber(input)), 'Saved')) onClose();
  };
  const remove = async () => {
    if (!n) return;
    if (!(await confirmDialog({ title: `Remove “${n.label}”?`, confirmLabel: 'Remove', danger: true }))) return;
    if (await run(() => houseApi.deleteNumber(n.id), 'Removed')) onClose();
  };
  return (
    <Modal open={Boolean(target)} onClose={onClose} title={n ? n.label : 'Add a number'} footer={<SheetFooter formId="house-number-form" saving={busy} onCancel={onClose} onDelete={n ? () => void remove() : undefined} />}>
      <form id="house-number-form" className="house-form" onSubmit={(e) => void submit(e)}>
        <TextField label="Who is it?" value={f.label} onChange={set('label')} placeholder="Water supplier" required maxLength={80} autoFocus={!n} />
        <TextField label="Number" value={f.number} onChange={set('number')} type="tel" placeholder="0800 …" maxLength={40} autoFocus={Boolean(n && !n.number)} />
        <NotesField label="When to ring" value={f.note} onChange={set('note')} rows={2} placeholder="Policy number, what to say…" />
        <GrownUpsSwitch key={target ? (n?.id ?? 'new') : 'closed'} isNew={!n} label={f.label} value={f.adultsOnly} onChange={set('adultsOnly')} description="Hidden from children and the wall display." />
      </form>
    </Modal>
  );
}

function PlaceSheet({ target, onClose }: { target: { place?: HousePlace } | null; onClose: () => void }) {
  const p = target?.place;
  const { run, busy } = useAct();
  const [f, set, setAll] = useFields({ label: '', where: '', adultsOnly: false as boolean });
  useEffect(() => {
    if (target) setAll({ label: p?.label ?? '', where: p?.where ?? '', adultsOnly: p?.adultsOnly ?? false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(target), p?.id]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const input = { label: f.label.trim(), where: f.where.trim(), adultsOnly: f.adultsOnly };
    if (await run(() => (p ? houseApi.updatePlace(p.id, input) : houseApi.createPlace(input)), 'Saved')) onClose();
  };
  const remove = async () => {
    if (!p) return;
    if (!(await confirmDialog({ title: `Remove “${p.label}”?`, confirmLabel: 'Remove', danger: true }))) return;
    if (await run(() => houseApi.deletePlace(p.id), 'Removed')) onClose();
  };
  return (
    <Modal open={Boolean(target)} onClose={onClose} title={p ? p.label : 'Add something to find'} footer={<SheetFooter formId="house-place-form" saving={busy} onCancel={onClose} onDelete={p ? () => void remove() : undefined} />}>
      <form id="house-place-form" className="house-form" onSubmit={(e) => void submit(e)}>
        <TextField label="What is it?" value={f.label} onChange={set('label')} placeholder="Outside tap shut-off" required maxLength={80} autoFocus={!p} />
        <NotesField label="Where is it?" value={f.where} onChange={set('where')} rows={2} placeholder="Under the kitchen sink, behind the bin" hint={p?.hint || 'Write it so a babysitter could find it.'} />
        <GrownUpsSwitch key={target ? (p?.id ?? 'new') : 'closed'} isNew={!p} label={f.label} value={f.adultsOnly} onChange={set('adultsOnly')} description="Hidden from children and the wall display — for spare keys and the like." />
      </form>
    </Modal>
  );
}

const DISPLAY_ADDRESS_OPTIONS: { value: HouseDisplayAddress; label: string }[] = [
  { value: 'hidden', label: 'Nothing (safest)' },
  { value: 'street', label: 'Just the street name' },
  { value: 'postcode', label: 'Just the postcode' },
  { value: 'full', label: 'The full address' },
];

function AddressSheet({ open, address, onClose }: { open: boolean; address: string; onClose: () => void }) {
  const { run, busy } = useAct();
  const settings = useHouseSettings();
  const [value, setValue] = useState(address);
  const [onWall, setOnWall] = useState<HouseDisplayAddress>('hidden');
  useEffect(() => {
    if (open) {
      setValue(address);
      setOnWall(settings.data?.displayAddress ?? 'hidden');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, settings.data?.displayAddress]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await run(async () => {
      await houseApi.setAddress(value.trim());
      if (settings.data && onWall !== settings.data.displayAddress) await houseApi.patchSettings({ displayAddress: onWall });
      return true;
    }, 'Saved');
    if (ok) onClose();
  };
  return (
    <Modal open={open} onClose={onClose} title="Our address" footer={<SheetFooter formId="house-address-form" saving={busy} onCancel={onClose} />}>
      <form id="house-address-form" className="house-form" onSubmit={(e) => void submit(e)}>
        <NotesField label="Address and postcode" value={value} onChange={setValue} rows={3} placeholder={PLACEHOLDERS.address} hint="The first thing the emergency services ask for. Shown at the top of this page for everyone signed in at home, children too." />
        <MoreDetails label="More options" open={onWall !== 'hidden'}>
          <SelectField
            label="On the wall display, show"
            value={onWall}
            onChange={(v) => setOnWall(v as HouseDisplayAddress)}
            options={DISPLAY_ADDRESS_OPTIONS}
            hint="Anyone who walks past a wall display can read it, so the address is hidden there unless you choose otherwise."
          />
        </MoreDetails>
      </form>
    </Modal>
  );
}

/**
 * /house/emergency — who to ring and where things are. The one house page that children
 * (and the wall display, through the same route) can read; only adults can change it.
 */
export function EmergencyPage() {
  const { isAdult } = useAuth();
  const query = useEmergency();
  const [numberSheet, setNumberSheet] = useState<{ number?: HouseEmergencyNumber } | null>(null);
  const [placeSheet, setPlaceSheet] = useState<{ place?: HousePlace } | null>(null);
  const [addressOpen, setAddressOpen] = useState(false);
  const info = query.data;

  return (
    <HousePage title="In an emergency" subtitle="Who to ring, and where things are in the house">
      {query.isPending ? (
        <LoadingBlock label="Loading…" />
      ) : query.isError || !info ? (
        <LoadError what="the emergency page" error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <>
          {(info.address || isAdult) && (
            <Card className="house-address">
              <MapPin size={22} aria-hidden />
              <div className="house-address__text">
                <span className="house-stat__label">We are at</span>
                {info.address ? <p>{info.address}</p> : <p className="muted">Add your address — it is the first thing 999 will ask for.</p>}
              </div>
              {isAdult && (
                <IconButton label={info.address ? 'Change the address' : 'Add the address'} onClick={() => setAddressOpen(true)}>
                  <Pencil size={18} />
                </IconButton>
              )}
            </Card>
          )}

          <section className="house-section" aria-label="Numbers to ring">
            <SectionTitle
              action={
                isAdult && (
                  <Button size="sm" icon={<Plus size={16} />} onClick={() => setNumberSheet({})}>
                    Add a number
                  </Button>
                )
              }
            >
              Numbers to ring
            </SectionTitle>
            {info.numbers.length === 0 ? (
              <EmptyState title="No numbers yet" body="In a real emergency ring 999." />
            ) : (
              <ul className="house-numbers">
                {info.numbers.map((n) => (
                  <li key={n.id} className="house-number">
                    <div className="house-number__text">
                      <strong>
                        {n.label}
                        {n.adultsOnly && <Lock size={14} aria-label="Only grown-ups can see this" className="house-lock" />}
                      </strong>
                      {n.note && <span>{n.note}</span>}
                    </div>
                    {n.number ? (
                      <a href={telHref(n.number)} className="house-callbtn house-callbtn--big" aria-label={`Call ${n.label} on ${n.number}`}>
                        <Phone size={18} aria-hidden /> {n.number}
                      </a>
                    ) : (
                      isAdult && (
                        <Button size="sm" variant="primary" onClick={() => setNumberSheet({ number: n })}>
                          Add the number
                        </Button>
                      )
                    )}
                    {isAdult && n.number && (
                      <IconButton label={`Edit ${n.label}`} onClick={() => setNumberSheet({ number: n })}>
                        <Pencil size={18} />
                      </IconButton>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="house-section" aria-label="Where things are">
            <SectionTitle
              action={
                isAdult && (
                  <Button size="sm" icon={<Plus size={16} />} onClick={() => setPlaceSheet({})}>
                    Add
                  </Button>
                )
              }
            >
              Where things are
            </SectionTitle>
            {info.places.length === 0 ? (
              <EmptyState title="Nothing written down yet" body={isAdult ? 'Add where the stopcock and fuse box are.' : 'Ask a grown-up to fill this in.'} />
            ) : (
              <ul className="house-places">
                {info.places.map((p) => {
                  const body = (
                    <>
                      <span className="house-place__label">
                        {p.label}
                        {p.adultsOnly && <Lock size={14} aria-label="Only grown-ups can see this" className="house-lock" />}
                      </span>
                      {p.where ? <span className="house-place__where">{p.where}</span> : <span className="house-place__todo">Tap to say where it is</span>}
                      {p.hint && <span className="house-place__hint">{p.hint}</span>}
                    </>
                  );
                  return (
                    <li key={p.id}>
                      {isAdult ? (
                        <button type="button" className="house-place house-place--button" onClick={() => setPlaceSheet({ place: p })}>
                          {body}
                        </button>
                      ) : (
                        <div className="house-place">{body}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {isAdult && <p className="house-footnote">Everyone at home can read this page, including children and the wall display — except lines with a padlock, which only grown-ups see. The wall display leaves the address out unless you choose otherwise. Lines you have not filled in yet are only shown to you.</p>}
        </>
      )}

      {isAdult && (
        <>
          <NumberSheet target={numberSheet} onClose={() => setNumberSheet(null)} />
          <PlaceSheet target={placeSheet} onClose={() => setPlaceSheet(null)} />
          <AddressSheet open={addressOpen} address={info?.address ?? ''} onClose={() => setAddressOpen(false)} />
        </>
      )}
    </HousePage>
  );
}
