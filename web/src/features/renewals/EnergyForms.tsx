import { useEffect, useState, type FormEvent } from 'react';
import { addQuarters, differenceInCalendarDays, endOfQuarter, format, parseISO, startOfQuarter } from 'date-fns';
import type { EnergyReference, EnergyTariff, EnergyTariffInput, IsoDate } from '@homewick/shared';
import { Button, Field, Modal, SegmentedControl, Switch, TextInput, toast, toastError } from '../../ui';
import { useSaveManualReference, useSaveTariff, type ManualReferenceInput } from './api';
import { isDate, parseAmount, useToday } from './format';
import { revealFirstError } from './parts';

/* ───────────────────────────── Shared number fields ─────────────────────────── */

/** A typed rate: null when empty, NaN when not a number. */
const rate = (raw: string): number | null => parseAmount(raw);
const bad = (n: number | null): boolean => n !== null && Number.isNaN(n);

function unitRateError(n: number | null, required: boolean): string | null {
  if (n === null) return required ? 'Needed for the comparison' : null;
  if (Number.isNaN(n)) return 'Enter a number, like 27.03';
  if (n < 1) return 'In pence, not pounds — for example 27.03';
  if (n > 200) return 'That looks too high for pence per kWh';
  return null;
}
function standingError(n: number | null, required: boolean): string | null {
  if (n === null) return required ? 'Needed for the comparison' : null;
  if (Number.isNaN(n)) return 'Enter a number, like 53.8';
  if (n !== 0 && n < 5) return 'In pence, not pounds — for example 53.8';
  if (n > 500) return 'That looks too high for pence per day';
  return null;
}

function PenceInput({ value, onChange, unit, label }: { value: string; onChange: (v: string) => void; unit: string; label: string }) {
  return (
    <span className="rnw-unit">
      <TextInput value={value} onChange={(e) => onChange(e.target.value)} inputMode="decimal" placeholder="0.00" autoComplete="off" aria-label={label} />
      <span aria-hidden>{unit}</span>
    </span>
  );
}

interface RateDraft {
  electricityUnitRate: string;
  electricityStandingCharge: string;
  gasUnitRate: string;
  gasStandingCharge: string;
  hasGas: boolean;
}

function RateFields({ draft, set, showErrors }: { draft: RateDraft; set: (patch: Partial<RateDraft>) => void; showErrors: boolean }) {
  const e = (msg: string | null) => (showErrors ? msg : null);
  return (
    <>
      <fieldset className="rnw-fuel">
        <legend>⚡ Electricity</legend>
        <div className="rnw-form__row">
          <Field label="Unit rate" error={e(unitRateError(rate(draft.electricityUnitRate), true))}>
            <PenceInput value={draft.electricityUnitRate} onChange={(v) => set({ electricityUnitRate: v })} unit="p per kWh" label="Electricity unit rate in pence per kilowatt hour" />
          </Field>
          <Field label="Standing charge" error={e(standingError(rate(draft.electricityStandingCharge), true))}>
            <PenceInput value={draft.electricityStandingCharge} onChange={(v) => set({ electricityStandingCharge: v })} unit="p per day" label="Electricity standing charge in pence per day" />
          </Field>
        </div>
      </fieldset>

      <Switch checked={draft.hasGas} onChange={(hasGas) => set({ hasGas })} label="We have gas too" />

      {draft.hasGas && (
        <fieldset className="rnw-fuel">
          <legend>🔥 Gas</legend>
          <div className="rnw-form__row">
            <Field label="Unit rate" error={e(unitRateError(rate(draft.gasUnitRate), true))}>
              <PenceInput value={draft.gasUnitRate} onChange={(v) => set({ gasUnitRate: v })} unit="p per kWh" label="Gas unit rate in pence per kilowatt hour" />
            </Field>
            <Field label="Standing charge" error={e(standingError(rate(draft.gasStandingCharge), true))}>
              <PenceInput value={draft.gasStandingCharge} onChange={(v) => set({ gasStandingCharge: v })} unit="p per day" label="Gas standing charge in pence per day" />
            </Field>
          </div>
        </fieldset>
      )}
    </>
  );
}

const ratesValid = (d: RateDraft): boolean =>
  !unitRateError(rate(d.electricityUnitRate), true) &&
  !standingError(rate(d.electricityStandingCharge), true) &&
  (!d.hasGas || (!unitRateError(rate(d.gasUnitRate), true) && !standingError(rate(d.gasStandingCharge), true)));

