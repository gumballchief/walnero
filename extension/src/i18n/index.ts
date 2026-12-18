/// <reference types="vite/client" />
// Walnero's screens in other languages. The English text is the key: t('Send') looks it up in the chosen language and falls
// back to the English itself, so nothing ever shows blank. Live values go in as {0}, {1}: t('Get paid in {0}.', [name]).
// The dictionaries live in ./lang/<code>.json (made by the swarm from scripts/i18n-keys.mjs, checked by its tests).

export const LANGUAGES: readonly { code: string; name: string }[] = [
  { code: 'en', name: 'English' },
  { code: 'zh', name: '简体中文' },
  { code: 'es', name: 'Español' },
  { code: 'pt', name: 'Português (Brasil)' },
  { code: 'ru', name: 'Русский' },
  { code: 'de', name: 'Deutsch' },
  { code: 'fr', name: 'Français' },
  { code: 'ja', name: '日本語' },
  { code: 'ko', name: '한국어' },
  { code: 'tr', name: 'Türkçe' },
  { code: 'it', name: 'Italiano' },
];
const KEY = 'walnero-lang';
const loaders = import.meta.glob<{ default: Record<string, string> }>('./lang/*.json');

let dict: Record<string, string> = {};
let current = 'en';

export function t(text: string, vars?: unknown[]): string {
  const s = dict[text] ?? text;
  return vars ? s.replace(/\{(\d+)\}/g, (m, i) => (vars[Number(i)] === undefined ? m : String(vars[Number(i)]))) : s;
}

export const language = () => current;

/** The language picked in Settings, else the device's own language when Walnero has it, else English. */
export function savedLanguage(): string {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved && LANGUAGES.some((l) => l.code === saved)) return saved;
  } catch { /* storage blocked: fall through */ }
  const device = (navigator.languages?.[0] ?? navigator.language ?? 'en').toLowerCase().split('-')[0] ?? 'en';
  return LANGUAGES.some((l) => l.code === device) ? device : 'en';
}

/** Loads a language before the screens are drawn. English needs nothing. */
export async function loadLanguage(code: string): Promise<void> {
  const load = loaders[`./lang/${code}.json`];
  if (code === 'en' || !load) { dict = {}; current = 'en'; } else {
    try {
      dict = (await load()).default;
      current = code;
    } catch {
      dict = {};
      current = 'en';
    }
  }
  // The page's language, so long words in the big headlines break with a hyphen in the right places.
  try { document.documentElement.lang = current; } catch { /* no document */ }
}

/** Saves the choice; the caller reloads the screens so every word changes at once. */
export function chooseLanguage(code: string): void {
  try { localStorage.setItem(KEY, code); } catch { /* storage blocked */ }
}
