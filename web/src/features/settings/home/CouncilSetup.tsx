import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { format, isValid, parseISO } from 'date-fns';
import { ArrowLeft, ChevronRight, MapPin, RefreshCw, Search } from 'lucide-react';
import type {
  Bin,
  CouncilAddress,
  CouncilBinMappingInput,
  CouncilBinSuggestion,
  CouncilCheckResult,
  CouncilCollection,
  CouncilConnectionInput,
  CouncilFailureReason,
  CouncilFieldSlot,
  CouncilFieldSpec,
  CouncilHosting,
  CouncilIdentifyResult,
  CouncilListItem,
  CouncilStatusPlus,
  ID,
} from '@homewick/shared';
import { normalisePostcode, PLACEHOLDERS, supportLabel } from '@homewick/shared';
import { api, ApiRequestError, isRefusal } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { useSettings } from '../../../lib/hooks';
import { Button, Field, LoadingBlock, Modal, Select, Spinner, TextInput, toast } from '../../../ui';
import { CouncilNote } from './CouncilNote';
import { COUNCIL_KEY, useCouncilList } from './data';
import {
  asksPostcodeAndHouse,
  chooseAddress,
  createRequestGate,
  editForm,
  EMPTY_FORM,
  formForCouncil,
  formFromConnection,
  hasInput,
  identifyIsFor,
  layoutFor,
  localProblems,
  lookupInput,
  offeredPostcode,
  referenceIntro,
  runGated,
  searchTargetSlot,
  type CouncilForm,
  type JourneyStep,
} from './councilForm';
import { BinSwatch, Callout, QueryError } from './parts';
import { fmtDay, plural } from './util';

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

/**
 * What someone who looks after the server can do about a failure. Others are told who to ask.
 * The instructions differ by where Homewick runs: on Homewick Cloud there is nothing to install.
 */
export function ServerHelp({ reason, isAdmin, hosting = 'self' }: { reason: CouncilFailureReason; isAdmin: boolean; hosting?: CouncilHosting }) {
  if (reason === 'restricted') {
    return <p className="hs-council__help">Homewick Cloud doesn’t reach council websites from your household’s server. Add your bin days by hand under “Your bins”.</p>;
  }
  if (reason === 'rate_limit') return <p className="hs-council__help">Homewick will try again by itself later. There’s nothing to change.</p>;
  if (reason !== 'not_installed' && reason !== 'needs_browser' && reason !== 'browser' && reason !== 'unknown_council') return null;
  if (hosting === 'cloud') {
    return <p className="hs-council__help">Homewick Cloud doesn’t run the council helper. Add your bin days by hand under “Your bins”.</p>;
  }
  if (!isAdmin) return <p className="hs-council__help">Ask whoever runs your Homewick server.</p>;
  if (reason === 'not_installed') {
    return (
      <div className="hs-council__help">
        <p>
          With Docker Compose, put <code>HOMEWICK_VARIANT=-council</code> in <code>.env</code>, then run <code>docker compose pull</code> and <code>docker compose up -d</code>.
        </p>
        <p>
          <code>COUNCIL_BINS=1</code> is only for building Homewick from its source (<code>docker build --build-arg COUNCIL_BINS=1 …</code>).
        </p>
      </div>
    );
  }
  if (reason === 'unknown_council') {
    return (
      <p className="hs-council__help">
        Update to the newest council image: <code>docker compose pull</code>, then <code>docker compose up -d</code>. Built from source? Rebuild with <code>--no-cache</code>.
      </p>
    );
  }
  return (
    <p className="hs-council__help">
      This council needs the browser helper (<code>COUNCIL_BINS_WEBDRIVER</code>). See <code>docs/INTEGRATIONS.md</code>.
    </p>
  );
}

type Blocker = 'not_installed' | 'needs_browser' | null;
const blockerFor = (council: CouncilListItem, helper: CouncilStatusPlus['helper']): Blocker =>
  council.provider !== 'helper' ? null : !helper.available ? 'not_installed' : council.needsBrowser && !helper.browser ? 'needs_browser' : null;

