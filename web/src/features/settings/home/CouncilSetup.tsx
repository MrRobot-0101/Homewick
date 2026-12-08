import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { ArrowLeft, ChevronRight, MapPin, RefreshCw, Search } from 'lucide-react';
import type {
  Bin,
  CouncilAddress,
  CouncilBinMappingInput,
  CouncilBinSuggestion,
  CouncilBinsStatus,
  CouncilCheckResult,
  CouncilCollection,
  CouncilConnectionInput,
  CouncilFailureReason,
  CouncilInfo,
  CouncilLookupInput,
  ID,
} from '@hearth/shared';
import { PLACEHOLDERS } from '@hearth/shared';
import { api, ApiRequestError } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { Button, Field, LoadingBlock, Modal, Select, Spinner, TextInput, toast } from '../../../ui';
import { CouncilNote } from './CouncilNote';
import { COUNCIL_KEY, useCouncilList } from './data';
import { BinSwatch, Callout, QueryError } from './parts';
import { fmtDay, plural } from './util';

/** Where to find a UPRN: the address finder run for councils by GeoPlace. */
const UPRN_FINDER = 'https://www.findmyaddress.co.uk/search';
/** How many councils the picker shows at once; typing narrows it down. */
const PICKER_LIMIT = 40;

export const typeKey = (type: string): string => type.trim().toLowerCase();

/** Each council bin with its dates, in the order the council lists them. */
export function byType(collections: readonly CouncilCollection[]): { type: string; dates: string[] }[] {
  const groups = new Map<string, { type: string; dates: string[] }>();
  for (const c of collections) {
    const key = typeKey(c.type);
    const group = groups.get(key);
    if (group) group.dates.push(c.date);
    else groups.set(key, { type: c.type, dates: [c.date] });
  }
  return [...groups.values()];
}

/** "Thu 10 Dec · Thu 24 Dec · Thu 7 Jan and 9 more" */
export function DateRun({ dates, show = 3 }: { dates: readonly string[]; show?: number }) {
  if (dates.length === 0) return <span className="muted">No dates listed at the moment</span>;
  return (
    <>
      {dates.slice(0, show).map(fmtDay).join(' · ')}
      {dates.length > show && <span className="muted"> and {dates.length - show} more</span>}
    </>
  );
}

/** What someone who looks after the server can do about a failure. Others are told who to ask. */
export function ServerHelp({ reason, isAdmin }: { reason: CouncilFailureReason; isAdmin: boolean }) {
  if (reason !== 'not_installed' && reason !== 'needs_browser' && reason !== 'browser' && reason !== 'unknown_council') return null;
  if (!isAdmin) return <p className="hs-council__help">Ask whoever looks after your Homewick server — they can switch this on.</p>;
  if (reason === 'not_installed') {
    return (
      <p className="hs-council__help">
        To switch it on, set <code>COUNCIL_BINS=1</code> in the <code>.env</code> file on the server, then rebuild Homewick with <code>docker compose up -d --build</code>. The steps are in <code>docs/INTEGRATIONS.md</code>, under “Bin days from your council”.
      </p>
    );
  }
  if (reason === 'unknown_council') {
    return (
      <p className="hs-council__help">
        Rebuild Homewick to pick up the newest helper: <code>docker compose build --no-cache</code>, then <code>docker compose up -d</code>.
      </p>
    );
  }
  return (
    <p className="hs-council__help">
      The browser helper is an optional extra. How to add it is in <code>docs/INTEGRATIONS.md</code>, under “Bin days from your council”.
    </p>
  );
}

type Blocker = 'not_installed' | 'needs_browser' | null;
const blockerFor = (council: CouncilInfo, helper: CouncilBinsStatus['helper']): Blocker =>
  council.provider !== 'helper' ? null : !helper.available ? 'not_installed' : council.needsBrowser && !helper.browser ? 'needs_browser' : null;

function CouncilTag({ council, helper }: { council: CouncilInfo; helper: CouncilBinsStatus['helper'] }) {
  if (council.provider === 'builtin') return <span className="hs-badge hs-badge--good">Works out of the box</span>;
  const blocker = blockerFor(council, helper);
  if (blocker === 'not_installed') return <span className="hs-badge">Needs the extra helper</span>;
  if (blocker === 'needs_browser') return <span className="hs-badge">Needs the browser helper</span>;
  return null;
}

/** Words to search a council by: its name, other names it goes by, and its id split into words. */
const haystack = (c: CouncilInfo): string => `${c.name} ${c.aliases.join(' ')} ${c.id.replace(/([a-z])([A-Z])/g, '$1 $2')}`.toLowerCase();

