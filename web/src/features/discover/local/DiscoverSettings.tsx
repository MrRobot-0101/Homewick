import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Settings2 } from 'lucide-react';
import type { DiscoverMemberPrefs, LocalEventCategory } from '@hearth/shared';
import { useAuth } from '../../../lib/auth';
import { useSettings } from '../../../lib/hooks';
import { Button, Card, Chip, Field, LoadingBlock, SectionTitle, Select, Switch, TextInput, toast } from '../../../ui';
import { useAreas, useDiscoverPrefs, useMyDiscoverPrefs, useSaveMyPrefs, useSavePrefs } from './data';
import { FeedsPanel } from './FeedsPanel';
import { ALL_LOCAL_CATEGORIES, LOCAL_CATEGORY_EMOJI, LOCAL_CATEGORY_LABEL } from './format';

const RADII = [5, 10, 15, 25, 40, 60, 80, 120];
const GROUP_LABEL: Record<string, string> = {};

const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

/** Discover settings: where "home" is, how far to look, which towns and categories, and the calendar links. */
export function DiscoverSettings() {
  const { isAdult, isAdmin, role } = useAuth();
  const member = role !== null && role !== 'display';
  return (
    <div className="dsc-tab lev-settings">
      <Link className="h-btn h-btn--ghost h-btn--md lev-back" to="/discover">
        <ArrowLeft size={18} aria-hidden="true" />
        <span>Back to Discover</span>
      </Link>
      {isAdult && <HouseholdPrefs />}
      {member && <MyPrefs />}
      <FeedsPanel />
      {isAdmin && (
        <section className="lev-section">
          <SectionTitle>Event sources</SectionTitle>
          <p className="muted lev-lead">Which sites Homewick reads, how they are doing, API keys and "Sync now".</p>
          <Link className="h-btn h-btn--secondary h-btn--md" to="/discover/sources">
            <Settings2 size={18} aria-hidden="true" />
            <span>Manage event sources</span>
          </Link>
        </section>
      )}
    </div>
  );
}

function HouseholdPrefs() {
  const settings = useSettings();
  const prefs = useDiscoverPrefs();
  const areas = useAreas();
  const save = useSavePrefs();
  if (prefs.isPending || areas.isPending) return <LoadingBlock />;
  if (!prefs.data) return null;
  const p = prefs.data;
  const towns = areas.data?.areas ?? [];
  const groups = [...new Set(towns.map((t) => t.group))];
  const groupName = (g: string) => towns.find((t) => t.group === g && t.groupLabel)?.groupLabel ?? GROUP_LABEL[g] ?? g;
  const homeValue = p.home.fromHousehold ? '' : p.home.label;
  const km = (n: number) => (settings?.units === 'imperial' ? `${Math.round(n / 1.609)} miles` : `${n} km`);

  return (
    <section className="lev-section">
      <SectionTitle>Our area</SectionTitle>
      <Card className="lev-form">
        <Field label="Measure distances from" hint={p.home.fromHousehold && p.home.latitude === null ? towns.length ? 'The household has no location yet: add one in Settings → Household, or pick a town here.' : 'The household has no location yet: add one in Settings → Household.' : undefined}>
          <Select
            value={homeValue}
            onChange={(e) => {
              const t = towns.find((x) => x.name === e.target.value);
              save.mutate({ home: t ? { label: t.name, latitude: t.latitude, longitude: t.longitude } : null }, { onSuccess: () => toast('Home saved', 'success') });
            }}
          >
            <option value="">{settings?.locationName ? `Our home (${settings.locationName})` : 'Our home (from Settings)'}</option>
            {groups.map((g) => (
              <optgroup key={g} label={groupName(g)}>
                {towns
                  .filter((t) => t.group === g)
                  .map((t) => (
                    <option key={t.name} value={t.name}>
                      {t.name} town centre
                    </option>
                  ))}
              </optgroup>
            ))}
          </Select>
        </Field>
        <Field label="How far to look">
          <Select value={String(p.radiusKm)} onChange={(e) => save.mutate({ radiusKm: Number(e.target.value) })}>
            {[...new Set([...RADII, p.radiusKm])]
              .sort((a, b) => a - b)
              .map((r) => (
                <option key={r} value={r}>
                  Within {km(r)}
                </option>
              ))}
          </Select>
        </Field>
        {towns.length > 0 && (
          <div className="h-field" role="group" aria-label="Preferred areas">
            <span className="h-field__label">Preferred areas</span>
            <span className="h-field__hint">{p.areas.length ? 'Only events in these places are shown.' : 'None picked: everything within the distance above.'}</span>
            <div className="lev-chipwrap">
              {groups.map((g) => (
                <Chip key={g} selected={p.areas.includes(g)} onClick={() => save.mutate({ areas: toggle(p.areas, g) })}>
                  {groupName(g)}
                </Chip>
              ))}
            </div>
            <details className="lev-details">
              <summary>Pick single towns</summary>
              <div className="lev-chipwrap">
                {towns.map((t) => (
                  <Chip key={t.name} selected={p.areas.includes(t.name)} onClick={() => save.mutate({ areas: toggle(p.areas, t.name) })}>
                    {t.name}
                  </Chip>
                ))}
              </div>
            </details>
          </div>
        )}
        <CategoryPicker label="Categories the household sees" value={p.categories} onChange={(categories) => save.mutate({ categories })} />
      </Card>
    </section>
  );
}

