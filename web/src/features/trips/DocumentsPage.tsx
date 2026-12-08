import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { ChevronLeft, ExternalLink, Plus } from 'lucide-react';
import type { ID, Member, TravelDocumentInput, TravelDocumentType, TravelDocumentView, TravellerNationality } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useMembers } from '../../lib/hooks';
import { Avatar, Button, Card, confirmDialog, Field, LoadingBlock, Modal, Page, SectionTitle, Select, TextArea, TextInput, toast, toastError } from '../../ui';
import { useCountries, useCreateDocument, useDeleteDocument, useSetTraveller, useTravelDocuments, useTravellers, useTrips, useUpdateDocument } from './api';
import { dateLabel, DOCUMENT_TYPES, documentName, isDate, timeLeft, useToday } from './format';
import { DocumentCheckRow, LoadError, Pill, type Tone } from './parts';

interface Target {
  doc?: TravelDocumentView;
  memberId?: ID;
  type?: TravelDocumentType;
}

function DocEditor({ target, members, onClose }: { target: Target | null; members: Member[]; onClose: () => void }) {
  const create = useCreateDocument();
  const update = useUpdateDocument();
  const remove = useDeleteDocument();
  const countries = useCountries().data ?? [];
  const [draft, setDraft] = useState({ memberId: '', type: 'passport' as TravelDocumentType, label: '', country: '', issueDate: '', expiryDate: '', notes: '' });
  const [showErrors, setShowErrors] = useState(false);
  const doc = target?.doc;

  useEffect(() => {
    if (!target) return;
    setShowErrors(false);
    const d = target.doc;
    setDraft(
      d
        ? { memberId: d.memberId, type: d.type, label: d.label, country: d.country, issueDate: d.issueDate ?? '', expiryDate: d.expiryDate ?? '', notes: d.notes }
        : { memberId: target.memberId ?? '', type: target.type ?? 'passport', label: '', country: (target.type ?? 'passport') === 'passport' ? 'United Kingdom' : '', issueDate: '', expiryDate: '', notes: '' },
    );
  }, [target]);

  if (!target) return null;
  const set = (patch: Partial<typeof draft>) => setDraft((d) => ({ ...d, ...patch }));
  const who = members.find((m) => m.id === draft.memberId);
  const isPassport = draft.type === 'passport';
  const named = draft.type === 'visa' || draft.type === 'other';
  const errors = {
    memberId: draft.memberId ? null : 'Choose who it belongs to',
    issueDate: draft.issueDate && !isDate(draft.issueDate) ? 'That is not a date' : null,
    expiryDate: !draft.expiryDate
      ? 'Add the expiry date — it is what Homewick checks'
      : !isDate(draft.expiryDate)
        ? 'That is not a date'
        : draft.issueDate && draft.expiryDate <= draft.issueDate
          ? 'This should be after the issue date'
          : null,
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (Object.values(errors).some(Boolean)) return;
    const input: TravelDocumentInput = {
      memberId: draft.memberId,
      type: draft.type,
      label: named ? draft.label.trim() : '',
      country: isPassport || draft.type === 'visa' ? draft.country.trim() : '',
      issueDate: draft.issueDate || null,
      expiryDate: draft.expiryDate || null,
      notes: draft.notes.trim(),
    };
    const done = { onSuccess: () => (toast('Saved', 'success'), onClose()), onError: toastError };
    if (doc) update.mutate({ id: doc.id, patch: input }, done);
    else create.mutate(input, done);
  };

  const del = async () => {
    if (!doc) return;
    if (!(await confirmDialog({ title: `Delete this ${documentName(doc).toLowerCase()}?`, body: 'Homewick will stop checking it against your trips.', confirmLabel: 'Delete', danger: true }))) return;
    remove.mutate(doc.id, { onSuccess: onClose, onError: toastError });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={doc ? `${who?.name ?? 'Their'}’s ${documentName(doc).toLowerCase()}` : who ? `Add a document for ${who.name}` : 'Add a document'}
      footer={
        <>
          {doc && (
            <Button variant="ghost" className="trips-footer-left trips-danger__delete" onClick={del} loading={remove.isPending}>
              Delete
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="trips-doc-form" loading={create.isPending || update.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="trips-doc-form" className="trips-form" onSubmit={submit} noValidate>
        <div className="trips-form__row">
          <Field label="Whose is it?" error={showErrors && errors.memberId}>
            <Select value={draft.memberId} onChange={(e) => set({ memberId: e.target.value })}>
              {!draft.memberId && <option value="">Choose</option>}
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="What is it?">
            <Select
              value={draft.type}
              onChange={(e) => {
                const type = e.target.value as TravelDocumentType;
                set({ type, country: type === 'passport' ? draft.country || 'United Kingdom' : type === 'visa' ? (draft.country === 'United Kingdom' ? '' : draft.country) : '' });
              }}
            >
              {DOCUMENT_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {named && (
          <Field label="What is it called?">
            <TextInput value={draft.label} onChange={(e) => set({ label: e.target.value })} placeholder={draft.type === 'visa' ? 'ESTA' : 'Railcard'} maxLength={60} />
          </Field>
        )}
        {(isPassport || draft.type === 'visa') && (
          <Field label={isPassport ? 'Issued by' : 'For which country?'} hint={isPassport ? 'The Europe rules are different for UK passports' : 'So Homewick can match it to a trip'}>
            <TextInput value={draft.country} onChange={(e) => set({ country: e.target.value })} list="trips-doc-countries" maxLength={60} />
            <datalist id="trips-doc-countries">
              {countries.map((c) => (
                <option key={c.name} value={c.name} />
              ))}
            </datalist>
          </Field>
        )}
        <div className="trips-form__row">
          <Field label="Date of issue" error={showErrors && errors.issueDate} hint={isPassport ? 'Needed for trips to Europe' : 'Optional'}>
            <TextInput type="date" value={draft.issueDate} onChange={(e) => set({ issueDate: e.target.value })} />
          </Field>
          <Field label="Expiry date" error={showErrors && errors.expiryDate}>
            <TextInput type="date" value={draft.expiryDate} onChange={(e) => set({ expiryDate: e.target.value })} />
          </Field>
        </div>
        <Field label="Notes" hint="Where it is kept, for instance. Please leave out the passport number — Homewick doesn’t keep it.">
          <TextArea value={draft.notes} onChange={(e) => set({ notes: e.target.value })} rows={2} maxLength={1000} />
        </Field>
        {isPassport && !doc && <p className="trips-dochint">Homewick reminds you before this passport runs out, so there is no need for a passport reminder in Renewals as well — you would get both.</p>}
      </form>
    </Modal>
  );
}

const NATIONALITY_OPTIONS: { value: TravellerNationality | ''; label: string }[] = [
  { value: '', label: 'Go by the passport' },
  { value: 'british', label: 'British' },
  { value: 'irish', label: 'Irish' },
  { value: 'eu', label: 'EU, EEA or Swiss' },
  { value: 'other', label: 'Another nationality' },
];

/** Whose entry rules apply: GOV.UK's rules are for British passports, so Hearth only checks what it knows. */
function NationalityRow({ member, value, canEdit }: { member: Member; value: TravellerNationality | null; canEdit: boolean }) {
  const save = useSetTraveller();
  const label = NATIONALITY_OPTIONS.find((o) => o.value === (value ?? ''))?.label ?? 'Go by the passport';
  if (!canEdit) {
    return value ? <p className="muted trips-person__nationality">Nationality for passport checks: {label}</p> : null;
  }
  return (
    <div className="trips-person__nationality">
      <Field label="Nationality for passport checks" hint="Homewick’s checks are for British passports. For anyone else it says “we couldn’t check this” and points you to the official rules.">
        <Select
          value={value ?? ''}
          disabled={save.isPending}
          onChange={(e) =>
            save.mutate(
              { memberId: member.id, input: { nationality: (e.target.value || null) as TravellerNationality | null } },
              { onSuccess: () => toast(`Saved for ${member.name}`, 'success'), onError: toastError },
            )
          }
        >
          {NATIONALITY_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>
    </div>
  );
}

const STATUS_TONE: Record<TravelDocumentView['status'], Tone> = { ok: 'good', 'renew-soon': 'warning', expired: 'danger', unknown: 'quiet' };

function DocRow({ doc, today, onOpen }: { doc: TravelDocumentView; today: string; onOpen?: () => void }) {
  const meta = DOCUMENT_TYPES.find((t) => t.value === doc.type);
  const body = (
    <>
      <span className="trips-doc__icon" aria-hidden>
        {meta?.emoji ?? '🪪'}
      </span>
      <span className="trips-doc__text">
        <strong>{documentName(doc)}</strong>
        <span>{doc.expiryDate ? `Expires ${dateLabel(doc.expiryDate)}` : 'No expiry date saved'}</span>
      </span>
      <Pill tone={STATUS_TONE[doc.status]}>{doc.expiryDate ? (doc.status === 'renew-soon' && doc.type === 'passport' ? `Renew soon · ${timeLeft(doc.expiryDate, today).toLowerCase()}` : timeLeft(doc.expiryDate, today)) : 'Add the date'}</Pill>
    </>
  );
  return onOpen ? (
    <button type="button" className={clsx('trips-doc', 'trips-doc--tap')} onClick={onOpen} aria-label={`Edit ${documentName(doc)}`}>
      {body}
    </button>
  ) : (
    <div className="trips-doc">{body}</div>
  );
}

/** /trips/documents — everyone's passport and other travel documents, and which trips they matter for. */
export function DocumentsPage() {
  const { me, isAdult } = useAuth();
  const today = useToday();
  const members = useMembers();
  const docs = useTravelDocuments();
  const trips = useTrips();
  const travellers = useTravellers();
  const nationalityOf = new Map((travellers.data ?? []).map((tr) => [tr.memberId, tr.nationality]));
  const [target, setTarget] = useState<Target | null>(null);

  const people = isAdult ? members : members.filter((m) => m.id === me?.id);
  const flagged = (trips.data ?? []).filter((t) => t.documentWarnings.length > 0);

  return (
    <Page className="trips">
      <div className="trips-topbar">
        <Link to="/trips" className="trips-back">
          <ChevronLeft size={18} aria-hidden /> All trips
        </Link>
      </div>
      <header className="trips-pagehead">
        <h1>Passports and documents</h1>
        <p className="muted">
          {isAdult
            ? 'Save the dates from each passport and Homewick checks them against every trip, and reminds you nine, six and three months before one runs out.'
            : 'Your travel documents. A grown-up looks after these.'}
        </p>
      </header>

      {docs.isPending ? (
        <LoadingBlock label="Loading documents…" />
      ) : docs.isError || !docs.data ? (
        <LoadError what="the documents" error={docs.error} onRetry={() => void docs.refetch()} />
      ) : (
        <>
          {flagged.length > 0 && (
            <section className="trips-section" aria-label="Trips to check">
              <SectionTitle>Trips to check</SectionTitle>
              {flagged.map((trip) => (
                <Card key={trip.id} className="trips-flagged">
                  <Link to={`/trips/${trip.id}`} className="trips-flagged__trip">
                    <span aria-hidden>{trip.emoji}</span> <strong>{trip.name}</strong>
                    {trip.daysUntil !== null && trip.phase === 'upcoming' && <span className="muted"> · {trip.daysUntil === 1 ? '1 sleep' : `${trip.daysUntil} sleeps`} to go</span>}
                  </Link>
                  <ul className="trips-checks">
                    {trip.documentWarnings.map((check) => (
                      <DocumentCheckRow key={`${check.memberId}-${check.type}-${check.documentId ?? ''}`} check={check} />
                    ))}
                  </ul>
                </Card>
              ))}
            </section>
          )}

          <div className="trips-people-docs">
            {people.map((member) => {
              const mine = docs.data.filter((d) => d.memberId === member.id);
              const hasPassport = mine.some((d) => d.type === 'passport');
              return (
                <Card key={member.id} padded={false} className="trips-person">
                  <header className="trips-person__head">
                    <Avatar member={member} size={40} />
                    <h2>{member.name}</h2>
                    {isAdult && (
                      <Button size="sm" variant="ghost" icon={<Plus size={16} />} onClick={() => setTarget({ memberId: member.id, type: hasPassport ? 'ghic' : 'passport' })} aria-label={`Add a document for ${member.name}`}>
                        Add
                      </Button>
                    )}
                  </header>
                  {mine.length === 0 ? (
                    <div className="trips-person__empty">
                      <p className="muted">{isAdult ? 'No passport saved yet.' : 'Nothing saved yet — ask a grown-up to add your passport.'}</p>
                      {isAdult && (
                        <Button onClick={() => setTarget({ memberId: member.id, type: 'passport' })}>
                          Add {member.id === me?.id ? 'my' : `${member.name}’s`} passport
                        </Button>
                      )}
                    </div>
                  ) : (
                    <div className="trips-person__docs">
                      {mine.map((doc) => (
                        <DocRow key={doc.id} doc={doc} today={today} onOpen={isAdult ? () => setTarget({ doc }) : undefined} />
                      ))}
                    </div>
                  )}
                  <NationalityRow member={member} value={nationalityOf.get(member.id) ?? null} canEdit={isAdult} />
                </Card>
              );
            })}
          </div>

          <div className="trips-docs-help">
            <p>Renewing a passport can take several weeks, so it is worth doing well before you book. Many countries also want months to spare on it.</p>
            <a className="trips-extlink" href="https://www.gov.uk/renew-adult-passport" target="_blank" rel="noopener noreferrer">
              <span>
                <strong>Renew or replace a passport</strong>
                <span>gov.uk</span>
              </span>
              <ExternalLink size={18} aria-hidden />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
            <a className="trips-extlink" href="https://www.gov.uk/foreign-travel-advice" target="_blank" rel="noopener noreferrer">
              <span>
                <strong>Entry rules for each country</strong>
                <span>gov.uk foreign travel advice</span>
              </span>
              <ExternalLink size={18} aria-hidden />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          </div>
        </>
      )}

      <DocEditor target={target} members={members} onClose={() => setTarget(null)} />
    </Page>
  );
}
