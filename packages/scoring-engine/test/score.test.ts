import { describe, expect, it } from 'vitest';
import { analyzeTrace, generateFixture, randomSwing, type FixtureKind } from '@sma/motion-engine';
import { categoryFor, mulberry32 } from '@sma/shared';
import { accelerationQuality, combine, consistencyQuality, scoreGesture, scoreTouch, timingQuality, touchFeatures } from '../src/index.js';

const ctx = { reactionMs: 450, windowMs: 12000, sensitivity: 1, refs: [] };
const scoreOf = (k: FixtureKind, seed = 3, c = ctx) => scoreGesture(analyzeTrace(generateFixture(k, { seed })).features!, c).score;

describe('score limits and determinism', () => {
  it('combine() is bounded to 0..999 and reaches both ends', () => {
    expect(combine({ acceleration: 0, timing: 0, smoothness: 0, deceleration: 0, consistency: 0 }).score).toBe(0);
    expect(combine({ acceleration: 1, timing: 1, smoothness: 1, deceleration: 1, consistency: 1 }).score).toBe(999);
    expect(combine({ acceleration: 5, timing: 5, smoothness: 5, deceleration: 5, consistency: 5 }).score).toBe(999);
    expect(combine({ acceleration: -1, timing: -1, smoothness: -1, deceleration: -1, consistency: -1 }).score).toBe(0);
  });

  it('a perfect 999 is achievable from a real (synthetic) gesture with matching reference', () => {
    const f = analyzeTrace(generateFixture('precise', { seed: 3 })).features!;
    const s = scoreGesture(f, { ...ctx, refs: [{ durationMs: f.durationMs, timeToPeakMs: f.timeToPeakMs, decelRatio: f.decelRatio }] });
    expect(s.score).toBe(999);
    expect(s.category).toBe('legendary');
  });

  it('identical input produces identical scores', () => {
    for (let i = 0; i < 20; i++) expect(scoreOf('medium', i)).toBe(scoreOf('medium', i));
  });

  it('every component stays in [0,1]', () => {
    const rand = mulberry32(1);
    for (let i = 0; i < 200; i++) {
      const r = analyzeTrace(generateFixture('medium', { seed: i, swing: randomSwing(rand, rand()) }));
      if (!r.valid) continue;
      const s = scoreGesture(r.features!, { ...ctx, reactionMs: rand() * 12000 });
      for (const v of Object.values(s.components)) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
      expect(s.score).toBeGreaterThanOrEqual(0);
      expect(s.score).toBeLessThanOrEqual(999);
    }
  });
});

describe('balancing targets (synthetic fixtures)', () => {
  it('a hard uncontrolled swing scores lower than a smooth controlled one', () => {
    expect(scoreOf('uncontrolled')).toBeLessThan(scoreOf('precise'));
    expect(scoreOf('uncontrolled')).toBeLessThan(scoreOf('medium'));
    expect(scoreOf('strong')).toBeLessThan(scoreOf('precise'));
  });

  it('weak / beginner gestures land roughly in 200-500', () => {
    const s = scoreOf('weak');
    expect(s).toBeGreaterThanOrEqual(200);
    expect(s).toBeLessThanOrEqual(520);
  });

  it('decent gestures land in 600-850', () => {
    const s = scoreOf('medium');
    expect(s).toBeGreaterThanOrEqual(600);
    expect(s).toBeLessThanOrEqual(850);
  });

  it('precise controlled gestures exceed 900', () => {
    expect(scoreOf('precise')).toBeGreaterThan(900);
  });

  it('acceleration has diminishing returns and declines above the sweet spot', () => {
    expect(accelerationQuality(20)).toBeLessThan(accelerationQuality(30));
    expect(accelerationQuality(35)).toBe(1);
    expect(accelerationQuality(60)).toBeLessThan(1);
    expect(accelerationQuality(150)).toBeGreaterThanOrEqual(0.3);
    expect(accelerationQuality(150)).toBeLessThan(accelerationQuality(60));
    expect(accelerationQuality(35, 1, true)).toBeLessThanOrEqual(0.6);
  });

  it('sensitivity is clamped, so a weak calibration cannot inflate scores beyond 6 %', () => {
    expect(accelerationQuality(20, 5)).toBe(accelerationQuality(20, 1.06));
  });

  it('late swings lose timing quality', () => {
    expect(timingQuality(400, 300, 12000)).toBeGreaterThan(timingQuality(9000, 300, 12000));
  });

  it('consistency uses shape only', () => {
    const f = analyzeTrace(generateFixture('medium', { seed: 1 })).features!;
    expect(consistencyQuality(f, [])).toBe(0.75);
    expect(consistencyQuality(f, [{ durationMs: f.durationMs, timeToPeakMs: f.timeToPeakMs, decelRatio: f.decelRatio }])).toBe(1);
    expect(consistencyQuality(f, [{ durationMs: 900, timeToPeakMs: 800, decelRatio: 0.1 }])).toBeLessThan(0.3);
  });

  it('skill distribution of simulated players is ordered', () => {
    const med = (skill: number) => {
      const rand = mulberry32(42);
      const s: number[] = [];
      for (let i = 0; i < 120; i++) {
        const r = analyzeTrace(generateFixture('medium', { seed: i + 1, swing: randomSwing(rand, skill) }));
        if (r.valid) s.push(scoreGesture(r.features!, ctx).score);
      }
      s.sort((a, b) => a - b);
      return s[Math.floor(s.length / 2)]!;
    };
    expect(med(0.1)).toBeLessThan(med(0.9));
  });
});

describe('categories', () => {
  it('maps every score to the right category', () => {
    expect(categoryFor(0).id).toBe('butterfly');
    expect(categoryFor(199).id).toBe('butterfly');
    expect(categoryFor(200).id).toBe('rookie');
    expect(categoryFor(400).id).toBe('nice');
    expect(categoryFor(600).id).toBe('heavy');
    expect(categoryFor(800).id).toBe('master');
    expect(categoryFor(949).id).toBe('master');
    expect(categoryFor(950).id).toBe('legendary');
    expect(categoryFor(999).id).toBe('legendary');
  });
});

describe('touch fallback scoring', () => {
  const swipe = (ms: number, px: number, steps = 12): [number, number, number][] =>
    Array.from({ length: steps + 1 }, (_, i) => {
      const tau = i / steps;
      const pos = 10 * tau ** 3 - 15 * tau ** 4 + 6 * tau ** 5;
      return [1000 + tau * ms, 200, 100 + pos * px];
    });
  it('scores a controlled swipe', () => {
    const f = touchFeatures(swipe(180, 400), [400, 800])!;
    const s = scoreTouch(f, { reactionMs: 400, windowMs: 12000, refs: [] })!;
    expect(s.score).toBeGreaterThan(500);
  });
  it('rejects a tiny tap', () => {
    const f = touchFeatures(swipe(60, 20), [400, 800])!;
    expect(scoreTouch(f, { reactionMs: 400, windowMs: 12000, refs: [] })).toBeNull();
  });
});
