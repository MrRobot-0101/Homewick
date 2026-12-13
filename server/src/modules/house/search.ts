/**
 * Household search for "Our home": things in the inventory, rooms, tradespeople, upkeep jobs, projects
 * and the emergency page's lines. Titles and short, notes-free summaries only — never prices, phone
 * numbers or where the spare keys are. Everything here is for grown-ups: a child or a wall display gets
 * nothing (core would drop house hits for them anyway), so the emergency page is found through its own
 * menu entry, not through search.
 */
import type { SearchHit } from '@homewick/shared';
import type { HouseCtx } from './common.js';
import type { ContactsStore } from './contacts.js';
import type { InventoryStore } from './inventory.js';
import type { MaintenanceStore } from './maintenance.js';
import type { MovingStore } from './moving.js';
import type { ProjectsStore } from './projects.js';
import type { SettingsStore } from './settings.js';
import { shortDay } from './utilities.js';

const CATEGORY_WORDS: Record<string, string> = { appliance: 'Appliance', electronics: 'Electronics', furniture: 'Furniture', tool: 'Tool', valuables: 'Valuables', other: 'Thing' };
const STATUS_WORDS: Record<string, string> = { idea: 'Idea', planning: 'Planning', quoted: 'Quoted', 'in-progress': 'In progress', done: 'Done' };

export function registerSearch(
  ctx: HouseCtx,
  d: { settings: SettingsStore; inventory: InventoryStore; maintenance: MaintenanceStore; contacts: ContactsStore; projects: ProjectsStore; moving: MovingStore },
): void {
  const { app, db } = ctx;
  app.services.search?.provider('house', (q, viewer) => {
    if (viewer.role !== 'admin' && viewer.role !== 'adult') return [];
    const term = q.trim().toLowerCase();
    if (!term) return [];
    const has = (...values: (string | null | undefined)[]) => values.some((v) => (v ?? '').toLowerCase().includes(term));
    const hit = (h: Omit<SearchHit, 'module' | 'adultOnly'>): SearchHit => ({ module: 'house', adultOnly: true, ...h });
    const out: SearchHit[] = [];

    const items = d.inventory.all();
    for (const i of items) {
      if (!has(i.name, i.brand, i.model, i.serialNumber, i.room)) continue;
      out.push(hit({ type: 'item', id: i.id, title: i.name, subtitle: [i.room, [i.brand, i.model].filter(Boolean).join(' ') || CATEGORY_WORDS[i.category]].filter(Boolean).join(' · '), url: `/house/inventory?item=${i.id}`, date: i.purchaseDate }));
    }
    for (const room of d.settings.get().rooms) {
      if (!has(room)) continue;
      const count = items.filter((i) => i.room === room).length;
      out.push(hit({ type: 'room', id: `room:${room.toLowerCase()}`, title: room, subtitle: `Room · ${count === 1 ? '1 thing' : `${count} things`} in the inventory`, url: `/house/inventory?room=${encodeURIComponent(room)}` }));
    }
    for (const c of d.contacts.contacts()) {
      if (!has(c.name, c.trade, c.company)) continue;
      out.push(hit({ type: 'contact', id: c.id, title: c.name, subtitle: [c.trade, c.company].filter(Boolean).join(' · ') || 'Tradesperson', url: '/house/contacts', date: c.lastUsed }));
    }
    for (const j of d.maintenance.all()) {
      if (!has(j.title, j.contactName)) continue;
      out.push(hit({ type: 'job', id: j.id, title: j.title, subtitle: j.archived ? 'Upkeep · done' : j.nextDue ? `Upkeep · due ${shortDay(j.nextDue)}` : 'Upkeep · no date yet', url: `/house/maintenance?job=${j.id}`, date: j.nextDue }));
    }
    for (const p of d.projects.all()) {
      if (has(p.name, p.room)) {
        out.push(hit({ type: 'project', id: p.id, title: p.name, subtitle: [p.jobKind ? 'Comparing quotes' : 'Home project', STATUS_WORDS[p.status], p.room].filter(Boolean).join(' · '), url: `/house/projects/${p.id}`, date: p.startDate }));
      }
      // Who quoted, by name (never the price).
      for (const quote of p.quotes) {
        if (!quote.from || !has(quote.from)) continue;
        out.push(hit({ type: 'quote', id: quote.id, title: quote.from, subtitle: `Quote · ${p.name}${quote.accepted ? ' · chosen' : ''}`, url: `/house/projects/${p.id}`, date: quote.date }));
      }
    }
    // Moving house: the plan's steps and the change-of-address list.
    out.push(...d.moving.search(term));
    // The emergency page: the labels only (a number may be an alarm code; a "where" may be the spare keys).
    for (const n of db.prepare('SELECT id, label FROM house_emergency_numbers').all() as { id: string; label: string }[]) {
      if (has(n.label)) out.push(hit({ type: 'emergency-number', id: n.id, title: n.label, subtitle: 'In an emergency · number to ring', url: '/house/emergency' }));
    }
    for (const p of db.prepare("SELECT id, label FROM house_places WHERE location != ''").all() as { id: string; label: string }[]) {
      if (has(p.label)) out.push(hit({ type: 'place', id: p.id, title: p.label, subtitle: 'In an emergency · where things are', url: '/house/emergency' }));
    }
    return out;
  });
}
