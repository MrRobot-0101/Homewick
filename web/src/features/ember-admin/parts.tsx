/** Small pieces shared by the Settings → Ember AI panels. */
import { useEffect, useState, type ReactNode } from 'react';
import type { EmberAdminState, EmberModelRef } from '@homewick/shared';
import { Select, TextInput } from '../../ui';

/** Collapsed "more settings": the simple setup stays short, the rest is a tap away. */
export function Advanced({ label = 'More settings', children }: { label?: string; children: ReactNode }) {
  return (
    <details className="emb-adv">
      <summary>{label}</summary>
      <div className="emb-adv__body">{children}</div>
    </details>
  );
}

/** A number box where empty means "no limit". Commits on blur. */
export function NumberField({
  label,
  hint,
  value,
  onChange,
  min = 0,
  max,
  step = 1,
  nullable,
  prefix,
  revert = 0,
}: {
  label: string;
  hint?: string;
  value: number | null;
  onChange: (v: number | null) => void;
  min?: number;
  max?: number;
  step?: number;
  nullable?: boolean;
  prefix?: string;
  /** Changes when a save was cancelled: the box goes back to the saved number. */
  revert?: number;
}) {
  const [text, setText] = useState(value === null ? '' : String(value));
  useEffect(() => setText(value === null ? '' : String(value)), [value, revert]);
  const commit = () => {
    const t = text.trim();
    if (t === '' && nullable) return onChange(null);
    const n = Number(t);
    if (!Number.isFinite(n)) return setText(value === null ? '' : String(value));
    const clamped = Math.min(max ?? Infinity, Math.max(min, n));
    setText(String(clamped));
    if (clamped !== value) onChange(clamped);
  };
  return (
    <label className="h-field emb-num">
      <span className="h-field__label">{label}</span>
      <span className="emb-num__row">
        {prefix && <span className="emb-num__prefix">{prefix}</span>}
        <TextInput inputMode="decimal" value={text} placeholder={nullable ? 'No limit' : undefined} onChange={(e) => setText(e.target.value)} onBlur={commit} />
      </span>
      {hint && <span className="h-field__hint">{hint}</span>}
    </label>
  );
}

export const refKey = (r: EmberModelRef | null) => (r ? `${r.providerId}\u0001${r.model}` : '');

/** Every model of every saved provider, for routing pickers. */
export function modelOptions(state: EmberAdminState): { key: string; ref: EmberModelRef; label: string; local: boolean; priced: boolean }[] {
  return state.providers.flatMap((p) =>
    p.models.map((m) => ({
      key: refKey({ providerId: p.id, model: m.id }),
      ref: { providerId: p.id, model: m.id },
      label: `${p.label} — ${m.label || m.id}${p.enabled ? '' : ' (switched off)'}`,
      local: p.location === 'local',
      priced: p.location === 'local' || (m.inputPricePerMillion !== null && m.outputPricePerMillion !== null),
    })),
  );
}

export function ModelSelect({
  state,
  value,
  onChange,
  emptyLabel = 'None',
  label,
}: {
  state: EmberAdminState;
  value: EmberModelRef | null;
  onChange: (r: EmberModelRef | null) => void;
  emptyLabel?: string;
  /** The select's accessible name (a FormGroup caption names the group, not the control). */
  label: string;
}) {
  const options = modelOptions(state);
  return (
    <Select aria-label={label} value={refKey(value)} onChange={(e) => onChange(options.find((o) => o.key === e.target.value)?.ref ?? null)}>
      <option value="">{emptyLabel}</option>
      {options.map((o) => (
        <option key={o.key} value={o.key}>
          {o.label}
          {o.local ? ' · local' : ''}
        </option>
      ))}
    </Select>
  );
}
