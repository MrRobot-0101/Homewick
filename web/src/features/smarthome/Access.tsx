import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import type { ID, SmartAccess, SmartAccessChoice, SmartHeatingLimit, SmartPermissions } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { Button, Card, Checkbox, EmptyState, Field, LoadingBlock, Page, Select, TextInput, confirmDialog, toast } from '../../ui';
import { useSaveAccessPermissions, useSaveChildList, useSaveDisplayList, useSaveHeatingLimit, useSmartAccess } from './api';
import { Section, degrees } from './parts';

const KIND_WORD: Record<SmartAccessChoice['kind'], string> = { light: 'Light', scene: 'Scene', heating: 'Heating', hot_water: 'Hot water' };

const sameSet = (a: ID[], b: ID[]) => a.length === b.length && a.every((id) => b.includes(id));

/* ───────────── What children and displays may do at all ───────────── */

export function PermissionsCard({ access }: { access: SmartAccess }) {
  const save = useSaveAccessPermissions();
  // The choice being saved shows at once; if it cannot be saved, the list goes back to what is stored.
  const p = save.isPending ? { ...access.permissions, ...save.variables } : access.permissions;
  // Only the one changed is sent, so this page's copy of the other never undoes a change made elsewhere.
  const change = (patch: Partial<SmartPermissions>) => save.mutate(patch, { onSuccess: () => toast('Saved', 'success') });
  return (
    <Card className="sh-card">
      <div className="sh-stack">
        <Field label="Children may control">
          <Select value={p.children} disabled={save.isPending} onChange={(e) => change({ children: e.target.value as SmartPermissions['children'] })}>
            <option value="none">Nothing — they can only look</option>
            <option value="lights">Lights, lamps and light-only scenes</option>
            <option value="lights_heating">Lights, lamps, light-only scenes and heating</option>
          </Select>
        </Field>
        <Field label="Wall displays may" hint="Visitors can use it too. Scenes need a PIN.">
          <Select value={p.display} disabled={save.isPending} onChange={(e) => change({ display: e.target.value as SmartPermissions['display'] })}>
            <option value="view">Only show things</option>
            <option value="lights_scenes">Control lights, lamps and light-only scenes</option>
          </Select>
        </Field>
      </div>
    </Card>
  );
}

/* ───────────── One allow-list ───────────── */

function AllowList({ title, hint, chosen, choices, saving, onSave }: { title: string; hint?: string; chosen: ID[]; choices: SmartAccessChoice[]; saving: boolean; onSave: (ids: ID[]) => void }) {
  const [ids, setIds] = useState<ID[]>(chosen);
  useEffect(() => setIds(chosen), [chosen]);
  const dirty = !sameSet(ids, chosen);
  const toggle = (id: ID, on: boolean) => setIds((list) => (on ? [...list, id] : list.filter((x) => x !== id)));
  return (
    <Card className="sh-card">
      <h3>{title}</h3>
      {hint && <p className="muted">{hint}</p>}
      {!choices.length ? (
        <p className="muted">Nothing available yet.</p>
      ) : (
        <ul className="sh-access__list">
          {choices.map((c) => (
            <li key={c.id}>
              <Checkbox
                checked={ids.includes(c.id)}
                onChange={(on) => toggle(c.id, on)}
                label={
                  <span>
                    {c.name}
                    <span className="sh-access__room muted"> · {[KIND_WORD[c.kind], c.roomName].filter(Boolean).join(', ')}</span>
                  </span>
                }
              />
            </li>
          ))}
        </ul>
      )}
      <div className="sh-access__foot">
        {ids.length === 0 && <span className="muted">Nothing chosen: they can only look.</span>}
        {dirty && (
          <Button size="sm" variant="ghost" onClick={() => setIds(chosen)}>
            Undo changes
          </Button>
        )}
        <Button size="sm" variant="primary" disabled={!dirty} loading={saving} onClick={() => onSave(ids)}>
          Save
        </Button>
      </div>
    </Card>
  );
}

/* ───────────── Safe heating ranges ───────────── */