const str = (n: number | null | undefined): string => (n === null || n === undefined ? '' : String(n));

/* ─────────────────────────────── The tariff form ────────────────────────────── */

interface TariffDraft extends RateDraft {
  supplier: string;
  tariffName: string;
  type: 'fixed' | 'variable';
  fixedUntil: string;
  exitFee: string;
  annualElectricityKwh: string;
  annualGasKwh: string;
}

const tariffDraft = (t: EnergyTariff | null): TariffDraft => ({
  supplier: t?.supplier ?? '',
  tariffName: t?.tariffName ?? '',
  type: t?.type ?? 'variable',
  fixedUntil: t?.fixedUntil ?? '',
  exitFee: t && t.exitFee > 0 ? String(t.exitFee) : '',
  electricityUnitRate: str(t?.electricityUnitRate),
  electricityStandingCharge: str(t?.electricityStandingCharge),
  gasUnitRate: str(t?.gasUnitRate),
  gasStandingCharge: str(t?.gasStandingCharge),
  // A brand-new form assumes gas (most homes have it); an existing tariff says for itself.
  hasGas: t ? t.gasUnitRate !== null : true,
  annualElectricityKwh: str(t?.annualElectricityKwh),
  annualGasKwh: str(t?.annualGasKwh),
});

function usageError(n: number | null): string | null {
  if (n === null) return null;
  if (Number.isNaN(n) || n < 1) return 'Enter kWh for a year, like 2900';
  if (n > 200_000) return 'That looks too high for a home';
  return null;
}

/**
 * The household's tariff, typed in from a bill. Rendered inline the first
 * time and inside a Modal afterwards — `formId` lets the caller put the
 * submit button wherever it likes.
 */
