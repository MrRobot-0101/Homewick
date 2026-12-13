/**
 * Homewick colour palettes: the single source of every palette colour.
 *
 * - Each palette has a light and a dark set of tokens with static hex values (no runtime colour maths,
 *   so older wall-display tablets and Android web views show them exactly).
 * - `web/src/styles/palettes.css` is generated from this file (`npm run palettes -w web`), and a test
 *   checks that it is up to date and that every palette passes its contrast rules (WCAG AA).
 * - Palette ids are stored in preferences, so they never change.
 *
 * Token names are the CSS custom property names without the leading `--`.
 */

export const PALETTE_IDS = ['woodland', 'coastal', 'terracotta', 'lavender', 'slate', 'classic'] as const;
export type PaletteId = (typeof PALETTE_IDS)[number];

/** What new installations get. */
export const DEFAULT_PALETTE: PaletteId = 'woodland';
/** What households that existed before palettes arrived keep (today's Homewick colours). */
export const LEGACY_PALETTE: PaletteId = 'classic';

/** Light, dark, or follow the device's own setting. */
export type SchemeChoice = 'system' | 'light' | 'dark';
export type Scheme = 'light' | 'dark';
export const SCHEME_CHOICES: readonly SchemeChoice[] = ['system', 'light', 'dark'];

/** A palette and light/dark choice. At the member and device levels either may be null: "use the next level". */
export interface AppearanceChoice {
  palette: PaletteId | null;
  scheme: SchemeChoice | null;
}

/** The household's default look (Settings → Appearance, admins). Never null. */
export interface HouseholdAppearance {
  palette: PaletteId;
  scheme: SchemeChoice;
}

export const PALETTE_TOKENS = [
  'bg',
  'surface',
  'surface-2',
  'surface-3',
  'border',
  'border-strong',
  'text',
  'text-2',
  'text-3',
  'text-on-accent',
  'accent',
  'accent-hover',
  'accent-soft',
  'accent-2',
  'on-accent-2',
  'secondary',
  'focus',
  'success',
  'success-soft',
  'warning',
  'warning-soft',
  'danger',
  'danger-soft',
  'info',
  'info-soft',
  'text-on-status',
] as const;
export type PaletteToken = (typeof PALETTE_TOKENS)[number];
export type PaletteTokens = Record<PaletteToken, string>;

export interface Palette {
  id: PaletteId;
  label: string;
  /** One short line for the picker. */
  description: string;
  light: PaletteTokens;
  dark: PaletteTokens;
}

export const isPaletteId = (value: unknown): value is PaletteId => typeof value === 'string' && (PALETTE_IDS as readonly string[]).includes(value);
export const isSchemeChoice = (value: unknown): value is SchemeChoice => value === 'system' || value === 'light' || value === 'dark';

/**
 * Which palette and scheme apply, per attribute: the first level that has chosen wins.
 * Order: this device, then the member, then the household default, then the install default.
 * Unknown values at any level are skipped.
 */
export function resolveAppearance(levels: (Partial<AppearanceChoice> | null | undefined)[], fallback: HouseholdAppearance = { palette: DEFAULT_PALETTE, scheme: 'system' }): HouseholdAppearance {
  const palette = levels.map((l) => l?.palette).find(isPaletteId) ?? fallback.palette;
  const scheme = levels.map((l) => l?.scheme).find(isSchemeChoice) ?? fallback.scheme;
  return { palette, scheme };
}

/* ───────────────────────────── Contrast ───────────────────────────── */

const channel = (v: number): number => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

/** WCAG 2 relative luminance of "#rrggbb". */
export function luminance(hex: string): number {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => channel(parseInt(h.slice(i, i + 2), 16)));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** WCAG 2 contrast ratio between two "#rrggbb" colours (1 to 21). */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * The pairs every palette must pass, in light and dark: [foreground, backgrounds, minimum ratio].
 * 4.5:1 for anything that carries words, 3:1 for focus rings and control outlines (WCAG 1.4.3, 1.4.11).
 */
