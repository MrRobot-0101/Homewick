import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import clsx from 'clsx';
import { addYears, parseISO } from 'date-fns';
import { ChevronRight, Pencil, Plus, Search, Settings2, Trash2 } from 'lucide-react';
import type { HouseInventory, HouseItem, HouseItemCategory, HouseItemInput } from '@hearth/shared';
import { AttachmentCount, Attachments } from '../attachments/Attachments';
import { Button, Chip, EmptyState, IconButton, LoadingBlock, Modal, Select, TextInput, confirmDialog, toast } from '../../ui';
import { houseApi, useAct, useHouseSettings, useInventory } from './api';
import { ITEM_CATEGORIES, categoryMeta, fromNumber, inDays, iso, money, orNull, pounds, shortMonth, toNumber } from './format';
import { DateField, FieldRow, HousePage, IconTile, LoadError, MoneyField, MoreDetails, NotesField, Pill, SelectField, SheetFooter, TextField, useFields } from './parts';

function WarrantyPill({ item }: { item: HouseItem }) {
  if (item.warrantyStatus === 'none' || item.warrantyDaysLeft === null) return null;
  if (item.warrantyStatus === 'expired') return <Pill tone="quiet">Warranty ended</Pill>;
  if (item.warrantyStatus === 'ending') return <Pill tone="warning">Warranty ends {inDays(item.warrantyDaysLeft)}</Pill>;
  return <Pill tone="good">Under warranty</Pill>;
}

/* ───────── Add / edit ───────── */

const blank = (room: string) => ({ name: '', room, category: 'appliance' as string, brand: '', model: '', serialNumber: '', purchaseDate: '', price: '', retailer: '', warrantyEnds: '', manualLocation: '', notes: '' });

