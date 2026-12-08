import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Archive, ChevronRight, Pencil, Plus, Trash2, UserPlus } from 'lucide-react';
import type { GiftIdea, OccasionPerson } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { Button, Card, EmptyState, Field, IconButton, LoadingBlock, Modal, Page, SectionTitle, Switch, TextArea, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { useAnyTimeGifts, useDeletePerson, useOccasions, useOccasionsSettings, usePeople, useSaveOccasionsSettings, useSavePerson } from './api';
import { giftLine } from './ComingUpPage';
import { countdown, dayMonth, fullDate, isDate, mediumDate, occasionTitle, onlyAboutMe, pounds, recipientKey, useRecipientNames } from './format';
import { GiftEditor, type GiftEditorTarget } from './GiftEditor';
import { GiftRow } from './GiftRow';
import { FormError, IconTile, LoadError, MoneyInput, Pill, Tabs } from './parts';

type PersonTarget = { person?: OccasionPerson } | null;

/** Add or change someone outside the household: a grandparent, a friend, a teacher. */
function PersonEditor({ target, onClose }: { target: PersonTarget; onClose: () => void }) {
  const editing = target?.person;
  const save = useSavePerson();
  const remove = useDeletePerson();
  const [name, setName] = useState('');
  const [relationship, setRelationship] = useState('');
  const [birthday, setBirthday] = useState('');
  const [yearKnown, setYearKnown] = useState(true);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const open = target !== null;

  useEffect(() => {
    if (!open) return;
    setError(null);
    setName(editing?.name ?? '');
    setRelationship(editing?.relationship ?? '');
    setBirthday(editing?.birthday ?? '');
    setYearKnown(editing?.birthYearKnown ?? true);
    setNotes(editing?.notes ?? '');
  }, [open, editing]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setError('Give them a name.');
    if (birthday && !isDate(birthday)) return setError('That birthday does not look like a date.');
    save.mutate(
      { id: editing?.id, input: { name: name.trim(), relationship: relationship.trim(), birthday: birthday || null, birthYearKnown: yearKnown, notes: notes.trim() } },
      { onSuccess: () => { toast(editing ? 'Saved' : `${name.trim()} added`, 'success'); onClose(); }, onError: toastError },
    );
  };
  const del = async () => {
    if (!editing) return;
    if (!(await confirmDialog({ title: `Remove ${editing.name}?`, body: 'Their birthday and any gift ideas for them go too.', confirmLabel: 'Remove', danger: true }))) return;
    remove.mutate(editing.id, { onSuccess: () => { toast(`${editing.name} removed`); onClose(); }, onError: toastError });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? `Edit ${editing.name}` : 'Add someone'}
      footer={
        <>
          {editing && (
            <Button variant="ghost" icon={<Trash2 size={18} />} onClick={del} className="occ-footer-left">
              Remove
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="occ-person-form" loading={save.isPending}>
            {editing ? 'Save' : 'Add'}
          </Button>
        </>
      }
    >
      <form id="occ-person-form" className="occ-form" onSubmit={submit}>
        <div className="occ-form__row">
          <Field label="Name">
            <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Grandma Jean" maxLength={60} autoFocus={!editing} />
          </Field>
          <Field label="Who are they?">
            <TextInput value={relationship} onChange={(e) => setRelationship(e.target.value)} placeholder="Grandma, friend, teacher…" maxLength={40} />
          </Field>
        </div>
        <Field label="Birthday" hint="Optional. With a birthday they get a countdown and reminders.">
          <TextInput type="date" value={birthday} onChange={(e) => setBirthday(e.target.value)} />
        </Field>
        {birthday && <Switch checked={yearKnown} onChange={setYearKnown} label="That is the right year" description="Turn off if you only know the day — Homewick then leaves their age out." />}
        <Field label="Notes">
          <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Sizes, favourite things, what not to buy…" maxLength={1000} />
        </Field>
        <FormError message={error} />
      </form>
    </Modal>
  );
}

/** The children's price limit: a planning limit for their present ideas, set by a grown-up. */
function ChildLimitSheet({ open, current, onClose }: { open: boolean; current: number; onClose: () => void }) {
  const save = useSaveOccasionsSettings();
  const [text, setText] = useState('');
  useEffect(() => {
    if (open) setText(String(current));
  }, [open, current]);
  const value = /^\d{1,5}$/.test(text.trim()) ? Number(text.trim()) : null;
  const invalid = value === null || value > 10000;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (invalid) return;
    save.mutate({ childPriceLimit: value }, { onSuccess: () => { toast('Limit saved', 'success'); onClose(); }, onError: toastError });
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      title="Children’s price limit"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="occ-limit-form" loading={save.isPending} disabled={invalid}>
            Save
          </Button>
        </>
      }
    >
      <form id="occ-limit-form" className="occ-form" onSubmit={submit}>
        <Field label="Highest price on a child’s gift idea" error={text.trim() && invalid ? 'Whole pounds, from £0 to £10,000.' : undefined}>
          <MoneyInput value={text} onChange={setText} autoFocus aria-label="Highest price, in pounds" />
        </Field>
        <p className="muted occ-hint">
          This is a planning limit for the ideas children jot down. It is not permission to spend anything, and it does not touch anyone’s money.
        </p>
      </form>
    </Modal>
  );
}

