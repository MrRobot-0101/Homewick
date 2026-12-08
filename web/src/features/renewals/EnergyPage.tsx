import { useState } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { formatDistanceToNow, parseISO } from 'date-fns';
import { BellPlus, ChevronLeft, CircleCheck, ExternalLink, Pencil, Plus, RefreshCw, Search, Trash2, TriangleAlert } from 'lucide-react';
import type { EnergyComparison, EnergyReference, EnergyTariff, RenewalView } from '@hearth/shared';
import { Button, Card, IconButton, LoadingBlock, Modal, Page, SectionTitle, confirmDialog, toast, toastError } from '../../ui';
import { useCreateRenewal, useDeleteManualReference, useEnergyComparison, useRefreshComparison, useRenewals, useUpdateRenewal } from './api';
import { QuoteSheet, TariffForm, type QuoteTarget } from './EnergyForms';
import { isDate, longDate, pence, pounds } from './format';
import { kindMeta } from './kinds';
import { LinkList, LoadError, Pill } from './parts';
import { CapStaleNote, PriceCapPanel, usePriceCap } from './PriceCap';

const OFGEM_CAP_URL = 'https://www.ofgem.gov.uk/energy-price-cap';

/** The way back, then the page title — the kit's Page header would put them the other way round. */
const Header = ({ subtitle }: { subtitle: string }) => (
  <>
    <Link to="/renewals" className="rnw-back">
      <ChevronLeft size={18} aria-hidden /> Renewals
    </Link>
    <header className="h-page__header rnw-energy__header">
      <div className="h-page__titles">
        <h1>Energy check</h1>
        <p className="muted">{subtitle}</p>
      </div>
    </header>
  </>
);

const kwh = (n: number): string => `${Math.round(n).toLocaleString('en-GB')} kWh`;

/* ──────────────────────────────── The verdict ───────────────────────────────── */

function VerdictBanner({ comparison }: { comparison: EnergyComparison }) {
  const best = comparison.references.filter((r) => r.source !== 'price-cap').sort((a, b) => b.saving - a.saving)[0];
  const view =
    comparison.verdict === 'switch'
      ? { tone: 'accent', icon: <Search size={24} aria-hidden />, title: best && best.saving > 0 ? `You could save about ${pounds(best.saving)} a year` : 'You could save by switching' }
      : comparison.verdict === 'check'
        ? { tone: 'warning', icon: <TriangleAlert size={24} aria-hidden />, title: 'Worth checking what else is out there' }
        : { tone: 'good', icon: <CircleCheck size={24} aria-hidden />, title: 'No need to do anything' };
  return (
    <section className={clsx('rnw-verdict', `rnw-verdict--${view.tone}`)} aria-label="How your tariff looks">
      <span className="rnw-verdict__icon">{view.icon}</span>
      <div className="rnw-verdict__text">
        <h2>{view.title}</h2>
        <p>{comparison.message}</p>
      </div>
    </section>
  );
}

/* ─────────────────────────────── Your tariff card ───────────────────────────── */

function Rates({ unit, standing }: { unit: number; standing: number }) {
  return (
    <span className="tabular">
      {pence(unit)} per kWh · {pence(standing)} a day
    </span>
  );
}

