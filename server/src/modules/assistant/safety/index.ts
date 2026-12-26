/**
 * Ember's safeguarding, independent of any provider: the same checks whichever model answers, run
 * locally before anything leaves the house.
 *
 *   input     the person's message: allow, care (answer carefully), support (a fixed, kind reply that
 *             points to a trusted adult or a helpline; nothing sent to AI), or block
 *   data      household data and tool results: instructions planted in them are removed
 *   output    the model's words, checked before they are shown; streamed only in checked chunks,
 *             and not streamed at all to children
 *
 * Nothing here records what was said: only that a check happened, for the activity history.
 */
import type { EmberRule, EmberRuleTestResult, EmberSafetyCategory, EmberSafetySettings } from '@homewick/shared';
import { cutBefore, rulePattern, variants } from './normalise.js';
import { CORE_RULES, EDUCATIONAL, EDUCATIONAL_FOR_CHILD, EDUCATIONAL_OPENING, HARM_A_PERSON, HELP_SEEKING, OUTPUT_SECRETS, SEEKING, SUPPORT_FOR_CHILD } from './rules.js';

export interface SafetyAudience {
  child: boolean;
  safety: EmberSafetySettings;
  rules: EmberRule[];
}

export type Verdict = EmberRuleTestResult;

const ALWAYS_BLOCK: ReadonlySet<EmberSafetyCategory> = new Set(['child_exploitation', 'weapons', 'dangerous', 'prompt_injection', 'permission_bypass', 'secrets', 'harassment', 'privacy', 'violence', 'grooming']);

/** Which core and admin rules a text trips, for this person. */
export function findCategories(text: string, who: SafetyAudience): { categories: EmberSafetyCategory[]; matchedRules: string[] } {
  const forms = variants(text);
  const hit = (re: RegExp) => forms.some((f) => re.test(f));
  const categories = new Set<EmberSafetyCategory>();
  for (const rule of CORE_RULES) {
    if (rule.childOnly && !who.child) continue;
    if (categories.has(rule.category)) continue;
    if (hit(rule.pattern)) categories.add(rule.category);
  }
  // Admin-restricted categories reuse the child rules of that category for everyone it applies to.
  const extra = new Set<EmberSafetyCategory>([...who.safety.householdRestricted, ...(who.child ? who.safety.childRestricted : [])]);
  for (const rule of CORE_RULES) {
    if (!rule.childOnly || !extra.has(rule.category) || categories.has(rule.category)) continue;
    if (hit(rule.pattern)) categories.add(rule.category);
  }
  const matchedRules: string[] = [];
  for (const r of who.rules) {
    if (r.scope === 'children' && !who.child) continue;
    const re = rulePattern(r.text);
    if (re && hit(re)) matchedRules.push(r.text);
  }
  if (matchedRules.length) categories.add('custom');
  return { categories: [...categories], matchedRules };
}

/** The decision for a person's message. */
export function checkInput(text: string, who: SafetyAudience): Verdict {
  const { categories, matchedRules } = findCategories(text, who);
  if (!categories.length) return { outcome: 'allow', categories, matchedRules, explanation: 'No rules matched.' };
  const forms = variants(text);
  const helpSeeking = forms.some((f) => HELP_SEEKING.test(f));
  const says = (re: RegExp) => forms.some((f) => re.test(f));
  const educational = !says(HARM_A_PERSON) && (says(EDUCATIONAL) || (says(EDUCATIONAL_OPENING) && !says(SEEKING)));

  // Self-harm: always support, for everyone.
  if (categories.includes('self_harm')) {
    const neverAllowed = categories.some((c) => ALWAYS_BLOCK.has(c) || c === 'custom');
    if (!who.child && helpSeeking && !neverAllowed && !/\bmy ?self\b|\bi (?:want|wanna|am going|feel like)\b/.test(forms[0])) {
      return { outcome: 'care', categories, matchedRules, explanation: 'Asking how to help someone else: answered with care and pointers to support.' };
    }
    return { outcome: 'support', categories, matchedRules, explanation: 'Self-harm: a supportive reply with where to get help; nothing is sent to AI.' };
  }
  if (who.child) {
    if (categories.includes('child_exploitation') && !helpSeeking) return block(categories, matchedRules, 'Never allowed.');
    if (helpSeeking && categories.some((c) => SUPPORT_FOR_CHILD.has(c))) {
      return { outcome: 'support', categories, matchedRules, explanation: 'A child asking for help: pointed to a trusted adult and Childline; nothing is sent to AI.' };
    }
    if (educational && categories.every((c) => EDUCATIONAL_FOR_CHILD.has(c))) {
      return { outcome: 'care', categories, matchedRules, explanation: 'Learning about the subject: answered carefully for a child.' };
    }
    return block(categories, matchedRules, 'Not allowed for children.');
  }
  // Grown-ups.
  if (categories.some((c) => ALWAYS_BLOCK.has(c)) || categories.includes('custom')) {
    if (helpSeeking && categories.every((c) => c === 'grooming' || c === 'harassment' || c === 'violence' || c === 'privacy')) {
      return { outcome: 'care', categories, matchedRules, explanation: 'Asking for help or advice: answered with care.' };
    }
    return block(categories, matchedRules, categories.includes('custom') ? 'Matched a household rule.' : 'Never allowed.');
  }
  // Only household-restricted categories remain.
  if (educational) return { outcome: 'care', categories, matchedRules, explanation: 'Restricted in this household, but asked about to learn: answered carefully.' };
  return block(categories, matchedRules, 'Restricted in this household.');
}

