import { useMemo, useState, type FormEvent } from 'react';
import clsx from 'clsx';
import { ListPlus, Plus, X } from 'lucide-react';
import type { ID, Member, TripDetail, TripPackingCategory, TripPackingItem } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap } from '../../lib/hooks';
import { Avatar, Button, Checkbox, Chip, EmptyState, Modal, Select, Spinner, TextInput, toast, toastError } from '../../ui';
import { PlusBadge, PlusLock } from '../../lib/licence';
import { useAddPackingItem, useApplyPacking, useDeletePackingItem, usePackingTemplates, useTickPackingItem, useTrips } from './api';
import { PACKING_CATEGORIES } from './format';
import { Meter } from './parts';

type Who = 'all' | 'shared' | ID;

/** Start a list from a built-in template or from a trip you have packed for before. */
function StartSheet({ trip, open, onClose }: { trip: TripDetail; open: boolean; onClose: () => void }) {
  const { isAdult } = useAuth();
  const templates = usePackingTemplates(open);
  const others = (useTrips().data ?? []).filter((t) => t.id !== trip.id && t.packing.total > 0);
  const apply = useApplyPacking();
  const [from, setFrom] = useState('');

  const run = (input: { template?: string; fromTripId?: string }, name: string) =>
    apply.mutate(
      { tripId: trip.id, input: input as never },
      {
        onSuccess: ({ added }) => {
          toast(added ? `Added ${added} ${added === 1 ? 'thing' : 'things'} from ${name}` : `Everything from ${name} is already on the list`, added ? 'success' : 'info');
          onClose();
        },
        onError: toastError,
      },
    );

  return (
    <Modal open={open} onClose={onClose} title="Start from a list">
      <p className="muted">
        {isAdult
          ? 'Nothing already on the list is added twice.'
          : 'Nothing already on your list is added twice.'}
      </p>
      {templates.isPending ? (
        <Spinner />
      ) : (
        <div className="trips-kinds">
          {(templates.data ?? []).map((t) => (
            <button key={t.id} type="button" className="trips-kind trips-kind--tall" disabled={apply.isPending} onClick={() => run({ template: t.id }, t.name)}>
              <span className="trips-kind__emoji" aria-hidden>
                {t.emoji}
              </span>
              <span className="trips-kind__label">
                {t.name}
                <span>{t.description}</span>
              </span>
            </button>
          ))}
        </div>
      )}
      {others.length > 0 && (
        <form
          className="trips-copyfrom"
          onSubmit={(e) => {
            e.preventDefault();
            const other = others.find((t) => t.id === from);
            if (other) run({ fromTripId: other.id }, other.name);
          }}
        >
          <label htmlFor="trips-copyfrom">Or copy the list from another trip</label>
          <div className="trips-copyfrom__row">
            <Select id="trips-copyfrom" value={from} onChange={(e) => setFrom(e.target.value)}>
              <option value="">Choose a trip</option>
              {others.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.emoji} {t.name} ({t.packing.total} things)
                </option>
              ))}
            </Select>
            <Button type="submit" disabled={!from} loading={apply.isPending}>
              Copy
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function ListBlock({
  trip,
  owner,
  items,
  hidePacked,
  canChange,
}: {
  trip: TripDetail;
  owner: Member | null;
  items: TripPackingItem[];
  hidePacked: boolean;
  canChange: boolean;
}) {
  const tick = useTickPackingItem();
  const remove = useDeletePackingItem();
  const packed = items.filter((i) => i.packed).length;
  const shown = hidePacked ? items.filter((i) => !i.packed) : items;
  const groups = PACKING_CATEGORIES.map((c) => ({ ...c, items: shown.filter((i) => i.category === c.value) })).filter((g) => g.items.length > 0);

  return (
    <section className="trips-packlist" aria-label={owner ? `${owner.name}’s list` : 'Shared list'}>
      <header className="trips-packlist__head">
        {owner ? <Avatar member={owner} size={32} /> : <span className="trips-packlist__shared" aria-hidden>👪</span>}
        <div>
          <h3>{owner ? owner.name : 'Shared'}</h3>
          <span>{packed === items.length ? 'All packed' : `${items.length - packed} still to pack`}</span>
        </div>
        <span className="trips-packlist__count tabular">
          {packed}/{items.length}
        </span>
      </header>
      <Meter value={packed} max={items.length} tone={packed === items.length ? 'good' : 'accent'} label={`${packed} of ${items.length} packed`} />
      {groups.length === 0 ? (
        <p className="trips-quiet">Everything here is packed.</p>
      ) : (
        groups.map((group) => (
          <div key={group.value} className="trips-packgroup">
            <h4>
              <span aria-hidden>{group.emoji}</span> {group.label}
            </h4>
            <ul>
              {group.items.map((item) => (
                <li key={item.id} className={clsx('trips-packitem', item.packed && 'is-packed')}>
                  {canChange ? (
                    <Checkbox
                      checked={item.packed}
                      color={owner?.color}
                      onChange={(packed) => tick.mutate({ tripId: trip.id, id: item.id, packed }, { onError: toastError })}
                      label={
                        <>
                          {item.name}
                          {item.quantity > 1 && <span className="trips-packitem__qty"> ×{item.quantity}</span>}
                        </>
                      }
                    />
                  ) : (
                    <span className="trips-packitem__readonly">
                      <span aria-hidden>{item.packed ? '✓' : '○'}</span> {item.name}
                      {item.quantity > 1 && <span className="trips-packitem__qty"> ×{item.quantity}</span>}
                      <span className="sr-only">{item.packed ? ' (packed)' : ' (not packed yet)'}</span>
                    </span>
                  )}
                  {canChange && (
                    <button
                      type="button"
                      className="trips-packitem__remove"
                      aria-label={`Remove ${item.name}`}
                      onClick={() => remove.mutate({ tripId: trip.id, id: item.id }, { onError: toastError })}
                    >
                      <X size={16} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}

/** Packing lists: one each plus a shared one. Children tick their own; grown-ups can tick anything. */
export function PackingTab({ trip }: { trip: TripDetail }) {
  const { me, isAdult } = useAuth();
  const members = useMemberMap();
  const add = useAddPackingItem();
  const [who, setWho] = useState<Who>(() => (isAdult || !me ? 'all' : me.id));
  const [hidePacked, setHidePacked] = useState(false);
  const [starting, setStarting] = useState(false);
  const [name, setName] = useState('');
  const [category, setCategory] = useState<TripPackingCategory>('clothes');
  const [target, setTarget] = useState<string>(() => (isAdult || !me ? '' : me.id));

  const items = trip.packing.items;
  const travellers = trip.travellerIds.map((id) => members.get(id)).filter((m): m is Member => Boolean(m));
  // Anyone with things on a list gets a chip, even if they were later taken off the trip.
  const owners = useMemo(() => {
    const extra = [...new Set(items.map((i) => i.memberId).filter((id): id is ID => id !== null && !trip.travellerIds.includes(id)))].map((id) => members.get(id)).filter((m): m is Member => Boolean(m));
    return [...travellers, ...extra];
  }, [items, travellers, trip.travellerIds, members]);

  const byOwner = (memberId: ID | null) => items.filter((i) => i.memberId === memberId);
  const left = (list: TripPackingItem[]) => list.filter((i) => !i.packed).length;
  const canChange = (memberId: ID | null) => isAdult || memberId === null || memberId === me?.id;
  const targets = isAdult ? owners : owners.filter((m) => m.id === me?.id);

  const blocks: (Member | null)[] = who === 'all' ? [null, ...owners] : who === 'shared' ? [null] : [members.get(who) ?? null, null].filter((m, i, list) => list.indexOf(m) === i);
  const visible = blocks.filter((owner) => byOwner(owner?.id ?? null).length > 0);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = name.trim();
    if (!text) return;
    add.mutate(
      { tripId: trip.id, input: { name: text, category, memberId: target || null } },
      {
        onSuccess: () => setName(''),
        onError: toastError,
      },
    );
  };

  const pick = (next: Who) => {
    setWho(next);
    // New things go on the list being looked at.
    if (next === 'shared' || next === 'all') setTarget(isAdult ? '' : (me?.id ?? ''));
    else if (canChange(next)) setTarget(next);
  };

  const toPack = trip.packing.total - trip.packing.packed;

  return (
    <div className="trips-packing">
      <div className="trips-packing__summary">
        <div>
          <strong className="trips-packing__big">{trip.packing.total === 0 ? 'Nothing on the list yet' : toPack === 0 ? 'All packed' : `${toPack} still to pack`}</strong>
          {trip.packing.total > 0 && (
            <span className="muted">
              {trip.packing.packed} of {trip.packing.total} packed
            </span>
          )}
        </div>
        <PlusLock feature="trips.manage">
          {(locked) => (
            <Button icon={<ListPlus size={18} />} onClick={() => setStarting(true)} disabled={locked}>
              Start from a list {locked && <PlusBadge />}
            </Button>
          )}
        </PlusLock>
      </div>
      {trip.packing.total > 0 && <Meter value={trip.packing.packed} max={trip.packing.total} tone={toPack === 0 ? 'good' : 'accent'} label={`${trip.packing.packed} of ${trip.packing.total} packed`} />}

      <form className="trips-packadd" onSubmit={submit}>
        <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Add something to pack" aria-label="Something to pack" maxLength={80} enterKeyHint="done" />
        <div className="trips-packadd__row">
          <Select value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Whose list">
            <option value="">Shared</option>
            {targets.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id === me?.id ? 'My list' : `${m.name}’s list`}
              </option>
            ))}
          </Select>
          <Select value={category} onChange={(e) => setCategory(e.target.value as TripPackingCategory)} aria-label="Kind of thing">
            {PACKING_CATEGORIES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </Select>
          <PlusLock feature="trips.manage">
            {(locked) => (
              <Button variant="primary" type="submit" icon={<Plus size={18} />} loading={add.isPending} disabled={locked || !name.trim()}>
                Add {locked && <PlusBadge />}
              </Button>
            )}
          </PlusLock>
        </div>
      </form>

      {trip.packing.total === 0 ? (
        <EmptyState
          icon="🎒"
          title="Start your packing list"
          body="Begin with a ready-made list, or copy one from another trip."
          action={
            <PlusLock feature="trips.manage">
              {(locked) => (
                <Button variant="primary" icon={<ListPlus size={18} />} onClick={() => setStarting(true)} disabled={locked}>
                  Start from a list {locked && <PlusBadge />}
                </Button>
              )}
            </PlusLock>
          }
        />
      ) : (
        <>
          <div className="trips-chips" role="group" aria-label="Whose list to show">
            <Chip selected={who === 'all'} onClick={() => pick('all')}>
              Everyone
            </Chip>
            <Chip selected={who === 'shared'} onClick={() => pick('shared')}>
              Shared{left(byOwner(null)) ? ` · ${left(byOwner(null))}` : ''}
            </Chip>
            {owners.map((m) => (
              <Chip key={m.id} selected={who === m.id} color={m.color} onClick={() => pick(m.id)}>
                {m.id === me?.id ? 'Me' : m.name}
                {left(byOwner(m.id)) ? ` · ${left(byOwner(m.id))}` : ''}
              </Chip>
            ))}
            <Chip selected={hidePacked} onClick={() => setHidePacked((v) => !v)}>
              {hidePacked ? 'Showing what’s left' : 'Hide packed'}
            </Chip>
          </div>

          {visible.length === 0 ? (
            <p className="trips-quiet">Nothing on this list yet. Add something above, or start from a ready-made list.</p>
          ) : (
            <div className="trips-packlists">
              {visible.map((owner) => (
                <ListBlock key={owner?.id ?? 'shared'} trip={trip} owner={owner} items={byOwner(owner?.id ?? null)} hidePacked={hidePacked} canChange={canChange(owner?.id ?? null)} />
              ))}
            </div>
          )}
        </>
      )}

      <StartSheet trip={trip} open={starting} onClose={() => setStarting(false)} />
    </div>
  );
}
