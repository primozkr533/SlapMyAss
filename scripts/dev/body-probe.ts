import { buildBody, type BodyParams } from '../characters/anatomy.ts';
import { surfaceNets } from '../characters/mesher.ts';
const p: BodyParams = { height: 1.7, shoulder: 1, chest: 1, bust: 1, waist: 1, hip: 1, glute: 1, thigh: 1, calf: 1, arm: 1, head: 1, jaw: 1, chin: 1, cheek: 1, nose: 1, noseLen: 1, lip: 1, lipW: 1, eye: 1, eyeSpacing: 1, browArch: 1, tone: 0 };
const b = buildBody(p);
console.log('box', b.sdf.box);
const t = performance.now();
const m = surfaceNets(b.sdf, { min: [-0.3, 0, -0.2], max: [0.3, 1.75, 0.2] }, 0.0045);
console.log('verts', m.positions.length / 3, 'tris', m.indices.length / 3, 'ms', Math.round(performance.now() - t));
