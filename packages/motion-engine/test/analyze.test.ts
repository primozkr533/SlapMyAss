import { describe, expect, it } from 'vitest';
import { analyzeTrace, capSamples, fromTuple, generateFixture, toTuple, type FixtureKind } from '../src/index.js';

const RATES = [50, 60, 100, 120, 200];

describe('gesture analysis: rejection of non-gestures', () => {
  const cases: [FixtureKind, string[]][] = [
    ['stationary', ['too_weak']],
    ['handling', ['too_weak', 'handling', 'repetitive']],
    ['walking', ['too_weak', 'repetitive']],
    ['shaking', ['shake', 'repetitive']],
    ['rotation', ['rotation_only', 'too_weak']],
    ['interrupted', ['sensor_gap']],
  ];
  for (const [kind, reasons] of cases) {
    for (const hz of RATES) {
      it(`${kind} @${hz}Hz is rejected`, () => {
        const r = analyzeTrace(generateFixture(kind, { rateHz: hz, seed: 11 }));
        expect(r.valid).toBe(false);
        expect(reasons).toContain(r.reason);
      });
    }
  }
});

describe('gesture analysis: controlled gestures', () => {
  for (const kind of ['weak', 'medium', 'strong', 'precise', 'uncontrolled'] as const) {
    for (const hz of RATES) {
      it(`${kind} @${hz}Hz is a valid gesture`, () => {
        const r = analyzeTrace(generateFixture(kind, { rateHz: hz, seed: 3 }));
        expect(r.valid).toBe(true);
        expect(r.features!.zeroCrossings).toBeLessThan(5);
      });
    }
  }

  it('peak acceleration orders weak < medium < precise < strong < uncontrolled', () => {
    const peak = (k: FixtureKind) => analyzeTrace(generateFixture(k, { seed: 5 })).features!.peakAcc;
    expect(peak('weak')).toBeLessThan(peak('medium'));
    expect(peak('medium')).toBeLessThan(peak('precise'));
    expect(peak('precise')).toBeLessThan(peak('strong'));
    expect(peak('strong')).toBeLessThan(peak('uncontrolled'));
  });

  it('features are consistent across sampling frequencies (resampled to a uniform grid)', () => {
    const peaks = RATES.map((hz) => analyzeTrace(generateFixture('precise', { rateHz: hz, seed: 9 })).features!.peakAcc);
    const min = Math.min(...peaks);
    const max = Math.max(...peaks);
    expect((max - min) / max).toBeLessThan(0.12);
  });

  it('derives linear acceleration from acceleration-including-gravity when linear is missing', () => {
    const withLin = analyzeTrace(generateFixture('medium', { seed: 4, linear: true }));
    const noLin = analyzeTrace(generateFixture('medium', { seed: 4, linear: false }));
    expect(noLin.valid).toBe(true);
    expect(Math.abs(noLin.features!.peakAcc - withLin.features!.peakAcc)).toBeLessThan(2);
  });

  it('works without rotation rate', () => {
    expect(analyzeTrace(generateFixture('medium', { rotation: false })).valid).toBe(true);
  });

  it('handles null and non-finite sensor values', () => {
    const s = generateFixture('medium', { seed: 2 });
    s[10] = { ...s[10]!, lin: null, acc: null };
    s[20] = { ...s[20]!, lin: [NaN, 1, 1] };
    expect(analyzeTrace(s).valid).toBe(true);
  });

  it('rejects gestures that start before GO (false start)', () => {
    const s = generateFixture('medium', { seed: 2, t0: 0 });
    const r = analyzeTrace(s, { notBefore: 1500 });
    expect(r.valid).toBe(false);
    expect(r.reason).toBe('false_start');
  });

  it('accepts gestures that start after GO', () => {
    const s = generateFixture('medium', { seed: 2, t0: 0 });
    expect(analyzeTrace(s, { notBefore: 300 }).valid).toBe(true);
  });

  it('is deterministic: identical input gives identical features', () => {
    const a = analyzeTrace(generateFixture('medium', { seed: 77 }));
    const b = analyzeTrace(generateFixture('medium', { seed: 77 }));
    expect(a).toEqual(b);
  });

  it('is independent of sample order and duplicates', () => {
    const s = generateFixture('medium', { seed: 8 });
    const shuffled = [...s].reverse();
    shuffled.push(s[5]!);
    expect(analyzeTrace(shuffled).features).toEqual(analyzeTrace(s).features);
  });

  it('round-trips the compact wire format', () => {
    const s = generateFixture('medium', { seed: 8 });
    const back = s.map((x) => fromTuple(toTuple(x)));
    const a = analyzeTrace(s).features!;
    const b = analyzeTrace(back).features!;
    expect(Math.abs(a.peakAcc - b.peakAcc)).toBeLessThan(0.01);
  });

  it('caps sample count by decimation', () => {
    const s = generateFixture('medium', { rateHz: 400, lengthMs: 2500 });
    expect(capSamples(s, 300).length).toBe(300);
  });

  it('flags saturated sensors', () => {
    const s = generateFixture('uncontrolled', { seed: 1 });
    const clipped = s.map((x) => ({ ...x, lin: x.lin ? (x.lin.map((v) => Math.max(-39.2, Math.min(39.2, v))) as unknown as [number, number, number]) : null }));
    const r = analyzeTrace(clipped);
    expect(r.features!.saturated).toBe(true);
  });

  it('insufficient data is rejected', () => {
    expect(analyzeTrace([]).reason).toBe('insufficient_data');
  });
});