function HeatingRow({ zone }: { zone: SmartHeatingLimit }) {
  const save = useSaveHeatingLimit();
  const [min, setMin] = useState(zone.min === null ? '' : String(zone.min));
  const [max, setMax] = useState(zone.max === null ? '' : String(zone.max));
  useEffect(() => {
    setMin(zone.min === null ? '' : String(zone.min));
    setMax(zone.max === null ? '' : String(zone.max));
  }, [zone.min, zone.max]);
  const num = (v: string) => (v.trim() === '' ? null : Number(v));
  const nMin = num(min);
  const nMax = num(max);
  const invalid =
    (nMin !== null && (!Number.isFinite(nMin) || nMin < zone.deviceMin || nMin > zone.deviceMax)) ||
    (nMax !== null && (!Number.isFinite(nMax) || nMax < zone.deviceMin || nMax > zone.deviceMax)) ||
    (nMin !== null && nMax !== null && nMin > nMax);
  const dirty = nMin !== zone.min || nMax !== zone.max;
  const has = zone.min !== null || zone.max !== null;
  const clear = async () => {
    const ok = await confirmDialog({ title: `Remove the safe range for ${zone.name}?`, body: 'Any temperature the thermostat allows can then be set.', confirmLabel: 'Remove', danger: true });
    if (ok) save.mutate({ id: zone.id, input: { min: null, max: null } }, { onSuccess: () => toast('Safe range removed', 'success') });
  };
  return (
    <div className="sh-access__row">
      <strong>{zone.name}</strong>
      <Field label="Lowest">
        <TextInput className="sh-access__num" type="number" inputMode="decimal" step={zone.step} min={zone.deviceMin} max={zone.deviceMax} placeholder={String(zone.deviceMin)} value={min} onChange={(e) => setMin(e.target.value)} aria-label={`${zone.name}: lowest temperature`} />
      </Field>
      <Field label="Highest">
        <TextInput className="sh-access__num" type="number" inputMode="decimal" step={zone.step} min={zone.deviceMin} max={zone.deviceMax} placeholder={String(zone.deviceMax)} value={max} onChange={(e) => setMax(e.target.value)} aria-label={`${zone.name}: highest temperature`} />
      </Field>
      <div className="sh-actions">
        <Button size="sm" variant="primary" disabled={!dirty || invalid} loading={save.isPending} onClick={() => save.mutate({ id: zone.id, input: { min: nMin, max: nMax } }, { onSuccess: () => toast('Safe range saved', 'success') })}>
          Save
        </Button>
        {has && (
          <Button size="sm" variant="ghost" onClick={clear}>
            Remove
          </Button>
        )}
      </div>
      {invalid && (
        <p className="sh-note" role="alert">
          Choose temperatures between {degrees(zone.deviceMin)} and {degrees(zone.deviceMax)}, with the lowest not above the highest.
        </p>
      )}
    </div>
  );
}

/* ───────────── The page ───────────── */

export function Access() {
  const { isAdult } = useAuth();
  const navigate = useNavigate();
  const q = useSmartAccess(isAdult);
  const saveChild = useSaveChildList();
  const saveDisplay = useSaveDisplayList();
  const back = (
    <Button variant="ghost" icon={<ArrowLeft size={18} />} onClick={() => navigate('/smarthome')}>
      Smart home
    </Button>
  );

  if (!isAdult) {
    return (
      <Page title="Who can use what" className="sh" actions={back}>
        <EmptyState icon="🔒" title="This bit is for grown-ups" body="Ask a grown-up." />
      </Page>
    );
  }
  const access = q.data;
  if (!access) {
    return (
      <Page title="Who can use what" className="sh" actions={back}>
        {q.isError ? <EmptyState icon="🔌" title="Could not load this" body="Homewick could not be reached just now." action={<Button onClick={() => q.refetch()}>Try again</Button>} /> : <LoadingBlock />}
      </Page>
    );
  }

  const childChoices = access.permissions.children === 'none' ? [] : access.choices.filter((c) => c.forChildren && (access.permissions.children === 'lights_heating' || (c.kind !== 'heating' && c.kind !== 'hot_water')));
  const displayChoices = access.permissions.display === 'view' ? [] : access.choices.filter((c) => c.forDisplays);

  return (
    <Page title="Who can use what" className="sh sh-setup" actions={back}>
      <Section title="What they may do at all">
        <PermissionsCard access={access} />
      </Section>

      <Section title="Children">
        {!access.children.length ? (
          <EmptyState icon="🧒" title="No children in the family yet" body="Add one in family settings." />
        ) : access.permissions.children === 'none' ? (
          <p className="sh-note muted">Children can only look.</p>
        ) : (
          <div className="sh-stack">
            {access.children.map((c) => (
              <AllowList
                key={c.memberId}
                title={c.name}
                chosen={c.thingIds}
                choices={childChoices}
                saving={saveChild.isPending && saveChild.variables?.memberId === c.memberId}
                onSave={(thingIds) => saveChild.mutate({ memberId: c.memberId, input: { thingIds } }, { onSuccess: () => toast(`Saved for ${c.name}`, 'success') })}
              />
            ))}
          </div>
        )}
      </Section>

      <Section title="Wall displays">
        {!access.displays.length ? (
          <EmptyState icon="🖼️" title="No wall displays yet" body="Link one in family settings." />
        ) : access.permissions.display === 'view' ? (
          <p className="sh-note muted">Wall displays can only show things.</p>
        ) : (
          <div className="sh-stack">
            {access.displays.map((d) => (
              <AllowList
                key={d.displayId}
                title={d.name}
                chosen={d.thingIds}
                choices={displayChoices}
                saving={saveDisplay.isPending && saveDisplay.variables?.displayId === d.displayId}
                onSave={(thingIds) => saveDisplay.mutate({ displayId: d.displayId, input: { thingIds } }, { onSuccess: () => toast(`Saved for ${d.name}`, 'success') })}
              />
            ))}
          </div>
        )}
      </Section>

      <Section title="Safe heating ranges">
        {!access.heating.length ? (
          <p className="sh-note muted">No heating is included in the smart home.</p>
        ) : (
          <Card className="sh-card">
            <p className="muted">Applies to everyone. Leave blank for the thermostat’s limits.</p>
            {access.heating.map((z) => (
              <HeatingRow key={z.id} zone={z} />
            ))}
          </Card>
        )}
      </Section>
    </Page>
  );
}
