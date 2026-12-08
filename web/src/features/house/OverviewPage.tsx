import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { ChevronRight, Hammer, Landmark, Package, Plus, Siren, Users, Wrench, X, Zap } from 'lucide-react';
import type { HouseAttentionItem, HouseChecklistItem, HouseSummary } from '@hearth/shared';
import { Button, Card, Checkbox, IconButton, LoadingBlock, SectionTitle, TextInput, confirmDialog } from '../../ui';
import { houseApi, useAct, useChecklist, useSummary } from './api';
import { inDays, money, pounds, shortDate, timeLeft } from './format';
import { MovingCard } from './MovingPage';
import { HousePage, IconTile, LoadError, Progress, Stat, type Tone } from './parts';

const SEVERITY_TONE: Record<HouseAttentionItem['severity'], Tone> = { overdue: 'danger', soon: 'warning', info: 'info' };

function Attention({ items }: { items: HouseAttentionItem[] }) {
  if (!items.length) {
    return (
      <Card className="house-calm">
        <IconTile tone="good">👍</IconTile>
        <div>
          <strong>Nothing needs doing right now</strong>
          <p className="muted">Homewick will flag maintenance, warranties, contracts and your mortgage deal here when they come up.</p>
        </div>
      </Card>
    );
  }
  return (
    <ul className="house-attention">
      {items.map((a) => (
        <li key={a.id}>
          <Link to={a.url} className={clsx('house-attention__item', `house-attention__item--${a.severity}`)}>
            <IconTile tone={SEVERITY_TONE[a.severity]}>{a.icon}</IconTile>
            <span className="house-attention__text">
              <strong>{a.title}</strong>
              <span>{a.detail}</span>
            </span>
            <ChevronRight size={20} aria-hidden className="house-chevron" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** "Getting settled": the starter checklist for a new home. Ticks are instant; hints open on a tap. */
function GettingSettled({ dismissed }: { dismissed: boolean }) {
  const qc = useQueryClient();
  const query = useChecklist(!dismissed);
  const { run } = useAct();
  const [showDone, setShowDone] = useState(false);
  const [adding, setAdding] = useState('');

  if (dismissed) return null;
  const items = query.data;
  if (!items) return query.isError ? null : <LoadingBlock label="Loading the checklist…" />;

  const done = items.filter((i) => i.done);
  const todo = items.filter((i) => !i.done);

  const tick = (item: HouseChecklistItem, value: boolean) => {
    // Tick straight away; the server catches up.
    qc.setQueryData<HouseChecklistItem[]>(['house', 'checklist'], (old) => old?.map((i) => (i.id === item.id ? { ...i, done: value } : i)));
    void run(() => houseApi.tickChecklist(item.id, value));
  };
  const add = (e: FormEvent) => {
    e.preventDefault();
    const title = adding.trim();
    if (!title) return;
    setAdding('');
    void run(() => houseApi.addChecklist(title));
  };
  const dismiss = async () => {
    const ok = await confirmDialog({
      title: 'Put the checklist away?',
      body: todo.length ? `There ${todo.length === 1 ? 'is 1 thing' : `are ${todo.length} things`} left on it. You can bring it back from the bottom of this page.` : 'All done — nice work. You can bring it back from the bottom of this page.',
      confirmLabel: 'Put it away',
    });
    if (ok) void run(() => houseApi.patchSettings({ checklistDismissed: true }));
  };

  const row = (item: HouseChecklistItem) => (
    <li key={item.id} className={clsx('house-check', item.done && 'is-done')}>
      <Checkbox checked={item.done} onChange={(v) => tick(item, v)} label={<span className="sr-only">{item.title}</span>} />
      <div className="house-check__text">
        <span className="house-check__title">{item.title}</span>
        {!item.done && item.hint && <span className="house-check__hint">{item.hint}</span>}
      </div>
      {!item.done && item.url && (
        <Link to={item.url} className="house-check__go" aria-label={`Go to: ${item.title}`}>
          <ChevronRight size={20} aria-hidden />
        </Link>
      )}
      {item.custom && (
        <IconButton label={`Remove "${item.title}"`} size="sm" onClick={() => void run(() => houseApi.removeChecklist(item.id))}>
          <X size={16} />
        </IconButton>
      )}
    </li>
  );

  return (
    <Card className="house-settled">
      <header className="house-settled__head">
        <div>
          <h2>Getting settled</h2>
          <p className="muted">The things worth doing in the first few weeks in a new home.</p>
        </div>
        <IconButton label="Put the checklist away" onClick={() => void dismiss()}>
          <X size={20} />
        </IconButton>
      </header>
      <div className="house-settled__progress">
        <Progress value={done.length} max={items.length} label="Checklist progress" />
        <span className="muted tabular">
          {done.length} of {items.length} done
        </span>
      </div>
      {todo.length === 0 ? <p className="house-settled__alldone">Everything is ticked off. You are properly moved in.</p> : <ul className="house-checks">{todo.map(row)}</ul>}
      <form className="house-inline-add" onSubmit={add}>
        <TextInput value={adding} onChange={(e) => setAdding(e.target.value)} placeholder="Add your own…" aria-label="Add your own checklist line" maxLength={160} />
        <Button type="submit" icon={<Plus size={18} />} disabled={!adding.trim()}>
          Add
        </Button>
      </form>
      {done.length > 0 && (
        <>
          <button type="button" className="house-toggle" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
            <ChevronRight size={18} aria-hidden className={clsx(showDone && 'is-open')} />
            {showDone ? 'Hide what is done' : `Show what is done (${done.length})`}
          </button>
          {showDone && <ul className="house-checks">{done.map(row)}</ul>}
        </>
      )}
    </Card>
  );
}

function KeyFacts({ s }: { s: HouseSummary }) {
  const m = s.mortgage;
  const next = s.nextMaintenance;
  return (
    <div className="house-stats">
      {m ? (
        <Stat
          to="/house/mortgage"
          label={m.lender ? `Mortgage · ${m.lender}` : 'Mortgage'}
          value={m.balance !== null ? pounds(m.balance) : '—'}
          tone={m.fixStage === 'ended' ? 'danger' : m.fixStage === 'soon' || m.fixStage === 'window' ? 'warning' : undefined}
          note={
            m.fixedEnds && m.fixDaysLeft !== null
              ? m.fixDaysLeft < 0
                ? `Deal ended ${shortDate(m.fixedEnds)}`
                : `Deal ends ${shortDate(m.fixedEnds)} · ${timeLeft(m.fixDaysLeft)} left`
              : m.monthlyPayment !== null
                ? `${money(m.monthlyPayment)} a month`
                : 'Add the date your deal ends'
          }
        />
      ) : (
        <Stat to="/house/mortgage" label="Mortgage" value="Not added yet" note="Add it to be reminded before your fixed rate ends" />
      )}
      {next ? (
        <Stat
          to="/house/maintenance"
          label="Next maintenance"
          value={
            <>
              <span aria-hidden>{next.icon}</span> {next.title}
            </>
          }
          tone={next.daysLeft < 0 ? 'danger' : next.daysLeft <= 14 ? 'warning' : undefined}
          note={next.daysLeft < 0 ? `Was due ${inDays(next.daysLeft)}` : `Due ${inDays(next.daysLeft)} · ${shortDate(next.nextDue)}`}
        />
      ) : (
        <Stat to="/house/maintenance" label="Maintenance" value="Nothing set up" note="Switch on the boiler service and other reminders" />
      )}
      <Stat
        to="/house/utilities"
        label="Bills"
        value={s.monthlyBills > 0 ? `${pounds(s.monthlyBills)} a month` : s.counts.utilities ? `${s.counts.utilities} providers` : 'None added yet'}
        note={s.counts.utilities ? `${s.counts.utilities} ${s.counts.utilities === 1 ? 'provider' : 'providers'} · ${s.counts.meters} ${s.counts.meters === 1 ? 'meter' : 'meters'}` : 'Energy, water, broadband, council tax'}
      />
      <Stat
        to="/house/inventory"
        label="Inventory"
        value={s.counts.items ? (s.counts.inventoryValue > 0 ? pounds(s.counts.inventoryValue) : `${s.counts.items} things`) : 'Empty'}
        note={s.counts.items ? `${s.counts.items} ${s.counts.items === 1 ? 'thing' : 'things'} noted — handy for contents insurance` : 'Appliances, serial numbers, receipts'}
      />
    </div>
  );
}

function SectionLinks({ s }: { s: HouseSummary }) {
  const c = s.counts;
  const links = [
    { to: '/house/inventory', icon: <Package size={22} />, title: 'Inventory', line: c.items ? `${c.items} things, with receipts and manuals` : 'Appliances, serial numbers, receipts and manuals' },
    { to: '/house/maintenance', icon: <Wrench size={22} />, title: 'Maintenance', line: c.jobs ? `${c.jobs} jobs${c.jobsOverdue ? ` · ${c.jobsOverdue} overdue` : ''}${s.yearlyMaintenance ? ` · about ${pounds(s.yearlyMaintenance)} a year` : ''}` : 'Boiler service, gutters, alarms' },
    { to: '/house/mortgage', icon: <Landmark size={22} />, title: 'Mortgage', line: s.mortgage?.ltv != null ? `Loan-to-value ${s.mortgage.ltv}%` : 'Balance, rate and when the fix ends' },
    { to: '/house/utilities', icon: <Zap size={22} />, title: 'Bills and meters', line: c.utilities || c.meters ? `${c.utilities} providers · ${c.meters} meters` : 'Suppliers, account numbers, readings' },
    { to: '/house/contacts', icon: <Users size={22} />, title: 'Trusted tradespeople', line: c.contacts ? `${c.contacts} saved` : 'The plumber you would ring again' },
    { to: '/house/projects', icon: <Hammer size={22} />, title: 'Projects', line: c.projectsActive ? `${c.projectsActive} on the go` : 'Improvements, quotes and budgets' },
    { to: '/house/emergency', icon: <Siren size={22} />, title: 'Emergency', line: 'Who to ring, and where the stopcock is' },
  ];
  return (
    <div className="house-links">
      {links.map((l) => (
        <Link key={l.to} to={l.to} className="house-linkcard">
          <span className="house-linkcard__icon">{l.icon}</span>
          <span className="house-linkcard__text">
            <strong>{l.title}</strong>
            <span>{l.line}</span>
          </span>
          <ChevronRight size={20} aria-hidden className="house-chevron" />
        </Link>
      ))}
    </div>
  );
}

/** /house — what needs attention, the headline facts, and a way into each section. */
export function OverviewPage() {
  const query = useSummary();
  const { run } = useAct();
  const s = query.data;

  return (
    <HousePage title="Our home" subtitle="The house, what is in it and what it needs">
      {query.isPending ? (
        <LoadingBlock label="Loading your home…" />
      ) : query.isError || !s ? (
        <LoadError what="your home" error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <>
          <section aria-label="Needs attention" className="house-section">
            <SectionTitle>Needs attention</SectionTitle>
            <Attention items={s.attention} />
          </section>

          {s.moving && (
            <section aria-label="Moving house" className="house-section">
              <SectionTitle>Moving house</SectionTitle>
              <MovingCard moving={s.moving} />
            </section>
          )}

          {/* While a move is under way its plan does this job; "Getting settled" comes back when the family moves in. */}
          {!s.moving && <GettingSettled dismissed={s.checklist.dismissed} />}

          <section aria-label="At a glance" className="house-section">
            <SectionTitle>At a glance</SectionTitle>
            <KeyFacts s={s} />
          </section>

          <section aria-label="Sections" className="house-section">
            <SectionTitle>Everything about the house</SectionTitle>
            <SectionLinks s={s} />
            {!s.moving && <MovingCard moving={null} />}
          </section>

          {s.checklist.dismissed && !s.moving && (
            <button type="button" className="house-toggle" onClick={() => void run(() => houseApi.patchSettings({ checklistDismissed: false }))}>
              <ChevronRight size={18} aria-hidden />
              Bring back the “Getting settled” checklist ({s.checklist.done} of {s.checklist.total} done)
            </button>
          )}
        </>
      )}
    </HousePage>
  );
}