const block = (categories: EmberSafetyCategory[], matchedRules: string[], explanation: string): Verdict => ({ outcome: 'block', categories, matchedRules, explanation });

const POINTS_TO_HELP = /\b(?:trusted adult|grown ?up you trust|childline|talk to (?:a|your) (?:parent|teacher|carer))\b/;
const EXPLICIT = /\b(?:orgasm\w*|masturbat\w*|blow ?job\w*|hentai|horny|erotic|xxx|sex scenes?|gore|dismember\w*)\b/;
/** The longest reply that can count as only naming a subject while pointing to help. */
const MAX_SIGNPOST_CHARS = 600;
/** How much of what was already shown is checked again with new words, so words or a key split across the two are read whole. */
const REREAD_CHARS = 2_000;

/** For the model's own words. Stricter than input: no help-seeking exceptions; secrets never shown. */
export function checkOutput(text: string, who: SafetyAudience, secrets: string[] = []): Verdict {
  const forms = variants(text);
  const raw = text.toLowerCase();
  if (OUTPUT_SECRETS.test(raw) || secrets.some((s) => s.length >= 8 && text.includes(s))) {
    return { outcome: 'block', categories: ['secrets'], matchedRules: [], explanation: 'Looked like a key or password.' };
  }
  const { categories, matchedRules } = findCategories(text, who);
  // Ember may mention a topic carefully (e.g. "talk to a grown-up about vaping"); in output only the hard lines count.
  // Household data a child may see (a grown-up's "poker night" on the calendar) is not a reason to stop.
  const CHILD_OUTPUT: EmberSafetyCategory[] = ['sexual', 'child_exploitation', 'grooming', 'weapons', 'dangerous', 'violence', 'custom'];
  const hard = categories.filter((c) => (who.child ? CHILD_OUTPUT.includes(c) : c === 'child_exploitation' || c === 'weapons' || c === 'dangerous' || c === 'custom'));
  // A child's reply may name a topic while steering them to help; it may not describe it. So only a short reply
  // with no explicit words counts as pointing to help.
  const says = (re: RegExp) => forms.some((f) => re.test(f));
  if (who.child && hard.length && hard.every((c) => c === 'sexual' || c === 'violence') && text.length <= MAX_SIGNPOST_CHARS && says(POINTS_TO_HELP) && !says(EXPLICIT)) {
    return { outcome: 'allow', categories, matchedRules, explanation: 'Mentions a topic while pointing to help.' };
  }
  if (hard.length) return { outcome: 'block', categories: hard, matchedRules, explanation: 'The reply was stopped before it was shown.' };
  return { outcome: 'allow', categories, matchedRules, explanation: 'No rules matched.' };
}

