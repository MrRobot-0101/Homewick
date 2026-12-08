/**
 * The Ofgem price cap figures Hearth compares against: which period and region they are for, whether
 * they are out of date, and (for admins, under "More options") where they come from — a price-cap file
 * Hearth can fetch, or figures typed in by hand — with a history of every change.
 *
 * The cap is a yardstick, never the household's own tariff: everything here says "price cap".
 */
import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, RefreshCw, RotateCcw, TriangleAlert } from 'lucide-react';
import type { EnergyCapFigure, EnergyPaymentType, EnergyPriceCapOverrideInput, EnergyPriceCapOverview, EnergyPriceCapRate, EnergyPriceCapSettingsInput } from '@hearth/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useMembers } from '../../lib/hooks';
import { Button, Card, Field, IconButton, Modal, Select, SectionTitle, Switch, TextInput, confirmDialog, toast, toastError } from '../../ui';
import { isDate, longDate, pence } from './format';
import { Pill } from './parts';
import './PriceCap.css';

const KEY = ['renewals', 'energy', 'price-cap'] as const;

export function usePriceCap(enabled = true) {
  return useQuery({ queryKey: KEY, queryFn: () => api.get<EnergyPriceCapOverview>('/api/energy/price-cap'), enabled });
}

function useCapChange<I>(fn: (input: I) => Promise<EnergyPriceCapOverview>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (data) => qc.setQueryData(KEY, data),
    onError: toastError,
    // The comparison uses the cap too.
    onSettled: () => qc.invalidateQueries({ queryKey: ['renewals', 'energy'] }),
  });
}

const PAYMENT_OPTIONS: { value: EnergyPaymentType; label: string }[] = [
  { value: 'direct-debit', label: 'Direct Debit' },
  { value: 'standard-credit', label: 'Paying when the bill comes' },
  { value: 'prepayment', label: 'Prepayment (top up)' },
];
const PAY_WORDS: Record<EnergyPaymentType, string> = { 'direct-debit': 'Direct Debit', 'standard-credit': 'pay on bill', prepayment: 'prepayment' };
/** Ofgem's regions are the electricity distribution regions; 'gb' is the Great Britain average. */
const REGIONS: { value: string; label: string }[] = [
  { value: 'gb', label: 'Great Britain average' },
  { value: '_A', label: 'Eastern England' },
  { value: '_B', label: 'East Midlands' },
  { value: '_C', label: 'London' },
  { value: '_D', label: 'Merseyside and North Wales' },
  { value: '_E', label: 'West Midlands' },
  { value: '_F', label: 'North East England' },
  { value: '_G', label: 'North West England' },
  { value: '_H', label: 'Southern England' },
  { value: '_J', label: 'South East England' },
  { value: '_K', label: 'South Wales' },
  { value: '_L', label: 'South West England' },
  { value: '_M', label: 'Yorkshire' },
  { value: '_N', label: 'Southern Scotland' },
  { value: '_P', label: 'Northern Scotland' },
];
const FIGURES: { key: EnergyCapFigure; label: string; unit: string }[] = [
  { key: 'electricityUnitRate', label: 'Electricity unit rate', unit: 'p/kWh' },
  { key: 'electricityStandingCharge', label: 'Electricity standing charge', unit: 'p/day' },
  { key: 'gasUnitRate', label: 'Gas unit rate', unit: 'p/kWh' },
  { key: 'gasStandingCharge', label: 'Gas standing charge', unit: 'p/day' },
];
const FIGURE_WORDS = Object.fromEntries(FIGURES.map((f) => [f.key, f.label])) as Record<EnergyCapFigure, string>;
const SOURCE_PILL: Record<EnergyPriceCapRate['source'], { label: string; tone: 'quiet' | 'accent' | 'good' }> = {
  'built-in': { label: 'Built into Homewick', tone: 'quiet' },
  fetched: { label: 'From the price-cap file', tone: 'accent' },
  manual: { label: 'Typed in by an admin', tone: 'good' },
};

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};