function TariffCard({ tariff, annualCost, onEdit }: { tariff: EnergyTariff; annualCost: number; onEdit: () => void }) {
  const hasGas = tariff.gasUnitRate !== null && tariff.gasStandingCharge !== null;
  const typical = tariff.annualElectricityKwh === null && (!hasGas || tariff.annualGasKwh === null);
  const usage = [
    `${kwh(tariff.annualElectricityKwh ?? 2700)} of electricity`,
    hasGas ? `${kwh(tariff.annualGasKwh ?? 11500)} of gas` : null,
  ].filter(Boolean);
  return (
    <Card className="rnw-tariff">
      <header className="rnw-tariff__head">
        <div className="rnw-tariff__titles">
          <h2>{tariff.supplier || 'Your tariff'}</h2>
          <p className="muted">
            {[tariff.tariffName, tariff.type === 'fixed' ? (tariff.fixedUntil ? `Fixed until ${longDate(tariff.fixedUntil)}` : 'Fixed') : 'Variable'].filter(Boolean).join(' · ')}
          </p>
        </div>
        <Button icon={<Pencil size={18} />} onClick={onEdit}>
          Edit
        </Button>
      </header>

      <p className="rnw-tariff__cost">
        <strong className="tabular">About {pounds(annualCost)}</strong> a year
        <span className="muted">roughly {pounds(annualCost / 12)} a month</span>
      </p>

      <dl className="rnw-rates">
        <div>
          <dt>
            <span aria-hidden>⚡</span> Electricity
          </dt>
          <dd>{tariff.electricityUnitRate !== null && tariff.electricityStandingCharge !== null && <Rates unit={tariff.electricityUnitRate} standing={tariff.electricityStandingCharge} />}</dd>
        </div>
        {hasGas && (
          <div>
            <dt>
              <span aria-hidden>🔥</span> Gas
            </dt>
            <dd>
              <Rates unit={tariff.gasUnitRate!} standing={tariff.gasStandingCharge!} />
            </dd>
          </div>
        )}
        {tariff.type === 'fixed' && tariff.exitFee > 0 && (
          <div>
            <dt>Exit fees</dt>
            <dd className="tabular">{pounds(tariff.exitFee)}</dd>
          </div>
        )}
      </dl>

      <p className="rnw-footnote">
        {typical ? `Worked out for a typical home: ${usage.join(' and ')} a year. Add your own usage from a bill for a closer estimate.` : `Worked out from your usage: ${usage.join(' and ')} a year.`}
      </p>
    </Card>
  );
}

/* ──────────────────────── Keep the reminder in step with the fix ────────────── */

/**
 * A fixed deal has an end date, and that date is exactly what a renewal
 * reminder is for. Offers to create one — or to move the existing one — when
 * the two do not agree. Derived from what is saved, so it also catches a
 * tariff that was edited elsewhere.
 */
function FixReminder({ tariff, renewals }: { tariff: EnergyTariff; renewals: RenewalView[] }) {
  const create = useCreateRenewal();
  const update = useUpdateRenewal();
  const [dismissed, setDismissed] = useState<string | null>(null);

  const end = tariff.fixedUntil;
  if (tariff.type !== 'fixed' || !end || !isDate(end)) return null;
  const energy = renewals.filter((r) => r.kind === 'energy' && !r.archived);
  if (energy.some((r) => r.renewalDate === end)) return null;
  if (dismissed === end) return null;

  const existing = energy[0];
  const busy = create.isPending || update.isPending;
  const meta = kindMeta('energy');

  const act = () => {
    if (existing) {
      update.mutate(
        { id: existing.id, patch: { renewalDate: end, ...(tariff.supplier ? { provider: tariff.supplier } : {}) } },
        { onSuccess: () => toast('Reminder moved to the new end date', 'success'), onError: toastError },
      );
    } else {
      create.mutate(
        { kind: 'energy', title: meta.title, provider: tariff.supplier, renewalDate: end, repeatMonths: 12, pricePeriod: 'month', autoRenews: false },
        { onSuccess: () => toast('Reminder added — Homewick will nudge you about 7 weeks before', 'success'), onError: toastError },
      );
    }
  };

  return (
    <aside className="rnw-nudge" aria-label="Reminder for the end of your fixed deal">
      <span className="rnw-nudge__icon" aria-hidden>
        <BellPlus size={20} />
      </span>
      <p className="rnw-nudge__text">
        {existing ? (
          <>
            Your “{existing.title}” reminder is set for {longDate(existing.renewalDate)}, but this deal ends on <strong>{longDate(end)}</strong>.
          </>
        ) : (
          <>
            Your fixed deal ends on <strong>{longDate(end)}</strong>. Want a reminder in good time to compare before it does?
          </>
        )}
      </p>
      <div className="rnw-nudge__actions">
        <Button variant="primary" loading={busy} onClick={act}>
          {existing ? 'Move the reminder' : 'Add a reminder'}
        </Button>
        <Button variant="ghost" onClick={() => setDismissed(end)}>
          Not now
        </Button>
      </div>
    </aside>
  );
}

