import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Bell, Pencil, Plus, Wallet } from 'lucide-react';
import type { GiftRecipient, GiftRecipientGroup, ID, OccasionGiftsView } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap } from '../../lib/hooks';
import { Avatar, Button, Card, EmptyState, Field, IconButton, LoadingBlock, Modal, Page, SectionTitle, toast, toastError } from '../../ui';
import { PlusBadge, PlusLock } from '../../lib/licence';
import { useOccasionGifts, useSetBudget } from './api';
import { countdown, countdownParts, longDate, useOccasionTitle, onlyAboutMe, parseMoney, pounds, reminderLabel } from './format';
import { GiftEditor, type GiftEditorTarget } from './GiftEditor';
import { GiftRow } from './GiftRow';
import { NotesSection } from './NotesSection';
import { OccasionEditor, type OccasionEditorTarget } from './OccasionEditor';
import { BudgetBar, IconTile, MoneyInput, Tabs } from './parts';

interface BudgetTarget {
  recipient: GiftRecipient | null;
  name: string;
  current: number | null;
}

/** Set (or clear) a budget: for one person, or for the whole occasion. */
function BudgetSheet({ occasionId, target, onClose }: { occasionId: ID; target: BudgetTarget | null; onClose: () => void }) {
  const set = useSetBudget(occasionId);
  const [text, setText] = useState('');
  const [seen, setSeen] = useState<BudgetTarget | null>(null);
  if (target !== seen) {
    setSeen(target);
    setText(target?.current !== null && target?.current !== undefined ? String(target.current) : '');
  }
  const amount = parseMoney(text);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!target || amount === undefined) return;
    set.mutate({ recipient: target.recipient, amount }, { onSuccess: () => { toast(amount === null ? 'Budget removed' : 'Budget saved', 'success'); onClose(); }, onError: toastError });
  };
  return (
    <Modal
      open={target !== null}
      onClose={onClose}
      size="sm"
      title={target?.recipient ? `Budget for ${target.name}` : 'Overall budget'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="occ-budget-form" loading={set.isPending} disabled={amount === undefined}>
            Save
          </Button>
        </>
      }
    >
      <form id="occ-budget-form" onSubmit={submit} className="occ-form">
        <Field label="How much to spend" hint="Leave it empty for no budget." error={amount === undefined ? 'That should be a number, like 50.' : undefined}>
          <MoneyInput value={text} onChange={setText} autoFocus />
        </Field>
        <p className="muted occ-hint">{target?.recipient ? `${target.name} never sees this.` : 'For everyone’s presents together. Each person only ever sees figures that leave their own presents out.'}</p>
      </form>
    </Modal>
  );
}

