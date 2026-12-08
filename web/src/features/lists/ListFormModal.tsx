import { useId, useState, type FormEvent } from 'react';
import type { List, ListType } from '@hearth/shared';
import { Button, ColorPicker, EmojiPicker, Field, Modal, SegmentedControl, TextInput, toastError } from '../../ui';
import { createList, updateList } from './data';
import { LIST_EMOJIS, TYPE_DEFAULTS, TYPE_LABEL } from './util';

interface Props {
  open: boolean;
  onClose(): void;
  /** Edit this list; omit to create a new one. */
  list?: List | null;
  onCreated?(list: List): void;
}

const TYPE_HINT: Record<ListType, string> = {
  shopping: 'Sorted by aisle, with quantities and a shopping mode for the supermarket.',
  todo: 'Jobs you can give to someone, with due dates.',
  custom: 'Anything else: packing, presents, films to watch.',
};

const NAME_HINT: Record<ListType, string> = { shopping: 'Big shop', todo: 'Weekend jobs', custom: 'Holiday packing' };

export function ListFormModal(props: Props) {
  // Mounted only while open, so the form always starts fresh.
  return props.open ? <ListForm {...props} /> : null;
}

function ListForm({ onClose, list, onCreated }: Props) {
  const formId = useId();
  const [name, setName] = useState(list?.name ?? '');
  const [type, setType] = useState<ListType>(list?.type ?? 'shopping');
  const [icon, setIcon] = useState(list?.icon ?? TYPE_DEFAULTS.shopping.icon);
  const [color, setColor] = useState(list?.color ?? TYPE_DEFAULTS.shopping.color);
  // Until someone picks an icon or colour themselves, they follow the type.
  const [styled, setStyled] = useState(Boolean(list));
  const [saving, setSaving] = useState(false);
  const [touched, setTouched] = useState(false);

  const trimmed = name.trim();
  const emojis = LIST_EMOJIS.includes(icon) ? LIST_EMOJIS : [icon, ...LIST_EMOJIS];

  const changeType = (t: ListType) => {
    setType(t);
    if (!styled) {
      setIcon(TYPE_DEFAULTS[t].icon);
      setColor(TYPE_DEFAULTS[t].color);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!trimmed || saving) return;
    if (list) {
      const patch: Parameters<typeof updateList>[1] = {};
      if (trimmed !== list.name) patch.name = trimmed;
      if (type !== list.type) patch.type = type;
      if (icon !== list.icon) patch.icon = icon;
      if (color !== list.color) patch.color = color;
      onClose();
      if (Object.keys(patch).length) void updateList(list.id, patch);
      return;
    }
    setSaving(true);
    try {
      const created = await createList({ name: trimmed, type, icon, color });
      onClose();
      onCreated?.(created);
    } catch (err) {
      toastError(err);
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={list ? 'Edit list' : 'New list'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={formId} loading={saving}>
            {list ? 'Save' : 'Create list'}
          </Button>
        </>
      }
    >
      <form id={formId} className="lists-form" onSubmit={submit} noValidate>
        <Field label="Name" error={touched && !trimmed ? 'Give the list a name' : undefined}>
          <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder={NAME_HINT[type]} maxLength={60} autoFocus={!list} autoComplete="off" enterKeyHint="done" />
        </Field>

        <div className="h-field">
          <span className="h-field__label">Kind of list</span>
          <SegmentedControl<ListType> value={type} onChange={changeType} options={(['shopping', 'todo', 'custom'] as const).map((t) => ({ value: t, label: TYPE_LABEL[t] }))} />
          <span className="h-field__hint">{TYPE_HINT[type]}</span>
        </div>

        <div className="h-field">
          <span className="h-field__label">Icon</span>
          <EmojiPicker
            value={icon}
            options={emojis}
            onChange={(e) => {
              setIcon(e);
              setStyled(true);
            }}
          />
        </div>

        <div className="h-field">
          <span className="h-field__label">Colour</span>
          <ColorPicker
            value={color}
            onChange={(c) => {
              setColor(c);
              setStyled(true);
            }}
          />
        </div>
      </form>
    </Modal>
  );
}