/* ─────────────────────────────── Reference tariffs ──────────────────────────── */

const SOURCE: Record<EnergyReference['source'], { label: string; tone: 'quiet' | 'accent' | 'good' }> = {
  'price-cap': { label: 'Price cap', tone: 'quiet' },
  supplier: { label: 'Supplier’s published price', tone: 'accent' },
  manual: { label: 'Your quote', tone: 'good' },
};

/**
 * How a reference sits against the current tariff. A quote or a supplier's
 * tariff is something you could move to, so exit fees count; the price cap is
 * a yardstick, so it is compared like for like.
 */
function savingText(ref: EnergyReference, currentAnnualCost: number): { text: string; tone: 'good' | 'bad' | 'same' } {
  const rounded = Math.round(ref.source === 'price-cap' ? currentAnnualCost - ref.annualCost : ref.saving);
  if (rounded >= 1) return { text: `${pounds(rounded)} a year less than you pay now`, tone: 'good' };
  if (rounded <= -1) return { text: `${pounds(rounded)} a year more than you pay now`, tone: 'bad' };
  return { text: 'About the same as you pay now', tone: 'same' };
}

function ReferenceCard({ reference: ref, currentAnnualCost, exitFee, onEdit, onRemove }: { reference: EnergyReference; currentAnnualCost: number; exitFee: number; onEdit?: () => void; onRemove?: () => void }) {
  const saving = savingText(ref, currentAnnualCost);
  // A hand-entered price cap keeps the cap's badge; only a real quote reads as "your quote".
  const source = SOURCE[ref.source];
  const mine = ref.id === 'manual';
  return (
    <li className="rnw-ref">
      <div className="rnw-ref__head">
        <div className="rnw-ref__titles">
          <strong>{ref.name}</strong>
          <span className="rnw-ref__badges">
            <Pill tone={source.tone}>{source.label}</Pill>
            {mine && ref.source === 'price-cap' && <Pill tone="good">Entered by you</Pill>}
            {ref.stale && <Pill tone="warning">Out of date</Pill>}
          </span>
        </div>
        <div className="rnw-ref__cost">
          <strong className="tabular">{pounds(ref.annualCost)}</strong>
          <span>a year</span>
        </div>
      </div>

      <p className={clsx('rnw-delta', `rnw-delta--${saving.tone}`)}>
        {saving.text}
        {exitFee > 0 && ref.source !== 'price-cap' && saving.tone !== 'same' && <span className="rnw-ref__fees"> (after {pounds(exitFee)} exit fees)</span>}
      </p>

      <dl className="rnw-rates rnw-rates--compact">
        <div>
          <dt>
            <span aria-hidden>⚡</span> Electricity
          </dt>
          <dd>
            <Rates unit={ref.electricityUnitRate} standing={ref.electricityStandingCharge} />
          </dd>
        </div>
        <div>
          <dt>
            <span aria-hidden>🔥</span> Gas
          </dt>
          <dd>{ref.gasUnitRate !== null && ref.gasStandingCharge !== null ? <Rates unit={ref.gasUnitRate} standing={ref.gasStandingCharge} /> : <span className="muted">Not included — compared on electricity only</span>}</dd>
        </div>
      </dl>

      <div className="rnw-ref__foot">
        <span className="rnw-ref__asof">
          {ref.asOf &&
            (ref.source === 'price-cap' && !mine
              ? `${ref.periodTo ? `For ${longDate(ref.asOf)} to ${longDate(ref.periodTo)}` : `In force from ${longDate(ref.asOf)}`}${ref.basis ? ` · ${ref.basis}` : ''}`
              : mine
                ? `Entered ${longDate(ref.asOf)}`
                : `Prices from ${longDate(ref.asOf)}`)}
        </span>
        <span className="rnw-ref__links">
          {ref.url && (
            <a href={ref.url} target="_blank" rel="noopener noreferrer" className="rnw-ref__link">
              {ref.source === 'price-cap' ? 'Ofgem' : ref.source === 'supplier' ? 'Supplier’s site' : 'Open the quote'} <ExternalLink size={14} aria-hidden />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          )}
          {onEdit && (
            <IconButton label={`Edit ${ref.name}`} onClick={onEdit}>
              <Pencil size={18} />
            </IconButton>
          )}
          {onRemove && (
            <IconButton label={`Remove ${ref.name}`} onClick={onRemove}>
              <Trash2 size={18} />
            </IconButton>
          )}
        </span>
      </div>
    </li>
  );
}

