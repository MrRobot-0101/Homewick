import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import clsx from 'clsx';
import { Archive, ArchiveRestore, Check, ChevronLeft, Pencil, RefreshCw, Trash2, Zap } from 'lucide-react';
import { ApiRequestError } from '../../lib/api';
import { useMemberMap } from '../../lib/hooks';
import { Avatar, Button, Card, EmptyState, LoadingBlock, Page, SectionTitle, confirmDialog, toast, toastError } from '../../ui';
import { useDeleteRenewal, useRenewal, useUpdateRenewal } from './api';
import { dateLabel, dueLabel, leadLabel, longDate, money, priceLine, repeatLabel, savingShort } from './format';
import { InBudget } from './InBudget';
import { isOfficialKind, kindMeta } from './kinds';
import { KindIcon, LinkList, LoadError, StagePill } from './parts';
import { RenewalEditor, type EditorTarget } from './RenewalEditor';
import { RenewedSheet } from './RenewedSheet';

const BackLink = () => (
  <Link to="/renewals" className="rnw-back">
    <ChevronLeft size={18} aria-hidden /> Renewals
  </Link>
);

/** /renewals/:id — everything about one renewal, its price history, and the way out (archive, delete). */
export function DetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const members = useMemberMap();
  const query = useRenewal(id);
  const update = useUpdateRenewal();
  const remove = useDeleteRenewal();
  const [editor, setEditor] = useState<EditorTarget | null>(null);
  const [renewing, setRenewing] = useState(false);

  const r = query.data;
  if (!r) {
    const missing = query.error instanceof ApiRequestError && query.error.status === 404;
    return (
      <Page className="rnw">
        <BackLink />
        {query.isPending ? (
          <LoadingBlock />
        ) : missing ? (
          <EmptyState icon="🗓️" title="That renewal isn't here any more" body="It may have been deleted." action={<Button onClick={() => navigate('/renewals')}>Back to renewals</Button>} />
        ) : (
          <LoadError what="this renewal" error={query.error} onRetry={() => void query.refetch()} />
        )}
      </Page>
    );
  }

  const meta = kindMeta(r.kind);
  const price = priceLine(r);
  const keepers = r.memberIds.map((memberId) => members.get(memberId)).filter((m) => m !== undefined);

  const setArchived = (archived: boolean) =>
    update.mutate({ id: r.id, patch: { archived } }, { onSuccess: () => toast(archived ? 'Archived — no more reminders for this one' : 'Back on the list', 'success'), onError: toastError });

  const del = async () => {
    const ok = await confirmDialog({
      title: `Delete ${r.title}?`,
      body: r.history.length ? 'Its price history goes too. If you just want it out of the way, archive it instead.' : 'This removes it and its reminders for good.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    remove.mutate(r.id, { onSuccess: () => toast('Deleted') });
    navigate('/renewals', { replace: true });
  };

  return (
    <Page className="rnw rnw-detail">
      <BackLink />

      <Card className={clsx('rnw-hero', `rnw-hero--${r.archived ? 'archived' : r.stage}`)}>
        <div className="rnw-hero__head">
          <KindIcon kind={r.kind} size="lg" />
          <div className="rnw-hero__titles">
            <h1>{r.title}</h1>
            <p className="muted">{[meta.label, r.provider].filter(Boolean).join(' · ')}</p>
          </div>
        </div>

        <div className="rnw-hero__when">
          <StagePill kind={r.kind} stage={r.stage} archived={r.archived} />
          <strong>
            <time dateTime={r.renewalDate}>{dateLabel(r.renewalDate)}</time>
          </strong>
          {!r.archived && <span className="muted">{dueLabel(r.daysLeft)}</span>}
        </div>

        {!r.archived && <p className="rnw-tip">{r.tip}</p>}

        <div className="rnw-hero__actions">
          {!r.archived && (
            <Button variant="primary" icon={<Check size={18} />} onClick={() => setRenewing(true)}>
              Mark as renewed
            </Button>
          )}
          <Button icon={<Pencil size={18} />} onClick={() => setEditor({ renewal: r })}>
            Edit
          </Button>
        </div>
      </Card>

      <div className="rnw-detail__grid">
        <div className="rnw-detail__col">
          <Card>
            <dl className="rnw-facts">
              <div>
                <dt>Costs</dt>
                <dd>{price ?? <span className="muted">Not noted yet</span>}</dd>
              </div>
              <div>
                <dt>Repeats</dt>
                <dd>
                  {repeatLabel(r.repeatMonths)}
                  {r.autoRenews && (
                    <span className="rnw-facts__note">
                      <RefreshCw size={13} aria-hidden /> renews by itself
                    </span>
                  )}
                </dd>
              </div>
              <div>
                <dt>Reminders</dt>
                <dd>
                  {r.remindDaysBefore.length ? `${r.remindDaysBefore.map(leadLabel).join(', ')} before, and on the day` : 'On the day only'}
                </dd>
              </div>
              <div>
                <dt>Looked after by</dt>
                <dd className="rnw-facts__people">
                  {keepers.length
                    ? keepers.map((m) => (
                        <span key={m.id} className="rnw-person">
                          <Avatar member={m} size={24} /> {m.name}
                        </span>
                      ))
                    : 'All the grown-ups'}
                </dd>
              </div>
              {r.notes && (
                <div className="rnw-facts__wide">
                  <dt>Notes</dt>
                  <dd className="rnw-notes">{r.notes}</dd>
                </div>
              )}
            </dl>
          </Card>

          <section aria-label="Price history">
            <SectionTitle>Price history</SectionTitle>
            {r.history.length === 0 ? (
              <p className="rnw-quiet">Nothing yet. Each time you mark it as renewed, Homewick keeps what you paid so you can see how the price moves.</p>
            ) : (
              <Card padded={false}>
                <ol className="rnw-history">
                  {r.history.map((h) => {
                    const change = savingShort(h, r.currency);
                    return (
                      <li key={h.id}>
                        <span className="rnw-history__when">
                          <strong>{longDate(h.date)}</strong>
                          <span>{h.provider || 'Provider not noted'}</span>
                        </span>
                        <span className="rnw-history__price">
                          <strong className="tabular">{h.price === null ? '—' : money(h.price, r.currency)}</strong>
                          {change && <span className={clsx('rnw-delta', `rnw-delta--${change.tone}`)}>{change.text}</span>}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              </Card>
            )}
          </section>
        </div>

        <div className="rnw-detail__col">
          <InBudget renewal={r} />

          {(r.compareLinks.length > 0 || r.kind === 'energy') && (
            <section aria-label="Where to go">
              <SectionTitle>{isOfficialKind(r.kind) ? 'Useful links' : 'Where to compare'}</SectionTitle>
              {r.kind === 'energy' && (
                <Link to="/renewals/energy" className="rnw-inline-link">
                  <Zap size={18} aria-hidden />
                  <span>
                    <strong>Energy check</strong>
                    <span>See how your tariff compares with the price cap</span>
                  </span>
                </Link>
              )}
              <LinkList links={r.compareLinks} />
              {!isOfficialKind(r.kind) && <p className="rnw-footnote">These open in a new tab. Homewick can’t fetch quotes itself.</p>}
            </section>
          )}

          <div className="rnw-danger">
            {r.archived ? (
              <Button icon={<ArchiveRestore size={18} />} onClick={() => setArchived(false)}>
                Restore
              </Button>
            ) : (
              <Button icon={<Archive size={18} />} onClick={() => setArchived(true)}>
                Archive
              </Button>
            )}
            <Button variant="ghost" icon={<Trash2 size={18} />} className="rnw-danger__delete" onClick={() => void del()}>
              Delete
            </Button>
          </div>
        </div>
      </div>

      <RenewalEditor target={editor} onClose={() => setEditor(null)} />
      <RenewedSheet renewal={renewing ? r : null} onClose={() => setRenewing(false)} />
    </Page>
  );
}