export const CONTRAST_RULES: readonly [PaletteToken, readonly PaletteToken[], number][] = [
  ['text', ['bg', 'surface', 'surface-2', 'surface-3', 'accent-soft', 'success-soft', 'warning-soft', 'danger-soft', 'info-soft'], 4.5],
  ['text-2', ['bg', 'surface', 'surface-2'], 4.5],
  ['text-3', ['bg', 'surface', 'surface-2'], 4.5],
  ['text-on-accent', ['accent', 'accent-hover'], 4.5],
  ['accent', ['bg', 'surface', 'accent-soft'], 4.5],
  ['on-accent-2', ['accent-2'], 4.5],
  ['success', ['bg', 'surface', 'success-soft'], 4.5],
  ['warning', ['bg', 'surface', 'warning-soft'], 4.5],
  ['danger', ['bg', 'surface', 'danger-soft'], 4.5],
  ['info', ['bg', 'surface', 'info-soft'], 4.5],
  ['text-on-status', ['success', 'danger'], 4.5],
  ['focus', ['bg', 'surface', 'surface-2'], 3],
  ['border-strong', ['bg', 'surface'], 3],
];

/** Every rule a palette breaks, as readable lines ("woodland dark: text-3 on surface-2 is 4.1, needs 4.5"). Empty = passes. */
export function contrastProblems(id: string, scheme: Scheme, tokens: PaletteTokens): string[] {
  const out: string[] = [];
  for (const [fg, bgs, min] of CONTRAST_RULES) {
    for (const bg of bgs) {
      const ratio = contrastRatio(tokens[fg], tokens[bg]);
      if (ratio < min) out.push(`${id} ${scheme}: ${fg} on ${bg} is ${ratio.toFixed(2)}, needs ${min}`);
    }
  }
  return out;
}

/* ───────────────────────────── The palettes ───────────────────────────── */

const META: Record<PaletteId, { label: string; description: string }> = {
  woodland: { label: 'Woodland', description: 'Forest green on warm linen' },
  coastal: { label: 'Coastal', description: 'Harbour blue and sea glass' },
  terracotta: { label: 'Terracotta', description: 'Warm clay and sandstone' },
  lavender: { label: 'Lavender', description: 'Soft purple and lilac' },
  slate: { label: 'Slate', description: 'Calm blue-grey' },
  classic: { label: 'Classic', description: 'The original warm paper and ember orange' },
};

/*
 * Light tokens for the five Homewick palettes come from the brand kit (themes/homewick-themes.json):
 * background → bg, surface, border, text, muted → text-2, primary → accent, on-primary → text-on-accent,
 * accent → accent-2, on-accent → on-accent-2, secondary, focus and the four status colours.
 * The rest (surface-2/3, border-strong, text-3, accent-hover, the soft tints) are derived and checked.
 * Dark variants are designed here: deep surfaces in each palette's hue, a lightened primary with dark
 * text on it, lightened status colours. Classic is the original Homewick palette with its contrast fixed
 * (text-3, button text, border-strong and the status colours were below WCAG AA).
 */
