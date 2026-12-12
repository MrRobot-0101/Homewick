import { useId, useMemo, useState, type FormEvent } from 'react';
import { Trash2 } from 'lucide-react';
import type { ID, IsoDate, ListItem, ListWithItems } from '@hearth/shared';
import { Button, Chip, Field, MemberPicker, Modal, TextArea, TextInput } from '../../ui';
import { showUndoToast } from '../../lib/undoToast';
import { listsKey, patchItem, removeItem } from './data';
import { isoPlusDays, todayIso } from './util';

interface Props {
  list: ListWithItems;
  item: ListItem;
  meId: ID | null;
  onClose(): void;
}

/**
 * Edit sheet for one item. The form is seeded once, when the sheet opens; realtime updates to the
 * list while it is open never overwrite what is being typed, and only the fields that were actually
 * changed here are sent on save.
 */
export function ItemSheet({ list, item, meId, onClose }: Props) {
  const formId = useId();
  const sectionsId = useId();
  const [initial] = useState(item);
  const [text, setText] = useState(item.text);
  const [quantity, setQuantity] = useState(item.quantity);
  const [section, setSection] = useState(item.section);
  const [notes, setNotes] = useState(item.notes);
  const [assigneeId, setAssigneeId] = useState<ID | null>(item.assigneeId);
  const [dueDate, setDueDate] = useState<IsoDate | null>(item.dueDate);
  const [touched, setTouched] = useState(false);

  const shopping = list.type === 'shopping';
  const sections = useMemo(() => [...new Set(list.items.map((i) => i.section.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [list.items]);
  const trimmed = text.trim();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!trimmed) return;
    const patch: Parameters<typeof patchItem>[2] = {};
    if (trimmed !== initial.text) patch.text = trimmed;
    if (quantity.trim() !== initial.quantity) patch.quantity = quantity.trim();
    if (section.trim() !== initial.section) patch.section = section.trim();
    if (notes.trim() !== initial.notes) patch.notes = notes.trim();
    if (assigneeId !== initial.assigneeId) patch.assigneeId = assigneeId;
    if (dueDate !== initial.dueDate) patch.dueDate = dueDate;
    onClose();
    if (Object.keys(patch).length) void patchItem(list.id, item.id, patch, meId, initial);
  };

  const remove = () => {
    onClose();
    void removeItem(list.id, item.id).then((trashId) => {
      if (trashId) showUndoToast(`Took “${item.text}” off the list`, trashId, [listsKey]);
    });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Edit item"
      footer={
        <>
          <Button variant="ghost" className="lists-sheet__delete" icon={<Trash2 size={18} />} onClick={remove}>
            Delete
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={formId}>
            Save
          </Button>
        </>
      }
    >
      <form id={formId} className="lists-form" onSubmit={submit} noValidate>
        <Field label="Item" error={touched && !trimmed ? 'It needs a name' : undefined}>
          <TextInput value={text} onChange={(e) => setText(e.target.value)} maxLength={200} autoComplete="off" enterKeyHint="done" />
        </Field>

        <div className="lists-form__pair">
          <Field label="Quantity">
            <TextInput value={quantity} onChange={(e) => setQuantity(e.target.value)} placeholder={shopping ? '2, 500g, a bunch' : 'Optional'} maxLength={40} autoComplete="off" />
          </Field>
          <Field label={shopping ? 'Aisle' : 'Section'} hint={shopping && !section.trim() ? 'Blank lets Homewick pick' : undefined}>
            <TextInput value={section} onChange={(e) => setSection(e.target.value)} placeholder={shopping ? 'Dairy, Bakery…' : 'Optional'} maxLength={60} list={sectionsId} autoComplete="off" />
          </Field>
          <datalist id={sectionsId}>
            {sections.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </div>

        <Field label="Notes">
          <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={shopping ? 'The one in the blue packet' : 'Anything worth remembering'} maxLength={2000} rows={2} />
        </Field>

        <div className="h-field">
          <span className="h-field__label">{shopping ? 'Who is getting it' : 'Whose job is it'}</span>
          <MemberPicker value={assigneeId} onChange={setAssigneeId} allowNone />
          <span className="h-field__hint">{assigneeId ? 'Tap again to leave it for anyone.' : 'Anyone can do it.'}</span>
        </div>

        {!shopping && (
          <div className="h-field">
            <Field label="Due">
              <TextInput type="date" value={dueDate ?? ''} onChange={(e) => setDueDate(e.target.value || null)} />
            </Field>
            <div className="lists-form__chips">
              <Chip selected={dueDate === todayIso()} onClick={() => setDueDate(todayIso())}>
                Today
              </Chip>
              <Chip selected={dueDate === isoPlusDays(1)} onClick={() => setDueDate(isoPlusDays(1))}>
                Tomorrow
              </Chip>
              <Chip selected={dueDate === isoPlusDays(7)} onClick={() => setDueDate(isoPlusDays(7))}>
                In a week
              </Chip>
              {dueDate && <Chip onClick={() => setDueDate(null)}>No date</Chip>}
            </div>
          </div>
        )}
      </form>
    </Modal>
  );
}
