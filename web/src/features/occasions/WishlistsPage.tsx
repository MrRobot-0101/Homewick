import { useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import clsx from 'clsx';
import { ExternalLink, Gift, Pencil, Plus, Trash2 } from 'lucide-react';
import type { ID, Member, Wishlist, WishlistItem, WishlistWant } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap, useMembers } from '../../lib/hooks';
import { Avatar, Button, EmptyState, Field, IconButton, LoadingBlock, Modal, Page, Select, Switch, TextArea, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { PlusBadge, PlusLock } from '../../lib/licence';
import { useClaimWish, useDeleteWish, useOccasions, useSaveWish, useUnclaimWish, useWishlists } from './api';
import { STATUS, WANT, mediumDate, parseMoney, pounds } from './format';
import { Choice, FormError, Group, LoadError, MoneyInput, Pill, Tabs } from './parts';

type WishTarget = { item?: WishlistItem; memberId: ID } | null;

function WishEditor({ target, ownerName, onClose }: { target: WishTarget; ownerName: string | null; onClose: () => void }) {
  const editing = target?.item;
  const save = useSaveWish();
  const remove = useDeleteWish();
  const [title, setTitle] = useState('');
  const [link, setLink] = useState('');
  const [price, setPrice] = useState('');
  const [want, setWant] = useState<WishlistWant>(2);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const open = target !== null;

  useEffect(() => {
    if (!open) return;
    setError(null);
    setTitle(editing?.title ?? '');
    setLink(editing?.link ?? '');
    setPrice(editing?.price !== null && editing?.price !== undefined ? String(editing.price) : '');
    setWant(editing?.want ?? 2);
    setNotes(editing?.notes ?? '');
  }, [open, editing]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!target) return;
    if (!title.trim()) return setError('Say what it is.');
    const amount = parseMoney(price);
    if (amount === undefined) return setError('The price should be a number, like 24.99.');
    const fields = { title: title.trim(), link: link.trim(), price: amount, want, notes: notes.trim() };
    save.mutate(
      { id: editing?.id, input: editing ? fields : { ...fields, memberId: target.memberId } },
      { onSuccess: () => { toast(editing ? 'Saved' : 'Added to the wishlist', 'success'); onClose(); }, onError: toastError },
    );
  };
  const del = async () => {
    if (!editing) return;
    if (!(await confirmDialog({ title: `Take “${editing.title}” off the list?`, confirmLabel: 'Remove', danger: true }))) return;
    remove.mutate(editing.id, { onSuccess: () => { toast('Removed'); onClose(); }, onError: toastError });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? 'Edit wish' : ownerName ? `Add to ${ownerName}’s wishlist` : 'Add to my wishlist'}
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
          <Button variant="primary" type="submit" form="occ-wish-form" loading={save.isPending}>
            {editing ? 'Save' : 'Add'}
          </Button>
        </>
      }
    >
      <form id="occ-wish-form" className="occ-form" onSubmit={submit}>
        <Field label="What is it?">
          <TextInput value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Roller skates, size 3" maxLength={120} autoFocus={!editing} />
        </Field>
        <Group label="How much do you want it?">
          <Choice size="sm" value={String(want) as '1' | '2' | '3'} onChange={(v) => setWant(Number(v) as WishlistWant)} options={([1, 2, 3] as const).map((w) => ({ value: String(w) as '1' | '2' | '3', label: WANT[w].label }))} />
        </Group>
        <div className="occ-form__row">
          <Field label="About how much?">
            <MoneyInput value={price} onChange={setPrice} />
          </Field>
          <Field label="Link">
            <TextInput value={link} onChange={(e) => setLink(e.target.value)} placeholder="Paste a web address" inputMode="url" autoCapitalize="none" maxLength={600} />
          </Field>
        </div>
        <Field label="Notes">
          <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Colour, size, which one exactly…" maxLength={1000} />
        </Field>
        <FormError message={error} />
      </form>
    </Modal>
  );
}