const TOKENS: Record<PaletteId, { light: PaletteTokens; dark: PaletteTokens }> = {
  woodland: {
    light: {
      bg: '#F5F1E8',
      surface: '#FFFFFF',
      'surface-2': '#E7E8DF',
      'surface-3': '#DAE0D6',
      border: '#D5DDD3',
      'border-strong': '#76857B',
      text: '#21372D',
      'text-2': '#526459',
      'text-3': '#596A5F',
      'text-on-accent': '#FFFFFF',
      accent: '#123D30',
      'accent-hover': '#0E3126',
      'accent-soft': '#E1EECA',
      'accent-2': '#B5D47A',
      'on-accent-2': '#21372D',
      secondary: '#4E745C',
      focus: '#123D30',
      success: '#216A42',
      'success-soft': '#E4EDE8',
      warning: '#865200',
      'warning-soft': '#F0EAE0',
      danger: '#A52D3D',
      'danger-soft': '#F4E6E8',
      info: '#245C8A',
      'info-soft': '#E5EBF1',
      'text-on-status': '#FFFFFF',
    },
    dark: {
      bg: '#0E1813',
      surface: '#15211B',
      'surface-2': '#1F2C25',
      'surface-3': '#28362F',
      border: '#2A3831',
      'border-strong': '#6B7770',
      text: '#E9F0EA',
      'text-2': '#AEBFB4',
      'text-3': '#86958C',
      'text-on-accent': '#0A1E14',
      accent: '#8FD0A9',
      'accent-hover': '#A3D8B8',
      'accent-soft': '#2D4437',
      'accent-2': '#B5D47A',
      'on-accent-2': '#1C2B12',
      secondary: '#7FA48C',
      focus: '#B5D47A',
      success: '#6CC891',
      'success-soft': '#233C2E',
      warning: '#E3B562',
      'warning-soft': '#363926',
      danger: '#F28B8F',
      'danger-soft': '#38322E',
      info: '#80B9E8',
      'info-soft': '#26393C',
      'text-on-status': '#0E1813',
    },
  },
  classic: {
    light: {
      bg: '#F6F1E9',
      surface: '#FFFDF9',
      'surface-2': '#EFE8DC',
      'surface-3': '#E5DCCD',
      border: '#E0D6C5',
      'border-strong': '#888279',
      text: '#1E2430',
      'text-2': '#5B6170',
      'text-3': '#636772',
      'text-on-accent': '#FFFAF4',
      accent: '#C2441F',
      'accent-hover': '#A8391A',
      'accent-soft': '#FEEFE7',
      'accent-2': '#F0A13C',
      'on-accent-2': '#1E2430',
      secondary: '#E08A5F',
      focus: '#C2441F',
      success: '#2B7346',
      'success-soft': '#DCEFE2',
      warning: '#875F10',
      'warning-soft': '#F7ECD0',
      danger: '#B83535',
      'danger-soft': '#F8DCDC',
      info: '#256D73',
      'info-soft': '#D8ECEE',
      'text-on-status': '#FFFFFF',
    },
    dark: {
      bg: '#14161B',
      surface: '#1D2027',
      'surface-2': '#262A33',
      'surface-3': '#313642',
      border: '#2F343F',
      'border-strong': '#72757D',
      text: '#F2EDE4',
      'text-2': '#B4B1AA',
      'text-3': '#93928C',
      'text-on-accent': '#1C0F08',
      accent: '#F0703C',
      'accent-hover': '#FF8552',
      'accent-soft': '#43261B',
      'accent-2': '#FFC061',
      'on-accent-2': '#1E1608',
      secondary: '#C7724A',
      focus: '#FF9A66',
      success: '#62B881',
      'success-soft': '#1E3628',
      warning: '#E0B04A',
      'warning-soft': '#3B3018',
      danger: '#E56A6A',
      'danger-soft': '#402020',
      info: '#5FB3BA',
      'info-soft': '#1A3336',
      'text-on-status': '#14161B',
    },
  },
  coastal: {
    light: {
      bg: '#EEF5F7',
      surface: '#FFFFFF',
      'surface-2': '#E1ECEF',
      'surface-3': '#D5E3E8',
      border: '#D1E0E5',
      'border-strong': '#718692',
      text: '#203A4B',
      'text-2': '#4C6270',
      'text-3': '#566B78',
      'text-on-accent': '#FFFFFF',
      accent: '#244E70',
      'accent-hover': '#1D3E5A',
      'accent-soft': '#CFE9EC',
      'accent-2': '#86C8CF',
      'on-accent-2': '#203A4B',
      secondary: '#467E9E',
      focus: '#244E70',
      success: '#216A42',
      'success-soft': '#E4EDE8',
      warning: '#865200',
      'warning-soft': '#F0EAE0',
      danger: '#A52D3D',
      'danger-soft': '#F4E6E8',
      info: '#245C8A',
      'info-soft': '#E5EBF1',
      'text-on-status': '#FFFFFF',
    },
    dark: {
      bg: '#0C161E',
      surface: '#121F29',
      'surface-2': '#1C2A34',
      'surface-3': '#25343F',
      border: '#273641',
      'border-strong': '#68757E',
      text: '#E7F0F4',
      'text-2': '#A8BDC9',
      'text-3': '#81939E',
      'text-on-accent': '#071D2B',
      accent: '#82C3E6',
      'accent-hover': '#99CEEB',
      'accent-soft': '#28404F',
      'accent-2': '#86C8CF',
      'on-accent-2': '#0E2C33',
      secondary: '#6FA5C3',
      focus: '#9ED6DC',
      success: '#6CC891',
      'success-soft': '#203A3A',
      warning: '#E3B562',
      'warning-soft': '#333732',
      danger: '#F28B8F',
      'danger-soft': '#363039',
      info: '#80B9E8',
      'info-soft': '#243848',
      'text-on-status': '#0C161E',
    },
  },
  terracotta: {
    light: {
      bg: '#FBF1E9',
      surface: '#FFFFFF',
      'surface-2': '#F3E6DD',
      'surface-3': '#EDDCD2',
      border: '#EAD8CE',
      'border-strong': '#937E76',
      text: '#462E28',
      'text-2': '#70574D',
      'text-3': '#7A6258',
      'text-on-accent': '#FFFFFF',
      accent: '#873F30',
      'accent-hover': '#6C3226',
      'accent-soft': '#F5E3CD',
      'accent-2': '#E6BA83',
      'on-accent-2': '#462E28',
      secondary: '#B2694F',
      focus: '#873F30',
      success: '#216A42',
      'success-soft': '#E4EDE8',
      warning: '#865200',
      'warning-soft': '#F0EAE0',
      danger: '#A52D3D',
      'danger-soft': '#F4E6E8',
      info: '#245C8A',
      'info-soft': '#E5EBF1',
      'text-on-status': '#FFFFFF',
    },
    dark: {
      bg: '#1A1210',
      surface: '#241916',
      'surface-2': '#2F231F',
      'surface-3': '#3B2D29',
      border: '#3D2F2A',
      'border-strong': '#7C6F6A',
      text: '#F6ECE6',
      'text-2': '#CDB5AA',
      'text-3': '#9E8B82',
      'text-on-accent': '#2A0F08',
      accent: '#F0A088',
      'accent-hover': '#F3B19D',
      'accent-soft': '#4D342D',
      'accent-2': '#E6BA83',
      'on-accent-2': '#36210E',
      secondary: '#C98A71',
      focus: '#F2C994',
      success: '#6CC891',
      'success-soft': '#30352A',
      warning: '#E3B562',
      'warning-soft': '#433222',
      danger: '#F28B8F',
      'danger-soft': '#452B29',
      info: '#80B9E8',
      'info-soft': '#333338',
      'text-on-status': '#1A1210',
    },
  },
  lavender: {
    light: {
      bg: '#F5F0FA',
      surface: '#FFFFFF',
      'surface-2': '#ECE6F4',
      'surface-3': '#E5DCEF',
      border: '#E2D9ED',
      'border-strong': '#887D97',
      text: '#382C4A',
      'text-2': '#665873',
      'text-3': '#6F617B',
      'text-on-accent': '#FFFFFF',
      accent: '#594674',
      'accent-hover': '#47385D',
      'accent-soft': '#E9E2F5',
      'accent-2': '#C9B7E6',
      'on-accent-2': '#382C4A',
      secondary: '#8570A6',
      focus: '#594674',
      success: '#216A42',
      'success-soft': '#E4EDE8',
      warning: '#865200',
      'warning-soft': '#F0EAE0',
      danger: '#A52D3D',
      'danger-soft': '#F4E6E8',
      info: '#245C8A',
      'info-soft': '#E5EBF1',
      'text-on-status': '#FFFFFF',
    },
    dark: {
      bg: '#14111C',
      surface: '#1D1927',
      'surface-2': '#282332',
      'surface-3': '#322E3D',
      border: '#34303F',
      'border-strong': '#74707E',
      text: '#F1ECF8',
      'text-2': '#BFB3CF',
      'text-3': '#948BA2',
      'text-on-accent': '#21163A',
      accent: '#C6B2EC',
      'accent-hover': '#D0C0EF',
      'accent-soft': '#3F384E',
      'accent-2': '#C9B7E6',
      'on-accent-2': '#271C3A',
      secondary: '#A08BC4',
      focus: '#DCCEF5',
      success: '#6CC891',
      'success-soft': '#2A3538',
      warning: '#E3B562',
      'warning-soft': '#3D3230',
      danger: '#F28B8F',
      'danger-soft': '#3F2B38',
      info: '#80B9E8',
      'info-soft': '#2D3346',
      'text-on-status': '#14111C',
    },
  },
  slate: {
    light: {
      bg: '#F0F3F6',
      surface: '#FFFFFF',
      'surface-2': '#E6EAEF',
      'surface-3': '#DCE3E8',
      border: '#D9E0E6',
      'border-strong': '#7A8590',
      text: '#293746',
      'text-2': '#53616E',
      'text-3': '#5C6A76',
      'text-on-accent': '#FFFFFF',
      accent: '#34465A',
      'accent-hover': '#2A3848',
      'accent-soft': '#DCE4EA',
      'accent-2': '#A7BBCB',
      'on-accent-2': '#293746',
      secondary: '#64788C',
      focus: '#34465A',
      success: '#216A42',
      'success-soft': '#E4EDE8',
      warning: '#865200',
      'warning-soft': '#F0EAE0',
      danger: '#A52D3D',
      'danger-soft': '#F4E6E8',
      info: '#245C8A',
      'info-soft': '#E5EBF1',
      'text-on-status': '#FFFFFF',
    },
    dark: {
      bg: '#11161C',
      surface: '#192028',
      'surface-2': '#232A33',
      'surface-3': '#2D353D',
      border: '#2F373F',
      'border-strong': '#6F757C',
      text: '#EAEEF2',
      'text-2': '#AEB9C4',
      'text-3': '#8A949D',
      'text-on-accent': '#0E1B28',
      accent: '#A3C0DB',
      'accent-hover': '#B4CBE1',
      'accent-soft': '#35404C',
      'accent-2': '#A7BBCB',
      'on-accent-2': '#1A2531',
      secondary: '#8296AA',
      focus: '#C6D6E4',
      success: '#6CC891',
      'success-soft': '#263B39',
      warning: '#E3B562',
      'warning-soft': '#393831',
      danger: '#F28B8F',
      'danger-soft': '#3C3138',
      info: '#80B9E8',
      'info-soft': '#293847',
      'text-on-status': '#11161C',
    },
  },
};

