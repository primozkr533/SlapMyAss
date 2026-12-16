import { NICKNAME_MAX, ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from './constants.js';

/**
 * Nickname sanitisation: strips control characters, zero-width / bidi characters, HTML-significant
 * characters and collapses whitespace. Returns null if nothing usable remains.
 */
export function sanitizeNickname(raw: string): string | null {
  let s = raw.normalize('NFKC');
  // eslint-disable-next-line no-control-regex
  s = s.replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '');
  s = s.replace(/[<>&"'`\\/{}[\]]/g, '');
  s = s.replace(/\s+/g, ' ').trim();
  const chars = Array.from(s).slice(0, NICKNAME_MAX);
  s = chars.join('').trim();
  return s.length >= 1 ? s : null;
}

export function isRoomCode(s: string): boolean {
  if (s.length !== ROOM_CODE_LENGTH) return false;
  for (const ch of s) if (!ROOM_CODE_ALPHABET.includes(ch)) return false;
  return true;
}

export function normalizeRoomCode(s: string): string {
  return s.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, ROOM_CODE_LENGTH);
}