function CouncilTag({ council, helper }: { council: CouncilListItem; helper: CouncilStatusPlus['helper'] }) {
  if (council.provider === 'builtin') return <span className="hs-badge hs-badge--good">Works out of the box</span>;
  const blocker = blockerFor(council, helper);
  if (blocker === 'not_installed') return <span className="hs-badge">Needs the extra helper</span>;
  if (blocker === 'needs_browser') return <span className="hs-badge">Needs the browser helper</span>;
  return null;
}

/** Words to search a council by: its name, other names it goes by, and its id split into words. */
const haystack = (c: CouncilListItem): string => `${c.name} ${c.aliases.join(' ')} ${c.id.replace(/([a-z])([A-Z])/g, '$1 $2')}`.toLowerCase();

/** A council's note is left out when all it says is "find your UPRN with FindMyAddress" — the UPRN box already says that. */
function worthShowing(note: string): boolean {
  const rest = note
    .replace(/(?:you will need to use|you can find it using|use)\s*\[findmyaddress\]\([^)]*\)(?:\s*to find (?:the|your) uprn)?\.?/gi, '')
    .replace(/enter (?:the|your) uprn\.?/gi, '')
    .trim();
  return rest.length > 0;
}

const longDay = (iso: string | null): string => {
  const d = iso ? parseISO(iso) : null;
  return d && isValid(d) ? format(d, 'd MMM yyyy') : '';
};

type Step = JourneyStep;
type Choice = { action: 'existing'; binId: ID } | { action: 'new'; name: string } | { action: 'ignore' };

/** One box of the details form: the council's own label, its hint and its finder links. */
function FieldHint({ field }: { field: CouncilFieldSpec }) {
  if (!field.hint && !field.help?.length) return null;
  return (
    <>
      {field.hint}
      {field.help?.map((h) => (
        <span key={h.url} className="hs-council__finder">
          <a href={h.url} target="_blank" rel="noopener noreferrer">
            {h.label}
          </a>
        </span>
      ))}
    </>
  );
}

/**
 * Set up (or change) where bin days come from, in this order: choose the council; give the postcode (the household's
 * own, if an adult taps to use it, or any other); choose the property when this council allows it; check what the
 * council actually lists; confirm and say which Homewick bin each one is. Nothing is saved until the last step, and
 * bins can always be added by hand instead.
 *
 * `mode`: 'new' starts at the council picker; 'change' opens on the saved details; 'review' asks the council straight
 * away and opens on the bins.
 */