/* ─────────────────────────────────── The page ───────────────────────────────── */

/** /renewals/energy — the household's tariff set against the price cap and one supplier's published prices. */
export function EnergyPage() {
  const query = useEnergyComparison();
  const priceCap = usePriceCap();
  const renewals = useRenewals();
  const refresh = useRefreshComparison();
  const removeManual = useDeleteManualReference();
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [quote, setQuote] = useState<QuoteTarget | null>(null);

  const comparison = query.data;
  if (!comparison) {
    return (
      <Page className="rnw rnw-energy">
        <Header subtitle="How your gas and electricity tariff compares" />
        {query.isPending ? <LoadingBlock label="Checking your tariff…" /> : <LoadError what="the energy check" error={query.error} onRetry={() => void query.refetch()} />}
      </Page>
    );
  }

  const tariff = comparison.tariff;

  /* ───────── First visit: nothing to compare yet ───────── */
  if (!comparison.available || !tariff || comparison.currentAnnualCost === null) {
    return (
      <Page className="rnw rnw-energy">
        <Header subtitle="See how your gas and electricity tariff compares" />
        <Card className="rnw-energy__setup">
          <h2>Start with your tariff</h2>
          <p className="muted">
            Homewick works out what your tariff costs over a year and sets it against the Ofgem price cap and one supplier’s published prices. It can’t fetch quotes or see every deal on the
            market — for that it points you to the comparison sites.
          </p>
          <TariffForm tariff={tariff} formId="rnw-tariff-form" onBusy={setSaving} />
          <div className="rnw-energy__save">
            <Button variant="primary" type="submit" form="rnw-tariff-form" loading={saving}>
              Save and compare
            </Button>
          </div>
        </Card>
      </Page>
    );
  }

  const hasGas = tariff.gasUnitRate !== null;
  const refs = comparison.references;
  const cap = refs.find((r) => r.source === 'price-cap');
  const hasSupplier = refs.some((r) => r.source === 'supplier');
  const hasManual = refs.some((r) => r.id === 'manual');
  const capStale = cap?.id === 'price-cap' && Boolean(cap.stale);

  const remove = async (ref: EnergyReference) => {
    const ok = await confirmDialog({ title: `Remove ${ref.name}?`, body: 'It comes out of the comparison. You can add another whenever you like.', confirmLabel: 'Remove', danger: true });
    if (ok) removeManual.mutate();
  };

  const checkPrices = () =>
    refresh.mutate(undefined, {
      onSuccess: (fresh) => {
        const got = fresh.references.some((r) => r.source === 'supplier');
        toast(got ? 'Prices are up to date' : 'Couldn’t reach the supplier’s price list just now — showing what Homewick already has', got ? 'success' : 'info');
      },
    });

  return (
    <Page className="rnw rnw-energy">
      <Header subtitle="How your gas and electricity tariff compares" />

      <VerdictBanner comparison={comparison} />

      <div className="rnw-energy__grid">
        <div className="rnw-energy__mine">
          <TariffCard tariff={tariff} annualCost={comparison.currentAnnualCost} onEdit={() => setEditing(true)} />
          {renewals.data && <FixReminder tariff={tariff} renewals={renewals.data} />}
        </div>

        <section className="rnw-energy__links" aria-label="Where to compare">
          <SectionTitle>Compare the whole market</SectionTitle>
          <LinkList links={comparison.compareLinks} />
          <p className="rnw-footnote">These open in a new tab. Have a recent bill to hand — they will ask for the same figures you entered here.</p>
        </section>

        <section className="rnw-energy__refs" aria-label="What Homewick compares against">
          <SectionTitle
            action={
              <Button icon={<RefreshCw size={16} />} loading={refresh.isPending} onClick={checkPrices}>
                Check latest prices
              </Button>
            }
          >
            What it’s compared with
          </SectionTitle>

          {capStale && cap && priceCap.data ? (
            <CapStaleNote cap={priceCap.data} onEnterQuote={() => setQuote({ priceCap: true, hasGas })} />
          ) : (
            capStale &&
            cap && (
              <div className="rnw-stale" role="note">
                <TriangleAlert size={20} aria-hidden />
                <div>
                  <p>
                    <strong>Homewick’s price cap figures are out of date.</strong> They are for the period that ended on {cap.periodTo ? longDate(cap.periodTo) : 'a while ago'}.
                  </p>
                  <div className="rnw-stale__actions">
                    <Button onClick={() => setQuote({ priceCap: true, hasGas })}>Enter the current cap</Button>
                    <a href={OFGEM_CAP_URL} target="_blank" rel="noopener noreferrer" className="rnw-ref__link">
                      Find it on Ofgem <ExternalLink size={14} aria-hidden />
                      <span className="sr-only">(opens in a new tab)</span>
                    </a>
                  </div>
                </div>
              </div>
            )
          )}

          {refs.length === 0 ? (
            <p className="rnw-quiet">Homewick has nothing to compare with at the moment. Add a quote you have been given, or use one of the comparison sites.</p>
          ) : (
            <ul className="rnw-refs">
              {refs.map((ref) => (
                <ReferenceCard
                  key={ref.id}
                  reference={ref}
                  currentAnnualCost={comparison.currentAnnualCost!}
                  exitFee={tariff.type === 'fixed' ? tariff.exitFee : 0}
                  onEdit={ref.id === 'manual' ? () => setQuote({ existing: ref, hasGas }) : undefined}
                  onRemove={ref.id === 'manual' ? () => void remove(ref) : undefined}
                />
              ))}
            </ul>
          )}

          <p className="rnw-footnote">
            {hasSupplier && comparison.checkedAt
              ? `Supplier prices checked ${formatDistanceToNow(parseISO(comparison.checkedAt), { addSuffix: true })}, for the region of the postcode in Settings (London if there isn’t one).`
              : cap
                ? 'Supplier prices aren’t available right now — Homewick looks again by itself, or you can ask it to check.'
                : null}
          </p>

          {!hasManual && (
            <Button block icon={<Plus size={18} />} onClick={() => setQuote({ hasGas })}>
              Add a quote you’ve been given
            </Button>
          )}
        </section>
      </div>

      {priceCap.data && <PriceCapPanel cap={priceCap.data} />}

      <p className="rnw-footnote rnw-footnote--page">
        These are estimates, including VAT, for paying by Direct Debit. Homewick compares your tariff with the Ofgem price cap and one supplier’s published prices only — it can’t fetch personal
        quotes and doesn’t see the whole market, so check the real figures on a comparison site before you switch.
      </p>

      <Modal
        open={editing}
        onClose={() => setEditing(false)}
        title="Your tariff"
        size="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" form="rnw-tariff-edit" loading={saving}>
              Save
            </Button>
          </>
        }
      >
        <TariffForm tariff={tariff} formId="rnw-tariff-edit" onBusy={setSaving} onSaved={() => setEditing(false)} />
      </Modal>
      <QuoteSheet target={quote} onClose={() => setQuote(null)} />
    </Page>
  );
}
