import { useEffect, useState, type FormEvent } from 'react';
import { CalendarPlus, Copy, IdCard, Pencil, Plus, Trash2 } from 'lucide-react';
import type { Membership, MembershipPreset, MembershipType, OfferPrefs } from '@hearth/shared';
import { useAuth } from '../../../lib/auth';
import { useEntitled } from '../../../lib/licence';
import { useMembers } from '../../../lib/hooks';
import { Button, Field, IconButton, LoadingBlock, MemberPicker, Modal, Select, Switch, TextArea, TextInput, confirmDialog, toast } from '../../../ui';
import { SettingsSection } from '../../settings/SettingsSection';
import { Panel, QueryError, ReadOnlyNote, SectionStack } from '../../settings/home/parts';
import { useDiscoverFeeds, useMembershipActions, useMemberships, useOfferPrefs, useOfferActions, usePriceChecks } from './data';
import { formatMoney } from './format';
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
      <Field label="Notes" hint="Not for card numbers or codes: keep those in the provider’s app.">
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
  const [travel, setTravel] = useState(String(prefs.travelKm));
  const [pct, setPct] = useState(String(prefs.exceptionalPercent));
  useEffect(() => setTravel(String(prefs.travelKm)), [prefs.travelKm]);
  useEffect(() => setPct(String(prefs.exceptionalPercent)), [prefs.exceptionalPercent]);
  const save = () => {
    const t = Number(travel);
    const p = Number(pct);
    if (!(t >= 0 && t <= 1000) || !(p >= 0 && p <= 100)) return toast('Use a distance up to 1000 km and a percentage up to 100', 'error');
    if (t === prefs.travelKm && p === prefs.exceptionalPercent) return;
    actions.prefs.mutate({ travelKm: t, exceptionalPercent: p }, { onSuccess: () => toast('Saved', 'success') });
  };
  return (
    <Panel>
      <div className="ofr-form__row">
        <Field label="Travel up to (km)" hint="For an exceptional deal beyond your usual area">
          <span className="mbr-number">
            <TextInput inputMode="numeric" value={travel} disabled={!editable} onChange={(e) => setTravel(e.target.value.replace(/\D/g, ''))} onBlur={save} />
            <span className="muted">km</span>
          </span>
        </Field>
        <Field label="Exceptional means at least" hint="The saving an offer needs to count as worth the trip">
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
  { key: 'memberEvents', label: 'Exclusive member events', description: 'Member Days and other member-only events, on their days' },
  { key: 'expiries', label: 'Offer end dates', description: 'When saved, member-only and free-ticket offers end' },
  { key: 'ballots', label: 'Ballot deadlines', description: 'When free-ticket ballots close' },
  { key: 'releases', label: 'Ticket releases', description: 'When member or free tickets go on sale' },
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
  const [form, setForm] = useState<FormState | null>(null);
  const [picking, setPicking] = useState(false);
  const names = new Map(members.map((m) => [m.id, m.name]));
  const today = new Date().toISOString().slice(0, 10);

  if (info.isPending || prefs.isPending) return <LoadingBlock label="Loading memberships…" />;
  if (info.isError) return <QueryError error={info.error} onRetry={() => info.refetch()} what="memberships" />;
  if (prefs.isError || !prefs.data) return <QueryError error={prefs.error} onRetry={() => prefs.refetch()} what="offer settings" />;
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
        description="Cards and passes the family holds. Homewick uses them to show which member-only offers you can use; it never signs in to them."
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
              No memberships yet.{isAdult ? ' Add any discount card or pass the family has.' : ''}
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

      <SettingsSection title="Offers further afield" description="Offers near home are always shown. A deal further away appears only when it saves a lot and is within this distance.">
        <OfferPrefsPanel prefs={prefs.data} editable={isAdult} />
      </SettingsSection>

      <SettingsSection title="On the family calendar" description="Optional layers on the calendar. All off to begin with; codes never appear.">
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
        {isAdmin && feeds.data && feeds.data.extra.some((f) => f.key.startsWith('offers-')) && (
          <Panel>
            <div className="mbr-feeds">
              <p className="muted ofr-small">
                <CalendarPlus size={14} aria-hidden="true" /> Subscribe in another calendar app. The addresses are secret: anyone with one can read that feed, and an admin can replace them all under Discover’s feed settings.
              </p>
              {feeds.data.extra
                .filter((f) => f.key.startsWith('offers-'))
                .map((f) => (
                  <div key={f.key} className="mbr-feed">
                    <span>{f.label}</span>
                    <Button size="sm" variant="secondary" icon={<Copy size={16} />} onClick={() => copy(f.url)}>
                      Copy address
                    </Button>
                  </div>
                ))}
            </div>
          </Panel>
        )}
      </SettingsSection>

      {!isDisplay && localIntegrations && (
        <SettingsSection title="Standard prices you’ve checked" description="Prices looked up on a venue’s own site. A saving is only shown as confirmed against one of these.">
          <Panel flush>
            {(prices.data ?? []).length === 0 ? (
              <p className="muted" style={{ padding: 'var(--space-4)' }}>
                None yet. Open an offer and choose “I’ve checked the standard price”.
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
