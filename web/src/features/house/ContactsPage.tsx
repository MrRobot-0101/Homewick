import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { ChevronRight, Globe, Mail, Phone, Plus, Siren, Star, ThumbsDown, ThumbsUp } from 'lucide-react';
import type { HouseContact, HouseContactInput } from '@hearth/shared';
import { Button, EmptyState, Field, LoadingBlock, Modal, SegmentedControl, TextInput, confirmDialog } from '../../ui';
import { houseApi, useAct, useContacts } from './api';
import { TRADES, orNull, shortMonth, telHref, useToday, webHref } from './format';
import { DateField, FieldRow, HousePage, LoadError, NotesField, Pill, SheetFooter, TextField, useFields } from './parts';

function Stars({ value, onChange }: { value: number | null; onChange?: (v: number | null) => void }) {
  if (!onChange) {
    if (!value) return null;
    return (
      <span className="house-stars" role="img" aria-label={`${value} out of 5`}>
        {[1, 2, 3, 4, 5].map((n) => (
          <Star key={n} size={14} className={clsx(n <= value && 'is-on')} aria-hidden />
        ))}
      </span>
    );
  }
  return (
    <span className="house-stars house-stars--input" role="radiogroup" aria-label="Rating">
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" role="radio" aria-checked={value === n} aria-label={`${n} ${n === 1 ? 'star' : 'stars'}`} onClick={() => onChange(value === n ? null : n)}>
          <Star size={26} className={clsx(value !== null && n <= value && 'is-on')} aria-hidden />
        </button>
      ))}
    </span>
  );
}

