import { useState } from 'react';
import type { SmartApplianceConfig, SmartApplianceInput, SmartApplianceKind, SmartHomeSetup } from '@homewick/shared';
import { Button, Checkbox, EmojiPicker, Field, MemberPicker, Modal, SegmentedControl, Select, Switch, TextInput, confirmDialog, toast } from '../../ui';
import { useCreateAppliance, useDeleteAppliance, useUpdateAppliance } from './api';

const ICONS = ['🧺', '♨️', '🍽️', '👕', '🔥', '🧊', '☕', '🔌'];
const KINDS: { value: SmartApplianceKind; label: string; icon: string }[] = [
  { value: 'washer', label: 'Washing machine', icon: '🧺' },
  { value: 'dryer', label: 'Tumble dryer', icon: '♨️' },
  { value: 'dishwasher', label: 'Dishwasher', icon: '🍽️' },
  { value: 'other', label: 'Something else', icon: '🔌' },
];

const blank = (setup: SmartHomeSetup): SmartApplianceInput => {
  const power = setup.applianceSensors.power[0]?.id;
  const state = setup.applianceSensors.state[0]?.id;
  return {
    name: 'Washing machine',
    icon: '🧺',
    kind: 'washer',
    mode: power ? 'power' : 'state',
    sensorId: power ?? state ?? '',
    startWatts: 10,
    startMinutes: 2,
    stopWatts: 5,
    stopMinutes: 4,
    runningStates: [],
    notify: true,
    notifyMemberIds: [],
    doorId: null,
    nudgeMinutes: null,
  };
};

/** The fine-tuning numbers, each typed into its own box. */
type Tuning = 'startWatts' | 'startMinutes' | 'stopWatts' | 'stopMinutes';
const TUNING: Tuning[] = ['startWatts', 'startMinutes', 'stopWatts', 'stopMinutes'];

/** The number a box holds, or null while it is empty or not a number. */
const num = (text: string): number | null => (text.trim() !== '' && Number.isFinite(Number(text)) ? Number(text) : null);

