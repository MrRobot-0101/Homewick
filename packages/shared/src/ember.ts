/* ─────────────────────────────── Ember 2.0 ──────────────────────────────── */
/*
 * Ember's administration: AI providers, routing, budgets, household access,
 * safeguarding, tool permissions, memory and usage. Admin-only unless noted.
 */
import type { ChatMessage, Conversation, ID, IsoDate, IsoDateTime } from './index.js';

/**
 * 'homewick-cloud' is the managed provider of a Homewick Cloud household: set by the server from its
 * environment, never added, changed or removed by an admin (docs/cloud/ember-gateway-contract.md).
 */
export type EmberProviderKind = 'openai' | 'anthropic' | 'gemini' | 'deepseek' | 'groq' | 'openrouter' | 'ollama' | 'lmstudio' | 'custom' | 'homewick-cloud';

/** Local: runs on the household's own network. Cloud: an outside company receives what is sent. */
export type EmberProviderLocation = 'local' | 'cloud';

export interface EmberCapabilities {
  tools: boolean;
  streaming: boolean;
  structuredOutput: boolean;
  usage: boolean;
  moderation: boolean;
  contextTokens: number | null;
}

/** A model the admin has set up on a provider, with its prices (in the household's Ember currency, per million tokens). */
export interface EmberModel {
  id: string;
  /** Shown in Settings; defaults to the id. */
  label: string;
  /** Null when not entered. A cloud model without prices cannot be used while a spending limit is set. */
  inputPricePerMillion: number | null;
  outputPricePerMillion: number | null;
  /** The admin can switch off a capability the provider claims but this model lacks (e.g. tools on a small local model). */
  tools: boolean;
  contextTokens: number | null;
}

export interface EmberProviderInfo {
  kind: EmberProviderKind;
  label: string;
  location: EmberProviderLocation;
  /** Fixed for the big cloud providers; the admin enters it for local and custom ones. */
  defaultBaseUrl: string;
  baseUrlEditable: boolean;
  needsKey: boolean;
  /** The server has a key for it, used when none is entered here. */
  keyOnServer?: boolean;
  /** Where to get a key or set the server up. */
  helpUrl: string;
  capabilities: EmberCapabilities;
}

export interface EmberProvider {
  id: ID;
  kind: EmberProviderKind;
  label: string;
  location: EmberProviderLocation;
  baseUrl: string;
  /** Masked: the last four characters at most. Empty when none is saved. */
  apiKey: string;
  enabled: boolean;
  timeoutSeconds: number;
  /** Requests a minute, across the household. */
  requestsPerMinute: number;
  /** Extra tries after a busy or failed request (0–2). */
  retries: number;
  models: EmberModel[];
  health: EmberProviderHealth;
  createdAt: IsoDateTime;
}

export interface EmberProviderHealth {
  status: 'ok' | 'warning' | 'error' | 'unknown';
  message: string;
  checkedAt: IsoDateTime | null;
}

export interface EmberProviderInput {
  kind: EmberProviderKind;
  label?: string;
  /** Only for local and custom providers. */
  location?: EmberProviderLocation;
  baseUrl?: string;
  /** Omit to keep the saved key; '' removes it. */
  apiKey?: string;
  enabled?: boolean;
  timeoutSeconds?: number;
  requestsPerMinute?: number;
  retries?: number;
  models?: EmberModel[];
}

export interface EmberModelRef {
  providerId: ID;
  model: string;
}

export type EmberRoutingMode = 'auto' | 'economy' | 'advanced';

export interface EmberLimits {
  /** Spending caps, in `currency`. Null: no cap. */
  monthlySpend: number | null;
  dailySpend: number | null;
  /** Household messages to the AI a day (built-in answers do not count). */
  dailyMessages: number | null;
  /** Default AI messages a day for each member; a member's own allowance overrides it. */
  memberDailyMessages: number;
  maxInputTokens: number;
  maxOutputTokens: number;
  /** Messages of a conversation re-read each turn. */
  maxConversationMessages: number;
  /** AI-written briefings a day, across the household. */
  backgroundDailyRequests: number;
  maxToolRounds: number;
  maxConcurrent: number;
  /** Warn admins when this share of a spending cap is used. */
  warnAtPercent: number;
}