/** For grown-ups: the children's planning limit, and presents kept for people who have left. */
function MoreOptions() {
  const settings = useOccasionsSettings();
  const [open, setOpen] = useState(false);
  const limit = settings.data?.childPriceLimit;
  return (
    <section aria-label="More options">
      <SectionTitle>More options</SectionTitle>
      <ul className="occ-list">
        <li className="occ-row occ-row--static">
          <IconTile>🧒</IconTile>
          <span className="occ-row__text">
            <span className="occ-row__title">Children’s price limit</span>
            <span className="occ-row__meta">
              {settings.isPending ? 'Loading…' : settings.isError ? 'Couldn’t load it just now' : `Up to ${pounds(limit ?? 0)} per idea — a planning limit, not permission to spend`}
            </span>
          </span>
          <Button size="sm" onClick={() => setOpen(true)} disabled={limit === undefined}>
            Change
          </Button>
        </li>
        <li>
          <Link to="/occasions/former" className="occ-row">
            <IconTile>
              <Archive size={20} aria-hidden />
            </IconTile>
            <span className="occ-row__text">
              <span className="occ-row__title">People who have left</span>
              <span className="occ-row__meta">Presents and notes kept after someone left the household</span>
            </span>
            <ChevronRight size={20} aria-hidden className="occ-row__go" />
          </Link>
        </li>
      </ul>
      <ChildLimitSheet open={open} current={limit ?? 500} onClose={() => setOpen(false)} />
    </section>
  );
}