/** A council's note is left out when all it says is "find your UPRN with FindMyAddress" — the UPRN box already says that. */
function worthShowing(note: string): boolean {
  const rest = note
    .replace(/(?:you will need to use|you can find it using|use)\s*\[findmyaddress\]\([^)]*\)(?:\s*to find (?:the|your) uprn)?\.?/gi, '')
    .replace(/enter (?:the|your) uprn\.?/gi, '')
    .trim();
  return rest.length > 0;
}

type Step = 'council' | 'details' | 'bins';
type Choice = { action: 'existing'; binId: ID } | { action: 'new'; name: string } | { action: 'ignore' };
interface Form {
  postcode: string;
  houseNumber: string;
  uprn: string;
  url: string;
  addressLabel: string;
}
type FieldName = 'postcode' | 'houseNumber' | 'uprn' | 'url';
const EMPTY_FORM: Form = { postcode: '', houseNumber: '', uprn: '', url: '', addressLabel: '' };

/**
 * Set up (or change) where bin days come from: choose the council, give the
 * address, see what the council lists, and say which Hearth bin each one is.
 * Nothing is saved until the last step.
 *
 * `mode`: 'new' starts at the council picker; 'change' opens on the saved
 * details; 'review' asks the council straight away and opens on the bins.
 */