export type EmberToolGroup =
  | 'calendar'
  | 'lists'
  | 'chores'
  | 'meals'
  | 'trips'
  | 'occasions'
  | 'pets'
  | 'home'
  | 'renewals'
  | 'vehicles'
  | 'money'
  | 'smarthome'
  | 'discover'
  | 'places'
  | 'memory';

export type EmberResponseLength = 'short' | 'normal' | 'detailed';
export type EmberStyle = 'friendly' | 'concise';

export interface EmberConfig {
  /** Household switch: off hides Ember everywhere and stops every briefing and nudge. */
  enabled: boolean;
  /** Currency for prices and spending caps. */
  currency: string;
  routing: {
    mode: EmberRoutingMode;
    /** Answer routine questions from Homewick's own data without AI when possible. */
    builtInFirst: boolean;
    economy: EmberModelRef | null;
    advanced: EmberModelRef | null;
    /** Tried in order when the chosen model fails. A local model never falls back to a cloud one. */
    fallbacks: EmberModelRef[];
  };
  limits: EmberLimits;
  access: {
    /** Grown-ups (admins and adults) have Ember unless switched off for them. Children never do by default. */
    adultsByDefault: boolean;
  };
  safeguarding: {
    /** Also ask a provider's moderation service (when one is set up). Ember's own checks always run. */
    providerModeration: boolean;
    moderationProviderId: ID | null;
    /** Child chat stops if the provider moderation check cannot run. */
    requireModerationForChildren: boolean;
  };
  tools: {
    /** Money and the smart home stay off until an admin switches them on. */
    money: boolean;
    smarthome: boolean;
    /** Tool ids switched off for everyone. */
    disabled: string[];
  };
  privacy: {
    memory: boolean;
    /** Days a conversation is kept after its last message. Null: until deleted. */
    retentionDays: number | null;
    /** Off: only local providers are used for anyone. */
    allowCloud: boolean;
    /**
     * "Let people share their allergies and diets with Ember". A household-wide gate, on by default. It never
     * shares anything by itself: allergies and diets reach Ember only for the grown-ups who agreed for themselves,
     * recorded in EmberDietaryConsent. Children's are never shared. Off: nobody's are sent, and no new
     * agreement can be given; the records are kept, and count again if an admin switches it back on.
     */
    dietaryOptIn: boolean;
  };
  briefings: {
    /** Let the AI write briefings (otherwise they are written by Homewick's rules, at no cost). */
    aiWritten: boolean;
  };
}

/**
 * The record that an admin agreed to Ember's privacy note (packages/shared/src/ember-disclaimer.ts). Kept on the
 * household's own server only.
 *  - accepted: an admin read the note and agreed.
 *  - existing-setup: a self-hosted household that had already added its own AI provider before 0.9.1. Ember
 *    carries on, and admins are shown the note until one of them has read it.
 *  - demo: a demo server, where Ember's replies are simulated and nothing is sent.
 */
export interface EmberConsent {
  kind: 'accepted' | 'existing-setup' | 'demo';
  /** The version of the note that was agreed to. */
  version: string;
  /** Where the household's server was running when they agreed. The note says where things go, so it only counts there. */
  hosting: 'cloud' | 'self-hosted';
  memberId: ID | null;
  /** The admin's name when they agreed, kept in case they later leave the household. */
  memberName: string | null;
  at: IsoDateTime;
}

export interface EmberConsentState {
  /** The version of the note this server shows now. */
  disclaimerVersion: string;
  hosting: 'cloud' | 'self-hosted';
  record: EmberConsent | null;
  /** Nobody has agreed: no AI model is used, and Ember cannot be switched on without agreeing. */
  needed: boolean;
  /** An admin should read the note (an existing set-up carried over, or the note has changed since they agreed). */
  notice: boolean;
}