/** The stale warning for the comparison page: names the period, and how to put it right. */
export function CapStaleNote({ cap, onEnterQuote }: { cap: EnergyPriceCapOverview; onEnterQuote: () => void }) {
  const { isAdmin } = useAuth();
  if (!cap.appliesHere || !cap.stale) return null;
  return (
    <div className="rnw-stale" role="note">
      <TriangleAlert size={20} aria-hidden />
      <div>
        <p>
          <strong>Homewick’s price cap figures are out of date.</strong> {cap.staleMessage}
        </p>
        <div className="rnw-stale__actions">
          <Button onClick={onEnterQuote}>Enter the current cap for us</Button>
          {isAdmin && (
            <a href="#rnw-cap" className="rnw-ref__link">
              Update Homewick’s figures
            </a>
          )}
          <a href={cap.sourceUrl} target="_blank" rel="noopener noreferrer" className="rnw-ref__link">
            Find it on Ofgem <ExternalLink size={14} aria-hidden />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────────── Typing figures in ───────────────────────────── */

interface OverrideTarget {
  rate?: EnergyPriceCapRate;
}

function OverrideSheet({ target, onClose }: { target: OverrideTarget | null; onClose: () => void }) {
  const save = useCapChange((input: EnergyPriceCapOverrideInput) => api.put<EnergyPriceCapOverview>('/api/energy/price-cap/override', input));
  const rate = target?.rate;
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [region, setRegion] = useState('gb');
  const [payment, setPayment] = useState<EnergyPaymentType>('direct-debit');
  const [values, setValues] = useState<Record<EnergyCapFigure, string>>({ electricityUnitRate: '', electricityStandingCharge: '', gasUnitRate: '', gasStandingCharge: '' });
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!target) return;
    setFrom(rate?.periodFrom ?? '');
    setTo(rate?.periodTo ?? '');
    setRegion(rate?.region ?? 'gb');
    setPayment(rate?.paymentType ?? 'direct-debit');
    const show = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n));
    setValues({
      electricityUnitRate: show(rate?.electricityUnitRate),
      electricityStandingCharge: show(rate?.electricityStandingCharge),
      gasUnitRate: show(rate?.gasUnitRate),
      gasStandingCharge: show(rate?.gasStandingCharge),
    });
    setError(null);
  }, [target, rate]);
  if (!target) return null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!isDate(from)) return setError('Enter the first day of the period');
    if (!rate && !isDate(to)) return setError('Enter the last day of the period');
    const input: EnergyPriceCapOverrideInput = { periodFrom: from, region, paymentType: payment, ...(rate ? {} : { periodTo: to }) };
    for (const f of FIGURES) {
      const raw = values[f.key].trim();
      const n = raw === '' ? null : Number(raw.replace(/p$/i, ''));
      if (n !== null && !Number.isFinite(n)) return setError(`${f.label}: enter a number in pence, like 27.03`);
      // Only send what changed on an existing row, so untouched figures keep following the file.
      if (rate && n === rate[f.key]) continue;
      if (rate && n === null && rate[f.key] === null) continue;
      (input as unknown as Record<string, number | null>)[f.key] = n;
    }
    try {
      await save.mutateAsync(input);
      toast('Price cap figures saved', 'success');
      onClose();
    } catch {
      /* toasted */
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={rate ? `Correct ${rate.label}` : 'Add a price cap period'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="rnw-cap-form" loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="rnw-cap-form" className="rnw-form" onSubmit={(e) => void submit(e)}>
        <p className="rnw-quiet">Copy the figures from Ofgem’s price cap page, in pence including VAT. {rate ? 'Clear a figure to go back to the one Homewick had.' : ''}</p>
        {!rate && (
          <div className="rnw-cap__pair">
            <Field label="From">
              <TextInput type="date" value={from} onChange={(e) => setFrom(e.target.value)} required />
            </Field>
            <Field label="To">
              <TextInput type="date" value={to} onChange={(e) => setTo(e.target.value)} required />
            </Field>
          </div>
        )}
        {!rate && (
          <div className="rnw-cap__pair">
            <Field label="Region">
              <Select value={region} onChange={(e) => setRegion(e.target.value)}>
                {REGIONS.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Paying by">
              <Select value={payment} onChange={(e) => setPayment(e.target.value as EnergyPaymentType)}>
                {PAYMENT_OPTIONS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        )}
        <div className="rnw-cap__figures">
          {FIGURES.map((f) => (
            <Field key={f.key} label={f.label} hint={rate?.overridden.includes(f.key) ? 'Typed in by an admin' : undefined}>
              <span className="rnw-unit">
                <TextInput value={values[f.key]} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))} inputMode="decimal" placeholder="0.00" autoComplete="off" />
                <span aria-hidden>{f.unit}</span>
              </span>
            </Field>
          ))}
        </div>
        {error && (
          <p className="rnw-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}

/* ─────────────────────────────── Admin options ─────────────────────────────── */

function FeedOptions({ cap }: { cap: EnergyPriceCapOverview }) {
  const settings = useCapChange((input: EnergyPriceCapSettingsInput) => api.put<EnergyPriceCapOverview>('/api/energy/price-cap/settings', input));
  const fetchNow = useCapChange(() => api.post<EnergyPriceCapOverview>('/api/energy/price-cap/fetch'));
  const [url, setUrl] = useState(cap.feed.url);
  useEffect(() => setUrl(cap.feed.url), [cap.feed.url]);
  const dirty = url.trim() !== cap.feed.url;

  const check = async () => {
    try {
      const after = await fetchNow.mutateAsync(undefined);
      if (after.feed.lastError) toast(`Couldn’t update: ${after.feed.lastError}. Homewick is still using the figures it has.`, 'error');
      else toast(`Updated: read ${after.feed.lastCount ?? 0} price cap figures`, 'success');
    } catch {
      /* toasted */
    }
  };

  return (
    <div className="rnw-form">
      <p className="rnw-quiet">
        Homewick can fetch new price cap figures once a day from a file at a web address you trust (format: <code>hearth-energy-price-cap</code>, version 1). If it can’t, it keeps the figures it has and says so here.
      </p>
      <Field label="Price cap file address">
        <TextInput type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…/price-cap.json" autoComplete="off" spellCheck={false} />
      </Field>
      <div className="rnw-cap__actions">
        <Button disabled={!dirty} loading={settings.isPending} onClick={() => settings.mutate({ feedUrl: url.trim() }, { onSuccess: () => toast('Saved', 'success') })}>
          Save address
        </Button>
        <Button icon={<RefreshCw size={16} />} disabled={!cap.feed.url || dirty} loading={fetchNow.isPending} onClick={() => void check()}>
          Check now
        </Button>
      </div>
      <Switch
        checked={cap.feed.enabled}
        disabled={!cap.feed.url || settings.isPending}
        onChange={(v) => settings.mutate({ feedEnabled: v })}
        label="Update the figures automatically"
        description={cap.feed.url ? 'Once a day. Figures an admin typed in always win.' : 'Add the file’s address first.'}
      />
      {(cap.feed.lastAttemptAt || cap.feed.lastError) && (
        <p className={cap.feed.lastError ? 'rnw-error' : 'rnw-quiet'} role="status">
          {cap.feed.lastError ? `Last try ${when(cap.feed.lastAttemptAt!)}: ${cap.feed.lastError}.` : null}
          {cap.feed.lastSuccessAt ? ` Last updated ${when(cap.feed.lastSuccessAt)}${cap.feed.lastCount !== null ? ` (${cap.feed.lastCount} figures)` : ''}.` : cap.feed.lastError ? ' It has never worked yet.' : null}
        </p>
      )}
    </div>
  );
}

/* ───────────────────────────────── The panel ───────────────────────────────── */

/** "Price cap figures" on the energy page. Grown-ups only (the page is). */
export function PriceCapPanel({ cap }: { cap: EnergyPriceCapOverview }) {
  const { isAdmin } = useAuth();
  const members = useMembers();
  const settings = useCapChange((input: EnergyPriceCapSettingsInput) => api.put<EnergyPriceCapOverview>('/api/energy/price-cap/settings', input));
  const undo = useCapChange((r: EnergyPriceCapRate) =>
    api.delete<EnergyPriceCapOverview>(`/api/energy/price-cap/override?periodFrom=${encodeURIComponent(r.periodFrom)}&region=${encodeURIComponent(r.region)}&paymentType=${encodeURIComponent(r.paymentType)}`),
  );
  const [editing, setEditing] = useState<OverrideTarget | null>(null);
  const [allHistory, setAllHistory] = useState(false);
  const c = cap.current;
  const who = (id: string | null) => (id ? (members.find((m) => m.id === id)?.name ?? 'Someone') : 'The price-cap file');
  const history = allHistory ? cap.history : cap.history.slice(0, 5);

  const undoRow = async (r: EnergyPriceCapRate) => {
    const ok = await confirmDialog({ title: `Undo the typed-in figures for ${r.label}?`, body: 'Homewick goes back to the built-in or fetched figures. The change is kept in the history.', confirmLabel: 'Undo them' });
    if (ok) undo.mutate(r);
  };

  if (!cap.appliesHere) {
    return (
      <Card className="rnw-cap" padded>
        <SectionTitle>Price cap</SectionTitle>
        <p className="rnw-quiet">The Ofgem price cap applies in England, Scotland and Wales only, so it isn’t used for your home.</p>
      </Card>
    );
  }

  return (
    <section className="rnw-cap" id="rnw-cap" aria-label="Price cap figures">
      <SectionTitle>The price cap Homewick uses</SectionTitle>
      <Card className="rnw-cap__card">
        {c ? (
          <>
            <div className="rnw-cap__head">
              <div>
                <strong>Ofgem price cap · {c.label}</strong>
                <span className="rnw-quiet">
                  {longDate(c.periodFrom)} to {longDate(c.periodTo)}
                </span>
              </div>
              <span className="rnw-ref__badges">
                {c.stale ? <Pill tone="warning">Out of date</Pill> : <Pill tone="good">Current</Pill>}
                <Pill tone={SOURCE_PILL[c.source].tone}>{SOURCE_PILL[c.source].label}</Pill>
              </span>
            </div>
            <dl className="rnw-rates rnw-rates--compact">
              <div>
                <dt>
                  <span aria-hidden>⚡</span> Electricity
                </dt>
                <dd>
                  {pence(c.electricityUnitRate)}/kWh · {pence(c.electricityStandingCharge)}/day
                </dd>
              </div>
              <div>
                <dt>
                  <span aria-hidden>🔥</span> Gas
                </dt>
                <dd>{c.gasUnitRate !== null && c.gasStandingCharge !== null ? `${pence(c.gasUnitRate)}/kWh · ${pence(c.gasStandingCharge)}/day` : <span className="muted">No gas figures for this one</span>}</dd>
              </div>
            </dl>
            <p className="rnw-footnote">{cap.currentNote}. This is the cap — the most a supplier can charge on a standard variable tariff — not your own tariff.</p>
          </>
        ) : (
          <p className="rnw-quiet">{cap.staleMessage}</p>
        )}
        <div className="rnw-cap__pair">
          <Field label="Your region">
            <Select value={REGIONS.some((r) => r.value === cap.region) ? cap.region : 'gb'} onChange={(e) => settings.mutate({ region: e.target.value })}>
              {REGIONS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="You pay by">
            <Select value={cap.paymentType} onChange={(e) => settings.mutate({ paymentType: e.target.value as EnergyPaymentType })}>
              {PAYMENT_OPTIONS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <a href={cap.sourceUrl} target="_blank" rel="noopener noreferrer" className="rnw-ref__link">
          Check the cap on Ofgem <ExternalLink size={14} aria-hidden />
          <span className="sr-only">(opens in a new tab)</span>
        </a>
      </Card>

      {isAdmin && (
        <details className="rnw-more">
          <summary>More options</summary>
          <div className="rnw-more__body">
            <h3 className="rnw-cap__sub">Where the figures come from</h3>
            <FeedOptions cap={cap} />

            <h3 className="rnw-cap__sub">Every period Homewick knows</h3>
            <ul className="rnw-cap__rates">
              {cap.rates.map((r) => (
                <li key={r.id}>
                  <div>
                    <strong>
                      {r.label} · {r.regionName} · {PAY_WORDS[r.paymentType]}
                    </strong>
                    <span className="rnw-quiet">
                      ⚡ {pence(r.electricityUnitRate)} · {pence(r.electricityStandingCharge)}/day
                      {r.gasUnitRate !== null && r.gasStandingCharge !== null ? ` · 🔥 ${pence(r.gasUnitRate)} · ${pence(r.gasStandingCharge)}/day` : ''}
                    </span>
                    <span className="rnw-ref__badges">
                      <Pill tone={SOURCE_PILL[r.source].tone}>{SOURCE_PILL[r.source].label}</Pill>
                      {r.stale && <Pill tone="quiet">Ended</Pill>}
                    </span>
                  </div>
                  <span className="rnw-cap__rowactions">
                    <Button size="sm" onClick={() => setEditing({ rate: r })}>
                      Correct
                    </Button>
                    {r.overridden.length > 0 && (
                      <IconButton label={`Undo the typed-in figures for ${r.label}`} onClick={() => void undoRow(r)}>
                        <RotateCcw size={18} />
                      </IconButton>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            <Button onClick={() => setEditing({})}>Add a new period</Button>

            <h3 className="rnw-cap__sub">History</h3>
            {cap.history.length === 0 ? (
              <p className="rnw-quiet">No changes yet: Homewick is using the figures it came with.</p>
            ) : (
              <>
                <ul className="rnw-cap__history">
                  {history.map((h, i) => (
                    <li key={`${h.at}-${h.rateId}-${h.field}-${i}`}>
                      <span className="rnw-quiet">{when(h.at)}</span> {who(h.by)} {h.source === 'manual' ? 'set' : 'updated'} the {FIGURE_WORDS[h.field].toLowerCase()} for {h.label}: {h.from !== null ? pence(h.from) : 'none'} → {h.to !== null ? pence(h.to) : 'none'}
                    </li>
                  ))}
                </ul>
                {cap.history.length > 5 && (
                  <Button size="sm" variant="ghost" onClick={() => setAllHistory((v) => !v)}>
                    {allHistory ? 'Show fewer' : `Show all ${cap.history.length}`}
                  </Button>
                )}
              </>
            )}
          </div>
        </details>
      )}
      <OverrideSheet target={editing} onClose={() => setEditing(null)} />
    </section>
  );
}