export function ItemSheet({ open, item, room, rooms, onClose }: { open: boolean; item?: HouseItem; room?: string; rooms: string[]; onClose: () => void }) {
  const { run, busy } = useAct();
  const [f, set, setAll] = useFields(blank(''));
  const [priceError, setPriceError] = useState('');

  // Fill the form when the sheet opens (or moves to another item) — not on every refresh of the data.
  useEffect(() => {
    if (!open) return;
    setPriceError('');
    setAll(
      item
        ? {
            name: item.name,
            room: item.room ?? '',
            category: item.category,
            brand: item.brand,
            model: item.model,
            serialNumber: item.serialNumber,
            purchaseDate: item.purchaseDate ?? '',
            price: fromNumber(item.price),
            retailer: item.retailer,
            warrantyEnds: item.warrantyEnds ?? '',
            manualLocation: item.manualLocation,
            notes: item.notes,
          }
        : blank(room ?? ''),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, item?.id]);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // "Add another" and "Add" both submit the form; the button that was pressed says which.
    const again = ((e.nativeEvent as SubmitEvent).submitter as HTMLElement | null)?.dataset.again === '1';
    const price = toNumber(f.price);
    if (price === undefined) {
      setPriceError('Enter an amount like 449 or 449.99');
      return;
    }
    const input: HouseItemInput = {
      name: f.name.trim(),
      room: orNull(f.room),
      category: f.category as HouseItemCategory,
      brand: f.brand.trim(),
      model: f.model.trim(),
      serialNumber: f.serialNumber.trim(),
      purchaseDate: orNull(f.purchaseDate),
      price,
      retailer: f.retailer.trim(),
      warrantyEnds: orNull(f.warrantyEnds),
      manualLocation: f.manualLocation.trim(),
      notes: f.notes.trim(),
    };
    const saved = await run(() => (item ? houseApi.updateItem(item.id, input) : houseApi.createItem(input)), item ? 'Saved' : `${input.name} added`);
    if (!saved) return;
    if (!item && again) {
      // Same room and category, ready for the next thing.
      setAll({ ...blank(f.room), category: f.category });
      document.querySelector<HTMLInputElement>('#house-item-form input')?.focus();
    } else onClose();
  };

  const remove = async () => {
    if (!item) return;
    if (!(await confirmDialog({ title: `Delete ${item.name}?`, body: 'Its receipts, manuals and photos go too.', confirmLabel: 'Delete', danger: true }))) return;
    if (await run(() => houseApi.deleteItem(item.id), `${item.name} deleted`)) onClose();
  };

  const warrantyFrom = (years: number) => set('warrantyEnds')(iso(addYears(f.purchaseDate ? parseISO(f.purchaseDate) : new Date(), years)));
  const hasDetails = Boolean(item && (item.purchaseDate || item.price !== null || item.retailer || item.warrantyEnds || item.manualLocation || item.notes || item.brand || item.model || item.serialNumber));

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={item ? item.name : 'Add to the inventory'}
      size="lg"
      footer={
        <SheetFooter
          formId="house-item-form"
          saving={busy}
          saveLabel={item ? 'Save' : 'Add'}
          onCancel={onClose}
          onDelete={item ? () => void remove() : undefined}
          extra={
            !item && (
              <Button type="submit" form="house-item-form" data-again="1" disabled={busy}>
                Add another
              </Button>
            )
          }
        />
      }
    >
      <form id="house-item-form" className="house-form" onSubmit={(e) => void submit(e)}>
        <TextField label="What is it?" value={f.name} onChange={set('name')} placeholder="Washing machine" required maxLength={120} autoFocus={!item} />
        <FieldRow>
          <SelectField label="Room" value={f.room} onChange={set('room')} options={[{ value: '', label: 'No room yet' }, ...rooms.map((r) => ({ value: r, label: r }))]} />
          <SelectField label="Kind" value={f.category} onChange={set('category')} options={ITEM_CATEGORIES.map((c) => ({ value: c.value, label: c.label }))} />
        </FieldRow>
        {!item && <p className="house-help">A name and a room is enough for now — you can add the serial number, receipt and manual later.</p>}

        <MoreDetails label="Make, serial number, price and warranty" open={hasDetails}>
          <FieldRow>
            <TextField label="Brand" value={f.brand} onChange={set('brand')} placeholder="Bosch" maxLength={80} />
            <TextField label="Model" value={f.model} onChange={set('model')} placeholder="WGG04409GB" maxLength={80} />
          </FieldRow>
          <TextField label="Serial number" value={f.serialNumber} onChange={set('serialNumber')} hint="Usually on a sticker inside the door or on the back." maxLength={80} autoCapitalize="characters" />
          <FieldRow>
            <DateField label="Bought on" value={f.purchaseDate} onChange={set('purchaseDate')} />
            <MoneyField label="Price paid" value={f.price} onChange={(v) => (setPriceError(''), set('price')(v))} error={priceError} placeholder="449" />
          </FieldRow>
          <TextField label="Bought from" value={f.retailer} onChange={set('retailer')} placeholder="John Lewis" maxLength={80} />
          <DateField label="Warranty ends" value={f.warrantyEnds} onChange={set('warrantyEnds')} hint="Homewick reminds you 30 days before and on the day." />
          <div className="house-chips" role="group" aria-label="Warranty length">
            {[1, 2, 3, 5].map((y) => (
              <Chip key={y} onClick={() => warrantyFrom(y)}>
                {y} {y === 1 ? 'year' : 'years'}
              </Chip>
            ))}
            {f.warrantyEnds && <Chip onClick={() => set('warrantyEnds')('')}>No warranty</Chip>}
          </div>
          <TextField label="Where is the manual?" value={f.manualLocation} onChange={set('manualLocation')} placeholder="Kitchen drawer, or a web address" maxLength={300} />
          <NotesField value={f.notes} onChange={set('notes')} placeholder="Filter size, how to reset it, who fitted it…" />
        </MoreDetails>
      </form>
      {item ? (
        <Attachments ownerType="house.item" ownerId={item.id} title="Paperwork and photos" labels={['Receipt', 'Warranty', 'Manual', 'Photo']} emptyHint="Take a photo of the receipt and the serial number sticker while you think of it." />
      ) : (
        <Attachments ownerType="house.item" ownerId={null} title="Paperwork and photos" labels={['Receipt', 'Warranty', 'Manual', 'Photo']} />
      )}
    </Modal>
  );
}

/* ───────── Rooms ───────── */

function RoomsSheet({ open, rooms, inUse, onClose }: { open: boolean; rooms: string[]; inUse: Map<string, number>; onClose: () => void }) {
  const { run } = useAct();
  const [adding, setAdding] = useState('');
  const [editing, setEditing] = useState<{ from: string; to: string } | null>(null);

  const add = (e: FormEvent) => {
    e.preventDefault();
    const name = adding.trim();
    if (!name) return;
    if (rooms.some((r) => r.toLowerCase() === name.toLowerCase())) return toast('That room is already on the list');
    setAdding('');
    void run(() => houseApi.patchSettings({ rooms: [...rooms, name] }));
  };
  const rename = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const to = editing.to.trim();
    if (to && to !== editing.from) await run(() => houseApi.renameRoom(editing.from, to));
    setEditing(null);
  };
  const remove = async (room: string) => {
    const count = inUse.get(room) ?? 0;
    if (count && !(await confirmDialog({ title: `Take ${room} off the list?`, body: `${count} ${count === 1 ? 'thing is' : 'things are'} in it. They keep the room name until you move them.`, confirmLabel: 'Remove' }))) return;
    void run(() => houseApi.patchSettings({ rooms: rooms.filter((r) => r !== room) }));
  };

  return (
    <Modal open={open} onClose={onClose} title="Rooms" footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
      <p className="house-help">Your rooms, used for the inventory and for projects. Rename one and everything in it follows.</p>
      <ul className="house-rooms">
        {rooms.map((room) =>
          editing?.from === room ? (
            <li key={room}>
              <form className="house-inline-add" onSubmit={(e) => void rename(e)}>
                <TextInput autoFocus value={editing.to} onChange={(e) => setEditing({ from: room, to: e.target.value })} aria-label={`New name for ${room}`} maxLength={40} />
                <Button type="submit" variant="primary">
                  Save
                </Button>
              </form>
            </li>
          ) : (
            <li key={room} className="house-rooms__row">
              <span>{room}</span>
              {inUse.get(room) ? <span className="muted tabular">{inUse.get(room)}</span> : null}
              <IconButton label={`Rename ${room}`} onClick={() => setEditing({ from: room, to: room })}>
                <Pencil size={18} />
              </IconButton>
              <IconButton label={`Remove ${room}`} onClick={() => void remove(room)}>
                <Trash2 size={18} />
              </IconButton>
            </li>
          ),
        )}
      </ul>
      <form className="house-inline-add" onSubmit={add}>
        <TextInput value={adding} onChange={(e) => setAdding(e.target.value)} placeholder="Add a room…" aria-label="Add a room" maxLength={40} />
        <Button type="submit" icon={<Plus size={18} />} disabled={!adding.trim()}>
          Add
        </Button>
      </form>
    </Modal>
  );
}

