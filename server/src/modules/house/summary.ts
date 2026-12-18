/**
 * GET /api/house/summary — what needs attention and the headline facts, for the overview page
 * and (later) the Today card and Ember.
 */
import type { HouseAttentionItem, HouseSummary } from '@homewick/shared';
import { ADULT, longDate, type HouseCtx } from './common.js';
import type { InventoryStore } from './inventory.js';
import type { MaintenanceStore } from './maintenance.js';
import type { MortgageStore } from './mortgage.js';
import type { MovingStore } from './moving.js';
import type { ProjectsStore } from './projects.js';
import type { SettingsStore } from './settings.js';
import { utilityLabel, type UtilitiesStore } from './utilities.js';
import type { ContactsStore } from './contacts.js';

/** Jobs appear on the attention list from this many days before they are due. */
const JOB_ATTENTION_DAYS = 14;
const CONTRACT_ATTENTION_DAYS = 30;
/** A meter is "due a reading" after this long without one. */
const READING_DUE_DAYS = 35;

export function inDays(days: number): string {
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  const n = Math.abs(days);
  const text = n < 14 ? `${n} days` : n < 70 ? `${Math.round(n / 7)} weeks` : `${Math.round(n / 30.4)} months`;
  return days < 0 ? `${text} ago` : `in ${text}`;
}

export interface SummaryDeps {
  settings: SettingsStore;
  inventory: InventoryStore;
  maintenance: MaintenanceStore;
  mortgage: MortgageStore;
  utilities: UtilitiesStore;
  contacts: ContactsStore;
  projects: ProjectsStore;
  moving: MovingStore;
}
/** Steps of a move appear on the attention list from this many days before they are due. */
const MOVE_ATTENTION_DAYS = 7;
/** Past this many days a "soon" item moves from "Needs attention" to "Coming up". */
const NOW_DAYS = 14;

