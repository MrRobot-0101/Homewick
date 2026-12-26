import { useEffect, useState } from 'react';
import { Button, Field, Modal, Select, TextInput, toast, toastError } from '../../ui';
import { useSavePrice } from './api';

const PRICE_UNITS = [
  { value: '', label: 'each' },
  { value: 'kg', label: 'a kilo' },
  { value: 'g', label: 'grams' },
  { value: 'l', label: 'a litre' },
  { value: 'ml', label: 'millilitres' },
  { value: 'tin', label: 'a tin' },
  { value: 'jar', label: 'a jar' },
  { value: 'pack', label: 'a pack' },
  { value: 'bunch', label: 'a bunch' },
  { value: 'loaf', label: 'a loaf' },
];

export interface PriceTarget {
  name: string;
  /** The unit the recipes use, to start the form somewhere sensible. */
  unit?: string;
}

/** Remember what the family really pays for something, so estimates stop being rough guesses. */
export function PriceModal({ target, onClose }: { target: PriceTarget | null; onClose: () => void }) {
  const save = useSavePrice();
  const [price, setPrice] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [unit, setUnit] = useState('');

  useEffect(() => {
    if (!target) return;
    const u = target.unit ?? '';
    setPrice('');
    // Recipes say "400 g"; shops price by the kilo.
    setUnit(u === 'g' ? 'kg' : u === 'ml' ? 'l' : PRICE_UNITS.some((p) => p.value === u) ? u : '');
    setQuantity('1');
  }, [target]);

  if (!target) return null;
  const p = Number(price);
  const q = Number(quantity);
  const ok = price.trim() !== '' && Number.isFinite(p) && p >= 0 && Number.isFinite(q) && q > 0;
  const needsAmount = unit === 'g' || unit === 'ml';
  const container = unit === 'pack' ? 'packs' : unit === 'bunch' ? 'bunches' : null;

  const submit = () => {
    if (!ok) return;
    save.mutate(
      { name: target.name, price: p, quantity: needsAmount ? q : 1, unit },
      {
        onSuccess: () => {
          onClose();
          toast(`Price for ${target.name} remembered`, 'success');
        },
        onError: toastError,
      },
    );
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={`What do you pay for ${target.name}?`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit} disabled={!ok} loading={save.isPending}>
            Remember this price
          </Button>
        </>
      }
    >
      <Field label="Price">
        <div className="meals-money">
          <span>£</span>
          <TextInput inputMode="decimal" value={price} placeholder="0.00" onChange={(e) => setPrice(e.target.value)} autoFocus />
        </div>
      </Field>
      <Field label="For" hint={container ? `Used where a recipe or list asks for ${container}. For other amounts, such as grams, Homewick uses its rough guide if it has one.` : undefined}>
        <div className="meals-pricefor">
          {needsAmount && <TextInput inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} aria-label="Amount" />}
          <Select value={unit} onChange={(e) => setUnit(e.target.value)} aria-label="Unit">
            {PRICE_UNITS.map((u) => (
              <option key={u.value} value={u.value}>
                {u.label}
              </option>
            ))}
          </Select>
        </div>
      </Field>
    </Modal>
  );
}