export function CouncilSetup({ status, bins, mode, onClose, onManual }: { status: CouncilStatusPlus; bins: Bin[]; mode: 'new' | 'change' | 'review'; onClose: () => void; onManual?: () => void }) {
  const qc = useQueryClient();
  const { isAdmin } = useAuth();
  const household = useSettings();
  const councilsQ = useCouncilList(true);
  const connection = status.connection;
  const hosting = status.hosting ?? 'self';
  // Late replies (the household changed council or typed something else meanwhile) are recognised and dropped.
  const gate = useRef(createRequestGate()).current;

  const [step, setStep] = useState<Step>(mode === 'new' || !connection ? 'postcode' : 'details');
  // The postcode the household typed on the first step, the council it was matched to, and whether it was carried into the form.
  const [postcode, setPostcode] = useState('');
  const [carried, setCarried] = useState(false);
  const [identified, setIdentified] = useState<CouncilIdentifyResult | null>(null);
  const [councilId, setCouncilId] = useState<string | null>(mode === 'new' ? null : (connection?.councilId ?? null));
  const [form, setForm] = useState<CouncilForm>(mode !== 'new' ? formFromConnection(connection, connection?.councilId ?? null) : EMPTY_FORM);
  const [addresses, setAddresses] = useState<CouncilAddress[] | null>(null);
  const [typeItMyself, setTypeItMyself] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<CouncilFieldSlot, string>>>({});
  const [problem, setProblem] = useState<{ message: string; reason?: CouncilFailureReason } | null>(null);
  const [found, setFound] = useState<{ collections: CouncilCollection[]; suggestions: CouncilBinSuggestion[] } | null>(null);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [helper, setHelper] = useState(status.helper);
  useEffect(() => setHelper(status.helper), [status.helper]);

  const councils = councilsQ.data;
  const council = useMemo(() => councils?.find((c) => c.id === councilId) ?? null, [councils, councilId]);
  const blocker = council ? blockerFor(council, helper) : null;
  const cap = council?.capability ?? null;
  const targetSlot = cap ? searchTargetSlot(cap) : null;
  const searching = Boolean(council?.addressSearch) && !typeItMyself;

  /** Anything shown for the old details, and any reply still on its way, no longer applies. */
  const dropPending = (opts: { addresses?: boolean } = {}) => {
    gate.cancel();
    check.reset();
    findAddresses.reset();
    identify.reset();
    setFound(null);
    setProblem(null);
    if (opts.addresses) setAddresses(null);
  };

  const set = (slot: CouncilFieldSlot, value: string) => {
    if (!cap) return;
    const edit = editForm(cap, form, slot, value);
    setForm(edit.form);
    if (edit.clearResults) dropPending({ addresses: edit.clearAddresses });
    if (fieldErrors[slot]) setFieldErrors((e) => ({ ...e, [slot]: undefined }));
  };

  const pickCouncil = (c: CouncilListItem) => {
    const next = formForCouncil({ councilId, form }, c.id, connection);
    if (next.reset) {
      setForm(next.form);
      dropPending({ addresses: true });
      setTypeItMyself(false);
    }
    setCouncilId(c.id);
    setFieldErrors({});
    setProblem(null);
    setStep('details');
    // The postcode is carried over: it fills the council's own postcode box, and starts the address list where there is one.
    const pc = normalisePostcode(postcode);
    const hasList = c.addressSearch && blockerFor(c, helper) === null;
    setCarried(Boolean(pc) && (hasList || c.capability.fields.some((f) => f.slot === 'postcode')));
    if (pc) {
      const base = next.reset ? next.form : form;
      setForm({ ...base, postcode: pc });
      if (hasList && (next.reset || addresses === null)) findAddresses.mutate({ councilId: c.id, postcode: pc });
    }
  };

  /** Typing a different postcode: the council found, the addresses, the chosen address and any results no longer apply. */
  const changePostcode = (value: string) => {
    setPostcode(value);
    setIdentified(null);
    setCarried(false);
    dropPending({ addresses: true });
    setFieldErrors({});
    if (cap) setForm(editForm(cap, form, 'postcode', value).form);
    else setForm((f) => ({ ...f, postcode: value }));
  };

  /** Server messages about one box arrive as "postcode: enter your postcode". */
  const showError = (err: unknown) => {
    const message = err instanceof Error ? err.message : 'Something went wrong.';
    const m = err instanceof ApiRequestError && err.status === 400 ? /^(postcode|houseNumber|uprn|url): (.+)$/s.exec(message) : null;
    if (m && !(m[1] === targetSlot && searching)) {
      setFieldErrors({ [m[1] as CouncilFieldSlot]: m[2].charAt(0).toUpperCase() + m[2].slice(1) });
      return;
    }
    // Other "box: what is wrong" messages (a 400) lose the box name; anything else is already a plain sentence.
    const text = (m ? m[2] : err instanceof ApiRequestError && err.status === 400 ? message.replace(/^(councilId|mappings|addressLabel|createMissing)(\.[\w.]+)?: /, '') : message).trim();
    setProblem({ message: text.charAt(0).toUpperCase() + text.slice(1) });
  };

  const input = (over: Partial<CouncilForm> = {}) => lookupInput(council as CouncilListItem, { ...form, ...over });

  const check = useMutation({
    mutationFn: (body: ReturnType<typeof lookupInput>) => runGated(gate, () => api.post<CouncilCheckResult>('/api/bins/council/check', body)),
    onMutate: () => {
      setProblem(null);
      setFieldErrors({});
    },
    onSuccess: (reply) => {
      if (reply.stale) return;
      if (!reply.ok) return showError(reply.error);
      const result = reply.value;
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
  });

  const identify = useMutation({
    mutationFn: (pc: string) => runGated(gate, () => api.post<CouncilIdentifyResult>('/api/bins/council/identify', { postcode: pc })),
    onMutate: () => {
      setProblem(null);
      setFieldErrors({});
      setIdentified(null);
    },
    onSuccess: (reply) => {
      if (reply.stale) return;
      if (!reply.ok) return showError(reply.error);
      setIdentified(reply.value);
      setStep('confirm');
    },
  });

  const findAddresses = useMutation({
    mutationFn: (v: { councilId: string; postcode: string }) => runGated(gate, () => api.post<CouncilAddress[]>('/api/bins/council/addresses', v)),
    onMutate: () => {
      setProblem(null);
      setFieldErrors({});
      setAddresses(null);
    },
    onSuccess: (reply) => {
      if (reply.stale) return;
      if (!reply.ok) return showError(reply.error);
      setAddresses(reply.value);
    },
  });

  const recheck = useMutation({
    mutationFn: () => api.get<CouncilStatusPlus>('/api/bins/council?recheck=1'),
    onSuccess: (fresh) => {
      qc.setQueryData(COUNCIL_KEY, fresh);
      setHelper(fresh.helper);
      if (!fresh.helper.available) toast("Still not there — the council helper isn't switched on on this server", 'info');
    },
    onError: showError,
  });

  const save = useMutation({
    mutationFn: (body: CouncilConnectionInput) => api.put<CouncilStatusPlus>('/api/bins/council', body),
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
    check.mutate(input());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, council, blocker]);

  const busy = check.isPending || findAddresses.isPending || save.isPending || identify.isPending;

  const submitDetails = (e: FormEvent) => {
    e.preventDefault();
    if (!council || !cap || blocker || busy) return;
    if (searching && !(targetSlot && form[targetSlot])) {
      if (!form.postcode.trim()) return setFieldErrors({ postcode: 'Enter your postcode' });
      return findAddresses.mutate({ councilId: council.id, postcode: form.postcode });
    }
    const problems = localProblems(council, form);
    if (problems) return setFieldErrors(problems);
    check.mutate(input());
  };

  const chooseFromList = (a: CouncilAddress) => {
    if (busy || !cap || !council) return;
    const next = chooseAddress(cap, form, a);
    setForm(next);
    check.mutate(lookupInput(council, next));
  };

  const submitBins = () => {
    if (!found || !council || busy) return;
    const mappings: CouncilBinMappingInput[] = found.suggestions.map((s) => {
      const choice = choices[typeKey(s.type)] ?? { action: 'new', name: s.name };
      if (choice.action === 'existing') return { type: s.type, action: 'existing', binId: choice.binId };
      if (choice.action === 'ignore') return { type: s.type, action: 'ignore' };
      return { type: s.type, action: 'new', name: choice.name.trim() || s.name, color: s.color, icon: s.icon };
    });
    save.mutate({ ...input(), mappings });
  };

  const formId = 'hs-council-form';
  const title = step === 'postcode' ? 'Find your council' : step === 'confirm' ? 'Your council' : step === 'council' ? 'Choose your council' : step === 'details' ? (council ? `${council.name}: your property` : 'Your property') : 'Check the dates and match up your bins';

  const showCheck = council && cap && !blocker && !searching;
  const footer =
    step === 'postcode' ? (
      <>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" type="submit" form="hs-postcode-form" loading={identify.isPending} disabled={postcode.trim() === ''}>
          Find my council
        </Button>
      </>
    ) : step === 'confirm' ? (
      <>
        <Button variant="ghost" className="hs-footer-start" icon={<ArrowLeft size={18} />} onClick={() => setStep('postcode')}>
          Postcode
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </>
    ) : step === 'council' ? (
      <>
        {mode === 'new' && (
          <Button variant="ghost" className="hs-footer-start" icon={<ArrowLeft size={18} />} onClick={() => setStep('postcode')}>
            Postcode
          </Button>
        )}
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </>
    ) : step === 'details' ? (
      <>
        <Button variant="ghost" className="hs-footer-start" icon={<ArrowLeft size={18} />} onClick={() => setStep(identified ? 'confirm' : 'council')} disabled={busy}>
          Back
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        {showCheck && (
          <Button variant="primary" type="submit" form={formId} loading={check.isPending} disabled={!hasInput(cap, carried ? { ...form, postcode: '' } : form)}>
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

  /** Always on offer: bins by hand need no council, no helper and no Plus. */
  const manualOffer = onManual && (
    <p className="hs-council__manual">
      Not for you? <button type="button" className="hs-council__linkbutton" onClick={() => { onClose(); onManual(); }}>Add your bins by hand instead</button>
    </p>
  );

  const renderField = (f: CouncilFieldSpec) => {
    const common = { value: form[f.slot], onChange: (e: { target: { value: string } }) => set(f.slot, f.slot === 'postcode' ? e.target.value.toUpperCase() : e.target.value) };
    const offer = f.slot === 'postcode' ? offeredPostcode(household?.postcode, form.postcode) : null;
    return (
      <div key={f.key} className="hs-council__fieldwrap">
        <Field label={f.label} error={fieldErrors[f.slot]} hint={<FieldHint field={f} />}>
          {f.slot === 'postcode' ? (
            <TextInput {...common} placeholder={PLACEHOLDERS.postcode} autoComplete="postal-code" autoCapitalize="characters" spellCheck={false} maxLength={12} />
          ) : f.slot === 'url' ? (
            <TextInput {...common} type="url" inputMode="url" autoComplete="off" spellCheck={false} maxLength={2000} placeholder="https://" />
          ) : f.kind === 'house' ? (
            <TextInput {...common} autoComplete="off" maxLength={100} />
          ) : (
            <TextInput {...common} inputMode="numeric" autoComplete="off" spellCheck={false} maxLength={20} placeholder={f.placeholder} />
          )}
        </Field>
        {offer && (
          <Button variant="ghost" className="hs-council__usesaved" onClick={() => set('postcode', offer)}>
            Use my household postcode ({offer})
          </Button>
        )}
      </div>
    );
  };

  let body: ReactNode;
  if (councilsQ.isPending) body = <LoadingBlock label="Loading the list of councils…" />;
  else if (!councils || isRefusal(councilsQ.error)) body = <QueryError error={councilsQ.error} onRetry={() => councilsQ.refetch()} what="the list of councils" />;
  else if (step === 'postcode') {
    const offer = offeredPostcode(household?.postcode, postcode);
    body = (
      <form id="hs-postcode-form" className="hs-form" noValidate onSubmit={(e) => {
        e.preventDefault();
        const pc = normalisePostcode(postcode);
        if (!pc) return setFieldErrors({ postcode: postcode.trim() ? 'That doesn’t look like a UK postcode' : 'Enter your postcode' });
        if (identifyIsFor(identified, postcode)) return setStep('confirm');
        identify.mutate(pc);
      }}>
        <p className="hs-council__lead">Type the postcode of the home whose bins you want. Homewick works out which council collects them. Nothing is looked up until you press the button.</p>
        <Field label="Postcode" error={fieldErrors.postcode}>
          <TextInput
            value={postcode}
            onChange={(e) => changePostcode(e.target.value.toUpperCase())}
            placeholder={PLACEHOLDERS.postcode}
            autoComplete="postal-code"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={12}
            autoFocus
          />
        </Field>
        {offer && (
          <Button variant="ghost" className="hs-council__usesaved" onClick={() => changePostcode(offer)}>
            Use our household postcode ({offer})
          </Button>
        )}
        {identify.isPending && (
          <p className="hs-council__waiting" role="status">
            <Spinner size={18} /> Finding your council…
          </p>
        )}
        {problem && <Callout tone="warning" title="That didn’t work">{problem.message}</Callout>}
        <Button variant="ghost" onClick={() => setStep('council')} disabled={identify.isPending}>
          I’ll choose my council from the list
        </Button>
        {manualOffer}
      </form>
    );
  } else if (step === 'confirm' && identified) {
    const options = identified.councils.map((r) => councils.find((c) => c.id === r.id)).filter((c): c is CouncilListItem => Boolean(c));
    body = (
      <div className="hs-form">
        <p className="hs-council__postcodeline">
          <span className="muted">Postcode</span> <strong>{identified.postcode}</strong>{' '}
          <button type="button" className="hs-council__linkbutton" onClick={() => setStep('postcode')}>
            Change
          </button>
        </p>
        {options.length > 0 ? (
          <>
            <p className="hs-council__lead">{options.length === 1 ? `That postcode is in ${identified.areaName || options[0].name}. Is ${options[0].name} your council?` : identified.message}</p>
            <ul className="hs-council__addresses" aria-label="Councils for this postcode">
              {options.map((c) => (
                <li key={c.id}>
                  <button type="button" className="hs-council__address" onClick={() => pickCouncil(c)}>
                    <span>{options.length === 1 ? `Yes, ${c.name}` : c.name}</span>
                    <ChevronRight size={18} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <Callout tone="warning">{identified.message}</Callout>
        )}
        <Button variant="ghost" onClick={() => setStep('council')}>
          {options.length > 0 ? 'No, choose a different council' : 'Choose my council from the list'}
        </Button>
        {manualOffer}
      </div>
    );
  } else if (step === 'council' || !council || !cap) body = (
    <>
      <CouncilPicker councils={councils} helper={helper} current={councilId} onPick={pickCouncil} />
      {manualOffer}
    </>
  );
  else if (step === 'details') {
    const waiting = check.isPending ? `Asking ${council.name}…` : null;
    const layout = layoutFor(cap);
    const reviewed = cap.review.level === 'reviewed';
    body = (
      <form id={formId} className="hs-form" onSubmit={submitDetails} noValidate>
        <div className="hs-council__chosen">
          <span className="hs-council__chosen-name">{council.name}</span>
          <CouncilTag council={council} helper={helper} />
        </div>

        {blocker === 'not_installed' && (
          <Callout
            tone="warning"
            title={hosting === 'cloud' ? `${council.name} can't be asked from Homewick Cloud` : `${council.name} needs the extra council helper`}
            action={
              hosting === 'cloud' ? undefined : (
                <Button icon={<RefreshCw size={16} />} onClick={() => recheck.mutate()} loading={recheck.isPending}>
                  Check again
                </Button>
              )
            }
          >
            <ServerHelp reason={hosting === 'cloud' ? 'restricted' : 'not_installed'} isAdmin={isAdmin} hosting={hosting} />
          </Callout>
        )}
        {blocker === 'needs_browser' && (
          <Callout tone="warning" title={`${council.name} needs the browser helper`}>
            <ServerHelp reason="needs_browser" isAdmin={isAdmin} hosting={hosting} />
          </Callout>
        )}

        {!blocker && searching && (
          <>
            {carried && normalisePostcode(form.postcode) ? (
              <p className="hs-council__postcodeline">
                <span className="muted">Postcode</span> <strong>{normalisePostcode(form.postcode)}</strong>{' '}
                <button type="button" className="hs-council__linkbutton" onClick={() => setStep('postcode')} disabled={busy}>
                  Change
                </button>
              </p>
            ) : (
              <div className="hs-council__findrow">
                <Field label="Postcode" error={fieldErrors.postcode}>
                  <TextInput
                    value={form.postcode}
                    onChange={(e) => changePostcode(e.target.value.toUpperCase())}
                    placeholder={PLACEHOLDERS.postcode}
                    autoComplete="postal-code"
                    autoCapitalize="characters"
                    spellCheck={false}
                    maxLength={12}
                  />
                </Field>
                <Button variant={addresses || (targetSlot && form[targetSlot]) ? 'secondary' : 'primary'} type="submit" icon={<Search size={18} />} loading={findAddresses.isPending} disabled={check.isPending}>
                  Find my address
                </Button>
              </div>
            )}

            {findAddresses.isPending && (
              <p className="hs-council__waiting" role="status">
                <Spinner size={18} /> Looking up the addresses…
              </p>
            )}

            {addresses === null && targetSlot && form[targetSlot] && form.addressLabel && !findAddresses.isPending && (
              <div className="hs-council__current">
                <MapPin size={18} aria-hidden="true" />
                <span className="hs-council__current-text">
                  <span className="muted">Your property</span>
                  <strong>{form.addressLabel}</strong>
                </span>
                <Button variant="primary" onClick={() => check.mutate(input())} loading={check.isPending}>
                  Use this one
                </Button>
              </div>
            )}

            {addresses !== null && addresses.length === 0 && <Callout tone="warning">No addresses found for that postcode. You can add your address details yourself instead.</Callout>}
            {addresses !== null && addresses.length > 0 && (
              <div className="hs-group">
                <span className="hs-group__label">{addresses.length > 1 ? 'Choose your address: Homewick won’t pick one for you' : 'Is this your address?'}</span>
                <ul className="hs-council__addresses" aria-label="Addresses at this postcode">
                  {addresses.map((a) => {
                    const chosen = Boolean(targetSlot) && form[targetSlot as CouncilFieldSlot] === a.id;
                    return (
                      <li key={a.id}>
                        <button type="button" className={clsx('hs-council__address', chosen && 'is-selected')} aria-pressed={chosen} disabled={busy && !chosen} onClick={() => chooseFromList(a)}>
                          <span>{a.label}</span>
                          {chosen && check.isPending ? <Spinner size={18} /> : <ChevronRight size={18} aria-hidden="true" />}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            <Button
              variant="ghost"
              onClick={() => {
                // Nothing picked from the list carries over into the by-hand form.
                dropPending();
                setForm((f) => ({ ...f, ...(targetSlot ? { [targetSlot]: '' } : {}), addressLabel: '' }));
                setTypeItMyself(true);
              }}
              disabled={busy}
            >
              My address isn’t listed
            </Button>
          </>
        )}

        {!blocker && !searching && (
          <>
            {council.addressSearch && typeItMyself && (
              <Button variant="ghost" onClick={() => { setTypeItMyself(false); const pc = normalisePostcode(form.postcode); if (pc) findAddresses.mutate({ councilId: council.id, postcode: pc }); }} disabled={busy}>
                Choose from the address list instead
              </Button>
            )}
            {referenceIntro(cap) && <p className="hs-council__note">{referenceIntro(cap)}</p>}
            {asksPostcodeAndHouse(cap) && carried && normalisePostcode(form.postcode) && (
              <p className="hs-council__postcodeline">
                <span className="muted">Postcode</span> <strong>{normalisePostcode(form.postcode)}</strong>{' '}
                <button type="button" className="hs-council__linkbutton" onClick={() => setStep('postcode')} disabled={busy}>
                  Change
                </button>
              </p>
            )}
            {layout.required.filter((f) => !(f.slot === 'postcode' && asksPostcodeAndHouse(cap) && carried && normalisePostcode(form.postcode))).map(renderField)}
            {layout.alternatives.length > 0 && (
              <p className="hs-council__either">{layout.alternatives.length === 2 ? 'Fill in one of the next two.' : 'Fill in one of these.'}</p>
            )}
            {layout.alternatives.map(renderField)}
          </>
        )}

        {!blocker && (
          <div className="hs-council__notebox">
            <span className="hs-group__label">Good to know for {council.name}</span>
            {searching ? (
              <p className="hs-council__note">Look at a date or two against {council.name}’s own bin calendar before you save.</p>
            ) : reviewed ? (
              <ul className="hs-council__cautions">
                {cap.cautions.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            ) : (
              <>
                {worthShowing(council.note) && <CouncilNote text={council.note} />}
                {cap.cautions.map((c) => (
                  <p key={c} className="hs-council__note">
                    {c}
                  </p>
                ))}
              </>
            )}
            <p className="hs-council__reviewline">
              {supportLabel(cap.support)}
              {reviewed && cap.review.reviewedOn ? ` · Details reviewed ${longDay(cap.review.reviewedOn)}` : ''}
            </p>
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
            {problem.reason && <ServerHelp reason={problem.reason} isAdmin={isAdmin} hosting={hosting} />}
          </Callout>
        )}
        {manualOffer}
      </form>
    );
  } else {
    const groups = found ? byType(found.collections) : [];
    const datesOf = new Map(groups.map((g) => [typeKey(g.type), g.dates]));
    body = (
      <div className="hs-form">
        <p className="hs-council__lead">
          {council.name} lists {plural(groups.length, 'bin')} for {form.addressLabel || 'this property'}. Look at a date or two against your council’s own bin calendar, then say what each one is.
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
            {problem.reason && <ServerHelp reason={problem.reason} isAdmin={isAdmin} hosting={hosting} />}
          </Callout>
        )}
        {manualOffer}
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
function CouncilPicker({ councils, helper, current, onPick }: { councils: CouncilListItem[]; helper: CouncilStatusPlus['helper']; current: string | null; onPick: (c: CouncilListItem) => void }) {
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
      <Field label="Which council collects your bins?">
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
          Only councils marked <span className="hs-badge hs-badge--good">Works out of the box</span> work on this server.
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
            No council matches “{query.trim()}”.
          </p>
        )}
      </div>
      {matches.length > shown.length && (
        <p className="hs-council__more" aria-live="polite">
          Showing {shown.length} of {matches.length}.
        </p>
      )}
    </div>
  );
}
