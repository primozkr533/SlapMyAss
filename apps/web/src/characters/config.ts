import type { CharacterId } from '@sma/shared';
import type { CharacterLook, Framing } from './types';

/**
 * Art direction per character: stage colours, idle timing and camera framings.
 * Framings are in figure units (0 = top of head, 1 = soles) so they survive any viewport size.
 * Tuned visually against the actual illustrations at 1280x720, 1920x1080 and 3840x2160.
 */
const f = (span: number, focusY: number, screenY: number, screenX = 0.5): Framing => ({ span, focusY, screenY, screenX });

export const LOOKS: Record<CharacterId, CharacterLook> = {
  luna: {
    colors: { key: '#ff3d55', mid: '#ff7a59', hi: '#ffcf5a', deep: '#2a0815' },
    idlePeriod: 4.3,
    idlePhase: 0,
    gameplay: f(0.68, 0.48, 0.5, 0.42),
    reaction: { soft: f(0.92, 0.44, 0.5, 0.42), medium: f(1.0, 0.47, 0.5, 0.4), strong: f(1.14, 0.5, 0.53, 0.38), legendary: f(1.2, 0.5, 0.54, 0.38) },
    lobbyNudge: { x: 0, y: 0 },
    impactPoint: { x: 0.02, y: 0.5 },
  },
  valentina: {
    colors: { key: '#3d6bff', mid: '#8b4dff', hi: '#a9d4ff', deep: '#0b0a2e' },
    idlePeriod: 5.1,
    idlePhase: 1.7,
    gameplay: f(0.68, 0.49, 0.5, 0.42),
    reaction: { soft: f(0.92, 0.45, 0.5, 0.42), medium: f(1.0, 0.47, 0.5, 0.4), strong: f(1.14, 0.5, 0.53, 0.38), legendary: f(1.2, 0.5, 0.54, 0.38) },
    lobbyNudge: { x: 0, y: 0 },
    impactPoint: { x: 0.01, y: 0.5 },
  },
  kira: {
    colors: { key: '#12c98a', mid: '#1fd8d0', hi: '#b4ffe0', deep: '#03231d' },
    idlePeriod: 4.7,
    idlePhase: 3.1,
    gameplay: f(0.68, 0.48, 0.5, 0.42),
    reaction: { soft: f(0.92, 0.44, 0.5, 0.42), medium: f(1.0, 0.47, 0.5, 0.4), strong: f(1.14, 0.5, 0.53, 0.38), legendary: f(1.2, 0.5, 0.54, 0.38) },
    lobbyNudge: { x: 0, y: 0 },
    impactPoint: { x: 0.01, y: 0.5 },
  },
};

/** Fallback look for characters added to the manifest before they get their own entry. */
export function lookFor(id: string): CharacterLook {
  return (LOOKS as Record<string, CharacterLook>)[id] ?? { ...LOOKS.valentina };
}

/** Fixed lobby line-up: Luna left, Valentina centre, Kira right. Screen x of each, 0..1. */
export const LOBBY_SLOTS: Record<CharacterId, number> = { luna: 0.37, valentina: 0.5, kira: 0.63 };
/** Lobby figure height (fraction of the viewport) and floor line. */
export const LOBBY = { height: 0.72, floor: 0.86, selectedScale: 1.11, selectedDrop: 0.02, dimBrightness: 0.64, backScale: 0.95, nameplateTop: 0.895 };
