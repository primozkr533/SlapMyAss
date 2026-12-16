export type Quality = 'high' | 'medium' | 'low' | 'compat';

/**
 * Picks a rendering tier. `?q=` overrides. Without WebGL we fall back to the compatibility
 * renderer (pre-rendered character sprites, CSS animation). Smart-TV browsers and low-memory
 * devices start on lower tiers; the stage further lowers its resolution if frames are slow.
 */
export function detectQuality(): Quality {
  const q = new URLSearchParams(location.search).get('q');
  if (q === 'high' || q === 'medium' || q === 'low' || q === 'compat') return q;
  if (!hasWebGL()) return 'compat';
  const ua = navigator.userAgent;
  const tv = /SMART-TV|SmartTV|Tizen|Web0S|webOS|NetCast|BRAVIA|AFT[A-Z]|CrKey|HbbTV|Android TV|GoogleTV/i.test(ua);
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  const cores = navigator.hardwareConcurrency ?? 4;
  if (tv) return mem <= 2 ? 'low' : 'medium';
  if (mem <= 2 || cores <= 2) return 'low';
  if (mem <= 4 || cores <= 4) return 'medium';
  return 'high';
}

export function hasWebGL(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}