export function TariffForm({ tariff, formId, onSaved, onBusy }: { tariff: EnergyTariff | null; formId: string; onSaved?: (t: EnergyTariff) => void; onBusy?: (busy: boolean) => void }) {
  const save = useSaveTariff();
  const [draft, setDraft] = useState<TariffDraft>(() => tariffDraft(tariff));
  const [showErrors, setShowErrors] = useState(false);
  const set = (patch: Partial<TariffDraft>) => setDraft((d) => ({ ...d, ...patch }));

  const updatedAt = tariff?.updatedAt;
  useEffect(() => {
    setDraft(tariffDraft(tariff));
    // Re-seed when the saved tariff itself changes (someone else edited it), not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [updatedAt]);

  const exitFee = parseAmount(draft.exitFee);
  const elecKwh = parseAmount(draft.annualElectricityKwh);
  const gasKwh = parseAmount(draft.annualGasKwh);
  const errors = {
    fixedUntil: draft.type === 'fixed' && draft.fixedUntil && !isDate(draft.fixedUntil) ? 'Pick a date' : null,
    exitFee: bad(exitFee) ? 'Enter an amount in pounds, like 75' : exitFee !== null && exitFee > 2000 ? 'That looks too high' : null,
    elecKwh: usageError(elecKwh),
    gasKwh: usageError(gasKwh),
  };
  const valid = ratesValid(draft) && !errors.fixedUntil && !errors.exitFee && !errors.elecKwh && !errors.gasKwh;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (!valid) return revealFirstError(formId);
    const fixed = draft.type === 'fixed';
    const input: EnergyTariffInput = {
      supplier: draft.supplier.trim(),
      tariffName: draft.tariffName.trim(),
      type: draft.type,
      fixedUntil: fixed && draft.fixedUntil ? draft.fixedUntil : null,
      exitFee: fixed ? (exitFee ?? 0) : 0,
      electricityUnitRate: rate(draft.electricityUnitRate),
      electricityStandingCharge: rate(draft.electricityStandingCharge),
      gasUnitRate: draft.hasGas ? rate(draft.gasUnitRate) : null,
      gasStandingCharge: draft.hasGas ? rate(draft.gasStandingCharge) : null,
      annualElectricityKwh: elecKwh,
      annualGasKwh: draft.hasGas ? gasKwh : null,
    };
    onBusy?.(true);
    // Not `mutate` with callbacks: the first save swaps this form for the comparison before the save has
    // finished, and those are not run for a form that has gone.
    void save
      .mutateAsync(input)
      .then((saved) => {
        toast('Tariff saved', 'success');
        onSaved?.(saved);
      }, toastError)
      .finally(() => onBusy?.(false));
  };

  const e = (msg: string | null) => (showErrors ? msg : null);

  return (
    <form id={formId} className="rnw-form" onSubmit={submit} noValidate>
      <p className="rnw-help">
        Rates in <strong>pence, including VAT</strong>.
      </p>

      <div className="rnw-form__row">
        <Field label="Supplier">
          <TextInput value={draft.supplier} onChange={(ev) => set({ supplier: ev.target.value })} placeholder="e.g. British Gas" maxLength={80} autoComplete="off" />
        </Field>
        <Field label="Tariff name">
          <TextInput value={draft.tariffName} onChange={(ev) => set({ tariffName: ev.target.value })} placeholder="e.g. Fixed 12M v4" maxLength={120} autoComplete="off" />
        </Field>
      </div>

      <div className="rnw-fieldset">
        <span className="h-field__label">Kind of deal</span>
        <SegmentedControl
          options={[
            { value: 'variable', label: 'Variable' },
            { value: 'fixed', label: 'Fixed' },
          ]}
          value={draft.type}
          onChange={(type) => set({ type })}
        />
        {draft.type === 'variable' && <span className="h-field__hint">Standard or “flexible”: moves with the price cap.</span>}
      </div>

      {draft.type === 'fixed' && (
        <div className="rnw-form__row">
          <Field label="Fixed until" error={e(errors.fixedUntil)}>
            <TextInput type="date" value={draft.fixedUntil} onChange={(ev) => set({ fixedUntil: ev.target.value })} />
          </Field>
          <Field label="Exit fees" error={e(errors.exitFee)} hint="Total, both fuels.">
            <span className="rnw-money">
              <span aria-hidden>£</span>
              <TextInput value={draft.exitFee} onChange={(ev) => set({ exitFee: ev.target.value })} inputMode="decimal" placeholder="0" autoComplete="off" aria-label="Exit fees in pounds" />
            </span>
          </Field>
        </div>
      )}

      <RateFields draft={draft} set={set} showErrors={showErrors} />

      <fieldset className="rnw-fuel">
        <legend>Yearly usage (optional)</legend>
        <div className="rnw-form__row">
          <Field label="Electricity" error={e(errors.elecKwh)}>
            <PenceInput value={draft.annualElectricityKwh} onChange={(v) => set({ annualElectricityKwh: v })} unit="kWh a year" label="Electricity used in a year, in kilowatt hours" />
          </Field>
          {draft.hasGas && (
            <Field label="Gas" error={e(errors.gasKwh)}>
              <PenceInput value={draft.annualGasKwh} onChange={(v) => set({ annualGasKwh: v })} unit="kWh a year" label="Gas used in a year, in kilowatt hours" />
            </Field>
          )}
        </div>
        <span className="h-field__hint">
          Leave empty to use a typical home.
        </span>
      </fieldset>
    </form>
  );
}

/* ───────────────────────────── A hand-entered quote ─────────────────────────── */

interface QuoteDraft extends RateDraft {
  name: string;
  url: string;
  isPriceCap: boolean;
  /** The first day of the quarter typed-in cap figures are for, when the form asks. */
  periodFrom: string;
}

/** By about this many days before a quarter ends, the next quarter's price cap has been announced. */
const NEXT_CAP_DAYS = 40;

/** This quarter and the next, once either set of price-cap figures could be the one being typed in; else null. */
export function capQuarters(today: IsoDate): { value: IsoDate; label: string }[] | null {
  const day = parseISO(today);
  if (differenceInCalendarDays(endOfQuarter(day), day) >= NEXT_CAP_DAYS) return null;
  return [0, 1].map((ahead) => {
    const start = addQuarters(startOfQuarter(day), ahead);
    return { value: format(start, 'yyyy-MM-dd'), label: `${format(start, 'MMM')}–${format(endOfQuarter(start), 'MMM yyyy')}` };
  });
}

export interface QuoteTarget {
  /** Edit the reference that is there… */
  existing?: EnergyReference;
  /** …or start one for the current price cap rather than a supplier's quote. */
  priceCap?: boolean;
  /** Whether the household has gas, so the form starts in the right shape. */
  hasGas: boolean;
}

/** Type in a reference tariff: a quote someone has given you, or the current price-cap figures. */
export function QuoteSheet({ target, onClose }: { target: QuoteTarget | null; onClose: () => void }) {
  const save = useSaveManualReference();
  const [draft, setDraft] = useState<QuoteDraft | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const today = useToday();

  useEffect(() => {
    if (!target) return;
    const ex = target.existing;
    const isPriceCap = ex ? ex.source === 'price-cap' : Boolean(target.priceCap);
    setShowErrors(false);
    setDraft({
      name: ex?.name ?? (isPriceCap ? 'Ofgem price cap (current)' : ''),
      url: ex?.url && !isPriceCap ? ex.url : '',
      isPriceCap,
      periodFrom: '',
      electricityUnitRate: str(ex?.electricityUnitRate),
      electricityStandingCharge: str(ex?.electricityStandingCharge),
      gasUnitRate: str(ex?.gasUnitRate),
      gasStandingCharge: str(ex?.gasStandingCharge),
      hasGas: ex ? ex.gasUnitRate !== null : target.hasGas,
    });
  }, [target]);

  if (!target || !draft) return null;
  const set = (patch: Partial<QuoteDraft>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const url = draft.url.trim();
  const errors = {
    name: draft.name.trim() ? null : 'Give it a name, like the supplier and tariff',
    url: url && !/^https?:\/\/\S+\.\S+/i.test(url) ? 'A web address starting https://' : null,
  };
  const quarters = draft.isPriceCap ? capQuarters(today) : null;
  const periodFrom = quarters?.find((q) => q.value === draft.periodFrom)?.value;
  const periodError = quarters && !periodFrom ? 'Choose which months these are for' : null;
  const valid = ratesValid(draft) && !errors.name && !errors.url && !periodError;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (!valid) return revealFirstError('rnw-quote-form');
    const input: ManualReferenceInput = {
      name: draft.name.trim(),
      electricityUnitRate: rate(draft.electricityUnitRate)!,
      electricityStandingCharge: rate(draft.electricityStandingCharge)!,
      gasUnitRate: draft.hasGas ? rate(draft.gasUnitRate) : null,
      gasStandingCharge: draft.hasGas ? rate(draft.gasStandingCharge) : null,
      url: url || null,
      isPriceCap: draft.isPriceCap,
      ...(periodFrom ? { periodFrom } : {}),
    };
    save.mutate(input, {
      onSuccess: () => {
        toast(draft.isPriceCap ? 'Price cap figures saved' : 'Quote added to the comparison', 'success');
        onClose();
      },
      onError: toastError,
    });
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={draft.isPriceCap ? 'Enter the current price cap' : target.existing ? 'Edit your quote' : 'Add a quote you’ve been given'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="rnw-quote-form" loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id="rnw-quote-form" className="rnw-form" onSubmit={submit} noValidate>
        <p className="rnw-help">
          {draft.isPriceCap
            ? 'Direct Debit rates for your region, in pence.'
            : 'Pence, including VAT.'}
        </p>
        <Field label="Name" error={showErrors ? errors.name : null}>
          <TextInput value={draft.name} onChange={(ev) => set({ name: ev.target.value })} placeholder={draft.isPriceCap ? 'e.g. Ofgem price cap (Jan–Mar 2027)' : 'e.g. EDF Simply Fixed 12 months'} maxLength={80} autoComplete="off" />
        </Field>
        {quarters && (
          <div className="h-field">
            <span className="h-field__label">Which months are these for?</span>
            <SegmentedControl options={quarters} value={draft.periodFrom} onChange={(v) => set({ periodFrom: v })} />
            <span className="h-field__live" aria-live="polite">
              {showErrors && periodError ? <span className="h-field__error">{periodError}</span> : null}
            </span>
          </div>
        )}
        <RateFields draft={draft} set={set} showErrors={showErrors} />
        {!draft.isPriceCap && (
          <Field label="Link to the quote (optional)" error={showErrors ? errors.url : null}>
            <TextInput value={draft.url} onChange={(ev) => set({ url: ev.target.value })} inputMode="url" placeholder="https://…" maxLength={500} autoComplete="off" />
          </Field>
        )}
        <Switch
          checked={draft.isPriceCap}
          onChange={(isPriceCap) => set({ isPriceCap })}
          label="These are the Ofgem price cap rates"
        />
        <p className="rnw-footnote">Saving replaces the previous one.</p>
      </form>
    </Modal>
  );
}
