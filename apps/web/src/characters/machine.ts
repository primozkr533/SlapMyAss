import type { Pose } from './types';

/**
 * Character presentation state machine. Pure and independent of multiplayer state: the TV maps
 * room/game events to these events, and the renderer only reads the resulting state.
 */
export type CharState =
  | 'IDLE'
  | 'HIGHLIGHTED'
  | 'SELECTED'
  | 'DIMMED'
  | 'ENTERING_GAME'
  | 'GAME_IDLE'
  | 'REACTION_SOFT'
  | 'REACTION_MEDIUM'
  | 'REACTION_STRONG'
  | 'REACTION_LEGENDARY'
  | 'RETURNING_TO_IDLE'
  | 'CELEBRATION'
  | 'HIDDEN';

export type ReactionTier = 'soft' | 'medium' | 'strong' | 'legendary';

export type CharEvent =
  | { type: 'lobby'; selected: boolean | null; highlighted?: boolean }
  | { type: 'enterGame'; selected: boolean }
  | { type: 'entered' }
  | { type: 'react'; tier: ReactionTier }
  | { type: 'reactionDone' }
  | { type: 'returned' }
  | { type: 'celebrate'; selected: boolean }
  | { type: 'summary'; selected: boolean };

/**
 * Pose for a score, on the authoritative accepted score only:
 * 0-399 soft, 400-699 medium, 700-949 strong, 950-999 legendary (strong pose + celebration).
 */
export function reactionTierFor(score: number): ReactionTier {
  const s = Math.max(0, Math.min(999, Math.round(score)));
  if (s >= 950) return 'legendary';
  if (s >= 700) return 'strong';
  if (s >= 400) return 'medium';
  return 'soft';
}

/** How long each reaction holds before returning to the gameplay pose (ms). */
export const REACTION_HOLD: Record<ReactionTier, number> = { soft: 1000, medium: 1400, strong: 1800, legendary: 3000 };
export const PERFECT_HOLD = 3800;

const REACTION_STATE: Record<ReactionTier, CharState> = {
  soft: 'REACTION_SOFT',
  medium: 'REACTION_MEDIUM',
  strong: 'REACTION_STRONG',
  legendary: 'REACTION_LEGENDARY',
};

export function transition(state: CharState, ev: CharEvent): CharState {
  switch (ev.type) {
    case 'lobby':
      if (ev.selected === null) return ev.highlighted ? 'HIGHLIGHTED' : 'IDLE';
      return ev.selected ? 'SELECTED' : 'DIMMED';
    case 'enterGame':
      return ev.selected ? 'ENTERING_GAME' : 'HIDDEN';
    case 'entered':
      return state === 'ENTERING_GAME' || state === 'RETURNING_TO_IDLE' || state === 'GAME_IDLE' ? 'GAME_IDLE' : state;
    case 'react':
      // Only the active character reacts; a new reaction interrupts an older one cleanly.
      return state === 'HIDDEN' ? state : REACTION_STATE[ev.tier];
    case 'reactionDone':
      return state.startsWith('REACTION_') ? 'RETURNING_TO_IDLE' : state;
    case 'returned':
      return state === 'RETURNING_TO_IDLE' ? 'GAME_IDLE' : state;
    case 'celebrate':
      return ev.selected ? 'CELEBRATION' : 'HIDDEN';
    case 'summary':
      return ev.selected ? 'IDLE' : 'HIDDEN';
  }
}

export function poseFor(state: CharState): Pose {
  switch (state) {
    case 'SELECTED':
    case 'CELEBRATION':
      return 'selected';
    case 'ENTERING_GAME':
      return 'selected';
    case 'GAME_IDLE':
    case 'RETURNING_TO_IDLE':
      return 'back';
    case 'REACTION_SOFT':
      return 'reactionSoft';
    case 'REACTION_MEDIUM':
      return 'reactionMedium';
    case 'REACTION_STRONG':
    case 'REACTION_LEGENDARY':
      return 'reactionStrong';
    default:
      return 'idle';
  }
}

/** Pose fallbacks when an image is missing or failed to load. */
export const POSE_FALLBACK: Record<Pose, Pose[]> = {
  idle: ['selected'],
  selected: ['idle'],
  back: ['reactionSoft', 'reactionMedium'],
  reactionSoft: ['back', 'reactionMedium'],
  reactionMedium: ['reactionSoft', 'back'],
  reactionStrong: ['reactionMedium', 'reactionSoft', 'back'],
};