function CategoryPicker({ label, value, onChange }: { label: string; value: LocalEventCategory[]; onChange: (v: LocalEventCategory[]) => void }) {
  return (
    <div className="h-field" role="group" aria-label={label}>
      <span className="h-field__label">{label}</span>
      <div className="lev-chipwrap">
        {ALL_LOCAL_CATEGORIES.map((c) => (
          <Chip key={c} selected={value.includes(c)} onClick={() => onChange(toggle(value, c))} icon={<span aria-hidden="true">{LOCAL_CATEGORY_EMOJI[c]}</span>}>
            {LOCAL_CATEGORY_LABEL[c]}
          </Chip>
        ))}
      </div>
      <div className="lev-row">
        <Button size="sm" variant="ghost" onClick={() => onChange([...ALL_LOCAL_CATEGORIES])}>
          All
        </Button>
        <Button size="sm" variant="ghost" onClick={() => onChange([])}>
          None
        </Button>
      </div>
    </div>
  );
}

function MyPrefs() {
  const settings = useSettings();
  const me = useMyDiscoverPrefs();
  const save = useSaveMyPrefs();
  const [maxPrice, setMaxPrice] = useState('');
  useEffect(() => setMaxPrice(me.data?.maxPrice != null ? String(me.data.maxPrice) : ''), [me.data?.maxPrice]);
  if (me.isPending) return <LoadingBlock />;
  if (!me.data) return null;
  const p = me.data;
  const put = (patch: Partial<DiscoverMemberPrefs>) => save.mutate(patch);
  const km = (n: number) => (settings?.units === 'imperial' ? `${Math.round(n / 1.609)} miles` : `${n} km`);

  return (
    <section className="lev-section">
      <SectionTitle>Your calendar choices</SectionTitle>
      <Card className="lev-form">
        <p className="muted">These shape your own calendar link (below). They don't change what the rest of the family sees.</p>
        <CategoryPicker label="Categories" value={p.categories} onChange={(categories) => put({ categories })} />
        <Field label="Distance">
          <Select value={p.radiusKm === null ? '' : String(p.radiusKm)} onChange={(e) => put({ radiusKm: e.target.value ? Number(e.target.value) : null })}>
            <option value="">Same as the household</option>
            {RADII.map((r) => (
              <option key={r} value={r}>
                Within {km(r)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Most you'd pay per ticket (£)" hint="Leave empty for any price. Events with no listed price are left out when this is set.">
          <TextInput
            type="number"
            inputMode="decimal"
            min={0}
            step={1}
            placeholder="Any"
            value={maxPrice}
            onChange={(e) => setMaxPrice(e.target.value)}
            onBlur={() => {
              const n = maxPrice.trim() === '' ? null : Number(maxPrice);
              if (n === null || (Number.isFinite(n) && n >= 0)) put({ maxPrice: n });
            }}
          />
        </Field>
        <Switch checked={p.onlyFree} onChange={(onlyFree) => put({ onlyFree })} label="Free events only" />
        <Switch checked={p.includeSaved} onChange={(includeSaved) => put({ includeSaved })} label="Always include events I've saved" />
      </Card>
    </section>
  );
}
