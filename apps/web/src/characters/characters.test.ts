import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CHARACTER_IDS } from '@sma/shared';
import { ALIGNMENT } from './alignment.generated';
import { defaultManifest, parseManifest, variantUrl } from './assets';
import { LOBBY_SLOTS, LOOKS } from './config';
import { POSE_FALLBACK, poseFor, reactionTierFor, transition, type CharState } from './machine';
import { POSES } from './types';

const PUBLIC = fileURLToPath(new URL('../../public', import.meta.url));
const manifest = parseManifest(JSON.parse(readFileSync(`${PUBLIC}/assets/characters/manifest.json`, 'utf8')))!;

describe('character art manifest', () => {
  it('lists all three characters with all six poses, and every file exists (+ lite/thumb variants)', () => {
    expect(manifest.characters.map((c) => c.id)).toEqual(['luna', 'valentina', 'kira']);
    for (const c of manifest.characters) {
      for (const p of POSES) {
        const url = c.assets[p]!;
        expect(url, `${c.id}.${p}`).toMatch(/\.webp$/);
        for (const v of ['full', 'lite', 'thumb'] as const) expect(existsSync(PUBLIC + variantUrl(url, v)), `${v} ${url}`).toBe(true);
      }
    }
  });

  it('never references the high-resolution PNG sources', () => {
    expect(JSON.stringify(manifest)).not.toMatch(/\.png/);
  });

  it('rejects malformed manifests and the built-in fallback matches the file layout', () => {
    expect(parseManifest(null)).toBeNull();
    expect(parseManifest({ characters: [{ id: 3 }] })).toBeNull();
    expect(parseManifest({ characters: [{ id: 'luna', assets: { idle: 'http://evil/x.webp' } }] })!.characters[0]!.assets.idle).toBeUndefined();
    expect(defaultManifest()).toEqual({ ...manifest, characters: manifest.characters.map((c) => ({ ...c, name: c.name })) });
  });

  it('derives variant URLs next to the original', () => {
    expect(variantUrl('/assets/characters/luna/idle.webp', 'lite')).toBe('/assets/characters/luna/lite/idle.webp');
    expect(variantUrl('/assets/characters/luna/idle.webp', 'full')).toBe('/assets/characters/luna/idle.webp');
  });
});

describe('alignment data', () => {
  it('covers every pose with anchors inside the canvas and consistent apparent height', () => {
    for (const id of CHARACTER_IDS) {
      const a = ALIGNMENT[id]!;
      expect(a.width).toBe(1440);
      expect(a.height).toBe(2160);
      for (const p of POSES) {
        const pa = a.poses[p]!;
        expect(pa, `${id}.${p}`).toBeDefined();
        expect(pa.anchorX).toBeGreaterThan(a.width * 0.3);
        expect(pa.anchorX).toBeLessThan(a.width * 0.7);
        expect(pa.anchorY).toBeGreaterThan(a.height * 0.9);
        expect(pa.anchorY).toBeLessThanOrEqual(a.height);
        // Rendered height after correction stays within 3% of the reference: no size jumps between poses.
        expect(Math.abs((pa.height * pa.scale) / a.refHeight - 1)).toBeLessThan(0.03);
        // Registration residuals inside a pose group are small (a few px on a 2160 px canvas).
        expect(Math.hypot(pa.residual[0]!, pa.residual[1]!)).toBeLessThan(24);
      }
    }
  });
});

describe('presentation state machine', () => {
  it('maps scores to reaction tiers on the requested thresholds', () => {
    expect([0, 399, 400, 699, 700, 949, 950, 999].map(reactionTierFor)).toEqual(['soft', 'soft', 'medium', 'medium', 'strong', 'strong', 'legendary', 'legendary']);
    expect(reactionTierFor(-5)).toBe('soft');
    expect(reactionTierFor(1500)).toBe('legendary');
  });

  it('walks lobby -> game -> reaction -> back', () => {
    let s: CharState = 'IDLE';
    s = transition(s, { type: 'lobby', selected: true });
    expect([s, poseFor(s)]).toEqual(['SELECTED', 'selected']);
    s = transition(s, { type: 'enterGame', selected: true });
    expect(s).toBe('ENTERING_GAME');
    s = transition(s, { type: 'entered' });
    expect([s, poseFor(s)]).toEqual(['GAME_IDLE', 'back']);
    for (const [tier, pose] of [['soft', 'reactionSoft'], ['medium', 'reactionMedium'], ['strong', 'reactionStrong'], ['legendary', 'reactionStrong']] as const) {
      const r = transition(s, { type: 'react', tier });
      expect(poseFor(r)).toBe(pose);
      const back = transition(transition(r, { type: 'reactionDone' }), { type: 'returned' });
      expect(back).toBe('GAME_IDLE');
    }
    // A newer reaction interrupts an older one.
    expect(transition('REACTION_SOFT', { type: 'react', tier: 'strong' })).toBe('REACTION_STRONG');
  });

  it('dims unselected characters and hides them in game; hidden actors never react', () => {
    expect(transition('IDLE', { type: 'lobby', selected: false })).toBe('DIMMED');
    expect(poseFor('DIMMED')).toBe('idle');
    expect(transition('DIMMED', { type: 'enterGame', selected: false })).toBe('HIDDEN');
    expect(transition('HIDDEN', { type: 'react', tier: 'soft' })).toBe('HIDDEN');
    expect(transition('IDLE', { type: 'lobby', selected: null, highlighted: true })).toBe('HIGHLIGHTED');
    expect(transition('GAME_IDLE', { type: 'celebrate', selected: true })).toBe('CELEBRATION');
  });

  it('has a fallback chain for every pose that never points to itself', () => {
    for (const p of POSES) {
      expect(POSE_FALLBACK[p].length).toBeGreaterThan(0);
      expect(POSE_FALLBACK[p]).not.toContain(p);
    }
  });
});

describe('art direction config', () => {
  it('keeps the fixed lobby line-up and sane framings', () => {
    expect(LOBBY_SLOTS.luna).toBeLessThan(LOBBY_SLOTS.valentina);
    expect(LOBBY_SLOTS.valentina).toBeLessThan(LOBBY_SLOTS.kira);
    for (const id of CHARACTER_IDS) {
      const l = LOOKS[id];
      expect(l.gameplay.span).toBeLessThan(l.reaction.soft.span);
      expect(l.reaction.soft.span).toBeLessThanOrEqual(l.reaction.medium.span);
      expect(l.reaction.medium.span).toBeLessThanOrEqual(l.reaction.strong.span);
      expect(l.reaction.strong.span).toBeLessThanOrEqual(l.reaction.legendary.span);
    }
  });
});