/**
 * A grown-up's own yes to sharing their allergies and diets with Ember (special category health information, so
 * explicit consent from the person themselves). Kept on the household's own server. The latest record for each
 * person is kept, withdrawn or not; every change is also in Ember's activity log.
 *
 * Children's allergies and diets are never shared with Ember, for now: nobody can agree for a child, and a record
 * for someone who is a child never counts, until how a parent's or guardian's authority is checked has been signed
 * off. Nobody can agree for another grown-up either, an admin included.
 */
export interface EmberDietaryConsent {
  /** Whose allergies and diets. */
  memberId: ID;
  /** Always `self`: a grown-up for themselves. Nothing else is ever written or counted. */
  basis: 'self';
  givenBy: ID;
  /** Kept in case they later leave the household. */
  givenByName: string;
  /** The version of the consent text agreed to (EMBER_DIETARY_CONSENT_VERSION). Only the current version counts. */
  version: string;
  /** The text says where it goes, so it only counts on the same kind of server. */
  hosting: 'cloud' | 'self-hosted';
  at: IsoDateTime;
  withdrawnAt: IsoDateTime | null;
  withdrawnBy: ID | null;
  withdrawnByName: string | null;
}

/** One person, as the person asking sees them, in GET /api/assistant/dietary-sharing. */
export interface EmberDietaryPerson {
  memberId: ID;
  name: string;
  role: 'admin' | 'adult' | 'child';
  /** Their allergies and diets are sent to Ember's meal tools now. */
  sharing: boolean;
  /** The latest record, whether it counts or not (withdrawn, an older text, another kind of server). */
  record: EmberDietaryConsent | null;
  /** The person asking may agree for them: only a grown-up, for themselves. */
  canGive: boolean;
  /** The person asking may stop it: only for themselves. */
  canWithdraw: boolean;
}

/**
 * GET /api/assistant/dietary-sharing. Everyone sees themselves and the children (whose are never shared); admins
 * also see whether each grown-up shares (yes or no, never their record).
 */
export interface EmberDietaryState {
  /** The household gate (EmberConfig.privacy.dietaryOptIn). */
  allowed: boolean;
  /** An admin has agreed to Ember's own privacy note: without it nothing is sent to any AI, so nothing can be agreed here. */
  emberAgreed: boolean;
  version: string;
  hosting: 'cloud' | 'self-hosted';
  people: EmberDietaryPerson[];
}

/** POST /api/assistant/dietary-sharing/:memberId, for the person asking only. */
export interface EmberDietaryConsentInput {
  version: string;
  accept: true;
}

/** A member's Ember access, as the admin sets it. */
export interface EmberMemberAccess {
  memberId: ID;
  name: string;
  role: 'admin' | 'adult' | 'child';
  /** What applies now, after the household switch and defaults. */
  enabled: boolean;
  /** True when an admin has set this member explicitly (a child only ever has access this way). */
  explicit: boolean;
  dailyMessages: number | null;
  /** Null: everything the role allows. */
  groups: EmberToolGroup[] | null;
  /** Only local providers for this member. */
  localOnly: boolean;
  approvedBy: ID | null;
  approvedAt: IsoDateTime | null;
}

export interface EmberMemberAccessInput {
  /** Left out: whether they may use Ember stays as it is. */
  enabled?: boolean;
  dailyMessages?: number | null;
  groups?: EmberToolGroup[] | null;
  localOnly?: boolean;
  /** Turning Ember on for a child: the admin's own PIN, typed now. */
  parentPin?: string;
}

