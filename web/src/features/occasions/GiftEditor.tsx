import { useEffect, useState, type FormEvent } from 'react';
import { Trash2 } from 'lucide-react';
import type { GiftIdea, GiftIdeaInput, GiftRecipient, GiftStatus, ID } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { useMembers } from '../../lib/hooks';
import { PlusButton } from '../../lib/licence';
import { Button, Field, Modal, Select, Switch, TextArea, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { Attachments } from '../attachments/Attachments';
import { useDeleteGift, useOccasions, useOccasionsSettings, usePeople, useSaveGift } from './api';
import { STATUS, STATUS_ORDER, mediumDate, useOccasionTitle, parseMoney, pounds, useRecipientNames } from './format';
import { Choice, FormError, Group, MemberChips, MoneyInput, RecipientPicker } from './parts';

export type GiftEditorTarget = {
  gift?: GiftIdea;
  /** Start with this person chosen. */
  recipient?: GiftRecipient;
  /** Start with this occasion chosen (null = any time). */
  occasionId?: ID | null;
} | null;

/** Choosing Christmas hides a grown-up's present from the children; they can still turn that off below. */
export const hiddenAfterChoosing = (occasionId: string, hidden: boolean, isAdult: boolean): boolean => hidden || (isAdult && occasionId === 'christmas');

/** What the sheet changed, compared with the present as it was when the sheet opened. */
function changedSince(opened: GiftIdea, input: GiftIdeaInput): Partial<GiftIdeaInput> {
  const before: GiftIdeaInput = {
    recipient: opened.recipient,
    name: opened.name.trim(),
    price: opened.price,
    shop: opened.shop.trim(),
    link: opened.link.trim(),
    occasionId: opened.occasionId,
    buyerId: opened.buyerId,
    status: opened.status,
    notes: opened.notes.trim(),
    hiddenFrom: opened.hiddenFrom,
    hideFromChildren: opened.hideFromChildren,
  };
  const same = (key: keyof GiftIdeaInput) =>
    key === 'recipient'
      ? input.recipient.type === before.recipient.type && input.recipient.id === before.recipient.id
      : key === 'hiddenFrom'
        ? [...(input.hiddenFrom ?? [])].sort().join() === [...(before.hiddenFrom ?? [])].sort().join()
        : input[key] === before[key];
  const keys = (Object.keys(input) as (keyof GiftIdeaInput)[]).filter((key) => !same(key));
  // Taking a bought present back a step says who is buying it too, so anyone who can see it may put a slip right.
  if (input.status && input.status !== 'idea' && before.status && STATUS_ORDER.indexOf(input.status) < STATUS_ORDER.indexOf(before.status) && !keys.includes('buyerId')) keys.push('buyerId');
  return Object.fromEntries(keys.map((key) => [key, input[key]]));
}

/** Add a gift idea or change one: what, for whom, how much, who is buying, and who must not see it. */
export function GiftEditor({ target, onClose }: { target: GiftEditorTarget; onClose: () => void }) {
  const { me, isAdult } = useAuth();
  const titleOf = useOccasionTitle(me?.id);
  // Children's ideas are checked against the household's planning limit (a grown-up sets it).
  const childLimit = useOccasionsSettings().data?.childPriceLimit ?? 500;
  const members = useMembers();
  const people = usePeople().data ?? [];
  const occasions = useOccasions().data ?? [];
  const nameOf = useRecipientNames();
  const save = useSaveGift();
  const remove = useDeleteGift();
  const editing = target?.gift;
  const canChange = !editing || isAdult || editing.createdBy === me?.id;

  const [recipient, setRecipient] = useState<GiftRecipient | null>(null);
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [shop, setShop] = useState('');
  const [link, setLink] = useState('');
  const [occasionId, setOccasionId] = useState<string>('');
  const [buyerId, setBuyerId] = useState<string>('');
  const [status, setStatus] = useState<GiftStatus>('idea');
  const [notes, setNotes] = useState('');
  const [hiddenFrom, setHiddenFrom] = useState<ID[]>([]);
  const [hideFromChildren, setHideFromChildren] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = target !== null;
  useEffect(() => {
    if (!open || !target) return;
    setError(null);
    const g = target.gift;
    setRecipient(g?.recipient ?? target.recipient ?? null);
    setName(g?.name ?? '');
    setPrice(g?.price !== null && g?.price !== undefined ? String(g.price) : '');
    setShop(g?.shop ?? '');
    setLink(g?.link ?? '');
    const occ = g ? g.occasionId : (target.occasionId ?? null);
    setOccasionId(occ ?? '');
    setBuyerId(g?.buyerId ?? '');
    setStatus(g?.status ?? 'idea');
    setNotes(g?.notes ?? '');
    setHiddenFrom(g?.hiddenFrom ?? []);
    // A grown-up's Christmas idea starts off hidden from the children (Father Christmas has a reputation to keep).
    setHideFromChildren(g ? g.hideFromChildren : isAdult && occ === 'christmas');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, target]);

  const hasChildren = members.some((m) => m.role === 'child');
  const recipientMemberId = recipient?.type === 'member' ? recipient.id : null;
  const buyers = members.filter((m) => m.id !== recipientMemberId);
  // Occasions on offer: everything coming up, plus the one already chosen.
  const choices = occasions.filter((o) => o.nextDate !== null || o.id === occasionId);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!recipient) return setError('Choose who it is for.');
    if (!name.trim()) return setError('Say what the present is.');
    const amount = parseMoney(price);
    if (amount === undefined) return setError('Enter a number, like 24.99.');
    const input: GiftIdeaInput = {
      recipient,
      name: name.trim(),
      price: amount,
      shop: shop.trim(),
      link: link.trim(),
      occasionId: occasionId || null,
      buyerId: buyerId || null,
      status,
      notes: notes.trim(),
      hiddenFrom: hiddenFrom.filter((id) => id !== recipientMemberId),
      ...(isAdult ? { hideFromChildren } : {}),
    };
    // "Bought" with nobody down as buying it: the server takes it to be whoever is saving.
    if (!buyerId && status !== 'idea' && (!editing || editing.status === 'idea')) delete input.buyerId;
    // Only what was changed here is sent, so that what someone else has done meanwhile (“Bought it”, say) stays.
    save.mutate(
      { id: editing?.id, input: editing ? changedSince(editing, input) : input },
      {
        onSuccess: () => {
          toast(editing ? 'Saved' : `Added for ${nameOf(recipient)}`, 'success');
          onClose();
        },
        onError: toastError,
      },
    );
  };

  const del = async () => {
    if (!editing) return;
    const body = isAdult ? 'You can restore it from Recently deleted.' : 'A grown-up can restore it from Recently deleted.';
    if (!(await confirmDialog({ title: `Delete “${editing.name}”?`, body, confirmLabel: 'Delete', danger: true }))) return;
    remove.mutate(editing.id, { onSuccess: () => { toast('Deleted'); onClose(); }, onError: toastError });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? 'Edit present' : 'Add a gift idea'}
      footer={
        canChange ? (
          <>
            {editing && (
              <Button variant="ghost" icon={<Trash2 size={18} />} onClick={del} className="occ-footer-left">
                Delete
              </Button>
            )}
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <PlusButton feature="occasions.manage" variant="primary" type="submit" form="occ-gift-form" loading={save.isPending}>
              {editing ? 'Save' : 'Add'}
            </PlusButton>
          </>
        ) : (
          <Button onClick={onClose}>Close</Button>
        )
      }
    >
      <form id="occ-gift-form" className="occ-form" onSubmit={submit}>
        {!canChange && <p className="muted occ-hint">Only whoever added it or a grown-up can change it.</p>}
        <fieldset className="occ-fieldset" disabled={!canChange}>
          <Group label="Who is it for?" hint={recipient ? `${nameOf(recipient)} will never see this.` : 'They will never see it.'}>
            <RecipientPicker value={recipient} onChange={setRecipient} people={people} exclude={me?.id} />
          </Group>
          <FormError message={recipient ? null : error} />
          <Field label="What is it?">
            <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Lego space station" maxLength={120} autoFocus={!editing} />
          </Field>
          <div className="occ-form__row">
            <Field label="Price" hint={isAdult ? undefined : `Ideas can cost up to ${pounds(childLimit)}.`}>
              <MoneyInput value={price} onChange={setPrice} />
            </Field>
            <Field label="Shop">
              <TextInput value={shop} onChange={(e) => setShop(e.target.value)} placeholder="Toy shop" maxLength={80} />
            </Field>
          </div>
          <Field label="Link">
            <TextInput value={link} onChange={(e) => setLink(e.target.value)} placeholder="Paste a web address" inputMode="url" autoCapitalize="none" maxLength={600} />
          </Field>
          <Field label="For which occasion?">
            <Select
              value={occasionId}
              onChange={(e) => {
                setOccasionId(e.target.value);
                setHideFromChildren((hidden) => hiddenAfterChoosing(e.target.value, hidden, isAdult));
              }}
            >
              <option value="">Any time — just an idea</option>
              {choices.map((o) => (
                <option key={o.id} value={o.id}>
                  {titleOf(o)}
                  {o.nextDate ? ` · ${mediumDate(o.nextDate)}` : ''}
                </option>
              ))}
            </Select>
          </Field>
          <Group label="How far along?">
            <Choice size="sm" value={status} onChange={setStatus} options={STATUS_ORDER.map((s) => ({ value: s, label: STATUS[s].label }))} />
          </Group>
          <Field label="Who is buying it?">
            <Select value={buyerId} onChange={(e) => setBuyerId(e.target.value)}>
              <option value="">Nobody yet</option>
              {buyers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id === me?.id ? `${m.name} (me)` : m.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Notes">
            <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Size, colour, where you saw it…" maxLength={2000} />
          </Field>
          <Group label="Keep it secret from" hint="As well as the person it is for.">
            {isAdult && hasChildren && <Switch checked={hideFromChildren} onChange={setHideFromChildren} label="All the children" />}
            <MemberChips label="Also hide from" value={hiddenFrom} onChange={setHiddenFrom} exclude={[me?.id, recipientMemberId, ...(hideFromChildren ? members.filter((m) => m.role === 'child').map((m) => m.id) : [])]} />
          </Group>
        </fieldset>
        {/* A receipt shows the price: a child has the files of their own ideas only (the server holds to the same). */}
        {editing && (isAdult || editing.createdBy === me?.id) && <Attachments ownerType="occasions.gift" ownerId={editing.id} childrenMayChange={!isAdult} title="Receipt" labels={['Receipt', 'Order confirmation', 'Gift receipt']} compact />}
        <FormError message={recipient ? error : null} />
      </form>
    </Modal>
  );
}
