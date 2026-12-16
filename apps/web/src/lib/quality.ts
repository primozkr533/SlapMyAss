export type Quality = 'high' | 'medium' | 'low' | 'compat';

/**
 * Picks a rendering tier for the 2D character stage. `?q=` overrides.
 *  high/medium: full-resolution character art; effects budget scales down on medium.
 *  low/compat:  720x1080 "lite" art (4x less decoded texture memory), no blur/blend layers.
 * Smart-TV browsers and low-memory devices start lower; the stage also lowers its effects
 * budget at runtime when frames are slow.
 */
export function detectQuality(): Quality {
  const q = new URLSearchParams(location.search).get('q');
  if (q === 'high' || q === 'medium' || q === 'low' || q === 'compat') return q;
  const ua = navigator.userAgent;
  const tv = /SMART-TV|SmartTV|Tizen|Web0S|webOS|NetCast|BRAVIA|AFT[A-Z]|CrKey|HbbTV|Android TV|GoogleTV/i.test(ua);
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  const cores = navigator.hardwareConcurrency ?? 4;
  if (tv) return mem <= 2 ? 'low' : 'medium';
  if (mem <= 2 || cores <= 2) return 'low';
  if (mem <= 4 || cores <= 4) return 'medium';
  return 'high';
}
