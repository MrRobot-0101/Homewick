import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { MoreHorizontal, Sparkles } from 'lucide-react';
import type { PlanMode, PlanModeInfo, PlanRequestPatch, PlanTravelMode } from '@homewick/shared';
import { useAuth } from '../../../lib/auth';
import { Button, Checkbox, Chip, Field, MemberPicker, Modal, Select, TextArea, TextInput } from '../../../ui';
import { usePlannerInfo, useStartPlan } from './data';
import { AreaPicker } from './AreaPicker';
import { parseTypedNumber } from '../../../lib/typedNumber';

const GROUP_LABEL: Record<PlanModeInfo['group'], string> = {
  discovery: 'Find something new', company: 'Who is going', time: 'When', money: 'Money', weather: 'Weather and energy', further: 'Going further', memories: 'Memories',
};

export function ModePicker({ modes, value, onChange }: { modes: PlanModeInfo[]; value: PlanMode[]; onChange: (m: PlanMode[]) => void }) {
  const [more, setMore] = useState(false);
  const toggle = (m: PlanMode) => onChange(value.includes(m) ? value.filter((x) => x !== m) : [...value, m].slice(-3));
  const primary = modes.filter((m) => m.primary || value.includes(m.mode));
  const groups = useMemo(() => {
    const g = new Map<string, PlanModeInfo[]>();
    for (const m of modes.filter((x) => x.group !== 'memories')) g.set(m.group, [...(g.get(m.group) ?? []), m]);
    return [...g.entries()];
  }, [modes]);
  return (
    <div className="pln-modes" role="group" aria-label="Kind of plan">
      {primary.map((m) => (
        <Chip key={m.mode} selected={value.includes(m.mode)} onClick={() => toggle(m.mode)}>
          {m.label}
        </Chip>
      ))}
      <Chip onClick={() => setMore(true)} icon={<MoreHorizontal size={16} aria-hidden="true" />}>
        More
      </Chip>
      <Modal open={more} onClose={() => setMore(false)} title="More kinds of plan" footer={<Button variant="primary" onClick={() => setMore(false)}>Done</Button>}>
        {groups.map(([group, list]) => (
          <fieldset key={group} className="pln-modegroup">
            <legend>{GROUP_LABEL[group as PlanModeInfo['group']]}</legend>
            {list.map((m) => (
              <label key={m.mode} className="pln-modeopt">
                <input type="checkbox" checked={value.includes(m.mode)} onChange={() => toggle(m.mode)} />
                <span>
                  <strong>{m.label}</strong>
                  <small>{m.hint}</small>
                </span>
              </label>
            ))}
          </fieldset>
        ))}
      </Modal>
    </div>
  );
}

/** Pounds as typed, kept as text while typing ("12." on the way to "12.50"); the plan holds pence. */
export function BudgetField({ value, onChange }: { value: number | null | undefined; onChange: (pence: number | null) => void }) {
  const [text, setText] = useState(value === undefined || value === null ? '' : String(value / 100));
  const typed = parseTypedNumber(text);
  const bad = typed !== null && !(typed >= 0);
  return (
    <Field label="Budget, all in (£)" error={bad ? 'Type an amount, such as 12.50' : undefined}>
      <TextInput
        inputMode="decimal"
        value={text}
        aria-invalid={bad || undefined}
        onChange={(e) => {
          setText(e.target.value);
          const n = parseTypedNumber(e.target.value);
          // Something that is not a number leaves the last amount as it was.
          if (n === null) onChange(null);
          else if (n >= 0) onChange(Math.round(n * 100));
        }}
      />
    </Field>
  );
}