export function buildSummary(ctx: HouseCtx, d: SummaryDeps): HouseSummary {
  const today = ctx.today();
  const found: Omit<HouseAttentionItem, 'horizon'>[] = [];

  const jobs = d.maintenance.all().filter((j) => !j.archived);
  for (const j of jobs) {
    if (j.daysLeft === null || j.daysLeft > JOB_ATTENTION_DAYS) continue;
    const overdue = j.daysLeft < 0;
    found.push({
      id: `job:${j.id}`,
      kind: 'maintenance',
      severity: overdue ? 'overdue' : 'soon',
      icon: j.icon,
      title: j.title,
      detail: overdue ? `Was due ${inDays(j.daysLeft)}` : `Due ${inDays(j.daysLeft)}${j.doneBy === 'tradesperson' ? (j.contactName ? ` · ${j.contactName}` : ' · book someone in') : ''}`,
      date: j.nextDue,
      daysLeft: j.daysLeft,
      url: `/house/maintenance?job=${j.id}`,
    });
  }

  const items = d.inventory.all();
  for (const item of items) {
    if (item.warrantyStatus !== 'ending') continue;
    found.push({
      id: `warranty:${item.id}`,
      kind: 'warranty',
      severity: 'soon',
      icon: '🛡️',
      title: `${item.name} warranty ends ${inDays(item.warrantyDaysLeft!)}`,
      detail: 'If anything is not quite right with it, now is the time to claim.',
      date: item.warrantyEnds,
      daysLeft: item.warrantyDaysLeft,
      url: `/house/inventory?item=${item.id}`,
    });
  }

  const mortgage = d.mortgage.overview();
  for (const p of mortgage.parts) {
    if (p.fixStage !== 'window' && p.fixStage !== 'soon' && p.fixStage !== 'ended') continue;
    const deal = p.rateType === 'fixed' ? 'fixed rate' : 'deal';
    const ended = p.fixStage === 'ended';
    found.push({
      id: `fix:${p.id}`,
      kind: 'mortgage',
      severity: ended ? 'overdue' : 'soon',
      icon: '🏦',
      title: ended ? `Mortgage ${deal} has ended` : `Mortgage ${deal} ends ${inDays(p.fixDaysLeft!)}`,
      detail: ended
        ? 'You are probably on the lender’s standard rate now, which usually costs more. Look at new deals, then update the details here.'
        : `On ${longDate(p.fixedEnds!)}. Most lenders let you lock a new rate up to 6 months ahead — worth comparing deals now.`,
      date: p.fixedEnds,
      daysLeft: p.fixDaysLeft,
      url: '/house/mortgage',
    });
  }

  const utilities = d.utilities.utilities();
  for (const u of utilities) {
    if (u.contractDaysLeft === null || u.contractDaysLeft > CONTRACT_ATTENTION_DAYS || u.contractDaysLeft < -CONTRACT_ATTENTION_DAYS) continue;
    const ended = u.contractDaysLeft < 0;
    const name = [utilityLabel(u.kind), u.supplier && `(${u.supplier})`].filter(Boolean).join(' ');
    found.push({
      id: `contract:${u.id}`,
      kind: 'utility',
      severity: ended ? 'overdue' : 'soon',
      icon: '🧾',
      title: ended ? `${name} contract ended ${inDays(u.contractDaysLeft)}` : `${name} contract ends ${inDays(u.contractDaysLeft)}`,
      detail: ended ? 'Out-of-contract prices are often higher — worth a look at what else is on offer.' : 'A good moment to compare prices before it rolls over.',
      date: u.contractEnds,
      daysLeft: u.contractDaysLeft,
      url: `/house/utilities?provider=${u.id}`,
    });
  }

  const meters = d.utilities.meters();
  const settings = d.settings.get();
  if (settings.meterReminder && meters.length) {
    const stale = meters.filter((m) => m.daysSinceReading === null || m.daysSinceReading >= READING_DUE_DAYS);
    if (stale.length) {
      const never = stale.every((m) => m.daysSinceReading === null);
      found.push({
        id: 'meter-readings',
        kind: 'meter',
        severity: 'info',
        icon: '🔢',
        title: 'Meter readings are due',
        detail: never ? 'Take a first reading for each meter so Homewick can show what you use.' : `It has been over a month since the last reading for ${stale.length === meters.length ? 'your meters' : `${stale.length} of your meters`}.`,
        date: null,
        daysLeft: null,
        url: '/house/utilities?tab=meters',
      });
    }
  }

  const projects = d.projects.all();
  for (const p of projects) {
    // A quote comparison's date is the move's: the move's own steps say what is late.
    if (p.jobKind || p.status === 'idea' || p.status === 'done' || !p.targetDate || p.targetDate >= today) continue;
    found.push({
      id: `project:${p.id}`,
      kind: 'project',
      severity: 'info',
      icon: '🛠️',
      title: `${p.name} is past its target date`,
      detail: `It was ${longDate(p.targetDate)}. Mark it finished or set a new date.`,
      date: p.targetDate,
      daysLeft: null,
      url: `/house/projects/${p.id}`,
    });
  }

  // Moving house, while the mode is on: what is late, and what is due in the next week.
  const move = d.moving.current();
  if (move?.status === 'active') {
    for (const step of move.steps) {
      if (step.done || step.daysLeft === null || step.daysLeft > MOVE_ATTENTION_DAYS) continue;
      const late = step.daysLeft < 0;
      found.push({
        id: `move:${step.id}`,
        kind: 'moving',
        severity: late ? 'overdue' : 'soon',
        icon: '📦',
        title: step.title,
        detail: late ? `Moving house · was due ${inDays(step.daysLeft)}` : `Moving house · due ${inDays(step.daysLeft)}`,
        date: step.dueDate,
        daysLeft: step.daysLeft,
        url: '/house/moving',
      });
    }
  }

  // Late work and anything due within a fortnight needs attention; a deal ending in five months is only coming up.
  const attention: HouseAttentionItem[] = found.map((a) => ({ ...a, horizon: a.severity !== 'soon' || a.daysLeft === null || a.daysLeft <= NOW_DAYS ? 'now' : 'later' }));

  const rank = { overdue: 0, soon: 1, info: 2 } as const;
  attention.sort((a, b) => rank[a.severity] - rank[b.severity] || (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999) || a.title.localeCompare(b.title));

  const next = jobs.find((j) => j.nextDue !== null);
  // The headline is the part whose deal ends soonest, with the totals for the whole mortgage.
  const lead = mortgage.parts.find((p) => p.id === mortgage.nextFixEnd?.partId) ?? mortgage.parts[0];
  const checklist = d.settings.checklist();

  return {
    attention,
    nextMaintenance: next ? { id: next.id, title: next.title, icon: next.icon, nextDue: next.nextDue!, daysLeft: next.daysLeft! } : null,
    mortgage: lead
      ? {
          lender: lead.lender,
          balance: mortgage.totals.balance,
          estimatedBalance: mortgage.totals.estimatedBalance,
          monthlyPayment: mortgage.totals.monthlyPayment,
          interestRate: lead.interestRate,
          ltv: mortgage.totals.ltv,
          fixedEnds: lead.fixedEnds,
          fixDaysLeft: lead.fixDaysLeft,
          fixStage: lead.fixStage,
        }
      : null,
    counts: {
      items: items.length,
      inventoryValue: Math.round(items.reduce((sum, i) => sum + (i.price ?? 0), 0) * 100) / 100,
      jobs: jobs.length,
      jobsOverdue: jobs.filter((j) => j.status === 'overdue').length,
      utilities: utilities.length,
      meters: meters.length,
      contacts: d.contacts.contacts().length,
      projectsActive: projects.filter((p) => !p.jobKind && p.status !== 'idea' && p.status !== 'done').length,
    },
    monthlyBills: Math.round(utilities.reduce((sum, u) => sum + (u.monthlyCost ?? 0), 0) * 100) / 100,
    yearlyMaintenance: d.maintenance.yearlyCost(),
    checklist: { total: checklist.length, done: checklist.filter((c) => c.done).length, dismissed: settings.checklistDismissed },
    moving: move ? { id: move.id, active: move.status === 'active', movingDay: move.movingDay, daysLeft: move.daysLeft, done: move.progress.done, total: move.progress.total } : null,
  };
}

export function registerSummary(ctx: HouseCtx, deps: SummaryDeps): void {
  ctx.app.get('/api/house/summary', ADULT, async (): Promise<HouseSummary> => buildSummary(ctx, deps));
}
