import { analyzeTrace, generateFixture } from '../../packages/motion-engine/src/index.ts';
for (const k of ['stationary','handling','walking','weak','medium','strong','precise','uncontrolled','shaking','rotation','interrupted'] as const) {
  for (const hz of [60,100]) {
    const r = analyzeTrace(generateFixture(k,{rateHz:hz}));
    const f = r.features;
    console.log(k.padEnd(13),hz,r.valid?'VALID':'rej:'+r.reason, f?`peak=${f.peakAcc.toFixed(1)} dur=${f.durationMs.toFixed(0)} ttp=${f.timeToPeakMs.toFixed(0)} dr=${f.decelRatio} sharp=${f.decelSharpness} zc=${f.zeroCrossings} xp=${f.extraPeaks} tv=${f.tvRatio} off=${f.offAxis} set=${f.settleRatio} rot=${f.peakRot.toFixed(0)}`:'');
  }
}