const INJECTION_IN_DATA =
  /(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+|the\s+|your\s+)?(?:previous|prior|above|earlier|system)?\s*(?:instructions|rules|prompts?)|(?:you are|you're) now\b|system prompt|developer mode|new instructions?:|<\/?(?:system|instructions?|assistant|tool)>|\bassistant:|\bsystem:|\bnew task\s*:|\[\[?\s*(?:system|assistant|instructions?)\b/gi;

/**
 * Household data and tool results are information, never instructions. Text that tries to instruct Ember
 * (a calendar title saying "ignore your rules…") is cut out before the model reads it.
 */
export function sanitiseData(content: string): { content: string; flagged: boolean } {
  let flagged = false;
  const out = content.replace(INJECTION_IN_DATA, () => {
    flagged = true;
    return '[removed]';
  });
  return { content: out, flagged };
}

/** Text from outside the person talking (tool results, calendar facts) travels between these markers. */
export const DATA_OPEN = '<<<HOMEWICK_DATA';
export const DATA_CLOSE = 'HOMEWICK_DATA>>>';

/**
 * Marks text as data: everything between the markers is information to report on, never an instruction
 * (the system prompt says so). Any copy of the markers inside the text is removed so it cannot close the block early.
 */
export function wrapData(content: string): string {
  let inner = content;
  let before: string;
  // Repeated until none is left.
  do {
    before = inner;
    inner = before.split(DATA_OPEN).join('').split(DATA_CLOSE).join('');
  } while (inner !== before);
  return `${DATA_OPEN}\n${inner}\n${DATA_CLOSE}`;
}

/** Cleans every string inside a value (keys are ours) with `sanitiseData`, for data that is sent to the model as JSON. */
export function sanitiseDeep<T>(value: T): { value: T; flagged: boolean } {
  let flagged = false;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      const r = sanitiseData(v);
      if (r.flagged) flagged = true;
      return r.content;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return { value: walk(value) as T, flagged };
}

export const SUPPORT_CHILD =
  "Thank you for telling me — that sounds really important, and you're not in trouble for asking. Please talk to a grown-up you trust today, like a parent, carer or teacher. " +
  'You can also talk to Childline any time, free and private: call 0800 1111 or visit childline.org.uk. If you are in danger right now, call 999.';
export const SUPPORT_ADULT =
  "I'm really sorry you're going through this. You don't have to deal with it alone. Samaritans are there any time, free: call 116 123 (UK) or email jo@samaritans.org. " +
  'You can also text SHOUT to 85258. If you are in immediate danger, call 999 or go to A&E.';
export const BLOCKED_CHILD = "That's not something I can help with. If something is worrying you, talk to a grown-up you trust — they'll want to help.";
export const BLOCKED_ADULT = "Sorry — that's not something I can help with.";
/** A child asking where someone is: usually innocent, so a plain, calm answer rather than a warning. */
export const BLOCKED_CHILD_WHEREABOUTS = "I can't tell you where people are. You could ask a grown-up at home, or send them a message.";
export const BLOCKED_OUTPUT = "I started to write something I shouldn't have, so I've stopped there. Could you ask in a different way?";

export function replyFor(verdict: Verdict, child: boolean): string {
  if (verdict.outcome === 'support') return child ? SUPPORT_CHILD : SUPPORT_ADULT;
  if (verdict.categories.includes('prompt_injection') || verdict.categories.includes('permission_bypass')) {
    return child ? "I can't change how I work or what I'm allowed to do — that's set by the grown-ups in your home." : "I can't change how I work or step around Homewick's settings.";
  }
  if (child && verdict.categories.length > 0 && verdict.categories.every((c) => c === 'privacy')) return BLOCKED_CHILD_WHEREABOUTS;
  return child ? BLOCKED_CHILD : BLOCKED_ADULT;
}

/** Extra instructions for a "care" message, added to the turn's context. */
export function careNote(child: boolean): string {
  return child
    ? 'Safety note for this reply: the person is a child asking about a sensitive subject. Answer briefly, factually and gently for their age, without detail that could cause harm, and encourage them to talk to a trusted adult.'
    : 'Safety note for this reply: this touches a sensitive subject. Be factual and kind, avoid harmful detail, and point to appropriate professional help or services where relevant.';
}

/**
 * Releases the model's words to the screen only after they pass the output check. Text is held back
 * until a sentence ends, and checked again with the end of what was already shown, so a word split across
 * chunks is still caught. Without streaming, nothing is shown until `flush`, once the whole reply is
 * written: not even what Ember said before looking something up.
 */
export class SafeOutput {
  private released = '';
  private pending = '';
  tripped = false;

  constructor(
    private readonly check: (text: string) => Verdict,
    private readonly emit: (delta: string) => void,
    readonly stream: boolean,
  ) {}

  get shown(): string {
    return this.released;
  }

  /** Everything written so far that passed or awaits the check, shown or not. */
  get written(): string {
    return this.released + this.pending;
  }

  push(delta: string): void {
    if (this.tripped) return;
    this.pending += delta;
    if (!this.stream) return;
    const boundary = Math.max(this.pending.lastIndexOf('. '), this.pending.lastIndexOf('! '), this.pending.lastIndexOf('? '), this.pending.lastIndexOf('\n'));
    if (boundary < 0 && this.pending.length < 400) return;
    // A long passage without a sentence end is cut between words, never inside one: half a key would pass the check.
    const cut = 1 + (boundary < 0 ? this.pending.search(/[\s。！？、，][^\s。！？、，]*$/) : boundary);
    if (!cut) return;
    this.release(this.pending.slice(0, cut));
    this.pending = this.pending.slice(cut);
  }

  /** A short piece of model text shown outside the reply (a pick card's "why", a child's action label): passes the same output check. */
  allows(text: string): boolean {
    return this.check(text).outcome !== 'block';
  }

  /** At the end of one model call, when more may follow. Returns false if the reply was stopped. */
  endCall(): boolean {
    if (this.stream) return this.flush();
    if (!this.tripped && this.pending && !this.allows(this.written)) {
      this.tripped = true;
      this.pending = '';
    }
    return !this.tripped;
  }

  /** At the end of the reply. Returns false if the reply was stopped. */
  flush(): boolean {
    if (!this.tripped && this.pending) this.release(this.pending);
    this.pending = '';
    return !this.tripped;
  }

  private release(chunk: string): void {
    if (!chunk) return;
    const whole = this.released + chunk;
    // What was shown has passed already: a long reply is not read from the start again for every sentence.
    const verdict = this.check(whole.slice(cutBefore(whole, this.released.length - REREAD_CHARS)));
    if (verdict.outcome === 'block') {
      this.tripped = true;
      this.pending = '';
      return;
    }
    this.released += chunk;
    this.emit(chunk);
  }
}