/** "I'm getting this": choose what it is for, and who else should not know. */
function ClaimSheet({ item, owner, onClose }: { item: WishlistItem | null; owner: Member | undefined; onClose: () => void }) {
  const { isAdult } = useAuth();
  const members = useMembers();
  const occasions = useOccasions().data ?? [];
  const claim = useClaimWish();
  const [occasionId, setOccasionId] = useState('');
  const [hideFromChildren, setHideFromChildren] = useState(false);
  const open = item !== null;
  // The occasions that make sense: their birthday, anything for everyone, anything about them.
  const choices = occasions.filter((o) => o.nextDate !== null && owner && (o.memberIds.includes(owner.id) || o.forEveryone));
  const first = choices[0]?.id ?? '';
  const hasChildren = members.some((m) => m.role === 'child' && m.id !== owner?.id);

  useEffect(() => {
    if (!open) return;
    setOccasionId(first);
    setHideFromChildren(isAdult && first === 'christmas');
  }, [open, first, isAdult]);

  const submit = () => {
    if (!item) return;
    claim.mutate(
      { id: item.id, input: { occasionId: occasionId || null, ...(isAdult ? { hideFromChildren } : {}) } },
      { onSuccess: () => { toast(`You’re getting “${item.title}” — ${owner?.name ?? 'they'} won’t know`, 'success'); onClose(); }, onError: (err) => { toastError(err); onClose(); } },
    );
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      title="I’m getting this"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit} loading={claim.isPending}>
            Yes, I’m getting it
          </Button>
        </>
      }
    >
      <p>
        <strong>{item?.title}</strong>
        {item?.price !== null && item?.price !== undefined ? ` · about ${pounds(item.price)}` : ''}
      </p>
      <p className="muted">
        {owner?.name ?? 'They'} will not see that anyone is getting it. Everyone else will, so nobody buys it twice.
      </p>
      <Field label="What is it for?">
        <Select
          value={occasionId}
          onChange={(e) => {
            setOccasionId(e.target.value);
            if (isAdult) setHideFromChildren(e.target.value === 'christmas');
          }}
        >
          {choices.map((o) => (
            <option key={o.id} value={o.id}>
              {o.title}
              {o.nextDate ? ` · ${mediumDate(o.nextDate)}` : ''}
            </option>
          ))}
          <option value="">No particular occasion</option>
        </Select>
      </Field>
      {isAdult && hasChildren && <Switch checked={hideFromChildren} onChange={setHideFromChildren} label="Keep it from the children too" description="They will not see that it is taken." />}
    </Modal>
  );
}

function ItemRow({ item, list, owner, onEdit, onClaim }: { item: WishlistItem; list: Wishlist; owner: Member | undefined; onEdit: () => void; onClaim: () => void }) {
  const { me } = useAuth();
  const members = useMemberMap();
  const unclaim = useUnclaimWish();
  const mine = list.memberId === me?.id;
  const active = item.claims.filter((c) => c.status !== 'given');
  const myClaim = active.find((c) => c.buyerId === me?.id);
  const other = active.find((c) => c.buyerId !== me?.id);
  const given = item.claims.find((c) => c.status === 'given');

  const changeMind = async () => {
    if (!(await confirmDialog({ title: 'Not getting it after all?', body: `“${item.title}” goes back to being up for grabs.`, confirmLabel: 'Yes, free it up' }))) return;
    unclaim.mutate(item.id, { onSuccess: () => toast('Freed up for someone else'), onError: toastError });
  };

  return (
    <li className={clsx('occ-wish', (myClaim || other) && 'occ-wish--claimed')}>
      <div className="occ-wish__text">
        <span className="occ-wish__title">{item.title}</span>
        <span className="occ-wish__meta">
          <span className={clsx('occ-hearts', `occ-hearts--${item.want}`)} aria-hidden>
            {WANT[item.want].hearts}
          </span>
          <span>{WANT[item.want].label}</span>
          {item.price !== null && <span>about {pounds(item.price)}</span>}
        </span>
        {item.notes && <span className="occ-wish__notes">{item.notes}</span>}
        {!mine && myClaim && (
          <span className="occ-wish__claim">
            <Pill tone="good">You’re getting this · {STATUS[myClaim.status].label.toLowerCase()}</Pill>
            {myClaim.status === 'idea' && (
              <button type="button" className="occ-linkbtn" onClick={changeMind}>
                Change my mind
              </button>
            )}
          </span>
        )}
        {!mine && !myClaim && other && (
          <span className="occ-wish__claim">
            <Pill tone="info">
              {members.get(other.buyerId ?? '')?.name ?? 'Someone'} is getting this · {STATUS[other.status].label.toLowerCase()}
            </Pill>
          </span>
        )}
        {!mine && !myClaim && !other && given && (
          <span className="occ-wish__claim">
            <Pill>Already given</Pill>
          </span>
        )}
      </div>
      <div className="occ-wish__actions">
        {item.link && (
          <a className="h-iconbtn h-iconbtn--ghost h-iconbtn--md" href={item.link} target="_blank" rel="noopener noreferrer" aria-label={`Open the link for ${item.title} (new tab)`} title="Open link">
            <ExternalLink size={18} />
          </a>
        )}
        {list.canEdit && (
          <IconButton label={`Edit ${item.title}`} onClick={onEdit}>
            <Pencil size={18} />
          </IconButton>
        )}
        {!mine && !myClaim && !other && !given && (
          <Button size="sm" variant="primary" icon={<Gift size={16} />} onClick={onClaim}>
            I’m getting this
          </Button>
        )}
      </div>
      {!mine && owner && <span className="sr-only">{owner.name} cannot see who is getting it.</span>}
    </li>
  );
}