/** Add or change an appliance: what to call it, which sensor to watch, and who to tell. */
export function ApplianceEditor({ setup, appliance, onClose }: { setup: SmartHomeSetup; appliance: SmartApplianceConfig | null; onClose: () => void }) {
  const [form, setForm] = useState<SmartApplianceInput>(() => {
    if (!appliance) return blank(setup);
    // Only the settings go back to the server; the appliance's own ID stays in the address.
    const { id: _id, ...settings } = appliance;
    return { ...settings, runningStates: settings.runningStates ?? [] };
  });
  const [advanced, setAdvanced] = useState(false);
  // What is in the boxes, kept as typed so one can be emptied and written again.
  const [typed, setTyped] = useState<Record<Tuning, string>>(() => ({ startWatts: String(form.startWatts), startMinutes: String(form.startMinutes), stopWatts: String(form.stopWatts), stopMinutes: String(form.stopMinutes) }));
  const tune = (key: Tuning, text: string) => {
    setTyped((t) => ({ ...t, [key]: text }));
    const n = num(text);
    if (n !== null) set(key, n);
  };
  const missing = (key: Tuning) => (num(typed[key]) === null ? 'Type a number.' : undefined);
  const create = useCreateAppliance();
  const update = useUpdateAppliance();
  const remove = useDeleteAppliance();
  const set = <K extends keyof SmartApplianceInput>(key: K, value: SmartApplianceInput[K]) => setForm((f) => ({ ...f, [key]: value }));

  const sensors = form.mode === 'power' ? setup.applianceSensors.power : setup.applianceSensors.state;
  const sensorStates = form.mode === 'state' ? (setup.applianceSensors.state.find((s) => s.id === form.sensorId)?.states ?? []) : [];
  const toggleState = (state: string, on: boolean) =>
    setForm((f) => ({ ...f, runningStates: on ? [...f.runningStates.filter((x) => x !== state), state] : f.runningStates.filter((x) => x !== state) }));
  const hasPower = setup.applianceSensors.power.length > 0;
  const hasState = setup.applianceSensors.state.length > 0;
  const busy = create.isPending || update.isPending;
  const unfinished = form.mode === 'power' && TUNING.some((key) => missing(key));
  const valid = form.name.trim() !== '' && sensors.some((s) => s.id === form.sensorId) && !unfinished && (form.mode !== 'power' || form.stopWatts <= form.startWatts);

  const save = () => {
    const done = { onSuccess: () => (toast('Saved', 'success'), onClose()) };
    const { name, ...rest } = form;
    const input = { name: name.trim(), ...rest };
    if (appliance) update.mutate({ id: appliance.id, patch: input }, done);
    else create.mutate(input, done);
  };

  const del = async () => {
    if (!appliance) return;
    if (!(await confirmDialog({ title: `Stop watching the ${appliance.name.toLowerCase()}?`, body: 'Homewick will no longer say when it has finished.', confirmLabel: 'Stop watching', danger: true }))) return;
    remove.mutate(appliance.id, { onSuccess: onClose });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={appliance ? appliance.name : 'Add an appliance'}
      footer={
        <>
          {appliance && (
            <Button variant="ghost" onClick={del} className="sh-footer-left">
              Remove
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} loading={busy} disabled={!valid}>
            Save
          </Button>
        </>
      }
    >
      {!appliance && (
        <Field label="What is it?">
          <Select
            value={form.kind}
            onChange={(e) => {
              const k = KINDS.find((x) => x.value === e.target.value)!;
              setForm((f) => ({ ...f, kind: k.value, icon: k.icon, name: k.value === 'other' ? '' : k.label }));
            }}
          >
            {KINDS.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field label="Name">
        <TextInput value={form.name} maxLength={40} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Washing machine" />
      </Field>
      <Field label="Icon">
        <EmojiPicker value={form.icon} onChange={(icon) => set('icon', icon)} options={ICONS.includes(form.icon) ? ICONS : [form.icon, ...ICONS]} />
      </Field>

      {hasPower && hasState && (
        <Field label="How should Homewick tell when it is running?">
          <SegmentedControl
            size="sm"
            value={form.mode}
            onChange={(mode) => setForm((f) => ({ ...f, mode, runningStates: [], sensorId: (mode === 'power' ? setup.applianceSensors.power : setup.applianceSensors.state)[0]?.id ?? '' }))}
            options={[
              { value: 'power', label: 'By the power it uses' },
              { value: 'state', label: 'It reports its own state' },
            ]}
          />
        </Field>
      )}
      <Field label={form.mode === 'power' ? 'Power sensor (usually a smart plug)' : 'Sensor that says what it is doing'} error={!sensors.length ? 'Home Assistant has no sensor like this.' : undefined}>
        <Select value={form.sensorId} onChange={(e) => setForm((f) => ({ ...f, sensorId: e.target.value, runningStates: [] }))}>
          {!sensors.some((s) => s.id === form.sensorId) && <option value="">Choose…</option>}
          {sensors.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
              {s.reading ? ` (${s.reading})` : ''}
            </option>
          ))}
        </Select>
      </Field>

      {form.mode === 'state' && sensorStates.length > 0 && (
        <fieldset className="sh-statepicks">
          <legend>Which of these mean it is running?</legend>
          <p className="muted">Leave unticked for the usual words.</p>
          <div className="sh-statepicks__list">
            {sensorStates.map((state) => (
              <Checkbox key={state} checked={form.runningStates.includes(state)} onChange={(on) => toggleState(state, on)} label={state.replace(/_/g, ' ')} />
            ))}
          </div>
        </fieldset>
      )}

      {form.mode === 'power' && (
        <>
          <button type="button" className="sh-linkbtn" onClick={() => setAdvanced((a) => !a)} aria-expanded={advanced || unfinished}>
            {advanced || unfinished ? 'Hide the fine-tuning' : 'Fine-tune when it counts as running or finished'}
          </button>
          {(advanced || unfinished) && (
            <div className="sh-finetune">
              <p className="muted">The defaults suit most machines.</p>
              <div className="sh-grid2">
                <Field label="Running above (watts)" error={missing('startWatts')}>
                  <TextInput type="number" inputMode="decimal" min={0.5} step="any" value={typed.startWatts} onChange={(e) => tune('startWatts', e.target.value)} />
                </Field>
                <Field label="…for (minutes)" error={missing('startMinutes')}>
                  <TextInput type="number" inputMode="decimal" min={0} step="any" value={typed.startMinutes} onChange={(e) => tune('startMinutes', e.target.value)} />
                </Field>
                <Field label="Finished below (watts)" error={missing('stopWatts') ?? (form.stopWatts > form.startWatts ? 'Must not be higher than “running above”.' : undefined)}>
                  <TextInput type="number" inputMode="decimal" min={0.1} step="any" value={typed.stopWatts} onChange={(e) => tune('stopWatts', e.target.value)} />
                </Field>
                <Field label="…for (minutes)" error={missing('stopMinutes')}>
                  <TextInput type="number" inputMode="decimal" min={0} step="any" value={typed.stopMinutes} onChange={(e) => tune('stopMinutes', e.target.value)} />
                </Field>
              </div>
            </div>
          )}
        </>
      )}

      <Switch checked={form.notify} onChange={(v) => set('notify', v)} label="Tell us when it finishes" />
      {form.notify && (
        <Field label="Who should be told?" hint="Nobody picked means everyone.">
          <MemberPicker multiple value={form.notifyMemberIds} onChange={(ids) => set('notifyMemberIds', ids)} />
        </Field>
      )}
      {form.notify && setup.applianceSensors.doors.length > 0 && (
        <>
          <Field label="Door sensor on the machine (optional)">
            <Select value={form.doorId ?? ''} onChange={(e) => setForm((f) => ({ ...f, doorId: e.target.value || null, nudgeMinutes: e.target.value ? (f.nudgeMinutes ?? 30) : null }))}>
              <option value="">None</option>
              {setup.applianceSensors.doors.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          </Field>
          {form.doorId && (
            <Field label="Nudge again if not emptied after">
              <Select value={String(form.nudgeMinutes ?? '')} onChange={(e) => set('nudgeMinutes', e.target.value ? Number(e.target.value) : null)}>
                <option value="">Don’t nudge</option>
                {[15, 30, 60, 120].map((m) => (
                  <option key={m} value={m}>
                    {m < 60 ? `${m} minutes` : m === 60 ? '1 hour' : `${m / 60} hours`}
                  </option>
                ))}
                {form.nudgeMinutes !== null && ![15, 30, 60, 120].includes(form.nudgeMinutes) && <option value={form.nudgeMinutes}>{form.nudgeMinutes} minutes</option>}
              </Select>
            </Field>
          )}
        </>
      )}
    </Modal>
  );
}
