import { useCallback, useId, useMemo, useState, type CSSProperties, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Pencil, Plus, Tags, Trash2 } from 'lucide-react';
import type { Category, CategoryInput } from '@hearth/shared';
import { api } from '../../lib/api';
import { Button, ColorPicker, EmojiPicker, EmptyState, Field, IconButton, LoadingBlock, Modal, SWATCHES, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { SettingsSection } from './SettingsSection';
import { ErrorNote, FormGroup, Panel } from './components';
import { withCurrent } from './ProfileSection';

const CATEGORY_ICONS = ['👪', '🏫', '💼', '🩺', '⚽', '🎉', '✈️', '🎂', '🎵', '🎭', '🐾', '🛒', '🏡', '🚗', '📚', '🍽️', '🏊', '⛺', '💇', '🔧', '🎨', '🙏', '💷', '⭐'];

const byOrder = (a: Category, b: Category) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name);

const confirmDeleteCategory = (c: Category) =>
  confirmDialog({
    title: `Delete "${c.name}"?`,
    body: 'Events in this category are kept — they just go back to having no category.',
    confirmLabel: 'Delete',
    danger: true,
  });

type Dialog = { kind: 'add' } | { kind: 'edit'; category: Category } | null;

/** Event categories: name, colour and emoji, in the order they appear when picking one. */
export function CategoriesSection() {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['categories'], queryFn: () => api.get<Category[]>('/api/categories'), staleTime: 5 * 60_000 });
  const categories = useMemo(() => [...(query.data ?? [])].sort(byOrder), [query.data]);
  const [dialog, setDialog] = useState<Dialog>(null);
  const close = useCallback(() => setDialog(null), []);

  const reorder = useMutation({
    mutationFn: async ({ index, dir }: { index: number; dir: -1 | 1 }) => {
      const next = [...categories];
      const [moved] = next.splice(index, 1);
      next.splice(index + dir, 0, moved);
      const a = categories[index];
      const b = categories[index + dir];
      // Usually it's enough to swap two numbers; if the stored order has ties, renumber the lot.
      const renumbered = a.sortOrder !== b.sortOrder ? next.map((c) => (c.id === a.id ? { ...c, sortOrder: b.sortOrder } : c.id === b.id ? { ...c, sortOrder: a.sortOrder } : c)) : next.map((c, i) => ({ ...c, sortOrder: i }));
      const before = new Map(categories.map((c) => [c.id, c.sortOrder]));
      const changed = renumbered.filter((c) => before.get(c.id) !== c.sortOrder);
      qc.setQueryData<Category[]>(['categories'], renumbered);
      await Promise.all(changed.map((c) => api.patch<Category>(`/api/categories/${c.id}`, { sortOrder: c.sortOrder })));
    },
    onError: toastError,
    onSettled: () => qc.invalidateQueries({ queryKey: ['categories'] }),
  });

  const remove = useMutation({
    mutationFn: (c: Category) => api.delete(`/api/categories/${c.id}`),
    onSuccess: (_r, c) => {
      toast(`${c.name} deleted`, 'success');
      qc.invalidateQueries({ queryKey: ['categories'] });
      qc.invalidateQueries({ queryKey: ['events'] });
    },
    onError: toastError,
  });

  async function askRemove(c: Category) {
    if (await confirmDeleteCategory(c)) remove.mutate(c);
  }

  const nextOrder = categories.reduce((max, c) => Math.max(max, c.sortOrder), -1) + 1;

  return (
    <>
      <SettingsSection
        title="Categories"
        description="Categories colour-code the calendar. The order here is the order they're offered when adding an event."
        actions={
          <Button variant="primary" icon={<Plus size={18} />} onClick={() => setDialog({ kind: 'add' })}>
            Add category
          </Button>
        }
      >
        <Panel>
          {query.isLoading ? (
            <LoadingBlock />
          ) : query.isError ? (
            <ErrorNote message={query.error.message} onRetry={() => query.refetch()} />
          ) : categories.length === 0 ? (
            <EmptyState
              icon={<Tags size={40} />}
              title="No categories yet"
              body="Add a few — School, Work, Clubs — to tell events apart at a glance."
              action={
                <Button variant="primary" icon={<Plus size={18} />} onClick={() => setDialog({ kind: 'add' })}>
                  Add category
                </Button>
              }
            />
          ) : (
            <ol className="set-rows">
              {categories.map((c, i) => (
                <li key={c.id} className="set-row">
                  <span className="set-cat" style={{ '--cat-color': c.color } as CSSProperties} aria-hidden>
                    {c.icon}
                  </span>
                  <div className="set-row__main">
                    <div className="set-row__title">
                      <span>{c.name}</span>
                    </div>
                  </div>
                  <div className="set-row__actions">
                    <IconButton label={`Move ${c.name} up`} disabled={i === 0 || reorder.isPending} onClick={() => reorder.mutate({ index: i, dir: -1 })}>
                      <ArrowUp size={18} />
                    </IconButton>
                    <IconButton label={`Move ${c.name} down`} disabled={i === categories.length - 1 || reorder.isPending} onClick={() => reorder.mutate({ index: i, dir: 1 })}>
                      <ArrowDown size={18} />
                    </IconButton>
                    <IconButton label={`Edit ${c.name}`} onClick={() => setDialog({ kind: 'edit', category: c })}>
                      <Pencil size={18} />
                    </IconButton>
                    <IconButton label={`Delete ${c.name}`} className="set-wide-only" disabled={remove.isPending} onClick={() => askRemove(c)}>
                      <Trash2 size={18} />
                    </IconButton>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </Panel>
      </SettingsSection>
      {dialog?.kind === 'add' && <CategoryDialog nextOrder={nextOrder} existing={categories} onClose={close} />}
      {dialog?.kind === 'edit' && (
        <CategoryDialog
          category={dialog.category}
          nextOrder={nextOrder}
          existing={categories}
          onClose={close}
          onDelete={async () => {
            const c = dialog.category;
            const ok = await confirmDeleteCategory(c);
            if (ok) {
              close();
              remove.mutate(c);
            }
          }}
        />
      )}
    </>
  );
}

function CategoryDialog({ category, nextOrder, existing, onClose, onDelete }: { category?: Category; nextOrder: number; existing: Category[]; onClose: () => void; onDelete?: () => void }) {
  const qc = useQueryClient();
  const formId = useId();
  const usedColors = new Set(existing.map((c) => c.color.toLowerCase()));
  const [name, setName] = useState(category?.name ?? '');
  const [color, setColor] = useState(category?.color ?? SWATCHES.find((c) => !usedColors.has(c.toLowerCase())) ?? SWATCHES[0]);
  const [icon, setIcon] = useState(category?.icon ?? CATEGORY_ICONS[0]);
  const [tried, setTried] = useState(false);

  const trimmed = name.trim();
  const clash = existing.some((c) => c.id !== category?.id && c.name.trim().toLowerCase() === trimmed.toLowerCase());
  const nameError = !trimmed ? 'Give the category a name.' : clash ? 'There is already a category with that name.' : null;
  const iconError = icon.trim() ? null : 'Pick an emoji.';
  const invalid = Boolean(nameError || iconError);

  const save = useMutation({
    mutationFn: () => {
      const body: CategoryInput = { name: trimmed, color, icon: icon.trim() };
      return category ? api.patch<Category>(`/api/categories/${category.id}`, body) : api.post<Category>('/api/categories', { ...body, sortOrder: nextOrder });
    },
    onSuccess: (saved) => {
      qc.invalidateQueries({ queryKey: ['categories'] });
      qc.invalidateQueries({ queryKey: ['events'] });
      toast(category ? `${saved.name} updated` : `${saved.name} added`, 'success');
      onClose();
    },
    onError: toastError,
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    if (!invalid) save.mutate();
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={category ? 'Edit category' : 'New category'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary" loading={save.isPending} disabled={tried && invalid}>
            {category ? 'Save' : 'Add category'}
          </Button>
        </>
      }
    >
      <form id={formId} className="set-form" onSubmit={submit} noValidate>
        <div className="set-identity">
          <span className="set-cat set-cat--lg" style={{ '--cat-color': color } as CSSProperties} aria-hidden>
            {icon}
          </span>
          <div className="set-identity__text">
            <strong>{trimmed || 'New category'}</strong>
            <span className="muted">How it looks on the calendar</span>
          </div>
        </div>
        <Field label="Name" error={tried ? nameError : null}>
          <TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoFocus={!category} placeholder="Swimming" />
        </Field>
        <FormGroup label="Colour">
          <ColorPicker value={color} onChange={setColor} colors={withCurrent(SWATCHES, color)} />
        </FormGroup>
        <FormGroup label="Emoji" error={tried ? iconError : null}>
          <EmojiPicker value={icon} onChange={setIcon} options={withCurrent(CATEGORY_ICONS, icon.trim())} />
        </FormGroup>
        <Field label="Or type your own emoji">
          <TextInput className="set-short" value={icon} onChange={(e) => setIcon(e.target.value)} maxLength={8} />
        </Field>
        {category && onDelete && (
          <div className="set-danger">
            <Button variant="ghost" className="set-danger__btn" icon={<Trash2 size={18} />} onClick={onDelete} disabled={save.isPending}>
              Delete this category
            </Button>
          </div>
        )}
      </form>
    </Modal>
  );
}