function ContactSheet({ target, onClose }: { target: { contact?: HouseContact; trade?: string } | null; onClose: () => void }) {
  const contact = target?.contact;
  const today = useToday();
  const { run, busy } = useAct();
  const [f, set, setAll] = useFields({ name: '', trade: '', company: '', phone: '', email: '', website: '', notes: '', lastUsed: '', again: 'unsure' as string });
  const [rating, setRating] = useState<number | null>(null);

  useEffect(() => {
    if (!target) return;
    setRating(contact?.rating ?? null);
    setAll({
      name: contact?.name ?? '',
      trade: contact?.trade ?? target.trade ?? '',
      company: contact?.company ?? '',
      phone: contact?.phone ?? '',
      email: contact?.email ?? '',
      website: contact?.website ?? '',
      notes: contact?.notes ?? '',
      lastUsed: contact?.lastUsed ?? '',
      again: contact?.wouldUseAgain === true ? 'yes' : contact?.wouldUseAgain === false ? 'no' : 'unsure',
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(target), contact?.id, target?.trade]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const input: HouseContactInput = {
      name: f.name.trim(),
      trade: f.trade.trim(),
      company: f.company.trim(),
      phone: f.phone.trim(),
      email: f.email.trim(),
      website: f.website.trim(),
      notes: f.notes.trim(),
      rating,
      lastUsed: orNull(f.lastUsed),
      wouldUseAgain: f.again === 'yes' ? true : f.again === 'no' ? false : null,
    };
    if (await run(() => (contact ? houseApi.updateContact(contact.id, input) : houseApi.createContact(input)), contact ? 'Saved' : `${input.name} added`)) onClose();
  };
  const remove = async () => {
    if (!contact) return;
    if (!(await confirmDialog({ title: `Delete ${contact.name}?`, body: 'Jobs and quotes they were linked to keep their history.', confirmLabel: 'Delete', danger: true }))) return;
    if (await run(() => houseApi.deleteContact(contact.id), `${contact.name} deleted`)) onClose();
  };

  return (
    <Modal
      open={Boolean(target)}
      onClose={onClose}
      title={contact ? contact.name : 'Add a tradesperson'}
      size="lg"
      footer={<SheetFooter formId="house-contact-form" saving={busy} saveLabel={contact ? 'Save' : 'Add'} onCancel={onClose} onDelete={contact ? () => void remove() : undefined} />}
    >
      <form id="house-contact-form" className="house-form" onSubmit={(e) => void submit(e)}>
        <FieldRow>
          <TextField label="Name" value={f.name} onChange={set('name')} placeholder="Dev Patel" required maxLength={80} autoFocus={!contact} />
          <Field label="Trade">
            <TextInput list="house-trades" value={f.trade} onChange={(e) => set('trade')(e.target.value)} placeholder="Plumber" maxLength={40} />
            <datalist id="house-trades">
              {TRADES.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
          </Field>
        </FieldRow>
        <FieldRow>
          <TextField label="Phone" value={f.phone} onChange={set('phone')} type="tel" maxLength={40} placeholder="07700 900123" />
          <TextField label="Firm" value={f.company} onChange={set('company')} maxLength={80} placeholder="Patel Heating Ltd" />
        </FieldRow>
        <FieldRow>
          <TextField label="Email" value={f.email} onChange={set('email')} type="email" maxLength={120} />
          <TextField label="Website" value={f.website} onChange={set('website')} maxLength={200} inputMode="url" autoCapitalize="none" />
        </FieldRow>
        <Field label="How good were they?">
          <Stars value={rating} onChange={setRating} />
        </Field>
        <FieldRow>
          <Field label="Would you use them again?">
            <SegmentedControl
              value={f.again as 'yes' | 'no' | 'unsure'}
              onChange={set('again')}
              options={[
                { value: 'yes', label: 'Yes' },
                { value: 'unsure', label: 'Not sure yet' },
                { value: 'no', label: 'No' },
              ]}
            />
          </Field>
          <DateField label="Last used" value={f.lastUsed} onChange={set('lastUsed')} max={today} hint="Updates itself when you mark a job done with them." />
        </FieldRow>
        <NotesField value={f.notes} onChange={set('notes')} placeholder="Who recommended them, what they did, what they charged…" />
      </form>
    </Modal>
  );
}

function ContactCard({ c, onOpen }: { c: HouseContact; onOpen: () => void }) {
  return (
    <li className={clsx('house-contact', c.wouldUseAgain === false && 'is-no')}>
      <button type="button" className="house-contact__main" onClick={onOpen}>
        <span className="house-row__text">
          <span className="house-row__title">
            {c.name}
            {c.wouldUseAgain === true && <ThumbsUp size={15} className="house-good" aria-label="Would use again" />}
            {c.wouldUseAgain === false && <ThumbsDown size={15} className="house-bad" aria-label="Would not use again" />}
          </span>
          <span className="house-row__sub">{[c.company, c.lastUsed ? `last used ${shortMonth(c.lastUsed)}` : null].filter(Boolean).join(' · ') || (c.notes ? c.notes.slice(0, 80) : 'Tap to add details')}</span>
          <span className="house-row__meta">
            <Stars value={c.rating} />
          </span>
        </span>
        <ChevronRight size={18} aria-hidden className="house-chevron" />
      </button>
      {(c.phone || c.email || c.website) && (
        <div className="house-contact__actions">
          {c.phone && (
            <a href={telHref(c.phone)} className="house-callbtn" aria-label={`Call ${c.name} on ${c.phone}`}>
              <Phone size={18} aria-hidden /> {c.phone}
            </a>
          )}
          {c.email && (
            <a href={`mailto:${c.email}`} className="house-callchip">
              <Mail size={14} aria-hidden /> Email
            </a>
          )}
          {c.website && (
            <a href={webHref(c.website)} target="_blank" rel="noopener noreferrer" className="house-callchip">
              <Globe size={14} aria-hidden /> Website
            </a>
          )}
        </div>
      )}
    </li>
  );
}

/** /house/contacts — the tradespeople the family would ring again. */
export function ContactsPage() {
  const query = useContacts();
  const [sheet, setSheet] = useState<{ contact?: HouseContact; trade?: string } | null>(null);
  const contacts = query.data;

  const groups = useMemo(() => {
    const map = new Map<string, HouseContact[]>();
    for (const c of contacts ?? []) {
      const key = c.trade.trim() || 'Other';
      map.set(key, [...(map.get(key) ?? []), c]);
    }
    return [...map.entries()].sort((a, b) => (a[0] === 'Other' ? 1 : b[0] === 'Other' ? -1 : a[0].localeCompare(b[0])));
  }, [contacts]);
  const open = sheet?.contact ? (contacts?.find((c) => c.id === sheet.contact!.id) ?? sheet.contact) : undefined;
  const haveTrades = new Set((contacts ?? []).map((c) => c.trade.trim().toLowerCase()));
  const suggestions = ['Plumber', 'Electrician', 'Gas engineer', 'Locksmith', 'Roofer', 'Builder'].filter((t) => !haveTrades.has(t.toLowerCase()));

  return (
    <HousePage
      title="Contacts"
      subtitle="Trusted tradespeople — the ones you would ring again"
      actions={
        <Button variant="primary" icon={<Plus size={18} />} onClick={() => setSheet({})}>
          Add
        </Button>
      }
    >
      <Link to="/house/emergency" className="house-linkcard house-linkcard--alert">
        <span className="house-linkcard__icon">
          <Siren size={22} />
        </span>
        <span className="house-linkcard__text">
          <strong>Emergency numbers and where things are</strong>
          <span>Gas leak, power cut, the stopcock and the fuse box</span>
        </span>
        <ChevronRight size={20} aria-hidden className="house-chevron" />
      </Link>

      {query.isPending ? (
        <LoadingBlock label="Loading your contacts…" />
      ) : query.isError || !contacts ? (
        <LoadError what="your contacts" error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <>
          {contacts.length === 0 && (
            <EmptyState
              icon="🧑‍🔧"
              title="No tradespeople saved yet"
              body="When you find a good plumber or electrician, save them here with a note of what they did — you will thank yourself at 7am with a leak."
            />
          )}
          {groups.map(([trade, list]) => (
            <section key={trade} className="house-section" aria-label={trade}>
              <div className="house-grouphead">
                <h3>{trade}</h3>
                {list.length > 1 && <Pill>{list.length}</Pill>}
              </div>
              <ul className="house-rows house-rows--cards">
                {list.map((c) => (
                  <ContactCard key={c.id} c={c} onOpen={() => setSheet({ contact: c })} />
                ))}
              </ul>
            </section>
          ))}
          {suggestions.length > 0 && (
            <section className="house-section" aria-label="Add a tradesperson">
              <p className="house-help">{contacts.length ? 'Worth having before you need them:' : 'Start with the ones you would need in a hurry:'}</p>
              <div className="house-quickadd">
                {suggestions.map((t) => (
                  <Button key={t} onClick={() => setSheet({ trade: t })}>
                    {t}
                  </Button>
                ))}
              </div>
            </section>
          )}
        </>
      )}

      <ContactSheet target={sheet ? { ...sheet, contact: open } : null} onClose={() => setSheet(null)} />
    </HousePage>
  );
}
