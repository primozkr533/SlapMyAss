import type { CharacterId } from '@sma/shared';

/** Pose keys, exactly as used in public/assets/characters/manifest.json. */
export const POSES = ['idle', 'selected', 'back', 'reactionSoft', 'reactionMedium', 'reactionStrong'] as const;
export type Pose = (typeof POSES)[number];

export interface CharacterArt {
  id: CharacterId;
  name: string;
  assets: Partial<Record<Pose, string>>;
}

export interface ArtManifest {
  version: number;
  characters: CharacterArt[];
}

/** Measured silhouette of one pose (source pixels), written by scripts/character-art/analyze.py. */
export interface PoseAlignment {
  baseline: number;
  cx: number;
  headTop: number;
  height: number;
  hipY: number;
  bbox: number[];
  group: 'front' | 'rear';
  /** Render anchor (source px): the point placed on the character's floor position. */
  anchorX: number;
  anchorY: number;
  /** Uniform correction so every pose of a character has the same apparent height. */
  scale: number;
  residual: number[];
}

export interface CharacterAlignment {
  width: number;
  height: number;
  /** Reference figure height (head top to soles) in source px; 1 figure unit. */
  refHeight: number;
  poses: Partial<Record<Pose, PoseAlignment>>;
}

/** Camera framing in figure units (0 = top of head, 1 = soles). */
export interface Framing {
  /** Vertical span of the figure visible on screen (1 = whole body exactly fills the height). */
  span: number;
  /** Figure point placed at `screenY`. */
  focusY: number;
  /** Screen position of the focus point, 0..1 of the viewport height. */
  screenY: number;
  /** Horizontal screen position of the character centre, 0..1 of the viewport width. */
  screenX: number;
}

export interface CharacterLook {
  /** Main, secondary and highlight colours of the character's stage lighting. */
  colors: { key: string; mid: string; hi: string; deep: string };
  /** Seconds of the idle breathing cycle (each character differs so they never sync). */
  idlePeriod: number;
  idlePhase: number;
  /** Gameplay (rear) camera. */
  gameplay: Framing;
  /** Reaction cameras by tier (widened so the face and pose read). */
  reaction: { soft: Framing; medium: Framing; strong: Framing; legendary: Framing };
  /** Lobby / summary / victory framing is shared, but each character can nudge it. */
  lobbyNudge: { x: number; y: number };
  /** Where the comic impact lands, in figure units relative to the rear pose. */
  impactPoint: { x: number; y: number };
}