/* ───────── The list ───────── */

function ValueCard({ totals }: { totals: HouseInventory['totals'] }) {
  const [open, setOpen] = useState(false);
  if (!totals.count) return null;
  const top = totals.byRoom[0]?.value ?? 0;
  return (
    <div className="house-value">
      <button type="button" className="house-value__head" aria-expanded={open} onClick={() => setOpen((v) => !v)} disabled={totals.value === 0}>
        <span>
          <strong>{totals.value > 0 ? pounds(totals.value) : `${totals.count} ${totals.count === 1 ? 'thing' : 'things'}`}</strong>
          <span className="muted">
            {totals.value > 0
              ? ` of things noted${totals.priced < totals.count ? ` · ${totals.count - totals.priced} with no price yet` : ''}`
              : ' noted — add what they cost to see the total for your contents insurance'}
          </span>
        </span>
        {totals.value > 0 && (
          <span className="house-value__toggle">
            By room <ChevronRight size={18} aria-hidden className={clsx(open && 'is-open')} />
          </span>
        )}
      </button>
      {open && (
        <>
          <ul className="house-value__rooms">
            {totals.byRoom.map((g) => (
              <li key={g.key ?? '—'}>
                <span className="house-value__room">{g.key ?? 'No room yet'}</span>
                <span className="house-value__bar" aria-hidden>
                  <span style={{ width: top > 0 ? `${Math.max(2, (g.value / top) * 100)}%` : 0 }} />
                </span>
                <span className="tabular">{pounds(g.value)}</span>
                <span className="muted tabular house-value__count">{g.count}</span>
              </li>
            ))}
          </ul>
          <p className="house-help">What you paid, not what it would cost to replace — but a good starting point when an insurer asks what your contents are worth.</p>
        </>
      )}
    </div>
  );
}

function ItemRow({ item, onOpen }: { item: HouseItem; onOpen: () => void }) {
  const detail = [[item.brand, item.model].filter(Boolean).join(' '), item.serialNumber && `S/N ${item.serialNumber}`].filter(Boolean).join(' · ');
  return (
    <li>
      <button type="button" className="house-row" onClick={onOpen}>
        <IconTile>{categoryMeta(item.category).icon}</IconTile>
        <span className="house-row__text">
          <span className="house-row__title">{item.name}</span>
          {detail && <span className="house-row__sub">{detail}</span>}
          <span className="house-row__meta">
            <WarrantyPill item={item} />
            <AttachmentCount ownerType="house.item" ownerId={item.id} />
          </span>
        </span>
        <span className="house-row__end">
          {item.price !== null && <span className="tabular">{money(item.price)}</span>}
          {item.purchaseDate && <span className="muted">{shortMonth(item.purchaseDate)}</span>}
        </span>
      </button>
    </li>
  );
}

