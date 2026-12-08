import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Globe, Heart, PenLine, Plus, Search, Sparkles } from 'lucide-react';
import type { RecipeImportResult } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { Button, Card, Checkbox, Chip, EmptyState, Field, LoadingBlock, Modal, Page, TextInput, toast, toastError } from '../../ui';
import { importRecipe, useAddStarters, useRecipes, useStarterRecipes, useSuggestions, useSuitability } from './api';
import { minutesText } from './format';
import { MealsTabs, RecipeRow, Stars } from './parts';
import { RecipeEditor } from './RecipeEditor';

function sinceText(days: number | null): string {
  if (days === null) return 'Not cooked yet';
  const weeks = Math.round(days / 7);
  return weeks >= 9 ? `Not had for ${Math.round(days / 30)} months` : `Not had for ${weeks} weeks`;
}

/** The family's recipe library. */
export function RecipesPage() {
  const { isAdult, isDisplay, me } = useAuth();
  const navigate = useNavigate();
  const recipes = useRecipes();
  const suitability = useSuitability();
  const suggestions = useSuggestions();

  const [search, setSearch] = useState('');
  const [tag, setTag] = useState<string | null>(null);
  const [favourites, setFavourites] = useState(false);
  const [menu, setMenu] = useState(false);
  const [writing, setWriting] = useState(false);
  const [starters, setStarters] = useState(false);
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState<RecipeImportResult | null>(null);

  const list = recipes.data ?? [];
  const tags = useMemo(() => {
    const count = new Map<string, number>();
    for (const r of list) for (const t of r.tags) count.set(t, (count.get(t) ?? 0) + 1);
    return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t]) => t).slice(0, 10);
  }, [list]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return list
      .filter((r) => !q || r.title.toLowerCase().includes(q) || r.description.toLowerCase().includes(q) || r.tags.some((t) => t.includes(q)))
      .filter((r) => !tag || r.tags.includes(tag))
      .filter((r) => !favourites || r.favourite || (me ? r.favouriteOf.includes(me.id) : r.favouriteOf.length > 0))
      .sort((a, b) => a.title.localeCompare(b.title));
  }, [list, search, tag, favourites, me]);

  const notLately = suggestions.data?.notLately.slice(0, 4) ?? [];
  const filtering = !!search.trim() || !!tag || favourites;

  return (
    <Page
      title="Recipes"
      subtitle={list.length ? `${list.length} in your library` : undefined}
      className="meals"
      actions={
        isAdult ? (
          <Button variant="primary" icon={<Plus size={18} />} onClick={() => setMenu(true)}>
            Add a recipe
          </Button>
        ) : undefined
      }
    >
      {!isDisplay && <MealsTabs />}

      {recipes.isLoading && <LoadingBlock label="Fetching recipes…" />}
      {recipes.isError && <EmptyState icon="📖" title="The recipes would not load" body="Check your connection and try again." action={<Button onClick={() => recipes.refetch()}>Try again</Button>} />}

      {recipes.data && list.length === 0 && (
        <EmptyState
          icon="📖"
          title="No recipes yet"
          body={isAdult ? 'Start with a dozen everyday family meals, bring one in from a website, or write your own in.' : 'Ask a grown-up to add some recipes.'}
          action={
            isAdult ? (
              <div className="meals-hint__actions">
                <Button variant="primary" icon={<Sparkles size={18} />} onClick={() => setStarters(true)}>
                  Add the starter set
                </Button>
                <Button icon={<PenLine size={18} />} onClick={() => setWriting(true)}>
                  Write one in
                </Button>
              </div>
            ) : undefined
          }
        />
      )}

      {list.length > 0 && (
        <>
          <div className="meals-filters">
            <div className="meals-search">
              <Search size={18} aria-hidden />
              <TextInput type="search" placeholder="Search recipes" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search recipes" />
            </div>
            <div className="meals-chips meals-chips--scroll">
              <Chip selected={favourites} onClick={() => setFavourites(!favourites)} icon={<Heart size={14} />}>
                Favourites
              </Chip>
              {tags.map((t) => (
                <Chip key={t} selected={tag === t} onClick={() => setTag(tag === t ? null : t)}>
                  {t}
                </Chip>
              ))}
            </div>
          </div>

          {!filtering && notLately.length > 0 && (
            <Card className="meals-lately">
              <h3>Haven’t had these in a while</h3>
              <div className="meals-lately__list">
                {notLately.map(({ recipe, daysSince }) => (
                  <RecipeRow key={recipe.id} recipe={recipe} warnings={suitability.data?.[recipe.id]} detail={<span className="meals-recipe__meta">{sinceText(daysSince)}</span>} onClick={() => navigate(`/meals/recipes/${recipe.id}`)} />
                ))}
              </div>
            </Card>
          )}

          {shown.length === 0 ? (
            <EmptyState icon="🔎" title="Nothing matches" body="Try a different word, or clear the filters." action={<Button onClick={() => { setSearch(''); setTag(null); setFavourites(false); }}>Show everything</Button>} />
          ) : (
            <div className="meals-grid">
              {shown.map((r) => (
                <RecipeRow
                  key={r.id}
                  recipe={r}
                  warnings={suitability.data?.[r.id]}
                  onClick={() => navigate(`/meals/recipes/${r.id}`)}
                  detail={r.rating ? <Stars value={r.rating} /> : undefined}
                />
              ))}
            </div>
          )}
        </>
      )}

      <Modal open={menu} onClose={() => setMenu(false)} title="Add a recipe" size="sm">
        <div className="meals-menu">
          <button type="button" onClick={() => { setMenu(false); setWriting(true); }}>
            <PenLine size={20} aria-hidden />
            <span>
              <strong>Write one in</strong>
              <span className="muted">Type the ingredients and method</span>
            </span>
          </button>
          <button type="button" onClick={() => { setMenu(false); setImporting(true); }}>
            <Globe size={20} aria-hidden />
            <span>
              <strong>Bring one in from a website</strong>
              <span className="muted">Paste the address of a recipe page</span>
            </span>
          </button>
          <button type="button" onClick={() => { setMenu(false); setStarters(true); }}>
            <Sparkles size={20} aria-hidden />
            <span>
              <strong>Starter recipes</strong>
              <span className="muted">Everyday family meals, ready to use</span>
            </span>
          </button>
        </div>
      </Modal>

      <RecipeEditor
        open={writing || !!imported}
        initial={imported?.recipe}
        notes={imported?.notes}
        onClose={() => {
          setWriting(false);
          setImported(null);
        }}
        onSaved={(r) => navigate(`/meals/recipes/${r.id}`)}
      />
      {starters && <StarterModal onClose={() => setStarters(false)} />}
      {importing && (
        <ImportModal
          onClose={() => setImporting(false)}
          onFound={(result) => {
            setImporting(false);
            setImported(result);
          }}
          onWrite={() => {
            setImporting(false);
            setWriting(true);
          }}
        />
      )}
    </Page>
  );
}

