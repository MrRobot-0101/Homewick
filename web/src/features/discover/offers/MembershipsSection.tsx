import { useEffect, useState, type FormEvent } from 'react';
import { CalendarPlus, Copy, IdCard, Link2, Pencil, Plus, Trash2 } from 'lucide-react';
import type { DiscoverFeedsInfo, Membership, MembershipPreset, MembershipType, OfferPrefs } from '@homewick/shared';
import { useAuth } from '../../../lib/auth';
import { useEntitled } from '../../../lib/licence';
import { useMembers, useSettings } from '../../../lib/hooks';
import { Button, Field, IconButton, LoadingBlock, MemberPicker, Modal, Select, Switch, TextArea, TextInput, confirmDialog, toast } from '../../../ui';
import { SettingsSection } from '../../settings/SettingsSection';
import { Panel, QueryError, ReadOnlyNote, SectionStack } from '../../settings/home/parts';
import { useDiscoverFeeds, useMembershipActions, useMemberships, useOfferPrefs, useOfferActions, usePriceChecks } from './data';
import { formatMoney } from './format';
import { toIso } from '../format';
import { useFeedActions } from '../local/data';
import { isRefusal } from '../../../lib/api';
import './offers.css';

const TYPE_LABELS: Record<MembershipType, string> = {
  'discount-card': 'Discount card',
  'attraction-pass': 'Attraction pass',
  loyalty: 'Loyalty scheme',
  subscription: 'Subscription',
  other: 'Other',
};

interface FormState {
  id: string | null;
  name: string;
  type: MembershipType;
  provider: string;
  presetKey: string | null;
  holderIds: string[];
  expiresOn: string;
  notes: string;
}

const fromPreset = (p: MembershipPreset): FormState => ({ id: null, name: p.name, type: p.type, provider: p.provider, presetKey: p.key, holderIds: [], expiresOn: '', notes: '' });
const fromMembership = (m: Membership): FormState => ({ id: m.id, name: m.name, type: m.type, provider: m.provider, presetKey: m.presetKey, holderIds: m.holderIds, expiresOn: m.expiresOn ?? '', notes: m.notes });
const blank = (): FormState => ({ id: null, name: '', type: 'other', provider: '', presetKey: null, holderIds: [], expiresOn: '', notes: '' });

/** The offer calendar addresses (admins). With no household links there are none yet, so they can be made here. */
export function OfferFeeds({ info, making, onMake, onCopy }: { info: DiscoverFeedsInfo; making: boolean; onMake: () => void; onCopy: (url: string) => void }) {
  const offers = info.extra.filter((f) => f.key.startsWith('offers-'));
  if (!info.householdOff && offers.length === 0) return null;
  return (
    <Panel>
      <div className="mbr-feeds">
        {info.householdOff ? (
          <>
            <p className="muted ofr-small">
              <CalendarPlus size={14} aria-hidden="true" /> There are no calendar addresses for offers until household links are made.
            </p>
            <Button size="sm" variant="secondary" icon={<Link2 size={16} />} loading={making} onClick={onMake}>
              Make new household links
            </Button>
          </>
        ) : (
          <>
            <p className="muted ofr-small">
              <CalendarPlus size={14} aria-hidden="true" /> Keep these addresses private.
            </p>
            {offers.map((f) => (
              <div key={f.key} className="mbr-feed">
                <span>{f.label}</span>
                <Button size="sm" variant="secondary" icon={<Copy size={16} />} onClick={() => onCopy(f.url)}>
                  Copy address
                </Button>
              </div>
            ))}
          </>
        )}
      </div>
    </Panel>
  );
}

