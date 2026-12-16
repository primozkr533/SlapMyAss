import { translate, type I18nKey, type Language } from '@sma/shared';

export type T = (key: I18nKey | string, vars?: Record<string, string | number>) => string;

export function makeT(lang: Language): T {
  return (key, vars) => translate(lang, key, vars);
}

export function detectLanguage(): Language {
  const q = new URLSearchParams(location.search).get('lang');
  if (q === 'en' || q === 'sl' || q === 'it') return q;
  const stored = localStorage.getItem('sma.lang');
  if (stored === 'en' || stored === 'sl' || stored === 'it') return stored;
  const nav = (navigator.language || 'en').slice(0, 2).toLowerCase();
  return nav === 'sl' || nav === 'it' ? nav : 'en';
}
