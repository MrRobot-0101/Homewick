/** Your own Ember: what you call it, how it replies, local-only, and what it remembers for you. */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Trash2 } from 'lucide-react';
import type { AssistantStatus, EmberMemory, EmberMemoryState, EmberPersonal } from '@homewick/shared';
import { api } from '../../lib/api';
import { Button, Card, Field, IconButton, SectionTitle, SegmentedControl, Switch, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { assistantKeys } from './data';
import { MyDietarySharing } from './DietarySharing';
import { useAuth } from '../../lib/auth';
import { pathId } from '../../lib/apiPath';

const personalKey = ['assistant', 'personal'] as const;
const memoryKey = ['assistant', 'memory'] as const;

export function PersonalSettings({ status }: { status: AssistantStatus }) {
  const qc = useQueryClient();
  const { me } = useAuth();
  const q = useQuery({
    queryKey: personalKey,
    queryFn: () => api.get<EmberPersonal>('/api/assistant/personal'),
  });
  const save = useMutation({
    // Only what changed is sent, one save at a time, so quick changes never undo each other.
    scope: { id: 'ember-personal' },
    mutationFn: (patch: Partial<EmberPersonal>) => api.put<EmberPersonal>('/api/assistant/personal', patch),
    onSuccess: (saved) => {
      qc.setQueryData(personalKey, saved);
      void qc.invalidateQueries({ queryKey: assistantKeys.status });
      void qc.invalidateQueries({ queryKey: memoryKey });
    },
    onError: toastError,
  });
  const p = q.data;
  const [name, setName] = useState('');
  useEffect(() => setName(p?.displayName ?? ''), [p?.displayName]);
  if (!p) return null;
  const set = (patch: Partial<EmberPersonal>) => save.mutate(patch);
  const child = status.child;

  return (
    <>
      <SectionTitle>Your Ember</SectionTitle>
      <Card className="ember-settings__group">
        {!child && (
          <div className="ember-settings__item">
            <Field label="What you call Ember" hint="Letters, numbers and spaces">
              <TextInput
                value={name}
                maxLength={24}
                onChange={(e) => setName(e.target.value)}
                onBlur={() => {
                  const v = name.trim() || 'Ember';
                  if (v !== p.displayName) set({ displayName: v });
                  else setName(v);
                }}
              />
            </Field>
          </div>
        )}
        <div className="ember-settings__item">
          <Field label="Replies">
            <SegmentedControl
              options={[
                { value: 'short', label: 'Short' },
                { value: 'normal', label: 'Normal' },
                { value: 'detailed', label: 'Detailed' },
              ]}
              value={p.length}
              onChange={(v) => set({ length: v })}
            />
          </Field>
        </div>
        <div className="ember-settings__item">
          <Switch checked={p.style === 'concise'} onChange={(v) => set({ style: v ? 'concise' : 'friendly' })} label="Straight to the point" />
        </div>
        {!child && (
          <div className="ember-settings__item">
            <Switch
              checked={p.localOnly}
              onChange={(v) => set({ localOnly: v })}
              label="Only use AI on our own network"
              description={
                status.cloudProvider && !p.localOnly
                  ? `Messages currently go to ${status.cloudProvider}.`
                  : 'Messages never go to an AI company.'
              }
            />
          </div>
        )}
        {!child && (
          <div className="ember-settings__item">
            <Switch
              checked={p.memory}
              onChange={(v) => set({ memory: v })}
              label="Let Ember remember things for me"
              description="Only when you ask. Never health details, passwords or bank details."
            />
          </div>
        )}
        <MyDietarySharing meId={me?.id} />
      </Card>
      {!child && <MemoryList />}
    </>
  );
}

function MemoryList() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: memoryKey,
    queryFn: () => api.get<EmberMemoryState>('/api/assistant/memory'),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: memoryKey });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/api/assistant/memory/${pathId(id)}`),
    onSuccess: refresh,
    onError: toastError,
  });
  const clear = useMutation({
    mutationFn: () => api.delete<{ removed: number }>('/api/assistant/memory'),
    onSuccess: (r) => {
      toast(r.removed ? `Forgot ${r.removed} note${r.removed === 1 ? '' : 's'}` : 'Nothing to forget', 'success');
      void refresh();
    },
    onError: toastError,
  });
  const edit = useMutation({
    mutationFn: ({ id, text }: { id: string; text: string }) => api.put(`/api/assistant/memory/${pathId(id)}`, { text }),
    onSuccess: refresh,
    onError: toastError,
  });
  const m = q.data;
  if (!m) return null;
  const off = !m.householdOn ? 'Memory is switched off for the household.' : !m.personalOn ? 'Memory is off for you.' : null;
  return (
    <>
      <SectionTitle
        action={
          m.personal.length > 0 && (
            <Button
              size="sm"
              variant="ghost"
              loading={clear.isPending}
              onClick={async () => {
                if (
                  await confirmDialog({
                    title: 'Forget everything Ember remembers for you?',
                    body: 'Household notes stay.',
                    confirmLabel: 'Forget',
                    danger: true,
                  })
                )
                  clear.mutate();
              }}
            >
              Forget all mine
            </Button>
          )
        }
      >
        What Ember remembers
      </SectionTitle>
      <Card className="ember-settings__group">
        {off && <p className="muted">{off}</p>}
        {!m.personal.length && !m.household.length && <p className="muted">Nothing yet.</p>}
        <MemoryRows title="Just for you" items={m.personal} onRemove={(id) => remove.mutate(id)} onEdit={off ? undefined : (id, text) => edit.mutate({ id, text })} />
        <MemoryRows title="For the household's grown-ups" items={m.household} onRemove={(id) => remove.mutate(id)} onEdit={off ? undefined : (id, text) => edit.mutate({ id, text })} />
      </Card>
    </>
  );
}

function MemoryRows({ title, items, onRemove, onEdit }: { title: string; items: EmberMemory[]; onRemove: (id: string) => void; onEdit?: (id: string, text: string) => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [text, setText] = useState('');
  if (!items.length) return null;
  return (
    <div className="ember-memory">
      <p className="ember-memory__title">{title}</p>
      <ul className="ember-memory__list">
        {items.map((m) => (
          <li key={m.id} className="ember-memory__row">
            {editing === m.id ? (
              <form
                className="ember-memory__edit"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (text.trim() && text.trim() !== m.text) onEdit?.(m.id, text.trim());
                  setEditing(null);
                }}
              >
                <TextInput aria-label="Note" value={text} maxLength={200} autoFocus onChange={(e) => setText(e.target.value)} />
                <Button size="sm" type="submit">
                  Save
                </Button>
              </form>
            ) : (
              <>
                <span className="ember-memory__text">{m.text}</span>
                {onEdit && (
                  <IconButton
                    label="Edit"
                    size="sm"
                    onClick={() => {
                      setEditing(m.id);
                      setText(m.text);
                    }}
                  >
                    <Pencil size={15} />
                  </IconButton>
                )}
                <IconButton label="Forget" size="sm" onClick={() => onRemove(m.id)}>
                  <Trash2 size={15} />
                </IconButton>
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