export function CouncilSetup({ status, bins, mode, onClose }: { status: CouncilBinsStatus; bins: Bin[]; mode: 'new' | 'change' | 'review'; onClose: () => void }) {
  const qc = useQueryClient();
  const { isAdmin } = useAuth();
  const councilsQ = useCouncilList(true);
  const connection = status.connection;

  const [step, setStep] = useState<Step>(mode === 'new' || !connection ? 'council' : 'details');
  const [councilId, setCouncilId] = useState<string | null>(mode === 'new' ? null : (connection?.councilId ?? null));
  const [form, setForm] = useState<Form>(
    mode !== 'new' && connection ? { postcode: connection.postcode, houseNumber: connection.houseNumber, uprn: connection.uprn, url: connection.url, addressLabel: connection.addressLabel } : EMPTY_FORM,
  );
  const [addresses, setAddresses] = useState<CouncilAddress[] | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldName, string>>>({});
  const [problem, setProblem] = useState<{ message: string; reason?: CouncilFailureReason } | null>(null);
  const [found, setFound] = useState<{ collections: CouncilCollection[]; suggestions: CouncilBinSuggestion[] } | null>(null);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [helper, setHelper] = useState(status.helper);
  useEffect(() => setHelper(status.helper), [status.helper]);

  const councils = councilsQ.data;
  const council = useMemo(() => councils?.find((c) => c.id === councilId) ?? null, [councils, councilId]);
  const blocker = council ? blockerFor(council, helper) : null;

  const set = (name: keyof Form, value: string) => {
    setForm((f) => ({ ...f, [name]: value }));
    if (name in fieldErrors) setFieldErrors((e) => ({ ...e, [name]: undefined }));
  };

  const pickCouncil = (c: CouncilInfo) => {
    if (c.id !== councilId) {
      setForm(connection && connection.councilId === c.id ? { postcode: connection.postcode, houseNumber: connection.houseNumber, uprn: connection.uprn, url: connection.url, addressLabel: connection.addressLabel } : EMPTY_FORM);
      setAddresses(null);
      setFound(null);
    }
    setCouncilId(c.id);
    setFieldErrors({});
    setProblem(null);
    setStep('details');
  };

  /** Server messages about one box arrive as "postcode: enter your postcode". */
  const showError = (err: unknown) => {
    const message = err instanceof Error ? err.message : 'Something went wrong.';
    const m = err instanceof ApiRequestError && err.status === 400 ? /^(postcode|houseNumber|uprn|url): (.+)$/s.exec(message) : null;
    if (m && !(m[1] === 'uprn' && council?.addressSearch)) {
      setFieldErrors({ [m[1] as FieldName]: m[2].charAt(0).toUpperCase() + m[2].slice(1) });
      return;
    }
    // Other "box: what is wrong" messages (a 400) lose the box name; anything else is already a plain sentence.
    const text = (m ? m[2] : err instanceof ApiRequestError && err.status === 400 ? message.replace(/^(councilId|mappings|addressLabel|createMissing)(\.[\w.]+)?: /, '') : message).trim();
    setProblem({ message: text.charAt(0).toUpperCase() + text.slice(1) });
  };

  const lookupInput = (over: Partial<Form> = {}): CouncilLookupInput => {
    const f = { ...form, ...over };
    return { councilId: councilId ?? '', postcode: f.postcode, houseNumber: f.houseNumber, uprn: f.uprn, url: f.url, addressLabel: f.addressLabel };
  };

  const check = useMutation({
    mutationFn: (input: CouncilLookupInput) => api.post<CouncilCheckResult>('/api/bins/council/check', input),
    onMutate: () => {
      setProblem(null);
      setFieldErrors({});
    },
    onSuccess: (result) => {
      if (!result.ok) {
        setProblem({ message: result.failure.message, reason: result.failure.reason });
        return;
      }
      // Start from what was decided before (same council), then what looks like a match, else a new bin.
      const earlier = new Map((connection && connection.councilId === councilId ? connection.mappings : []).map((m) => [typeKey(m.type), m]));
      const exists = (id: ID | null): id is ID => id !== null && bins.some((b) => b.id === id);
      const next: Record<string, Choice> = {};
      for (const s of result.suggestions) {
        const was = earlier.get(typeKey(s.type));
        if (was && was.binId === null) next[typeKey(s.type)] = { action: 'ignore' };
        else if (was && exists(was.binId)) next[typeKey(s.type)] = { action: 'existing', binId: was.binId };
        else if (exists(s.matchBinId)) next[typeKey(s.type)] = { action: 'existing', binId: s.matchBinId };
        else next[typeKey(s.type)] = { action: 'new', name: s.name };
      }
      setChoices(next);
      setFound({ collections: result.collections, suggestions: result.suggestions });
      setStep('bins');
    },
    onError: showError,
  });

  const findAddresses = useMutation({
    mutationFn: (postcode: string) => api.post<CouncilAddress[]>('/api/bins/council/addresses', { councilId, postcode }),
    onMutate: () => {
      setProblem(null);
      setFieldErrors({});
      setAddresses(null);
    },
    onSuccess: (list) => setAddresses(list),
    onError: showError,
  });

  const recheck = useMutation({
    mutationFn: () => api.get<CouncilBinsStatus>('/api/bins/council?recheck=1'),
    onSuccess: (fresh) => {
      qc.setQueryData(COUNCIL_KEY, fresh);
      setHelper(fresh.helper);
      if (!fresh.helper.available) toast("Still not there — the council helper isn't switched on on this server", 'info');
    },
    onError: showError,
  });

  const save = useMutation({
    mutationFn: (input: CouncilConnectionInput) => api.put<CouncilBinsStatus>('/api/bins/council', input),
    onMutate: () => setProblem(null),
    onSuccess: (fresh) => {
      qc.setQueryData(COUNCIL_KEY, fresh);
      qc.invalidateQueries({ queryKey: ['bins'] });
      toast(`Bin days now come from ${fresh.connection?.councilName ?? 'your council'}`, 'success');
      onClose();
    },
    onError: showError,
  });

  // "Choose what to do" about a bin the council has started listing: go straight to asking the council.
  const asked = useRef(false);
  useEffect(() => {
    if (mode !== 'review' || asked.current || !council || blocker) return;
    asked.current = true;
    check.mutate(lookupInput());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, council, blocker]);

  const busy = check.isPending || findAddresses.isPending || save.isPending;

  const submitDetails = (e: FormEvent) => {
    e.preventDefault();
    if (!council || blocker || busy) return;
    if (council.addressSearch) findAddresses.mutate(form.postcode);
    else check.mutate(lookupInput());
  };

  const chooseAddress = (a: CouncilAddress) => {
    if (busy) return;
    setForm((f) => ({ ...f, uprn: a.id, addressLabel: a.label }));
    check.mutate(lookupInput({ uprn: a.id, addressLabel: a.label }));
  };

  const submitBins = () => {
    if (!found || busy) return;
    const mappings: CouncilBinMappingInput[] = found.suggestions.map((s) => {
      const choice = choices[typeKey(s.type)] ?? { action: 'new', name: s.name };
      if (choice.action === 'existing') return { type: s.type, action: 'existing', binId: choice.binId };
      if (choice.action === 'ignore') return { type: s.type, action: 'ignore' };
      return { type: s.type, action: 'new', name: choice.name.trim() || s.name, color: s.color, icon: s.icon };
    });
    save.mutate({ ...lookupInput(), mappings });
  };

  const formId = 'hs-council-form';
  const title = step === 'council' ? 'Choose your council' : step === 'details' ? (council ? `${council.name}: your address` : 'Your address') : 'Match up your bins';

  const footer =
    step === 'council' ? (
      <Button variant="ghost" onClick={onClose}>
        Cancel
      </Button>
    ) : step === 'details' ? (
      <>
        <Button variant="ghost" className="hs-footer-start" icon={<ArrowLeft size={18} />} onClick={() => setStep('council')} disabled={busy}>
          Councils
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        {council && !blocker && !council.addressSearch && (
          <Button variant="primary" type="submit" form={formId} loading={check.isPending}>
            Check
          </Button>
        )}
      </>
    ) : (
      <>
        <Button variant="ghost" className="hs-footer-start" icon={<ArrowLeft size={18} />} onClick={() => setStep('details')} disabled={busy}>
          Back
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" onClick={submitBins} loading={save.isPending}>
          Save
        </Button>
      </>
    );

  let body: ReactNode;
  if (councilsQ.isPending) body = <LoadingBlock label="Loading the list of councils…" />;
  else if (councilsQ.isError || !councils) body = <QueryError error={councilsQ.error} onRetry={() => councilsQ.refetch()} what="the list of councils" />;
  else if (step === 'council' || !council) body = <CouncilPicker councils={councils} helper={helper} current={councilId} onPick={pickCouncil} />;
  else if (step === 'details') {
    const waiting = check.isPending ? `Asking ${council.name} for your bin days… this can take a minute.` : null;
    body = (
      <form id={formId} className="hs-form" onSubmit={submitDetails} noValidate>
        <div className="hs-council__chosen">
          <span className="hs-council__chosen-name">{council.name}</span>
          <CouncilTag council={council} helper={helper} />
        </div>

        {blocker === 'not_installed' && (
          <Callout
            tone="warning"
            title={`${council.name} needs the extra council helper`}
            action={
              <Button icon={<RefreshCw size={16} />} onClick={() => recheck.mutate()} loading={recheck.isPending}>
                Check again
              </Button>
            }
          >
            Homewick can look up {plural(status.builtinCouncils, 'council')} by itself, and {council.name} isn’t one of them yet. Every other council uses an extra helper, and that isn’t switched on on this server.
            <ServerHelp reason="not_installed" isAdmin={isAdmin} />
          </Callout>
        )}
        {blocker === 'needs_browser' && (
          <Callout tone="warning" title={`${council.name} needs the browser helper`}>
            {council.name}’s website only works in a full web browser, so Homewick needs its browser helper to read it — and that isn’t set up on this server.
            <ServerHelp reason="needs_browser" isAdmin={isAdmin} />
          </Callout>
        )}

        {!blocker && council.addressSearch && (
          <>
            <div className="hs-council__findrow">
              <Field label="Postcode" error={fieldErrors.postcode}>
                <TextInput value={form.postcode} onChange={(e) => set('postcode', e.target.value.toUpperCase())} placeholder={PLACEHOLDERS.postcode} autoComplete="postal-code" autoCapitalize="characters" spellCheck={false} maxLength={12} />
              </Field>
              <Button variant={addresses || form.uprn ? 'secondary' : 'primary'} type="submit" icon={<Search size={18} />} loading={findAddresses.isPending} disabled={check.isPending}>
                Find my address
              </Button>
            </div>

            {addresses === null && form.uprn && form.addressLabel && !findAddresses.isPending && (
              <div className="hs-council__current">
                <MapPin size={18} aria-hidden="true" />
                <span className="hs-council__current-text">
                  <span className="muted">Your address</span>
                  <strong>{form.addressLabel}</strong>
                </span>
                <Button variant="primary" onClick={() => check.mutate(lookupInput())} loading={check.isPending}>
                  Use this address
                </Button>
              </div>
            )}

            {addresses !== null && addresses.length === 0 && <Callout tone="warning">{council.name} doesn’t list any addresses for that postcode. Check it and try again.</Callout>}
            {addresses !== null && addresses.length > 0 && (
              <div className="hs-group">
                <span className="hs-group__label">Choose your address</span>
                <ul className="hs-council__addresses" aria-label="Addresses at this postcode">
                  {addresses.map((a) => {
                    const chosen = form.uprn === a.id;
                    return (
                      <li key={a.id}>
                        <button type="button" className={clsx('hs-council__address', chosen && 'is-selected')} aria-pressed={chosen} disabled={busy && !chosen} onClick={() => chooseAddress(a)}>
                          <span>{a.label}</span>
                          {chosen && check.isPending ? <Spinner size={18} /> : <ChevronRight size={18} aria-hidden="true" />}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </>
        )}

        {!blocker && !council.addressSearch && (
          <>
            {council.fields.postcode && (
              <Field label="Postcode" error={fieldErrors.postcode}>
                <TextInput value={form.postcode} onChange={(e) => set('postcode', e.target.value.toUpperCase())} placeholder={PLACEHOLDERS.postcode} autoComplete="postal-code" autoCapitalize="characters" spellCheck={false} maxLength={12} />
              </Field>
            )}
            {council.fields.houseNumber && council.fields.uprn && <p className="hs-council__either">Fill in either one of the next two — you don’t need both.</p>}
            {council.fields.houseNumber && (
              <Field label="House name or number" error={fieldErrors.houseNumber} hint="As it appears on your post, for example 12 or Rose Cottage.">
                <TextInput value={form.houseNumber} onChange={(e) => set('houseNumber', e.target.value)} autoComplete="off" maxLength={100} />
              </Field>
            )}
            {council.fields.uprn && (
              <Field
                label="UPRN"
                error={fieldErrors.uprn}
                hint={
                  <>
                    A UPRN is a number that identifies your address.{' '}
                    <a href={UPRN_FINDER} target="_blank" rel="noopener noreferrer">
                      Find yours at findmyaddress.co.uk
                    </a>{' '}
                    by typing your postcode.
                  </>
                }
              >
                <TextInput value={form.uprn} onChange={(e) => set('uprn', e.target.value)} inputMode="numeric" autoComplete="off" spellCheck={false} maxLength={20} placeholder="100012345678" />
              </Field>
            )}
            {council.fields.url && (
              <Field
                label="Web address of your bin-day page"
                error={fieldErrors.url}
                hint={
                  council.urlTemplate ? (
                    <>
                      Look up your address on {council.name}’s website, then copy the address of the page that shows your bin days. It should look like <code className="hs-council__code">{council.urlTemplate}</code>
                    </>
                  ) : (
                    `Look up your address on ${council.name}’s website, then copy the address of the page that shows your bin days.`
                  )
                }
              >
                <TextInput type="url" value={form.url} onChange={(e) => set('url', e.target.value)} inputMode="url" autoComplete="off" spellCheck={false} maxLength={2000} placeholder="https://" />
              </Field>
            )}
          </>
        )}

        {!blocker && worthShowing(council.note) && (
          <div className="hs-council__notebox">
            <span className="hs-group__label">Good to know for {council.name}</span>
            <CouncilNote text={council.note} />
          </div>
        )}

        {waiting && (
          <p className="hs-council__waiting" role="status">
            <Spinner size={18} /> {waiting}
          </p>
        )}
        {problem && (
          <Callout tone="warning" title="That didn’t work">
            {problem.message}
            {problem.reason && <ServerHelp reason={problem.reason} isAdmin={isAdmin} />}
          </Callout>
        )}
      </form>
    );
  } else {
    const groups = found ? byType(found.collections) : [];
    const datesOf = new Map(groups.map((g) => [typeKey(g.type), g.dates]));
    body = (
      <div className="hs-form">
        <p className="hs-council__lead">
          {council.name} lists {plural(groups.length, 'bin')} for {form.addressLabel || 'your address'}. Say what each one is in Homewick — you can change colours and icons afterwards.
        </p>
        <ul className="hs-council__maps">
          {(found?.suggestions ?? []).map((s) => {
            const key = typeKey(s.type);
            const choice = choices[key] ?? { action: 'new', name: s.name };
            const bin = choice.action === 'existing' ? bins.find((b) => b.id === choice.binId) : undefined;
            const value = choice.action === 'existing' ? `bin:${choice.binId}` : choice.action;
            const pick = (v: string) =>
              setChoices((c) => ({
                ...c,
                [key]: v === 'ignore' ? { action: 'ignore' } : v === 'new' ? { action: 'new', name: s.name } : { action: 'existing', binId: v.slice(4) },
              }));
            return (
              <li key={key} className={clsx('hs-council__map', choice.action === 'ignore' && 'is-ignored')}>
                <BinSwatch color={bin?.color ?? s.color} icon={bin?.icon ?? s.icon} dimmed={choice.action === 'ignore'} />
                <div className="hs-council__map-main">
                  <span className="hs-row__name">{s.type}</span>
                  <span className="hs-council__dates">
                    <DateRun dates={datesOf.get(key) ?? []} />
                  </span>
                  <Field label="In Homewick this is">
                    <Select value={value} onChange={(e) => pick(e.target.value)} aria-label={`What ${s.type} is in Homewick`}>
                      <option value="new">A new bin</option>
                      {bins.map((b) => (
                        <option key={b.id} value={`bin:${b.id}`}>
                          {b.icon} {b.name}
                          {b.active ? '' : ' (paused)'}
                        </option>
                      ))}
                      <option value="ignore">Don’t show this one</option>
                    </Select>
                  </Field>
                  {choice.action === 'new' && (
                    <Field label="Name for the new bin">
                      <TextInput value={choice.name} onChange={(e) => setChoices((c) => ({ ...c, [key]: { action: 'new', name: e.target.value } }))} placeholder={s.name} maxLength={60} />
                    </Field>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        {problem && (
          <Callout tone="warning" title="That didn’t save">
            {problem.message}
            {problem.reason && <ServerHelp reason={problem.reason} isAdmin={isAdmin} />}
          </Callout>
        )}
      </div>
    );
  }

  return (
    <Modal open onClose={onClose} title={title} size="lg" footer={footer}>
      {body}
    </Modal>
  );
}

/** Search-as-you-type list of councils: the ones that work out of the box first, then A to Z. */
function CouncilPicker({ councils, helper, current, onPick }: { councils: CouncilInfo[]; helper: CouncilBinsStatus['helper']; current: string | null; onPick: (c: CouncilInfo) => void }) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const sorted = useMemo(
    () =>
      councils
        .map((c) => ({ council: c, text: haystack(c) }))
        .sort((a, b) => Number(b.council.provider === 'builtin') - Number(a.council.provider === 'builtin') || a.council.name.localeCompare(b.council.name, 'en-GB')),
    [councils],
  );
  const matches = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return sorted;
    const first = words[0];
    return sorted
      .filter((c) => words.every((w) => c.text.includes(w)))
      .map((c, i) => ({ c, i, starts: c.council.name.toLowerCase().startsWith(first) ? 0 : 1 }))
      .sort((a, b) => Number(b.c.council.provider === 'builtin') - Number(a.c.council.provider === 'builtin') || a.starts - b.starts || a.i - b.i)
      .map((x) => x.c);
  }, [sorted, query]);
  const shown = matches.slice(0, PICKER_LIMIT);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(shown.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && shown[active]) {
      e.preventDefault();
      onPick(shown[active].council);
    }
  };

  const builtin = councils.filter((c) => c.provider === 'builtin').length;
  return (
    <div className="hs-form">
      <Field label="Which council collects your bins?" hint={`${councils.length} councils across the UK. Start typing the name of yours.`}>
        <span className="hs-council__search">
          <Search size={18} aria-hidden="true" />
          <TextInput
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Leeds, Fife, Cardiff…"
            autoComplete="off"
            spellCheck={false}
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls="hs-council-list"
            aria-activedescendant={shown[active] ? `hs-council-${shown[active].council.id}` : undefined}
          />
        </span>
      </Field>

      {!helper.available && builtin > 0 && (
        <p className="hs-council__hint">
          Councils marked <span className="hs-badge hs-badge--good">Works out of the box</span> are ready to use. The others need an extra helper that isn’t switched on on this server — choose yours to see what to do.
        </p>
      )}

      <div className="hs-council__list" id="hs-council-list" role="listbox" aria-label="Councils" ref={listRef}>
        {shown.map(({ council: c }, i) => (
          <button
            key={c.id}
            id={`hs-council-${c.id}`}
            type="button"
            role="option"
            aria-selected={c.id === current}
            data-active={i === active}
            className={clsx('hs-council__option', i === active && 'is-active', c.id === current && 'is-current')}
            onClick={() => onPick(c)}
            onMouseMove={() => setActive(i)}
          >
            <span className="hs-council__option-name">{c.name}</span>
            <CouncilTag council={c} helper={helper} />
            <ChevronRight size={18} aria-hidden="true" className="hs-row__chevron" />
          </button>
        ))}
        {shown.length === 0 && (
          <p className="hs-council__none">
            No council matches “{query.trim()}”. Try the name of your district, borough or city council — the one on your council tax bill.
          </p>
        )}
      </div>
      {matches.length > shown.length && (
        <p className="hs-council__more" aria-live="polite">
          Showing {shown.length} of {matches.length} — keep typing to narrow it down.
        </p>
      )}
    </div>
  );
}
