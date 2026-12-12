import { useCallback, useEffect, useMemo, useState } from 'react';
import { Outlet, Route, Routes, useMatch, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import clsx from 'clsx';
import { Plus } from 'lucide-react';
import type { List, ListType } from '@hearth/shared';
import { Button, EmptyState, LoadingBlock, Page, Switch } from '../../ui';
import { UndoToastHost } from '../../lib/undoToast';
import { useArchivedLists, useLists } from './data';
import { ListDetail } from './ListDetail';
import { ListFormModal } from './ListFormModal';
import { ListCard, usePreviews } from './Overview';
import { ShoppingMode } from './ShoppingMode';
import { sortLists, useMediaQuery } from './util';
import './lists.css';

const TYPES: ListType[] = ['todo', 'shopping', 'custom'];

/** Lists: to-do, shopping and anything else the family keeps track of. Mounted at /lists/*. */
export default function ListsFeature() {
  return (
    <>
      <Routes>
        <Route element={<ListsScreen />}>
          <Route index element={null} />
          <Route path=":id" element={null} />
          <Route path=":id/shop" element={null} />
        </Route>
      </Routes>
      <UndoToastHost />
    </>
  );
}

/**
 * One screen for every lists route, so nothing remounts while moving between them.
 * Phones: /lists is the overview, /lists/:id the list. From 900px up both sit side by side.
 */
function ListsScreen() {
  const { id } = useParams();
  const shopping = Boolean(useMatch('/lists/:id/shop'));
  const desktop = useMediaQuery('(min-width: 900px)');
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const lists = useLists();
  const [showArchived, setShowArchived] = useState(false);
  const archived = useArchivedLists(showArchived);
  const [creating, setCreating] = useState(false);

  const active = useMemo(() => sortLists(lists.data ?? []), [lists.data]);
  const archivedLists = useMemo(() => sortLists(archived.data ?? []), [archived.data]);
  const previews = usePreviews(active, !desktop && !id);

  // Deep link (home-screen shortcut, notifications): /lists?type=shopping opens the first shopping list.
  const wanted = params.get('type');
  const wantedType = !id && wanted && (TYPES as string[]).includes(wanted) ? (wanted as ListType) : null;
  const loaded = Boolean(lists.data);
  const wantedId = wantedType ? active.find((l) => l.type === wantedType)?.id : undefined;
  useEffect(() => {
    if (!wantedType || !loaded) return;
    navigate(wantedId ? `/lists/${wantedId}` : '/lists', { replace: true });
  }, [wantedType, wantedId, loaded, navigate]);

  const selectedId = id ?? (desktop && !wantedType ? active[0]?.id : undefined);
  const closeShopping = useCallback(() => navigate(`/lists/${id}`, { replace: true }), [navigate, id]);
  const onCreated = useCallback((list: List) => navigate(`/lists/${list.id}`), [navigate]);

  const newButton = (
    <Button variant="primary" icon={<Plus size={18} />} onClick={() => setCreating(true)}>
      New list
    </Button>
  );

  const left = active.reduce((n, l) => n + l.openCount, 0);
  const subtitle = lists.data ? (active.length === 0 ? 'Nothing here yet' : `${active.length === 1 ? '1 list' : `${active.length} lists`} · ${left === 0 ? 'nothing left to do' : `${left} ${left === 1 ? 'thing' : 'things'} left`}`) : undefined;

  const overview = (
    <div className="lists-overview">
      {lists.isPending ? (
        <LoadingBlock label="Fetching your lists…" />
      ) : lists.isError && !lists.data ? (
        <EmptyState
          icon="🌧️"
          title="Couldn't load your lists"
          body={lists.error instanceof Error ? lists.error.message : 'Something went wrong.'}
          action={
            <Button onClick={() => lists.refetch()} loading={lists.isFetching}>
              Try again
            </Button>
          }
        />
      ) : active.length === 0 ? (
        <EmptyState icon="🗒️" title="No lists yet" body="Start one for the big shop, the weekend jobs or the holiday packing." action={newButton} />
      ) : (
        <div className="lists-cards">
          {active.map((l) => (
            <ListCard key={l.id} list={l} compact={desktop} selected={desktop && l.id === selectedId} preview={previews.get(l.id)} />
          ))}
        </div>
      )}

      {lists.data && (
        <div className="lists-archived">
          <Switch checked={showArchived} onChange={setShowArchived} label="Show archived" />
          {showArchived &&
            (archived.isPending ? (
              <LoadingBlock />
            ) : archived.isError && !archived.data ? (
              <p className="muted lists-archived__none">Couldn't load archived lists.</p>
            ) : archivedLists.length === 0 ? (
              <p className="muted lists-archived__none">Nothing archived.</p>
            ) : (
              <div className="lists-cards">
                {archivedLists.map((l) => (
                  <ListCard key={l.id} list={l} compact={desktop} selected={desktop && l.id === selectedId} />
                ))}
              </div>
            ))}
        </div>
      )}
    </div>
  );

  let body;
  if (wantedType && !loaded) {
    body = (
      <Page>
        <LoadingBlock label="Fetching your lists…" />
      </Page>
    );
  } else if (desktop) {
    // With no lists at all there is nothing to put on the right, so the overview takes the full width.
    const single = !selectedId;
    body = (
      <Page title="Lists" subtitle={subtitle} actions={newButton} className="lists-page">
        <div className={clsx('lists-split', single && 'lists-split--single')}>
          <aside className="lists-split__master" aria-label="All lists">
            {overview}
          </aside>
          {selectedId && (
            <section className="lists-split__detail" aria-label="Selected list">
              <ListDetail key={selectedId} listId={selectedId} showBack={false} />
            </section>
          )}
        </div>
      </Page>
    );
  } else if (selectedId) {
    body = (
      <Page className="lists-page">
        <ListDetail key={selectedId} listId={selectedId} showBack />
      </Page>
    );
  } else {
    body = (
      <Page title="Lists" subtitle={subtitle} actions={newButton} className="lists-page">
        {overview}
      </Page>
    );
  }

  return (
    <>
      {body}
      {shopping && id && <ShoppingMode listId={id} onClose={closeShopping} />}
      <ListFormModal open={creating} onClose={() => setCreating(false)} onCreated={onCreated} />
      <Outlet />
    </>
  );
}