/** The short form: everything the sentence can say, for people who would rather pick. */
export function ShortForm({ value, onChange }: { value: PlanRequestPatch; onChange: (v: PlanRequestPatch) => void }) {
  const set = (p: PlanRequestPatch) => onChange({ ...value, ...p });
  const req = value.requirements ?? {};
  const setReq = (k: keyof NonNullable<PlanRequestPatch['requirements']>, v: boolean) => set({ requirements: { ...req, [k]: v } });
  return (
    <div className="pln-form">
      <Field label="Day">
        <TextInput type="date" value={value.date ?? ''} onChange={(e) => set({ date: e.target.value || undefined })} />
      </Field>
      <Field label="Leave after">
        <TextInput type="time" value={value.window?.start ?? ''} onChange={(e) => set({ window: { start: e.target.value || '09:30', end: value.window?.end ?? '18:00' } })} />
      </Field>
      <Field label="Home by">
        <TextInput type="time" value={value.window?.end ?? ''} onChange={(e) => set({ window: { start: value.window?.start ?? '09:30', end: e.target.value || '18:00' } })} />
      </Field>
      <BudgetField value={value.budgetMinor} onChange={(budgetMinor) => set({ budgetMinor })} />
      <Field label="Longest journey each way (minutes)">
        <TextInput inputMode="numeric" value={value.maxTravelMinutes ?? ''} onChange={(e) => set({ maxTravelMinutes: e.target.value ? Number(e.target.value) : null })} />
      </Field>
      <Field label="Getting there">
        <Select value={value.transport ?? ''} onChange={(e) => set({ transport: (e.target.value || null) as PlanTravelMode | null })}>
          <option value="">Usual way</option>
          <option value="car">By car</option>
          <option value="public-transport">By bus or train</option>
          <option value="walk">On foot</option>
          <option value="cycle">By bike</option>
        </Select>
      </Field>
      <Field label="Who is going">
        <MemberPicker multiple value={value.memberIds ?? []} onChange={(ids) => set({ memberIds: ids })} />
      </Field>
      <Field label="Others coming (adults, children)">
        <span className="pln-pair">
          <TextInput aria-label="Other adults" inputMode="numeric" value={value.guests?.adults ?? 0} onChange={(e) => set({ guests: { adults: Number(e.target.value) || 0, children: value.guests?.children ?? 0, childAges: value.guests?.childAges ?? [] } })} />
          <TextInput aria-label="Other children" inputMode="numeric" value={value.guests?.children ?? 0} onChange={(e) => set({ guests: { adults: value.guests?.adults ?? 0, children: Number(e.target.value) || 0, childAges: value.guests?.childAges ?? [] } })} />
        </span>
      </Field>
      <AreaPicker label="Starting from (if not home)" value={value.origin} allowTrips onChange={(o) => set({ origin: o })} />
      <AreaPicker label="Meet halfway with someone from" value={value.meetArea} onChange={(o) => set({ meetArea: o })} />
      <div className="pln-needs" role="group" aria-label="Needs">
        <Checkbox checked={!!req.dog} onChange={(v) => setReq('dog', v)} label="Bringing the dog" />
        <Checkbox checked={!!req.stepFree} onChange={(v) => setReq('stepFree', v)} label="Step-free" />
        <Checkbox checked={!!req.lessWalking} onChange={(v) => setReq('lessWalking', v)} label="Less walking" />
        <Checkbox checked={!!req.indoorOnly} onChange={(v) => setReq('indoorOnly', v)} label="Indoors" />
      </div>
    </div>
  );
}

export function PlanStart() {
  const nav = useNavigate();
  const [params] = useSearchParams();
  const { role } = useAuth();
  const info = usePlannerInfo();
  const start = useStartPlan();
  const [text, setText] = useState(params.get('text') ?? '');
  const [form, setForm] = useState<PlanRequestPatch>(() => (params.get('date') ? { date: params.get('date')! } : {}));
  const [modes, setModes] = useState<PlanMode[]>(() => (params.get('mode') ? [params.get('mode') as PlanMode] : []));
  const [showForm, setShowForm] = useState(false);

  const go = () =>
    start.mutate(
      { text: text.trim() || undefined, request: { ...form, ...(modes.length ? { modes } : {}) } },
      { onSuccess: (p) => nav(`/discover/plan/${p.id}`) },
    );

  return (
    <section className="pln-start" aria-labelledby="pln-start-title">
      <h2 id="pln-start-title" className="pln-h">
        <Sparkles size={20} aria-hidden="true" /> Plan my day
      </h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
      >
        <Field label="What would you like to do?" hint="Say it how you would to a friend. Nothing is booked.">
          <TextArea rows={3} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} placeholder={role === 'child' ? 'Something fun indoors on Saturday' : 'Saturday, two of us, £60 all in, no more than 45 minutes each way. Something different, home by five.'} />
        </Field>
        {info.data && <ModePicker modes={info.data.modes} value={modes} onChange={setModes} />}
        <button type="button" className="pln-more" aria-expanded={showForm} onClick={() => setShowForm(!showForm)}>
          {showForm ? 'Hide details' : 'Or choose the details'}
        </button>
        {showForm && <ShortForm value={form} onChange={setForm} />}
        {info.data && !info.data.hasOrigin && <p className="pln-note">Set where home is in Discover settings so plans can work out journeys.</p>}
        <div className="pln-actions">
          <Button type="submit" variant="primary" loading={start.isPending} disabled={!text.trim() && !Object.keys(form).length && !modes.length}>
            Plan it
          </Button>
        </div>
        {role === 'child' && <p className="pln-small">You can make a plan and share it. A grown-up has to add it to the calendar.</p>}
      </form>
    </section>
  );
}
