import type { HomewickModule } from '../../core/types.js';
import { notFound } from '../../core/util.js';
import { commonMigrations, createCtx } from './common.js';
import { contactsMigrations, registerContacts } from './contacts.js';
import { inventoryMigrations, registerInventory } from './inventory.js';
import { maintenanceMigrations, registerMaintenance } from './maintenance.js';
import { mortgageMigrations, registerMortgage } from './mortgage.js';
import { projectsMigrations, registerProjects } from './projects.js';
import { registerSettings, settingsMigrations } from './settings.js';
import { registerSummary } from './summary.js';
import { registerUtilities, utilitiesMigrations } from './utilities.js';
import { registerSearch } from './search.js';
import { movingMigrations, registerMoving } from './moving.js';

/**
 * "Our home": everything about the building the family lives in — what is in it, what needs
 * doing to it, what is owed on it, who supplies it, who to ring, and what is being improved.
 * Topic: `house`. Notification kind: `house`.
 *
 * Adults only throughout, with one deliberate exception: GET /api/house/emergency (numbers to
 * ring and where the stopcock is) can be read by children and the wall display.
 *
 * One file per section: settings (rooms + the "Getting settled" checklist), inventory,
 * maintenance, mortgage (+ mortgage-maths), utilities (providers + meters), contacts
 * (tradespeople + emergency), projects (+ quote comparisons), moving (moving house mode), summary. Dated things go to the agenda and regular
 * costs to the cost registry here, so core sends the reminders and Money does the adding up.
 */
/** Attachment owner type → the table its record lives in. An owner type not listed here has no files. */
export const ATTACHMENT_TABLES: Record<string, string> = {
  'house.item': 'house_items',
  'house.job': 'house_jobs',
  'house.mortgage': 'house_mortgages',
  'house.utility': 'house_utilities',
  'house.reading': 'house_meter_readings',
  'house.project': 'house_projects',
  'house.quote': 'house_project_quotes',
  'house.move': 'house_moves',
};

const mod: HomewickModule = {
  name: 'house',
  migrations: [
    ...commonMigrations,
    ...settingsMigrations,
    ...inventoryMigrations,
    ...maintenanceMigrations,
    ...mortgageMigrations,
    ...utilitiesMigrations,
    ...contactsMigrations,
    ...projectsMigrations,
    ...movingMigrations,
  ],
  register(app) {
    const ctx = createCtx(app);
    const settings = registerSettings(ctx);
    const inventory = registerInventory(ctx, settings);
    const contacts = registerContacts(ctx, settings);
    const maintenance = registerMaintenance(ctx);
    const mortgage = registerMortgage(ctx);
    const utilities = registerUtilities(ctx, settings);
    const projects = registerProjects(ctx);
    const moving = registerMoving(ctx, { settings, projects });
    registerSummary(ctx, { settings, inventory, maintenance, mortgage, utilities, contacts, projects, moving });
    registerSearch(ctx, { settings, inventory, maintenance, contacts, projects, moving });

    // Files can only hang off a house record that exists: without this an adult could park files
    // against a made-up id, where nothing would ever show or clear them up.
    const exists = Object.fromEntries(
      Object.entries(ATTACHMENT_TABLES).map(([type, table]) => [type, app.db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`)]),
    );
    app.services.attachments?.guard?.('house.', (ownerType, ownerId) => Boolean(exists[ownerType]?.get(ownerId)));

    app.registry.agenda('house', (from, to) => [
      ...inventory.agenda(from, to),
      ...maintenance.agenda(from, to),
      ...mortgage.agenda(from, to),
      ...utilities.agenda(from, to),
      ...projects.agenda(from, to),
      ...moving.agenda(from, to),
    ]);
    // Buttons on reminders: "Done" for an upkeep job and a moving step that are close. Nothing for warranties, contracts,
    // the mortgage, projects or readings, which are settled by something other than one tap.
    const tapped = (item: { id: string }) => (item.id.startsWith('job:') ? maintenance.agendaActions : item.id.startsWith('move-step:') ? moving.agendaActions : null);
    app.registry.agendaActions('house', {
      actions: (item, memberId) => tapped(item)?.actions(item, memberId) ?? [],
      route: (item) => tapped(item)?.route(item) ?? '/api/house',
      act(req, item, action) {
        const handler = tapped(item);
        if (!handler) throw notFound('That is no longer waiting');
        return handler.act(req, item, action);
      },
    });
    app.registry.costs('house', () => [...mortgage.costs(), ...utilities.costs(), ...maintenance.costs(), ...projects.costs()]);
  },
};

export default mod;
