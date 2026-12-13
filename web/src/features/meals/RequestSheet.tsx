import { useEffect, useMemo, useState } from 'react';
import type { ID } from '@homewick/shared';
import { Button, Field, Modal, TextInput, toast, toastError } from '../../ui';
import { useAddRequest, useRecipes, useSuitability } from './api';
import { RecipeRow } from './parts';

/** "I'd like…": anyone can ask for a meal — pick a recipe or just type it. A grown-up drops it into the plan. */
export function RequestSheet({ open, onClose, recipeId }: { open: boolean; onClose: () => void; recipeId?: ID }) {
  const recipes = useRecipes();
  const suitability = useSuitability();
  const add = useAddRequest();
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [picked, setPicked] = useState<ID | null>(null);

  useEffect(() => {
    if (!open) return;
    setText('');
    setNote('');
    setPicked(recipeId ?? null);
  }, [open, recipeId]);

  const list = recipes.data ?? [];
  const chosen = picked ? list.find((r) => r.id === picked) : undefined;
  const matches = useMemo(() => {
    const q = text.trim().toLowerCase();
    const found = q ? list.filter((r) => r.title.toLowerCase().includes(q)) : [...list].sort((a, b) => Number(b.favourite) - Number(a.favourite));
    return found.slice(0, 6);
  }, [list, text]);

  const send = () => {
    if (!chosen && !text.trim()) return;
    add.mutate(
      { recipeId: chosen?.id ?? null, title: chosen ? undefined : text.trim(), note: note.trim() },
      {
        onSuccess: (r) => {
          onClose();
          toast(`Asked for ${r.title}`, 'success');
        },
        onError: toastError,
      },
    );
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="What would you like to eat?"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={send} disabled={!chosen && !text.trim()} loading={add.isPending}>
            Ask for it
          </Button>
        </>
      }
    >
      {chosen ? (
        <RecipeRow
          recipe={chosen}
          trailing={
            <Button size="sm" onClick={() => setPicked(null)}>
              Change
            </Button>
          }
        />
      ) : (
        <>
          <Field label="I’d like…">
            <TextInput value={text} maxLength={120} placeholder="Pancakes, pizza night, Gran’s stew…" onChange={(e) => setText(e.target.value)} autoFocus />
          </Field>
          {matches.length > 0 && (
            <div className="meals-picker__list">
              {matches.map((r) => (
                <RecipeRow key={r.id} recipe={r} warnings={suitability.data?.[r.id]} onClick={() => setPicked(r.id)} />
              ))}
            </div>
          )}
        </>
      )}
      <Field label="Anything to add? (optional)">
        <TextInput value={note} maxLength={300} placeholder="With extra cheese please" onChange={(e) => setNote(e.target.value)} />
      </Field>
    </Modal>
  );
}
