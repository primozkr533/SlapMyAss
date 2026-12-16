import type { Language } from '../constants.js';
import { en, type Dict } from './en.js';
import { sl } from './sl.js';
import { it } from './it.js';

export type { Dict };
export type I18nKey = keyof Dict;

export const DICTIONARIES: Record<Language, Dict> = { en, sl, it };

/** Translate with {name} placeholder interpolation; falls back to English, then to the key. */
export function translate(lang: Language, key: I18nKey | string, vars?: Record<string, string | number>): string {
  const d = DICTIONARIES[lang] as Record<string, string>;
  let s = d[key] ?? (en as Record<string, string>)[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  return s;
}