function RecipientCard({ group, isAdult, onAdd, onOpen, onBudget, past }: { group: GiftRecipientGroup; isAdult: boolean; onAdd: () => void; onOpen: Parameters<typeof GiftRow>[0]['onOpen']; onBudget: () => void; past: boolean }) {
  const members = useMemberMap();
  const member = group.recipient.type === 'member' ? members.get(group.recipient.id) : null;
  return (
    <Card className="occ-recipient" padded={false}>
      <header className="occ-recipient__head">
        {member ? <Avatar member={member} size={36} /> : <span className="occ-person__initial occ-person__initial--lg" aria-hidden>{group.name.slice(0, 1).toUpperCase()}</span>}
        <div className="occ-recipient__title">
          <h3>{group.name}</h3>
          <span className="muted">
            {group.gifts.length === 0 ? 'No ideas yet' : group.gifts.length === 1 ? '1 present' : `${group.gifts.length} presents`}
            {group.money && group.money.budget === null && group.money.planned > 0 ? ` · ${pounds(group.money.planned)}` : ''}
          </span>
        </div>
        {isAdult && !past && (
          <IconButton label={`Budget for ${group.name}`} onClick={onBudget}>
            <Wallet size={18} />
          </IconButton>
        )}
        {!past && (
          <PlusLock feature="occasions.manage">
            {(locked) => (
              <Button size="sm" icon={<Plus size={16} />} onClick={onAdd} disabled={locked}>
                Idea {locked && <PlusBadge />}
              </Button>
            )}
          </PlusLock>
        )}
      </header>
      {group.money && group.money.budget !== null && (
        <div className="occ-recipient__budget">
          <BudgetBar money={group.money} compact />
        </div>
      )}
      {group.gifts.length > 0 && (
        <ul className="occ-gifts">
          {group.gifts.map((g) => (
            <GiftRow key={g.id} gift={g} onOpen={onOpen} showStatusButton={!past} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function GiftsSection({ view, year, onYear }: { view: OccasionGiftsView; year: number | undefined; onYear: (y: number | undefined) => void }) {
  const { me, isAdult } = useAuth();
  const [gift, setGift] = useState<GiftEditorTarget>(null);
  const [budget, setBudget] = useState<BudgetTarget | null>(null);
  const occasion = view.occasion;
  // About exactly one member (a birthday, Mother's Day for Mum): presents are budgeted for that person, never overall.
  const aboutOne = occasion.kind === 'birthday' || (!occasion.forEveryone && occasion.memberIds.length === 1 && occasion.personIds.length === 0);
  const ownBirthday = onlyAboutMe(occasion, me?.id);
  // A budget is never shown to, or set by, anyone it would buy presents for.
  const canSetOverall = isAdult && !aboutOne && (occasion.forEveryone || !occasion.memberIds.includes(me?.id ?? ''));
  const past = year !== undefined;
  // When the day is about one person (other than you), a new idea is for them unless you say otherwise.
  const about: GiftRecipient[] = [...occasion.memberIds.filter((id) => id !== me?.id).map((id) => ({ type: 'member' as const, id })), ...occasion.personIds.map((id) => ({ type: 'person' as const, id }))];
  const newIdea: GiftEditorTarget = { occasionId: occasion.id, recipient: about.length === 1 ? about[0] : undefined };

  if (ownBirthday && view.groups.length === 0) {
    return (
      <EmptyState
        icon="🤫"
        title="No peeking"
        body="This one is about you, so there is nothing to see here. If there is something you would love, pop it on your wishlist."
        action={
          <Link to="/occasions/wishlists" className="h-btn h-btn--primary h-btn--md">
            <span>Open my wishlist</span>
          </Link>
        }
      />
    );
  }

  return (
    <section className="occ-gifts-section" aria-label="Presents">
      <SectionTitle
        action={
          !past ? (
            <PlusLock feature="occasions.manage">
              {(locked) => (
                <Button size="sm" variant="primary" icon={<Plus size={16} />} onClick={() => setGift(newIdea)} disabled={locked}>
                  Gift idea {locked && <PlusBadge />}
                </Button>
              )}
            </PlusLock>
          ) : undefined
        }
      >
        {past ? `Presents in ${view.year}` : 'Presents'}
      </SectionTitle>

      {view.earlierYears.length > 0 && (
        <div className="occ-years" role="group" aria-label="Which year">
          <button type="button" className="occ-choice" aria-pressed={!past} onClick={() => onYear(undefined)}>
            This time
          </button>
          {view.earlierYears.map((y) => (
            <button key={y} type="button" className="occ-choice" aria-pressed={year === y} onClick={() => onYear(y)}>
              {y}
            </button>
          ))}
        </div>
      )}

      {view.excludesYou && !past && <p className="occ-secret-note">🤫 Anything planned for you is left out — of the lists and of the totals.</p>}

      {view.overall && !past && (canSetOverall || (view.groups.length > 1 && (view.overall.budget !== null || view.overall.planned > 0))) && (
        <Card className="occ-overall">
          <div className="occ-overall__head">
            <strong>{!canSetOverall ? 'Spending' : view.overallBudget !== null || view.overall.budget === null ? 'Budget for everyone' : 'Budgets added up'}</strong>
            {canSetOverall && (
              <Button size="sm" variant="ghost" icon={<Wallet size={16} />} onClick={() => setBudget({ recipient: null, name: 'everyone', current: view.overallBudget })}>
                {view.overallBudget === null ? 'Set a budget' : 'Change'}
              </Button>
            )}
          </div>
          {view.overall.budget === null && view.overall.planned === 0 ? <p className="muted">No budget yet.</p> : <BudgetBar money={view.overall} />}
          {view.overall.unpriced > 0 && (
            <p className="muted occ-budget__note">
              {view.overall.unpriced === 1 ? '1 present has' : `${view.overall.unpriced} presents have`} no price yet.
            </p>
          )}
        </Card>
      )}

      {view.groups.length === 0 ? (
        <EmptyState icon="🎁" title="No gift ideas yet" body="Add the first idea — the person it is for will never see it." action={!past ? <PlusLock feature="occasions.manage">{(locked) => (<Button variant="primary" icon={<Plus size={18} />} onClick={() => setGift(newIdea)} disabled={locked}>Add a gift idea {locked && <PlusBadge />}</Button>)}</PlusLock> : undefined} />
      ) : (
        <div className="occ-recipients">
          {view.groups.map((g) => (
            <RecipientCard
              key={`${g.recipient.type}:${g.recipient.id}`}
              group={g}
              isAdult={isAdult}
              past={past}
              onAdd={() => setGift({ occasionId: occasion.id, recipient: g.recipient })}
              onOpen={(x) => setGift({ gift: x })}
              onBudget={() => setBudget({ recipient: g.recipient, name: g.name, current: g.money?.budget ?? null })}
            />
          ))}
        </div>
      )}

      <GiftEditor target={gift} onClose={() => setGift(null)} />
      <BudgetSheet occasionId={occasion.id} target={budget} onClose={() => setBudget(null)} />
    </section>
  );
}

/** /occasions/o/:id — one occasion: the countdown, its reminders, and the presents the viewer may see. */
export function OccasionPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { me, isAdult } = useAuth();
  const titleOf = useOccasionTitle(me?.id);
  const [year, setYear] = useState<number | undefined>(undefined);
  const query = useOccasionGifts(id, year);
  const [editor, setEditor] = useState<OccasionEditorTarget>(null);

  const back = (
    <Link to="/occasions" className="occ-back">
      <ArrowLeft size={18} aria-hidden /> Occasions
    </Link>
  );

  if (query.isPending) {
    return (
      <Page className="occ">
        {back}
        <LoadingBlock />
      </Page>
    );
  }
  if (query.isError || !query.data) {
    return (
      <Page className="occ">
        {back}
        <EmptyState icon="🎈" title="That occasion is not here" body="It may have been deleted." action={<Button onClick={() => navigate('/occasions')}>Back to Occasions</Button>} />
      </Page>
    );
  }

  const view = query.data;
  const o = view.occasion;
  const parts = o.daysUntil !== null ? countdownParts(o.daysUntil) : null;
  return (
    <Page className="occ">
      {back}
      <Tabs />
      <header className="occ-detail">
        <IconTile size="lg">{o.icon}</IconTile>
        <div className="occ-detail__text">
          <h1>{titleOf(o)}</h1>
          <p className="muted">
            {o.nextDate ? longDate(o.nextDate) : `Was on ${longDate(o.date)}`}
            {o.yearsLabel && ` · ${o.yearsLabel}`}
          </p>
          {o.daysUntil !== null && <p className="occ-detail__when">{countdown(o.daysUntil)}</p>}
        </div>
        {parts && (
          <span className="occ-detail__count" aria-hidden>
            <strong>{parts.value}</strong>
            <span>{parts.unit}</span>
          </span>
        )}
        {isAdult && (
          <IconButton label="Edit occasion" variant="solid" onClick={() => setEditor({ occasion: o })}>
            <Pencil size={18} />
          </IconButton>
        )}
      </header>

      {o.remindDaysBefore.length > 0 && (
        <div className="occ-facts">
          {o.remindDaysBefore.length > 0 && (
            <p>
              <Bell size={16} aria-hidden /> Reminders: {o.remindDaysBefore.map((d) => reminderLabel(d).toLowerCase()).join(', ')}
            </p>
          )}
        </div>
      )}

      <NotesSection occasion={o} aboutMe={!o.forEveryone && Boolean(me) && o.memberIds.includes(me?.id ?? '')} />

      <GiftsSection view={view} year={year} onYear={setYear} />
      <OccasionEditor target={editor} onClose={() => setEditor(null)} onDeleted={() => navigate('/occasions')} />
    </Page>
  );
}