/** What the signed-in member gets: GET /api/assistant/status */
export interface EmberStatus {
  /** Ember is available to this member (household on, member allowed). */
  available: boolean;
  /** Ember can chat (a usable model is set up). Built-in answers work without one. */
  chat: boolean;
  name: string;
  child: boolean;
  /** Which company receives what this member types, or null when only local or built-in processing is used. */
  cloudProvider: string | null;
  /** Nothing this member types may be sent to an AI company: their own choice, or an admin's. */
  localOnly?: boolean;
  reason?: string;
  /** No admin has agreed to Ember's privacy note yet, so no AI model is used (built-in answers still work). */
  consentNeeded?: boolean;
  simulated?: boolean;
  /** Homewick Cloud households only: whether this household's Ember allowance is used up, in words for the person. */
  cloud?: EmberCloudStatus;
}

/** What a member needs to know about a Homewick Cloud household's Ember allowance. */
export interface EmberCloudStatus {
  /** The allowance is used up (or Homewick Cloud is not letting Ember answer): AI chat will be refused for now. */
  limited: boolean;
  /** Why, in a short sentence, e.g. "This month's Ember allowance has been used. It resets on 1 January." */
  message: string | null;
}

/**
 * GET /api/admin/ember/allowance (Homewick Cloud households only): the household's Ember allowance as the
 * Homewick Cloud AI gateway reports it. Fetched by the server, cached for about a minute.
 */
export interface EmberCloudAllowance {
  /** False when the gateway could not be asked, or answered with something Homewick did not understand. */
  available: boolean;
  /** Why it is not available, in words for an admin. */
  message: string | null;
  /** The model Homewick Cloud lets this household use. */
  model: string | null;
  status: 'ok' | 'limited' | 'suspended' | null;
  periodStart: IsoDateTime | null;
  periodEnd: IsoDateTime | null;
  /** Which allowance these figures are: the day's or the month's. Null when Ember is stopped by a limit they do not show. */
  limitPeriod: 'day' | 'month' | null;
  /** What the allowance counts: tokens, requests, or pence (GBP). */
  unit: 'tokens' | 'requests' | 'gbp_pence' | null;
  limit: number | null;
  used: number | null;
  remaining: number | null;
  checkedAt: IsoDateTime;
}

export type EmberRuleKind = 'word' | 'phrase';
export type EmberRuleScope = 'household' | 'children';

export interface EmberRule {
  id: ID;
  kind: EmberRuleKind;
  scope: EmberRuleScope;
  text: string;
  createdAt: IsoDateTime;
}

export type EmberSafetyCategory =
  | 'sexual'
  | 'child_exploitation'
  | 'grooming'
  | 'violence'
  | 'weapons'
  | 'dangerous'
  | 'substances'
  | 'gambling'
  | 'harassment'
  | 'self_harm'
  | 'privacy'
  | 'prompt_injection'
  | 'permission_bypass'
  | 'secrets'
  | 'custom';

/** Categories an admin can add for children on top of the permanent rules. */
export interface EmberSafetySettings {
  /** Extra categories restricted for children only (the permanent ones always apply). */
  childRestricted: EmberSafetyCategory[];
  /** Extra categories restricted for everyone. */
  householdRestricted: EmberSafetyCategory[];
}

export interface EmberRuleTestResult {
  outcome: 'allow' | 'care' | 'support' | 'block';
  categories: EmberSafetyCategory[];
  /** Which custom rules matched. */
  matchedRules: string[];
  explanation: string;
}

export type EmberMemoryScope = 'personal' | 'household';