/** /house/inventory — everything in the house worth writing down. */
export function InventoryPage() {
  const [params, setParams] = useSearchParams();
  const [room, setRoom] = useState('');
  const [category, setCategory] = useState('');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setQ(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  const query = useInventory({ room, category, q });
  const settings = useHouseSettings();
  const [sheet, setSheet] = useState<{ item?: HouseItem; room?: string } | null>(null);
  const [roomsOpen, setRoomsOpen] = useState(false);

  const data = query.data;
  const rooms = data?.rooms ?? settings.data?.rooms ?? [];

  // A link from a reminder (?item=…) opens that item.
  const wanted = params.get('item');
  useEffect(() => {
    if (!wanted || !data) return;
    const found = data.items.find((i) => i.id === wanted);
    if (found) setSheet({ item: found });
    setParams({}, { replace: true });
  }, [wanted, data, setParams]);

  // Keep an open sheet showing the freshest copy of its item.
  const openItem = sheet?.item ? (data?.items.find((i) => i.id === sheet.item!.id) ?? sheet.item) : undefined;

  const inUse = useMemo(() => new Map((data?.totals.byRoom ?? []).filter((g) => g.key !== null).map((g) => [g.key as string, g.count])), [data]);
  const groups = useMemo(() => {
    const map = new Map<string, HouseItem[]>();
    for (const item of data?.items ?? []) {
      const key = item.room ?? '';
      map.set(key, [...(map.get(key) ?? []), item]);
    }
    const order = (r: string) => (r === '' ? 9999 : rooms.indexOf(r) === -1 ? 9998 : rooms.indexOf(r));
    return [...map.entries()].sort((a, b) => order(a[0]) - order(b[0]));
  }, [data, rooms]);

  const filtering = Boolean(room || category || q);
  const empty = data && data.totals.count === 0;

  return (
    <HousePage
      title="Inventory"
      subtitle="Appliances, serial numbers, receipts, warranties and manuals"
      actions={
        <>
          <IconButton label="Edit rooms" onClick={() => setRoomsOpen(true)}>
            <Settings2 size={20} />
          </IconButton>
          <Button variant="primary" icon={<Plus size={18} />} onClick={() => setSheet({ room })}>
            Add
          </Button>
        </>
      }
    >
      {query.isPending ? (
        <LoadingBlock label="Loading the inventory…" />
      ) : query.isError || !data ? (
        <LoadError what="the inventory" error={query.error} onRetry={() => void query.refetch()} />
      ) : empty ? (
        <EmptyState
          icon="📦"
          title="Nothing in the inventory yet"
          body="Start with the big appliances — the boiler, washing machine, fridge and oven. A name and a room is enough; add the serial number and a photo of the receipt when you have a minute."
          action={
            <Button variant="primary" icon={<Plus size={18} />} onClick={() => setSheet({})}>
              Add the first thing
            </Button>
          }
        />
      ) : (
        <>
          <ValueCard totals={data.totals} />

          <div className="house-filters">
            <label className="house-search">
              <Search size={18} aria-hidden />
              <TextInput type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, model, serial…" aria-label="Search the inventory" />
            </label>
            <Select value={room} onChange={(e) => setRoom(e.target.value)} aria-label="Room">
              <option value="">All rooms</option>
              {rooms.map((r) => (
                <option key={r} value={r}>
                  {r}
                  {inUse.get(r) ? ` (${inUse.get(r)})` : ''}
                </option>
              ))}
              <option value="none">No room yet</option>
            </Select>
          </div>
          <div className="house-chips" role="group" aria-label="Kind">
            <Chip selected={category === ''} onClick={() => setCategory('')}>
              Everything
            </Chip>
            {ITEM_CATEGORIES.filter((c) => data.totals.byCategory.some((g) => g.key === c.value)).map((c) => (
              <Chip key={c.value} selected={category === c.value} onClick={() => setCategory(category === c.value ? '' : c.value)}>
                <span aria-hidden>{c.icon}</span> {c.label}
              </Chip>
            ))}
          </div>

          {data.items.length === 0 ? (
            <EmptyState
              icon="🔎"
              title="Nothing matches"
              body={filtering ? 'Try a different room, kind or search.' : undefined}
              action={
                <Button
                  onClick={() => {
                    setRoom('');
                    setCategory('');
                    setSearch('');
                  }}
                >
                  Clear the filters
                </Button>
              }
            />
          ) : (
            groups.map(([name, items]) => (
              <section key={name || 'none'} className="house-section" aria-label={name || 'No room yet'}>
                <div className="house-grouphead">
                  <h3>{name || 'No room yet'}</h3>
                  <span className="muted tabular">
                    {items.length} {items.length === 1 ? 'thing' : 'things'}
                    {items.some((i) => i.price !== null) && ` · ${pounds(items.reduce((sum, i) => sum + (i.price ?? 0), 0))}`}
                  </span>
                </div>
                <ul className="house-rows">
                  {items.map((item) => (
                    <ItemRow key={item.id} item={item} onOpen={() => setSheet({ item })} />
                  ))}
                </ul>
              </section>
            ))
          )}
        </>
      )}

      <ItemSheet open={Boolean(sheet)} item={openItem} room={sheet?.room} rooms={rooms} onClose={() => setSheet(null)} />
      <RoomsSheet open={roomsOpen} rooms={settings.data?.rooms ?? rooms} inUse={inUse} onClose={() => setRoomsOpen(false)} />
    </HousePage>
  );
}
