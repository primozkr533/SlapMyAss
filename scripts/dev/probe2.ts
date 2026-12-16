import { analyzeTrace, generateFixture, randomSwing } from '../../packages/motion-engine/src/index.ts';
import { scoreGesture } from '../../packages/scoring-engine/src/index.ts';
import { mulberry32 } from '../../packages/shared/src/rng.ts';
const ctx = { reactionMs: 400, windowMs: 12000, sensitivity: 1, refs: [] };
for (const k of ['weak','medium','strong','precise','uncontrolled'] as const) {
  const r = analyzeTrace(generateFixture(k,{rateHz:60}));
  const s = scoreGesture(r.features!, ctx);
  console.log(k.padEnd(13), s.score, s.category, JSON.stringify(s.components), 'rough', r.features!.roughness);
}
for (const skill of [0.1,0.3,0.5,0.7,0.9,1]) {
  const rand = mulberry32(Math.round(skill*100)+3); const scores:number[]=[]; let inv=0;
  for (let i=0;i<200;i++){ const sw=randomSwing(rand,skill); const r=analyzeTrace(generateFixture('medium',{seed:i+1,swing:sw,rateHz:60})); if(!r.valid){inv++;continue;} scores.push(scoreGesture(r.features!,{...ctx,reactionMs:200+rand()*900}).score);}
  scores.sort((a,b)=>a-b); const q=(p:number)=>scores[Math.floor(p*(scores.length-1))];
  console.log('skill',skill,'invalid',inv,'p10',q(.1),'p50',q(.5),'p90',q(.9),'max',q(1));
}
