import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ChevronRight, Search as SearchIcon, X } from 'lucide-react';
import { format, parseISO } from 'date-fns';
import type { SearchHit, SearchResults } from '@homewick/shared';
import { api, qs } from '../../lib/api';
import { EmptyState, IconButton, Page, Spinner, TextInput, toastError } from '../../ui';
import { areaInfo } from './areaInfo';
import { useModuleEnabled } from '../../shell/areas';
import { hitVisible } from './hitVisible';
import './search.css';

const DEBOUNCE_MS = 250;

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

const shortDate = (d: string) => {
  const date = parseISO(d);
  return format(date, date.getFullYear() === new Date().getFullYear() ? 'EEE d MMM' : 'd MMM yyyy');
};

/** /search: one box that looks through every area this person can see. */
export default function SearchPage() {
  const [params, setParams] = useSearchParams();
  const [text, setText] = useState(params.get('q') ?? '');
  const term = useDebounced(text.trim(), DEBOUNCE_MS);
  const input = useRef<HTMLInputElement>(null);

  // Keep the search in the address, so Back from a result comes back to it.
  useEffect(() => {
    const current = params.get('q') ?? '';
    if (current !== term) setParams(term ? { q: term } : {}, { replace: true });
  }, [term, params, setParams]);

  useEffect(() => {
    document.title = 'Search · Homewick';
    input.current?.focus();
    return () => {
      document.title = 'Homewick';
    };
  }, []);

  const q = useQuery({
    queryKey: ['search', term],
    queryFn: () => api.get<SearchResults>(`/api/search${qs({ q: term })}`),
    enabled: term.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });
  useEffect(() => {
    if (q.error) toastError(q.error);
  }, [q.error]);

  const enabled = useModuleEnabled();
  // The server leaves out switched-off areas; this also drops results cached from before one was switched off.
  const allHits = term && q.data?.q === term ? q.data.hits : term ? (q.data?.hits ?? []) : [];
  const hits = useMemo(() => allHits.filter((h) => hitVisible(h, enabled)), [allHits, enabled]);
  const waiting = text.trim() !== term || (q.isFetching && q.data?.q !== term);

  // Areas in the order of their best match; results within an area keep the server's ranking.
  const groups = useMemo(() => {
    const map = new Map<string, SearchHit[]>();
    for (const h of hits) map.set(h.module, [...(map.get(h.module) ?? []), h]);
    return [...map.entries()].map(([module, list]) => ({ module, area: areaInfo(module), list }));
  }, [hits]);

  return (
    <Page title="Search" className="srch">
      <form className="srch-box" role="search" onSubmit={(e) => e.preventDefault()}>
        <SearchIcon size={20} className="srch-box__icon" aria-hidden />
        <TextInput
          ref={input}
          type="search"
          inputMode="search"
          enterKeyHint="search"
          autoComplete="off"
          aria-label="Search Homewick"
          placeholder="Search events, lists, chores…"
          value={text}
          maxLength={100}
          onChange={(e) => setText(e.target.value)}
        />
        {waiting && term ? <Spinner size={18} /> : null}
        {text && (
          <IconButton
            label="Clear the search"
            size="sm"
            onClick={() => {
              setText('');
              input.current?.focus();
            }}
          >
            <X size={18} />
          </IconButton>
        )}
      </form>

      {!term ? (
        <EmptyState icon={<SearchIcon size={28} />} title="Find anything in Homewick" />
      ) : q.isLoading && !q.data ? (
        <div className="srch-loading">
          <Spinner />
        </div>
      ) : q.isError && !q.data ? (
        <EmptyState icon={<SearchIcon size={28} />} title="Search isn’t working just now" body="Check your connection and try again." />
      ) : groups.length === 0 && !waiting ? (
        <EmptyState icon={<SearchIcon size={28} />} title={`Nothing found for “${term}”`} body="Try another word." />
      ) : (
        <div className="srch-results" aria-live="polite">
          {groups.map((g) => (
            <section key={g.module} className="srch-group" aria-label={g.area.label}>
              <h2 className="srch-group__title">
                <g.area.icon size={16} aria-hidden /> {g.area.label}
              </h2>
              <ul className="srch-list">
                {g.list.map((h) => (
                  <li key={`${h.type}:${h.id}`}>
                    <Link to={h.url} className="srch-hit">
                      <span className="srch-hit__text">
                        <span className="srch-hit__title">{h.title}</span>
                        {(h.subtitle || h.date) && <span className="srch-hit__sub">{h.subtitle || (h.date ? shortDate(h.date) : '')}</span>}
                      </span>
                      <ChevronRight size={18} className="srch-hit__chev" aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </Page>
  );
}
