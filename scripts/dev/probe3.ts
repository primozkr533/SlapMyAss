import { analyzeTrace, generateFixture } from '../../packages/motion-engine/src/index.ts';
import { scoreGesture } from '../../packages/scoring-engine/src/index.ts';
const f = analyzeTrace(generateFixture('precise', { seed: 3 })).features!;
console.log(f, scoreGesture(f, { reactionMs: 450, windowMs: 12000, sensitivity: 1, refs: [{ durationMs: f.durationMs, timeToPeakMs: f.timeToPeakMs, decelRatio: f.decelRatio }] }));