/** /occasions/wishlists — your own list, and everyone else's with a quiet "I'm getting this". */
export function WishlistsPage() {
  const { me } = useAuth();
  const members = useMemberMap();
  const query = useWishlists();
  const [params, setParams] = useSearchParams();
  const [editor, setEditor] = useState<WishTarget>(null);
  const [claiming, setClaiming] = useState<WishlistItem | null>(null);

  const lists = query.data ?? [];
  const who = params.get('who');
  const current = lists.find((l) => l.memberId === who) ?? lists.find((l) => l.memberId === me?.id) ?? lists[0];
  const owner = current ? members.get(current.memberId) : undefined;
  const mine = current?.memberId === me?.id;

  return (
    <Page
      title="Occasions"
      subtitle="What everyone would love"
      className="occ"
      actions={
        current?.canEdit ? (
          <PlusLock feature="occasions.manage">
            {(locked) => (
              <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditor({ memberId: current.memberId })} disabled={locked}>
                {mine ? 'Add a wish' : `Add for ${owner?.name ?? 'them'}`} {locked && <PlusBadge />}
              </Button>
            )}
          </PlusLock>
        ) : undefined
      }
    >
      <Tabs />
      {query.isPending ? (
        <LoadingBlock label="Fetching the wishlists…" />
      ) : query.isError || !current ? (
        <LoadError what="the wishlists" onRetry={() => void query.refetch()} />
      ) : (
        <>
          <div className="occ-chips occ-chips--scroll" role="tablist" aria-label="Whose wishlist">
            {lists.map((l) => {
              const m = members.get(l.memberId);
              if (!m) return null;
              const on = l.memberId === current.memberId;
              return (
                <button key={l.memberId} type="button" role="tab" aria-selected={on} className={clsx('occ-person', on && 'is-selected')} style={{ '--member-color': m.color } as CSSProperties} onClick={() => setParams(l.memberId === me?.id ? {} : { who: l.memberId }, { replace: true })}>
                  <Avatar member={m} size={26} />
                  {l.memberId === me?.id ? 'Mine' : m.name}
                  <span className="occ-person__count">{l.items.length}</span>
                </button>
              );
            })}
          </div>

          {!mine && <p className="occ-secret-note">🤫 {owner?.name ?? 'They'} can’t see who is getting what — or that anything is taken.</p>}

          {current.items.length === 0 ? (
            <EmptyState
              icon={mine ? '🌠' : '📝'}
              title={mine ? 'Your wishlist is empty' : `${owner?.name ?? 'They'} has not added anything yet`}
              body={mine ? 'Add a few things you would love.' : current.canEdit ? 'You can add things for them.' : 'Give them a nudge before the next birthday.'}
              action={
                current.canEdit ? (
                  <PlusLock feature="occasions.manage">
                    {(locked) => (
                      <Button variant="primary" icon={<Plus size={18} />} onClick={() => setEditor({ memberId: current.memberId })} disabled={locked}>
                        {mine ? 'Add my first wish' : `Add for ${owner?.name ?? 'them'}`} {locked && <PlusBadge />}
                      </Button>
                    )}
                  </PlusLock>
                ) : undefined
              }
            />
          ) : (
            <ul className="occ-wishes">
              {current.items.map((item) => (
                <ItemRow key={item.id} item={item} list={current} owner={owner} onEdit={() => setEditor({ item, memberId: current.memberId })} onClaim={() => setClaiming(item)} />
              ))}
            </ul>
          )}
        </>
      )}
      <WishEditor target={editor} ownerName={editor && editor.memberId !== me?.id ? (members.get(editor.memberId)?.name ?? null) : null} onClose={() => setEditor(null)} />
      <ClaimSheet item={claiming} owner={claiming ? members.get(claiming.memberId) : undefined} onClose={() => setClaiming(null)} />
    </Page>
  );
}
