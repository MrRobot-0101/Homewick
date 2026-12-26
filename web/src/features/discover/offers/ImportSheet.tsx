import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { FileUp, Link2, Mail, PenLine } from 'lucide-react';
import type { OfferDraft, OfferInput, OfferKind } from '@homewick/shared';
import { Button, Checkbox, Field, Modal, SegmentedControl, Select, TextArea, TextInput, toast } from '../../../ui';
import { KIND_LABELS, useMemberships, useOfferActions } from './data';
import { useDemo } from '../../demo';
import { parseTypedNumber } from '../../../lib/typedNumber';

type Mode = 'email' | 'link' | 'manual';

const KINDS = Object.keys(KIND_LABELS) as OfferKind[];

export function blankDraft(origin: OfferDraft['origin'] = 'manual'): OfferDraft {
  return {
    title: '', description: '', provider: '', url: '', kinds: [], standardPrice: null, discountedPrice: null, percentSaved: null, pricePer: null,
    groupSize: null, priceText: null, free: false, expiresOn: null, bookFrom: null, bookUntil: null, eventStart: null, eventEnd: null,
    ballotClosesOn: null, releaseAt: null, membershipKey: null, restrictions: '', code: null, town: '', venue: '', notes: [], origin,
  };
}

const num = (s: string): number | null => {
  const n = parseTypedNumber(s);
  return n !== null && Number.isFinite(n) && n >= 0 ? n : null;
};
const toLocalInput = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** What is sent from the draft's stated percentage and "Use from" day. */
export function unshownFields(
  initial: Pick<OfferDraft, 'standardPrice' | 'discountedPrice' | 'percentSaved'>,
  d: Pick<OfferDraft, 'free' | 'bookFrom' | 'bookUntil'>,
): Pick<OfferInput, 'percentSaved' | 'bookFrom'> {
  // A percentage read from two prices is worked out again from what is in the form, so only a stated one is sent.
  const fromPrices = initial.standardPrice !== null && initial.discountedPrice !== null;
  return {
    percentSaved: d.free || fromPrices ? null : initial.percentSaved,
    // The first day of a "valid from … to" range, dropped if "Use by" has since been moved before it.
    bookFrom: d.bookFrom && (!d.bookUntil || d.bookFrom <= d.bookUntil) ? d.bookFrom : null,
  };
}

/** The line shown once an offer is saved. It says so when the link was shortened because it held the code. */
export function savedMessage(sentUrl: string | undefined, savedUrl: string, confirmed: boolean): string {
  const saved = confirmed ? 'Offer saved' : 'Offer saved as “Needs checking”';
  return sentUrl && savedUrl !== sentUrl ? `${saved}. The link was shortened because it held the code.` : saved;
}