/** /occasions/gifts — where the presents stand for each occasion, ideas for any time, and the people outside the household. */
export function GiftsPage() {
  const { me, isAdult } = useAuth();
  const occasions = useOccasions();
  const anyTime = useAnyTimeGifts();
  const people = usePeople();
  const nameOf = useRecipientNames();
  const [gift, setGift] = useState<GiftEditorTarget>(null);
  const [person, setPerson] = useState<PersonTarget>(null);

  // Occasions worth shopping for now: the next four months, or anything that already has ideas.
  const shopping = useMemo(() => (occasions.data ?? []).filter((o) => o.nextDate !== null && ((o.daysUntil ?? 999) <= 120 || (o.gifts?.total ?? 0) > 0)), [occasions.data]);
  const loose = useMemo(() => {
    const groups = new Map<string, { name: string; gifts: GiftIdea[] }>();
    for (const g of anyTime.data ?? []) {
      const key = recipientKey(g.recipient);
      const group = groups.get(key) ?? { name: nameOf(g.recipient), gifts: [] };
      group.gifts.push(g);
      groups.set(key, group);
    }
    return [...groups.entries()];
  }, [anyTime.data, nameOf]);

  return (
    <Page
      title="Occasions"
      subtitle="Gift ideas, budgets and who has bought what"
      className="occ"
      actions={
        <Button variant="primary" icon={<Plus size={18} />} onClick={() => setGift({})}>
          Gift idea
        </Button>
      }
    >
      <Tabs />
      <p className="occ-secret-note">🤫 Nobody ever sees presents that are for them — not the ideas, not the totals.</p>

      <section aria-label="Presents to sort out">
        <SectionTitle>Presents to sort out</SectionTitle>
        {occasions.isPending ? (
          <LoadingBlock />
        ) : occasions.isError ? (
          <LoadError what="the occasions" onRetry={() => void occasions.refetch()} />
        ) : shopping.length === 0 ? (
          <p className="muted occ-hint">Nothing in the next few months. Ideas you jot down in the meantime are kept below.</p>
        ) : (
          <ul className="occ-list">
            {shopping.map((o) => {
              const own = onlyAboutMe(o, me?.id);
              const line = giftLine(o.gifts, own);
              const days = o.daysUntil ?? 0;
              return (
                <li key={o.id}>
                  <Link to={`/occasions/o/${o.id}`} className="occ-row">
                    <IconTile>{o.icon}</IconTile>
                    <span className="occ-row__text">
                      <span className="occ-row__title">{occasionTitle(o, me?.id)}</span>
                      <span className="occ-row__meta">
                        {o.nextDate && mediumDate(o.nextDate)} · {countdown(days)}
                      </span>
                      {line && (
                        <span className="occ-row__gifts">
                          {line}
                          {o.gifts && o.gifts.budget !== null && o.gifts.spent !== null && ` · ${pounds(o.gifts.spent)} of ${pounds(o.gifts.budget)}`}
                        </span>
                      )}
                    </span>
                    {o.gifts && o.gifts.toBuy > 0 && days <= 21 ? <Pill tone="accent">{o.gifts.toBuy} to buy</Pill> : <ChevronRight size={20} aria-hidden className="occ-row__go" />}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-label="Ideas for any time">
        <SectionTitle>Ideas for any time</SectionTitle>
        {anyTime.isPending ? (
          <LoadingBlock />
        ) : loose.length === 0 ? (
          <p className="muted occ-hint">Spotted something perfect in June? Add it as a gift idea without an occasion and it waits here until you need it.</p>
        ) : (
          <div className="occ-recipients">
            {loose.map(([key, group]) => (
              <Card key={key} className="occ-recipient" padded={false}>
                <header className="occ-recipient__head">
                  <div className="occ-recipient__title">
                    <h3>For {group.name}</h3>
                  </div>
                </header>
                <ul className="occ-gifts">
                  {group.gifts.map((g) => (
                    <GiftRow key={g.id} gift={g} onOpen={(x) => setGift({ gift: x })} showStatusButton={false} />
                  ))}
                </ul>
              </Card>
            ))}
          </div>
        )}
      </section>

      <section aria-label="People we buy for">
        <SectionTitle
          action={
            isAdult ? (
              <Button size="sm" icon={<UserPlus size={16} />} onClick={() => setPerson({})}>
                Add someone
              </Button>
            ) : undefined
          }
        >
          People we buy for
        </SectionTitle>
        {people.isPending ? (
          <LoadingBlock />
        ) : (people.data ?? []).length === 0 ? (
          <EmptyState
            icon="👵"
            title="Just the household so far"
            body="Add grandparents, friends, teachers — anyone outside the house you buy for. With a birthday they get a countdown and reminders too."
            action={
              isAdult ? (
                <Button variant="primary" icon={<UserPlus size={18} />} onClick={() => setPerson({})}>
                  Add someone
                </Button>
              ) : undefined
            }
          />
        ) : (
          <ul className="occ-list">
            {(people.data ?? []).map((p) => (
              <li key={p.id} className="occ-row occ-row--static">
                <span className="occ-person__initial occ-person__initial--lg" aria-hidden>
                  {p.name.slice(0, 1).toUpperCase()}
                </span>
                <span className="occ-row__text">
                  <span className="occ-row__title">{p.name}</span>
                  <span className="occ-row__meta">
                    {[p.relationship, p.birthday ? `Birthday ${p.birthYearKnown ? fullDate(p.birthday) : dayMonth(p.birthday)}` : null].filter(Boolean).join(' · ') || 'No birthday yet'}
                  </span>
                </span>
                <Button size="sm" onClick={() => setGift({ recipient: { type: 'person', id: p.id } })}>
                  Idea
                </Button>
                {isAdult && (
                  <IconButton label={`Edit ${p.name}`} onClick={() => setPerson({ person: p })}>
                    <Pencil size={18} />
                  </IconButton>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {isAdult && <MoreOptions />}

      <GiftEditor target={gift} onClose={() => setGift(null)} />
      <PersonEditor target={person} onClose={() => setPerson(null)} />
    </Page>
  );
}