function MembershipForm({ initial, onClose }: { initial: FormState; onClose: () => void }) {
  const actions = useMembershipActions();
  const [f, setF] = useState(initial);
  const set = (p: Partial<FormState>) => setF((x) => ({ ...x, ...p }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const input = { name: f.name.trim(), type: f.type, provider: f.provider.trim(), presetKey: f.presetKey, holderIds: f.holderIds, expiresOn: f.expiresOn || null, notes: f.notes };
    if (!input.name) return toast('Give the membership a name', 'error');
    const done = { onSuccess: () => (toast('Membership saved', 'success'), onClose()) };
    if (f.id) actions.update.mutate({ id: f.id, input }, done);
    else actions.create.mutate(input, done);
  };
  return (
    <form className="ofr-form" onSubmit={submit}>
      <Field label="Name">
        <TextInput value={f.name} onChange={(e) => set({ name: e.target.value })} maxLength={80} required autoFocus />
      </Field>
      <div className="ofr-form__row">
        <Field label="Type">
          <Select value={f.type} onChange={(e) => set({ type: e.target.value as MembershipType })}>
            {(Object.keys(TYPE_LABELS) as MembershipType[]).map((t) => (
              <option key={t} value={t}>
                {TYPE_LABELS[t]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Provider">
          <TextInput value={f.provider} onChange={(e) => set({ provider: e.target.value })} maxLength={80} />
        </Field>
        <Field label="Expires">
          <TextInput type="date" value={f.expiresOn} onChange={(e) => set({ expiresOn: e.target.value })} />
        </Field>
      </div>
      <Field label="Who holds it">
        <MemberPicker multiple value={f.holderIds} onChange={(ids) => set({ holderIds: ids })} />
      </Field>
      <Field label="Notes" hint="No card numbers or codes.">
        <TextArea rows={2} value={f.notes} onChange={(e) => set({ notes: e.target.value })} maxLength={1000} />
      </Field>
      <div className="ofr-form__actions">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={actions.create.isPending || actions.update.isPending}>
          Save
        </Button>
      </div>
    </form>
  );
}

function OfferPrefsPanel({ prefs, editable }: { prefs: OfferPrefs; editable: boolean }) {
  const actions = useMembershipActions();
  // Stored in kilometres; shown and typed in the household's own units.
  const imperial = useSettings()?.units === 'imperial';
  const unit = imperial ? 'miles' : 'km';
  const perUnit = imperial ? 1.609 : 1;
  const shown = String(Math.round(prefs.travelKm / perUnit));
  const [travel, setTravel] = useState(shown);
  const [pct, setPct] = useState(String(prefs.exceptionalPercent));
  useEffect(() => setTravel(shown), [shown]);
  useEffect(() => setPct(String(prefs.exceptionalPercent)), [prefs.exceptionalPercent]);
  const save = () => {
    // An untouched box keeps the stored figure, so that rounding to miles never changes it.
    const t = travel === shown ? prefs.travelKm : Math.round(Number(travel) * perUnit);
    const p = Number(pct);
    if (!(t >= 0 && t <= 1000) || !(p >= 0 && p <= 100)) return toast(`Use a distance up to ${Math.floor(1000 / perUnit)} ${unit} and a percentage up to 100`, 'error');
    if (t === prefs.travelKm && p === prefs.exceptionalPercent) return;
    actions.prefs.mutate({ travelKm: t, exceptionalPercent: p }, { onSuccess: () => toast('Saved', 'success') });
  };
  return (
    <Panel>
      <div className="ofr-form__row">
        <Field label={`Travel up to (${unit})`}>
          <span className="mbr-number">
            <TextInput inputMode="numeric" value={travel} disabled={!editable} onChange={(e) => setTravel(e.target.value.replace(/\D/g, ''))} onBlur={save} />
            <span className="muted">{unit}</span>
          </span>
        </Field>
        <Field label="Exceptional means at least">
          <span className="mbr-number">
            <TextInput inputMode="numeric" value={pct} disabled={!editable} onChange={(e) => setPct(e.target.value.replace(/\D/g, ''))} onBlur={save} />
            <span className="muted">% off</span>
          </span>
        </Field>
      </div>
    </Panel>
  );
}

const LAYERS: { key: keyof OfferPrefs['layers']; label: string; description: string }[] = [
  { key: 'memberEvents', label: 'Exclusive member events', description: 'Member-only events' },
  { key: 'expiries', label: 'Offer end dates', description: 'When saved offers end' },
  { key: 'ballots', label: 'Ballot deadlines', description: 'When ballots close' },
  { key: 'releases', label: 'Ticket releases', description: 'When tickets go on sale' },
];

/** Settings → Memberships: the family's memberships, offer preferences, calendar layers and feeds. */
export function MembershipsSection() {
  const { isAdult, isAdmin, isDisplay } = useAuth();
  const members = useMembers();
  const info = useMemberships(!isDisplay);
  const prefs = useOfferPrefs();
  // Checked prices and the offer feeds are part of Plus: only asked for (and shown) when the household has it.
  const localIntegrations = useEntitled('discover.localIntegrations');
  const prices = usePriceChecks(!isDisplay && localIntegrations);
  // Feed addresses are credentials: admins only.
  const feeds = useDiscoverFeeds(isAdmin && localIntegrations);
  const actions = useMembershipActions();
  const offerActions = useOfferActions();
  const feedActions = useFeedActions();
  const [form, setForm] = useState<FormState | null>(null);
  const [picking, setPicking] = useState(false);
  const names = new Map(members.map((m) => [m.id, m.name]));
  const today = toIso(new Date());

  if (info.isPending || prefs.isPending) return <LoadingBlock label="Loading memberships…" />;
  if (!info.data || isRefusal(info.error)) return <QueryError error={info.error} onRetry={() => info.refetch()} what="memberships" />;
  if (!prefs.data || isRefusal(prefs.error)) return <QueryError error={prefs.error} onRetry={() => prefs.refetch()} what="offer settings" />;
  const list = info.data.memberships;
  const presets = info.data.presets.filter((p) => !list.some((m) => m.presetKey === p.key));

  const remove = async (m: Membership) => {
    if (!(await confirmDialog({ title: `Remove ${m.name}?`, body: 'It goes to Recently deleted.', confirmLabel: 'Remove', danger: true }))) return;
    actions.remove.mutate(m.id);
  };
  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast('Feed address copied', 'success');
    } catch {
      toast('Could not copy the address', 'error');
    }
  };

  return (
    <SectionStack>
      <SettingsSection
        title="Memberships"
        actions={
          isAdult ? (
            <Button variant="primary" icon={<Plus size={18} />} onClick={() => setPicking(true)}>
              Add
            </Button>
          ) : undefined
        }
      >
        {!isAdult && <ReadOnlyNote>Grown-ups add and change memberships.</ReadOnlyNote>}
        <Panel flush>
          {list.length === 0 ? (
            <p className="muted" style={{ padding: 'var(--space-4)' }}>
              No memberships yet.
            </p>
          ) : (
            <ul className="mbr-list">
              {list.map((m) => (
                <li key={m.id} className="mbr-row">
                  <span className="mbr-row__icon" aria-hidden="true">
                    <IdCard size={20} />
                  </span>
                  <span className="mbr-row__text">
                    <span className="mbr-row__name">{m.name}</span>
                    <span className={`mbr-row__meta${m.active ? '' : ' is-expired'}`}>
                      {[
                        TYPE_LABELS[m.type],
                        m.holderIds.length ? m.holderIds.map((id) => names.get(id) ?? 'Someone').join(', ') : null,
                        m.expiresOn ? `${m.expiresOn < today ? 'Expired' : 'Expires'} ${new Date(`${m.expiresOn}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    {m.notes && <span className="mbr-row__meta">{m.notes}</span>}
                  </span>
                  {isAdult && (
                    <>
                      <IconButton label={`Edit ${m.name}`} onClick={() => setForm(fromMembership(m))}>
                        <Pencil size={18} />
                      </IconButton>
                      <IconButton label={`Remove ${m.name}`} onClick={() => remove(m)}>
                        <Trash2 size={18} />
                      </IconButton>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </SettingsSection>

      <SettingsSection title="Offers further afield" description="Shown only when they save a lot.">
        <OfferPrefsPanel prefs={prefs.data} editable={isAdult} />
      </SettingsSection>

      <SettingsSection title="On the family calendar" description="Member codes never appear.">
        <Panel className="mbr-switches">
          {LAYERS.map((l) => (
            <Switch
              key={l.key}
              label={l.label}
              description={l.description}
              checked={prefs.data.layers[l.key]}
              disabled={!isAdult || actions.prefs.isPending}
              onChange={(v) => actions.prefs.mutate({ layers: { [l.key]: v } })}
            />
          ))}
        </Panel>
        {isAdmin && feeds.data && (
          <OfferFeeds
            info={feeds.data}
            making={feedActions.rotateHousehold.isPending}
            onMake={() => feedActions.rotateHousehold.mutate(undefined, { onSuccess: () => void feeds.refetch() })}
            onCopy={copy}
          />
        )}
      </SettingsSection>

      {!isDisplay && localIntegrations && (
        <SettingsSection title="Standard prices you’ve checked">
          <Panel flush>
            {(prices.data ?? []).length === 0 ? (
              <p className="muted" style={{ padding: 'var(--space-4)' }}>
                None yet.
              </p>
            ) : (
              <ul className="mbr-list">
                {prices.data!.map((p) => (
                  <li key={p.id} className="mbr-row">
                    <span className="mbr-row__text">
                      <span className="mbr-row__name">
                        {p.label}: {formatMoney(p.price, 'GBP')}
                      </span>
                      <span className="mbr-row__meta">
                        Matches “{p.keywords.join('”, “')}” · {p.checkedByName ? `${p.checkedByName}, ` : ''}
                        {new Date(p.checkedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
                      </span>
                    </span>
                    {isAdult && (
                      <IconButton label={`Delete ${p.label}`} onClick={() => offerActions.removePrice.mutate(p.id)}>
                        <Trash2 size={18} />
                      </IconButton>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </SettingsSection>
      )}

      <Modal open={picking} onClose={() => setPicking(false)} title="Add a membership" size="lg">
        <div className="ofr-form">
          <div className="mbr-presets">
            {presets.map((p) => (
              <button
                key={p.key}
                type="button"
                className="mbr-preset"
                onClick={() => {
                  setPicking(false);
                  setForm(fromPreset(p));
                }}
              >
                <strong>{p.name}</strong>
                <span>{p.about}</span>
              </button>
            ))}
          </div>
          <div className="ofr-form__actions">
            <Button
              variant="secondary"
              icon={<Plus size={16} />}
              onClick={() => {
                setPicking(false);
                setForm(blank());
              }}
            >
              Something else
            </Button>
          </div>
        </div>
      </Modal>
      <Modal open={!!form} onClose={() => setForm(null)} title={form?.id ? 'Edit membership' : 'Add a membership'}>
        {form && <MembershipForm initial={form} onClose={() => setForm(null)} />}
      </Modal>
    </SectionStack>
  );
}