export const PALETTES: Record<PaletteId, Palette> = Object.fromEntries(
  PALETTE_IDS.map((id) => [id, { id, ...META[id], ...TOKENS[id] }]),
) as Record<PaletteId, Palette>;

/** The page background for a palette and scheme (browser theme-color, Android system bars). */
export const paletteBackground = (id: PaletteId, scheme: Scheme): string => PALETTES[id][scheme].bg;

/**
 * The CSS for every palette, written to `web/src/styles/palettes.css` by `npm run palettes -w web`
 * (a test fails if that file is out of date). `data-palette` picks the palette and `data-theme` light
 * or dark; with no `data-palette` the install default applies. `.theme-dark` forces the dark variant of
 * the current palette on one part of the page (the photo viewer).
 */
export function paletteCss(): string {
  const block = (selectors: string[], tokens: PaletteTokens, scheme: Scheme) =>
    `${selectors.join(',\n')} {\n${PALETTE_TOKENS.map((t) => `  --${t}: ${tokens[t]};`).join('\n')}\n  color-scheme: ${scheme};\n}\n`;
  const out = [
    '/* Generated from packages/shared/src/palettes.ts by `npm run palettes -w web`. Do not edit by hand. */\n',
  ];
  for (const id of PALETTE_IDS) {
    const p = PALETTES[id];
    const root = `:root[data-palette='${id}']`;
    const isDefault = id === DEFAULT_PALETTE;
    out.push(block([...(isDefault ? [':root'] : []), root], p.light, 'light'));
    out.push(
      block(
        [...(isDefault ? [":root:not([data-palette])[data-theme='dark']", ':root:not([data-palette]) .theme-dark'] : []), `${root}[data-theme='dark']`, `${root} .theme-dark`],
        p.dark,
        'dark',
      ),
    );
  }
  return out.join('\n');
}
