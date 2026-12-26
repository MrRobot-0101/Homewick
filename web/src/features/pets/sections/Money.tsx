import { useState, type FormEvent } from 'react';
import { Pencil, Phone, Plus } from 'lucide-react';
import type { CostFrequency, ID, PetCost, PetCostInput, PetCostKind, PetInsurance, PetInsuranceInput, PetProfile } from '@homewick/shared';
import { useAuth } from '../../../lib/auth';
import { Button, Card, Field, IconButton, Modal, SectionTitle, SegmentedControl, Select, TextArea, TextInput, confirmDialog, toast } from '../../../ui';
import { PlusBadge, PlusButton, PlusLock } from '../../../lib/licence';
import { Attachments } from '../../attachments/Attachments';
import { petsApi, usePetsAction } from '../api';
import { COST_KINDS, FREQUENCIES, dayLabel, monthlyAmount, numberFrom, perLabel, pounds, relativeDays, todayIso } from '../format';
import { Fact, Pill, Row } from '../parts';
import { PhoneLink } from '../../demo';

export function MoneySection({ profile }: { profile: PetProfile }) {
  const { isAdult } = useAuth();
  const { pet, insurance, costs } = profile;
  const [policy, setPolicy] = useState<PetInsurance | 'new' | null>(null);
  const [cost, setCost] = useState<PetCost | 'new' | null>(null);

  const insuranceMonthly = insurance.reduce((sum, p) => sum + (p.price === null ? 0 : p.pricePeriod === 'month' ? p.price : p.price / 12), 0);
  const costsMonthly = costs.reduce((sum, c) => sum + monthlyAmount(c.amount, c.frequency), 0);
  const total = insuranceMonthly + costsMonthly;

  return (
    <div className="pets-cols">
      <div className="pets-col">
        <SectionTitle
          action={
            isAdult ? (
              <PlusLock feature="pets.advanced">
                {(locked) => (
                  <Button size="sm" icon={<Plus size={16} />} onClick={() => setPolicy('new')} disabled={locked}>
                    Add policy {locked && <PlusBadge />}
                  </Button>
                )}
              </PlusLock>
            ) : undefined
          }
        >
          Insurance
        </SectionTitle>
        {insurance.length === 0 ? (
          <Card>
            <p className="pets-quiet">
              No insurance noted for {pet.name}.
            </p>
          </Card>
        ) : (
          insurance.map((p) => (
            <Card key={p.id} className="pets-policy">
              <div className="pets-med__head">
                <div className="pets-med__titles">
                  <strong>{p.provider}</strong>
                  {p.policyNumber && <span className="muted tabular">Policy {p.policyNumber}</span>}
                </div>
                {p.daysUntilRenewal !== null && <Pill tone={p.daysUntilRenewal <= 14 ? 'warning' : 'quiet'}>Renews {relativeDays(p.daysUntilRenewal)}</Pill>}
                {isAdult && (
                  <IconButton label={`Edit ${p.provider} policy`} onClick={() => setPolicy(p)}>
                    <Pencil size={18} />
                  </IconButton>
                )}
              </div>
              {p.claimsPhone && (
                <PhoneLink href={`tel:${p.claimsPhone.replace(/[^\d+]/g, '')}`} label="Call the insurer" className="pets-callvet">
                  <Phone size={18} aria-hidden />
                  <span>
                    <strong>Claims line</strong>
                    <span>{p.claimsPhone}</span>
                  </span>
                </PhoneLink>
              )}
              <dl className="pets-facts">
                <Fact label="Renewal">{p.nextRenewalDate && dayLabel(p.nextRenewalDate)}</Fact>
                <Fact label="Price">{p.price !== null && `${pounds(p.price)} a ${p.pricePeriod}`}</Fact>
                <Fact label="Excess">{p.excess !== null && pounds(p.excess)}</Fact>
                <Fact label="What is covered">{p.cover && <span className="pets-prose">{p.cover}</span>}</Fact>
                <Fact label="Notes">{p.notes && <span className="pets-prose">{p.notes}</span>}</Fact>
              </dl>
              <Attachments ownerType="pets.insurance" ownerId={p.id} title="Policy documents" compact readOnly={!isAdult} labels={['Policy schedule', 'Certificate', 'Claim form']} />
            </Card>
          ))
        )}
      </div>

      {isAdult && (
        <div className="pets-col">
          <SectionTitle
            action={
              <PlusLock feature="pets.advanced">
                {(locked) => (
                  <Button size="sm" icon={<Plus size={16} />} onClick={() => setCost('new')} disabled={locked}>
                    Add cost {locked && <PlusBadge />}
                  </Button>
                )}
              </PlusLock>
            }
          >
            Regular costs
          </SectionTitle>
          {costs.length === 0 ? (
            <Card>
              <p className="pets-quiet">No regular costs yet.</p>
            </Card>
          ) : (
            <Card padded={false}>
              <ul className="pets-rows pets-rows--inset">
                {costs.map((c) => (
                  <Row
                    key={c.id}
                    icon={COST_KINDS.find((k) => k.value === c.kind)?.emoji ?? '🐾'}
                    title={c.label}
                    sub={[c.nextDue ? (c.frequency === 'one-off' ? `${c.nextDue < todayIso() ? 'Paid' : 'Due'} ${dayLabel(c.nextDue)}` : `Next ${dayLabel(c.nextPayment ?? c.nextDue)}`) : '', c.notes].filter(Boolean).join(' · ') || undefined}
                    right={
                      <>
                        <span className="pets-amount">
                          <strong>{pounds(c.amount)}</strong>
                          <small>{perLabel(c.frequency)}</small>
                        </span>
                        <IconButton label={`Edit ${c.label}`} onClick={() => setCost(c)}>
                          <Pencil size={18} />
                        </IconButton>
                      </>
                    }
                  />
                ))}
              </ul>
            </Card>
          )}
          {total > 0 && (
            <p className="pets-total">
              {pet.name} costs about <strong>{pounds(Math.round(total))} a month</strong>
              {insuranceMonthly > 0 && costsMonthly > 0 ? ', insurance included' : ''}.
            </p>
          )}
        </div>
      )}

      {policy && <InsuranceEditor petId={pet.id} petName={pet.name} policy={policy === 'new' ? undefined : policy} onClose={() => setPolicy(null)} />}
      {cost && <CostEditor petId={pet.id} petName={pet.name} cost={cost === 'new' ? undefined : cost} onClose={() => setCost(null)} />}
    </div>
  );
}

