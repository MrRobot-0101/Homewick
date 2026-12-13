/**
 * The providers Ember can use, with what each one can do by default.
 *
 * No model names live here: models are listed from the provider (or typed in by an admin),
 * because model line-ups change faster than Homewick releases.
 */
import type { EmberCapabilities, EmberProviderInfo, EmberProviderKind } from '@homewick/shared';

const caps = (c: Partial<EmberCapabilities>): EmberCapabilities => ({
  tools: true,
  streaming: true,
  structuredOutput: false,
  usage: true,
  moderation: false,
  contextTokens: null,
  ...c,
});

export const PROVIDER_CATALOG: Record<EmberProviderKind, EmberProviderInfo> = {
  openai: {
    kind: 'openai',
    label: 'OpenAI',
    location: 'cloud',
    defaultBaseUrl: 'https://api.openai.com/v1',
    baseUrlEditable: false,
    needsKey: true,
    helpUrl: 'https://platform.openai.com/api-keys',
    capabilities: caps({ structuredOutput: true, moderation: true }),
  },
  anthropic: {
    kind: 'anthropic',
    label: 'Anthropic',
    location: 'cloud',
    defaultBaseUrl: 'https://api.anthropic.com',
    baseUrlEditable: false,
    needsKey: true,
    helpUrl: 'https://console.anthropic.com/settings/keys',
    capabilities: caps({ structuredOutput: true }),
  },
  gemini: {
    kind: 'gemini',
    label: 'Google Gemini',
    location: 'cloud',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    baseUrlEditable: false,
    needsKey: true,
    helpUrl: 'https://aistudio.google.com/apikey',
    capabilities: caps({ structuredOutput: true }),
  },
  deepseek: {
    kind: 'deepseek',
    label: 'DeepSeek',
    location: 'cloud',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    baseUrlEditable: false,
    needsKey: true,
    helpUrl: 'https://platform.deepseek.com/api_keys',
    capabilities: caps({}),
  },
  groq: {
    kind: 'groq',
    label: 'Groq',
    location: 'cloud',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    baseUrlEditable: false,
    needsKey: true,
    helpUrl: 'https://console.groq.com/keys',
    capabilities: caps({}),
  },
  openrouter: {
    kind: 'openrouter',
    label: 'OpenRouter',
    location: 'cloud',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    baseUrlEditable: false,
    needsKey: true,
    helpUrl: 'https://openrouter.ai/keys',
    capabilities: caps({}),
  },
  ollama: {
    kind: 'ollama',
    label: 'Ollama (on your network)',
    location: 'local',
    defaultBaseUrl: 'http://localhost:11434/v1',
    baseUrlEditable: true,
    needsKey: false,
    helpUrl: 'https://ollama.com/download',
    // Tool calling depends on the model; admins switch it off per model when a model lacks it.
    capabilities: caps({}),
  },
  lmstudio: {
    kind: 'lmstudio',
    label: 'LM Studio (on your network)',
    location: 'local',
    defaultBaseUrl: 'http://localhost:1234/v1',
    baseUrlEditable: true,
    needsKey: false,
    helpUrl: 'https://lmstudio.ai/docs/app/api',
    capabilities: caps({}),
  },
  custom: {
    kind: 'custom',
    label: 'Other OpenAI-compatible service',
    location: 'local',
    defaultBaseUrl: '',
    baseUrlEditable: true,
    needsKey: false,
    helpUrl: '',
    capabilities: caps({ usage: false }),
  },
  // Homewick Cloud's managed provider (providers/cloud.ts): set from the server's environment only.
  'homewick-cloud': {
    kind: 'homewick-cloud',
    label: 'Homewick Cloud',
    location: 'cloud',
    defaultBaseUrl: '',
    baseUrlEditable: false,
    needsKey: false,
    helpUrl: '',
    capabilities: caps({ structuredOutput: true }),
  },
};

/** The providers an admin can add (never the managed Homewick Cloud one). */
export const PROVIDER_KINDS = (Object.keys(PROVIDER_CATALOG) as EmberProviderKind[]).filter((k) => k !== 'homewick-cloud');

/** Providers that speak the OpenAI chat-completions protocol. */
export const OPENAI_COMPATIBLE: ReadonlySet<EmberProviderKind> = new Set(['openai', 'deepseek', 'groq', 'openrouter', 'ollama', 'lmstudio', 'custom']);