/** The confirm-before-save form: everything read from an email or page is shown and editable. */
function DraftForm({ initial, onSaved, onBack }: { initial: OfferDraft; onSaved: () => void; onBack?: () => void }) {
  const actions = useOfferActions();
  const memberships = useMemberships();
  const [d, setD] = useState(initial);
  const [std, setStd] = useState(initial.standardPrice?.toString() ?? '');
  const [now, setNow] = useState(initial.discountedPrice?.toString() ?? '');
  const [release, setRelease] = useState(toLocalInput(initial.releaseAt));
  const [confirmed, setConfirmed] = useState(false);
  const set = (patch: Partial<OfferDraft>) => setD((p) => ({ ...p, ...patch }));
  const toggleKind = (k: OfferKind) => set({ kinds: d.kinds.includes(k) ? d.kinds.filter((x) => x !== k) : [...d.kinds, k] });

  const presets = memberships.data?.presets ?? [];
  const held = memberships.data?.memberships ?? [];
  const membershipOptions = [
    ...presets.map((p) => ({ key: p.key, name: p.name })),
    ...held.filter((m) => !m.presetKey).map((m) => ({ key: m.name, name: m.name })),
  ];

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!d.title.trim()) return toast('Give the offer a title', 'error');
    if (d.bookFrom && d.bookUntil && d.bookFrom > d.bookUntil) return toast('“Use from” is after “Use by”', 'error');
    const input: OfferInput = {
      title: d.title.trim(),
      description: d.description,
      provider: d.provider,
      url: d.url.trim(),
      kinds: d.kinds,
      standardPrice: num(std),
      discountedPrice: d.free ? 0 : num(now),
      ...unshownFields(initial, d),
      pricePer: d.pricePer,
      groupSize: d.pricePer === 'group' ? d.groupSize : null,
      free: d.free,
      expiresOn: d.expiresOn || null,
      bookUntil: d.bookUntil || null,
      eventStart: d.eventStart || null,
      eventEnd: d.eventEnd || null,
      ballotClosesOn: d.ballotClosesOn || null,
      releaseAt: release ? new Date(release).toISOString() : null,
      membershipKey: d.membershipKey || null,
      restrictions: d.restrictions,
      code: d.code?.trim() || null,
      town: d.town,
      venue: d.venue,
      origin: d.origin,
      confirmed,
    };
    actions.create.mutate(input, {
      onSuccess: (offer) => {
        toast(savedMessage(input.url, offer.url, confirmed), 'success');
        onSaved();
      },
    });
  };

  return (
    <form className="ofr-form" onSubmit={submit}>
      {d.notes.length > 0 && (
        <ul className="ofr-notes" aria-label="What Homewick found">
          {d.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      <Field label="Title">
        <TextInput value={d.title} onChange={(e) => set({ title: e.target.value })} maxLength={200} required />
      </Field>
      <div className="ofr-form__row">
        <Field label="From (provider)">
          <TextInput value={d.provider} onChange={(e) => set({ provider: e.target.value })} maxLength={80} />
        </Field>
        <Field label="Needs a membership">
          <Select value={d.membershipKey ?? ''} onChange={(e) => set({ membershipKey: e.target.value || null })}>
            <option value="">No – anyone can use it</option>
            {membershipOptions.map((m) => (
              <option key={m.key} value={m.key}>
                {m.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="Link to the offer">
        <TextInput type="url" value={d.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://" />
      </Field>
      <fieldset className="ofr-kinds">
        <legend className="h-field__label">What sort of offer</legend>
        <div className="ofr-kinds__list">
          {KINDS.map((k) => (
            <button key={k} type="button" aria-pressed={d.kinds.includes(k)} className={`h-chip h-chip--clickable${d.kinds.includes(k) ? ' is-selected' : ''}`} onClick={() => toggleKind(k)}>
              {KIND_LABELS[k]}
            </button>
          ))}
        </div>
      </fieldset>
      <Checkbox checked={d.free} onChange={(v) => set({ free: v })} label="It’s free" />
      {!d.free && (
        <div className="ofr-form__row">
          <Field label="Offer price (£)">
            <TextInput inputMode="decimal" value={now} onChange={(e) => setNow(e.target.value)} placeholder="19.00" />
          </Field>
          <Field label="Their “was” price (£)" hint="As the provider states it">
            <TextInput inputMode="decimal" value={std} onChange={(e) => setStd(e.target.value)} placeholder="49.00" />
          </Field>
          <Field label="Price is">
            <Select value={d.pricePer ?? ''} onChange={(e) => set({ pricePer: (e.target.value || null) as OfferDraft['pricePer'] })}>
              <option value="">Not stated</option>
              <option value="person">Per person</option>
              <option value="group">For a group</option>
            </Select>
          </Field>
          {d.pricePer === 'group' && (
            <Field label="Group size">
              <TextInput inputMode="numeric" value={d.groupSize?.toString() ?? ''} onChange={(e) => set({ groupSize: Number(e.target.value) || null })} />
            </Field>
          )}
        </div>
      )}
      <div className="ofr-form__row">
        <Field label="Offer ends">
          <TextInput type="date" value={d.expiresOn ?? ''} onChange={(e) => set({ expiresOn: e.target.value || null })} />
        </Field>
        <Field label="Use from">
          <TextInput type="date" value={d.bookFrom ?? ''} onChange={(e) => set({ bookFrom: e.target.value || null })} />
        </Field>
        <Field label="Use by">
          <TextInput type="date" value={d.bookUntil ?? ''} onChange={(e) => set({ bookUntil: e.target.value || null })} />
        </Field>
        <Field label="Event day">
          <TextInput type="date" value={d.eventStart ?? ''} onChange={(e) => set({ eventStart: e.target.value || null })} />
        </Field>
        <Field label="Last day">
          <TextInput type="date" value={d.eventEnd ?? ''} onChange={(e) => set({ eventEnd: e.target.value || null })} />
        </Field>
        <Field label="Ballot closes">
          <TextInput type="date" value={d.ballotClosesOn ?? ''} onChange={(e) => set({ ballotClosesOn: e.target.value || null })} />
        </Field>
        <Field label="Tickets go on sale">
          <TextInput type="datetime-local" value={release} onChange={(e) => setRelease(e.target.value)} />
        </Field>
      </div>
      <div className="ofr-form__row">
        <Field label="Venue">
          <TextInput value={d.venue} onChange={(e) => set({ venue: e.target.value })} maxLength={120} />
        </Field>
        <Field label="Town">
          <TextInput value={d.town} onChange={(e) => set({ town: e.target.value })} maxLength={80} />
        </Field>
      </div>
      <Field label="Details">
        <TextArea rows={3} value={d.description} onChange={(e) => set({ description: e.target.value })} maxLength={3000} />
      </Field>
      <Field label="Terms and restrictions">
        <TextArea rows={2} value={d.restrictions} onChange={(e) => set({ restrictions: e.target.value })} maxLength={2000} />
      </Field>
      <Field label="Member code (optional)" hint="Only grown-ups can see it.">
        <TextInput value={d.code ?? ''} onChange={(e) => set({ code: e.target.value })} maxLength={60} autoComplete="off" spellCheck={false} />
      </Field>
      <Checkbox checked={confirmed} onChange={setConfirmed} label="I’ve checked these details against the offer itself" />
      <p className="muted ofr-small">If unticked, it’s saved as “Needs checking” and kept off the calendar.</p>
      <div className="ofr-form__actions">
        {onBack && (
          <Button variant="ghost" onClick={onBack}>
            Back
          </Button>
        )}
        <Button type="submit" variant="primary" loading={actions.create.isPending}>
          Save offer
        </Button>
      </div>
    </form>
  );
}

const MODES = [
  { value: 'email' as const, label: <span className="dsc-tablabel"><Mail size={16} aria-hidden="true" />Email</span> },
  { value: 'link' as const, label: <span className="dsc-tablabel"><Link2 size={16} aria-hidden="true" />Link</span> },
  { value: 'manual' as const, label: <span className="dsc-tablabel"><PenLine size={16} aria-hidden="true" />Type it in</span> },
];

/** Add an offer: paste an email (or open a .eml file), share a link, or type it in. Nothing saves until confirmed. */
export function ImportSheet({ open, onClose, defaults }: { open: boolean; onClose: () => void; defaults?: Partial<OfferDraft> }) {
  const actions = useOfferActions();
  const demo = useDemo();
  const [mode, setMode] = useState<Mode>('email');
  const [text, setText] = useState('');
  const [url, setUrl] = useState('');
  const [draft, setDraft] = useState<OfferDraft | null>(null);
  const [linkNote, setLinkNote] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const close = () => {
    setDraft(null);
    setText('');
    setUrl('');
    setLinkNote(null);
    onClose();
  };

  const readFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > 2_500_000) return toast('That file is too big (2.5 MB at most)', 'error');
    setText(await f.text());
  };

  const readEmail = (e: FormEvent) => {
    e.preventDefault();
    actions.readEmail.mutate(text, { onSuccess: (dr) => setDraft({ ...dr, ...defaults, kinds: [...new Set([...dr.kinds, ...(defaults?.kinds ?? [])])] }) });
  };
  const readLink = (e: FormEvent) => {
    e.preventDefault();
    actions.readLink.mutate(url.trim(), {
      onSuccess: (r) => {
        setLinkNote(r.fetched ? `Read from the page. ${r.reason}` : r.reason);
        setDraft({ ...r.draft, ...defaults, kinds: [...new Set([...r.draft.kinds, ...(defaults?.kinds ?? [])])] });
      },
    });
  };

  return (
    <Modal open={open} onClose={close} title={draft ? 'Check and save the offer' : 'Add an offer'} size="lg">
      {draft ? (
        <>
          {linkNote && <p className="ofr-linknote">{linkNote}</p>}
          <DraftForm initial={draft} onSaved={close} onBack={() => setDraft(null)} />
        </>
      ) : (
        <div className="ofr-import">
          <SegmentedControl options={MODES} value={mode} onChange={setMode} size="sm" />
          {mode === 'email' && (
            <form className="ofr-form" onSubmit={readEmail}>
              <Field label="The email">
                <TextArea rows={8} value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste the whole email here" />
              </Field>
              <div className="ofr-form__actions">
                <input ref={file} type="file" accept=".eml,message/rfc822,text/plain" hidden onChange={readFile} />
                <Button variant="ghost" icon={<FileUp size={16} />} onClick={() => file.current?.click()}>
                  Open .eml file
                </Button>
                <Button type="submit" variant="primary" loading={actions.readEmail.isPending} disabled={text.trim().length < 10}>
                  Read email
                </Button>
              </div>
            </form>
          )}
          {mode === 'link' && (
            <form className="ofr-form" onSubmit={readLink}>
              <p className="muted ofr-small">
                {demo
                  ? 'The demo doesn’t fetch links. Type in the details.'
                  : 'Some sites can’t be read. Type in the details instead.'}
              </p>
              <Field label="Link">
                <TextInput type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.wowcher.co.uk/deal/…" required />
              </Field>
              <div className="ofr-form__actions">
                <Button type="submit" variant="primary" loading={actions.readLink.isPending} disabled={url.trim().length < 8}>
                  Read link
                </Button>
              </div>
            </form>
          )}
          {mode === 'manual' && <DraftForm initial={{ ...blankDraft('manual'), ...defaults }} onSaved={close} />}
        </div>
      )}
    </Modal>
  );
}