function InsuranceEditor({ petId, petName, policy: p, onClose }: { petId: ID; petName: string; policy?: PetInsurance; onClose: () => void }) {
  const act = usePetsAction();
  const [provider, setProvider] = useState(p?.provider ?? '');
  const [policyNumber, setPolicyNumber] = useState(p?.policyNumber ?? '');
  const [renewalDate, setRenewalDate] = useState(p?.nextRenewalDate ?? p?.renewalDate ?? '');
  const [price, setPrice] = useState(p?.price !== null && p?.price !== undefined ? String(p.price) : '');
  const [pricePeriod, setPricePeriod] = useState<'year' | 'month'>(p?.pricePeriod ?? 'year');
  const [excess, setExcess] = useState(p?.excess !== null && p?.excess !== undefined ? String(p.excess) : '');
  const [claimsPhone, setClaimsPhone] = useState(p?.claimsPhone ?? '');
  const [cover, setCover] = useState(p?.cover ?? '');
  const [notes, setNotes] = useState(p?.notes ?? '');
  const [tried, setTried] = useState(false);

  const priceN = numberFrom(price);
  const excessN = numberFrom(excess);
  const errors = {
    provider: provider.trim() ? null : 'Say who the insurer is',
    price: price.trim() && (priceN === null || priceN < 0) ? 'An amount in pounds' : null,
    excess: excess.trim() && (excessN === null || excessN < 0) ? 'An amount in pounds' : null,
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (Object.values(errors).some(Boolean)) return;
    const input: PetInsuranceInput = {
      provider: provider.trim(),
      policyNumber: policyNumber.trim(),
      renewalDate: renewalDate || null,
      price: price.trim() ? priceN : null,
      pricePeriod,
      excess: excess.trim() ? excessN : null,
      claimsPhone: claimsPhone.trim(),
      cover: cover.trim(),
      notes: notes.trim(),
    };
    act.mutate(() => (p ? petsApi.updateInsurance(p.id, input) : petsApi.createInsurance(petId, input)), { onSuccess: () => (toast(p ? 'Saved' : 'Policy added', 'success'), onClose()) });
  };
  const remove = async () => {
    if (!p) return;
    if (!(await confirmDialog({ title: `Delete the ${p.provider} policy?`, body: 'Its documents go too.', confirmLabel: 'Delete', danger: true }))) return;
    act.mutate(() => petsApi.deleteInsurance(p.id), { onSuccess: onClose });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={p ? 'Edit insurance' : `Insurance for ${petName}`}
      footer={
        <>
          {p && (
            <Button variant="ghost" onClick={remove} className="pets-footer-left">
              Delete
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <PlusButton feature="pets.advanced" variant="primary" type="submit" form="pets-insurance-form" loading={act.isPending}>
            Save
          </PlusButton>
        </>
      }
    >
      <form id="pets-insurance-form" className="pets-form" onSubmit={submit} noValidate>
        <div className="pets-form__row">
          <Field label="Insurer" error={tried ? errors.provider : undefined}>
            <TextInput value={provider} onChange={(e) => setProvider(e.target.value)} placeholder="Petplan" maxLength={120} autoFocus={!p} />
          </Field>
          <Field label="Policy number">
            <TextInput value={policyNumber} onChange={(e) => setPolicyNumber(e.target.value)} maxLength={80} />
          </Field>
        </div>
        <div className="pets-form__row">
          <Field label="Renewal date">
            <TextInput type="date" value={renewalDate} onChange={(e) => setRenewalDate(e.target.value)} />
          </Field>
          <Field label="Claims phone">
            <TextInput type="tel" value={claimsPhone} onChange={(e) => setClaimsPhone(e.target.value)} maxLength={40} />
          </Field>
        </div>
        <div className="pets-form__row">
          <Field label="Price (£)" error={tried ? errors.price : undefined}>
            <TextInput inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="384.50" />
          </Field>
          <div className="pets-fieldset">
            <span className="h-field__label">Paid</span>
            <SegmentedControl
              value={pricePeriod}
              onChange={setPricePeriod}
              options={[
                { value: 'year', label: 'Yearly' },
                { value: 'month', label: 'Monthly' },
              ]}
            />
          </div>
        </div>
        <Field label="Excess (£ per claim)" error={tried ? errors.excess : undefined}>
          <TextInput inputMode="decimal" value={excess} onChange={(e) => setExcess(e.target.value)} placeholder="99" />
        </Field>
        <Field label="What is covered">
          <TextArea value={cover} onChange={(e) => setCover(e.target.value)} placeholder="Lifetime cover, £7,000 of vet fees a year, dental after accidents" maxLength={2000} />
        </Field>
        <Field label="Notes">
          <TextArea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
        </Field>
      </form>
    </Modal>
  );
}

function CostEditor({ petId, petName, cost: c, onClose }: { petId: ID; petName: string; cost?: PetCost; onClose: () => void }) {
  const act = usePetsAction();
  const [kind, setKind] = useState<PetCostKind>(c?.kind ?? 'food');
  const [label, setLabel] = useState(c?.label ?? '');
  const [amount, setAmount] = useState(c ? String(c.amount) : '');
  const [frequency, setFrequency] = useState<CostFrequency>(c?.frequency ?? 'monthly');
  const [nextDue, setNextDue] = useState(c?.nextDue ?? '');
  const [notes, setNotes] = useState(c?.notes ?? '');
  const [tried, setTried] = useState(false);

  const kindLabel = COST_KINDS.find((k) => k.value === kind)?.label ?? '';
  const amountN = numberFrom(amount);
  const amountError = amountN !== null && amountN > 0 ? null : 'An amount in pounds, more than £0';
  const oneOff = frequency === 'one-off';
  const dateError = oneOff && !nextDue ? 'Pick when it’s paid' : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (amountError || dateError) return;
    const input: PetCostInput = { kind, label: label.trim() || kindLabel, amount: amountN!, frequency, nextDue: nextDue || null, notes: notes.trim() };
    act.mutate(() => (c ? petsApi.updateCost(c.id, input) : petsApi.createCost(petId, input)), { onSuccess: onClose });
  };
  const remove = async () => {
    if (!c) return;
    if (!(await confirmDialog({ title: `Remove ${c.label}?`, confirmLabel: 'Remove', danger: true }))) return;
    act.mutate(() => petsApi.deleteCost(c.id), { onSuccess: onClose });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={c ? `Edit ${c.label}` : `A regular cost for ${petName}`}
      footer={
        <>
          {c && (
            <Button variant="ghost" onClick={remove} className="pets-footer-left">
              Remove
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <PlusButton feature="pets.advanced" variant="primary" type="submit" form="pets-cost-form" loading={act.isPending}>
            Save
          </PlusButton>
        </>
      }
    >
      <form id="pets-cost-form" className="pets-form" onSubmit={submit} noValidate>
        <div className="pets-form__row">
          <Field label="What for?">
            <Select value={kind} onChange={(e) => setKind(e.target.value as PetCostKind)}>
              {COST_KINDS.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Name" hint="Optional">
            <TextInput value={label} onChange={(e) => setLabel(e.target.value)} placeholder={kindLabel} maxLength={120} />
          </Field>
        </div>
        <div className="pets-form__row">
          <Field label="Amount (£)" error={tried ? amountError : undefined}>
            <TextInput inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="42.00" autoFocus={!c} />
          </Field>
          <Field label="How often?">
            <Select value={frequency} onChange={(e) => setFrequency(e.target.value as CostFrequency)}>
              {FREQUENCIES.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label={oneOff ? 'When is it paid?' : 'Next payment'} hint={oneOff ? undefined : 'Optional'} error={tried ? dateError : undefined}>
          <TextInput type="date" value={nextDue} onChange={(e) => setNextDue(e.target.value)} />
        </Field>
        <Field label="Notes">
          <TextInput value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />
        </Field>
      </form>
    </Modal>
  );
}