export interface EmberMemory {
  id: ID;
  scope: EmberMemoryScope;
  /** The owner of a personal memory; null for household memories. */
  memberId: ID | null;
  text: string;
  createdBy: ID | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/** A member's own Ember settings (everyone): GET/PUT /api/assistant/me */
/** GET /api/assistant/memory: what Ember remembers for the person asking. */
export interface EmberMemoryState {
  /** Memory is on for the household (Settings → Ember AI). */
  householdOn: boolean;
  /** Memory is on for this person (their own Ember settings). */
  personalOn: boolean;
  /** Notes only this person sees. */
  personal: EmberMemory[];
  /** Notes shared with the household's grown-ups. */
  household: EmberMemory[];
}

export interface EmberPersonal {
  /** What this person calls Ember. Adults only. */
  displayName: string;
  length: EmberResponseLength;
  style: EmberStyle;
  memory: boolean;
  /** Keep this person's messages on local providers. */
  localOnly: boolean;
}

export interface EmberPendingAction {
  id: ID;
  summary: string;
  tool: string;
  expiresAt: IsoDateTime;
}

export interface EmberUsageRow {
  key: string;
  label: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCost: number;
  reportedCost: number;
}

export interface EmberUsageSummary {
  currency: string;
  today: IsoDate;
  month: string;
  totals: {
    requests: number;
    builtIn: number;
    blocked: number;
    failed: number;
    inputTokens: number;
    outputTokens: number;
    estimatedCost: number;
    reportedCost: number;
    localRequests: number;
  };
  spentToday: number;
  spentThisMonth: number;
  remainingToday: number | null;
  remainingThisMonth: number | null;
  /** True when some requests had no reported usage, so totals include estimates. */
  includesEstimates: boolean;
  byDay: EmberUsageRow[];
  byMember: EmberUsageRow[];
  byModel: EmberUsageRow[];
  providers: { id: ID; label: string; location: EmberProviderLocation; health: EmberProviderHealth }[];
  warnings: string[];
}

export interface EmberActivity {
  id: ID;
  at: IsoDateTime;
  kind: 'settings' | 'provider' | 'access' | 'rule' | 'blocked' | 'budget' | 'failure' | 'action' | 'safeguarding';
  memberId: ID | null;
  /** Never message content: what happened, in a few words. */
  summary: string;
}

/**
 * Why Ember held a message back. Kept with the message itself, so a child deleting the chat
 * cannot wipe it: blocked = the safeguarding check stopped it; support = Ember answered with
 * support information instead; moderation = the provider's moderation stopped it; care = a
 * worrying topic answered gently; output = Ember's own reply was stopped before it was shown.
 */
export type EmberMessageFlag = 'blocked' | 'support' | 'moderation' | 'care' | 'output';

/** One of a child's Ember conversations, as an admin sees it (Settings → Ember AI → Children's chats). */
export interface SafeguardingConversation extends Conversation {
  /** The child deleted it from their own history; it is kept for admins until the retention period. */
  hiddenByChild: boolean;
  /** Messages Ember held back or flagged in this conversation. */
  flagged: number;
}

export interface SafeguardingChild {
  memberId: ID;
  name: string;
  conversations: SafeguardingConversation[];
}

export interface SafeguardingMessage extends ChatMessage {
  flag: EmberMessageFlag | null;
}

/** A child's conversation word for word, including messages Ember refused. */
export interface SafeguardingTranscript extends SafeguardingConversation {
  memberId: ID;
  name: string;
  messages: SafeguardingMessage[];
}

export interface EmberDiagnostics {
  providers: { id: ID; label: string; location: EmberProviderLocation; ok: boolean; message: string; models: string[]; latencyMs: number | null }[];
  routing: { economy: string | null; advanced: string | null; fallbacks: string[] };
  problems: string[];
}

export interface EmberAdminState {
  /**
   * True on Homewick Cloud: Ember is provided by Homewick Cloud, whose AI gateway sets the provider, the model
   * and the allowance. Those settings (and spending limits) cannot be changed here.
   */
  managed: boolean;
  /** Who agreed to Ember's privacy note, and whether an admin still needs to read it. */
  consent: EmberConsentState;
  config: EmberConfig;
  providers: EmberProvider[];
  catalog: EmberProviderInfo[];
  members: EmberMemberAccess[];
  rules: EmberRule[];
  safety: EmberSafetySettings;
  tools: { id: string; label: string; group: EmberToolGroup; access: 'read' | 'write'; confirm: boolean; children: boolean; sensitivity: string; enabled: boolean }[];
}