/** Paste a link; Hearth reads the recipe off the page for you to check. Nothing is saved until you say so. */
function ImportModal({ onClose, onFound, onWrite }: { onClose: () => void; onFound: (r: RecipeImportResult) => void; onWrite: () => void }) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = async () => {
    if (!url.trim()) return;
    setBusy(true);
    setError(null);
    try {
      onFound(await importRecipe(url.trim()));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Bring a recipe in from a website"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={go} disabled={!url.trim()} loading={busy}>
            Fetch the recipe
          </Button>
        </>
      }
    >
      <Field label="Address of the recipe page" hint="Works with most recipe sites. You can check and change everything before it is saved." error={error ?? undefined}>
        <TextInput type="url" inputMode="url" value={url} placeholder="https://www.example.com/recipes/lasagne" onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && go()} autoFocus />
      </Field>
      {error && (
        <Button icon={<PenLine size={18} />} onClick={onWrite}>
          Write it in by hand instead
        </Button>
      )}
    </Modal>
  );
}

/** The built-in everyday recipes: add the lot in one tap, or pick. */
function StarterModal({ onClose }: { onClose: () => void }) {
  const starters = useStarterRecipes();
  const add = useAddStarters();
  const [skip, setSkip] = useState<Set<string>>(new Set());

  const available = (starters.data ?? []).filter((s) => !s.added);
  const chosen = available.filter((s) => !skip.has(s.key));

  const submit = () =>
    add.mutate(chosen.length === available.length ? undefined : chosen.map((s) => s.key), {
      onSuccess: (added) => {
        onClose();
        toast(`${added.length} recipe${added.length === 1 ? '' : 's'} added`, 'success');
      },
      onError: toastError,
    });

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="Starter recipes"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {available.length ? 'Cancel' : 'Close'}
          </Button>
          {available.length > 0 && (
            <Button variant="primary" onClick={submit} disabled={chosen.length === 0} loading={add.isPending}>
              {chosen.length === available.length ? `Add all ${chosen.length}` : `Add ${chosen.length}`}
            </Button>
          )}
        </>
      }
    >
      <p className="muted">Simple, original family recipes to get you going. Change them however you like once they are in your library.</p>
      {starters.isLoading && <LoadingBlock />}
      {starters.data && available.length === 0 && <p className="meals-note">You already have all of the starter recipes.</p>}
      <ul className="meals-starters">
        {(starters.data ?? []).map((s) => (
          <li key={s.key} className={s.added ? 'is-added' : undefined}>
            {s.added ? (
              <>
                <span className="meals-starters__tick" aria-hidden>
                  ✓
                </span>
                <span className="meals-starters__text">
                  <strong>{s.title}</strong>
                  <span className="muted">Already in your recipes</span>
                </span>
              </>
            ) : (
              <Checkbox
                checked={!skip.has(s.key)}
                onChange={(on) =>
                  setSkip((old) => {
                    const next = new Set(old);
                    if (on) next.delete(s.key);
                    else next.add(s.key);
                    return next;
                  })
                }
                label={
                  <span className="meals-starters__text">
                    <strong>{s.title}</strong>
                    <span className="muted">
                      {minutesText(s.totalMinutes)} · serves {s.servings} · {s.description}
                    </span>
                  </span>
                }
              />
            )}
          </li>
        ))}
      </ul>
    </Modal>
  );
}
