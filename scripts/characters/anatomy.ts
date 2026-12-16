import { ellipsoid, roundCone, capsule, smin, subtract, union, type SdfNode, type V3 } from './sdf.js';
import type { Joint } from './glb.js';

/**
 * Parametric adult female anatomy (stylised "collectible figure" proportions, ~7.4 heads tall).
 * All three characters share this sculpting rig but use different proportions, faces,
 * hair, clothing and shoes, so they read as different people, not recolours.
 */
export interface BodyParams {
  height: number; // metres
  shoulder: number;
  chest: number;
  bust: number;
  waist: number;
  hip: number;
  glute: number;
  thigh: number;
  calf: number;
  arm: number; // limb thickness / muscle tone
  head: number;
  jaw: number;
  chin: number;
  cheek: number;
  nose: number;
  noseLen: number;
  lip: number;
  lipW: number;
  eye: number;
  eyeSpacing: number;
  browArch: number;
  /** Athletic definition (deltoids, calves, abs). */
  tone: number;
}

export interface Prim {
  node: SdfNode;
  bone: string;
}

const s3 = (v: V3, k: number): V3 => [v[0] * k, v[1] * k, v[2] * k];

export function skeleton(p: BodyParams, hair: 'long' | 'ponytail'): Joint[] {
  const k = p.height / 1.7;
  const J = (name: string, parent: string | null, pos: V3): Joint => ({ name, parent, pos: s3(pos, k) });
  const joints: Joint[] = [
    J('root', null, [0, 0, 0]),
    J('hips', 'root', [0, 0.97, 0]),
    J('spine', 'hips', [0, 1.07, 0]),
    J('chest', 'spine', [0, 1.24, 0]),
    J('neck', 'chest', [0, 1.44, -0.012]),
    J('head', 'neck', [0, 1.535, 0.0]),
    J('jaw', 'head', [0, 1.57, 0.012]),
  ];
  for (const [side, sx] of [['L', 1], ['R', -1]] as const) {
    const m = (v: V3): V3 => [v[0] * sx, v[1], v[2]];
    joints.push(
      J(`eye${side}`, 'head', m([0.031 * p.eyeSpacing, 1.604, 0.0745])),
      J(`lid${side}`, 'head', m([0.031 * p.eyeSpacing, 1.604, 0.0745])),
      J(`brow${side}`, 'head', m([0.032 * p.eyeSpacing, 1.632, 0.083])),
      J(`mouth${side}`, 'head', m([0.017 * p.lipW, 1.546, 0.09])),
      J(`clavicle${side}`, 'chest', m([0.02, 1.4, -0.005])),
      J(`upperArm${side}`, `clavicle${side}`, m([0.162 * p.shoulder, 1.385, -0.015])),
      J(`foreArm${side}`, `upperArm${side}`, m([0.205 * p.shoulder, 1.125, -0.025])),
      J(`hand${side}`, `foreArm${side}`, m([0.232 * p.shoulder, 0.895, -0.006])),
      J(`thigh${side}`, 'hips', m([0.088 * p.hip, 0.915, 0])),
      J(`shin${side}`, `thigh${side}`, m([0.098, 0.505, 0.012])),
      J(`foot${side}`, `shin${side}`, m([0.104, 0.09, -0.014])),
      J(`toe${side}`, `foot${side}`, m([0.105, 0.02, 0.1])),
      J(`glute${side}`, 'hips', m([0.072 * p.hip, 0.9, -0.07])),
    );
  }
  if (hair === 'long') {
    joints.push(J('hair1', 'head', [0, 1.6, -0.085]), J('hair2', 'hair1', [0, 1.43, -0.12]), J('hair3', 'hair2', [0, 1.27, -0.125]));
  } else {
    joints.push(J('pony1', 'head', [0, 1.69, -0.055]), J('pony2', 'pony1', [0, 1.63, -0.15]), J('pony3', 'pony2', [0, 1.47, -0.175]));
  }
  return joints;
}

export interface Body {
  sdf: SdfNode;
  /** Torso + legs + neck, without arms and head: base surface for garments. */
  trunk: SdfNode;
  head: SdfNode;
  prims: Prim[];
  /** Face anchors (scaled). */
  anchors: Record<string, V3>;
}

/** Builds the body SDF. Coordinates are authored for a 1.70 m figure and scaled by height. */
export function buildBody(p: BodyParams): Body {
  const k = p.height / 1.7;
  const prims: Prim[] = [];
  const P = (node: SdfNode, bone: string) => {
    prims.push({ node, bone });
    return node;
  };
  const E = (c: V3, r: V3, bone: string, rx = 0, rz = 0) => P(ellipsoid(s3(c, k), s3(r, k), bone, rx, rz), bone);
  const C = (a: V3, b: V3, ra: number, rb: number, bone: string) => P(roundCone(s3(a, k), s3(b, k), ra * k, rb * k, bone), bone);
  const mirror = (sx: number) => (v: V3): V3 => [v[0] * sx, v[1], v[2]];

  // --- Torso ---------------------------------------------------------------------------------
  const torso: SdfNode[] = [
    E([0, 0.957, -0.004], [0.147 * p.hip, 0.112, 0.103], 'hips'),
    E([0, 1.03, 0.014], [0.125 * (p.waist + p.hip) / 2, 0.092, 0.088], 'spine'),
    E([0, 1.117, 0.0], [0.11 * p.waist, 0.08, 0.079], 'spine'),
    E([0, 1.255, 0.0], [0.124 * p.chest, 0.142, 0.09], 'chest'),
    E([0, 1.36, -0.01], [0.115 * p.shoulder, 0.06, 0.075], 'chest'),
  ];
  for (const sx of [1, -1]) {
    const m = mirror(sx);
    const side = sx > 0 ? 'L' : 'R';
    torso.push(
      E(m([0.072 * p.hip, 0.9, -0.066]), [0.087 * p.glute, 0.098 * p.glute, 0.079 * p.glute], `glute${side}`, -0.25),
      E(m([0.05, 1.276, 0.056]), [0.06 * p.bust, 0.056 * p.bust, 0.048 * p.bust], 'chest', 0.15, sx * 0.12),
      E(m([0.058, 1.315, -0.048]), [0.065, 0.085, 0.045], 'chest'),
      E(m([0.128 * p.shoulder, 1.383, -0.01]), [0.062, 0.042, 0.05], `clavicle${side}`),
      E(m([0.058, 1.408, -0.02]), [0.065, 0.028, 0.04], 'neck'),
      E(m([0.11 * p.hip, 0.965, -0.01]), [0.05, 0.07, 0.075], 'hips'),
    );
    if (p.tone > 0.5) torso.push(E(m([0.032, 1.08, 0.075]), [0.03, 0.07, 0.015], 'spine'));
  }
  const neck = C([0, 1.4, -0.014], [0, 1.535, 0.002], 0.047, 0.039, 'neck');

  // --- Head ----------------------------------------------------------------------------------
  const ey = 1.604;
  const ex = 0.031 * p.eyeSpacing;
  const eyeZ = 0.0745;
  const skull: SdfNode[] = [
    E([0, 1.62, -0.006], [0.079 * p.head, 0.097 * p.head, 0.091 * p.head], 'head'),
    E([0, 1.574, 0.026], [0.056 * p.jaw, 0.074, 0.068], 'head'),
    E([0, 1.6, 0.038], [0.064 * p.head, 0.048, 0.05], 'head'),
    E([0, 1.523, 0.054], [0.022 * p.chin, 0.02 * p.chin, 0.022], 'jaw'),
  ];
  for (const sx of [1, -1]) {
    const m = mirror(sx);
    skull.push(
      E(m([0.037 * p.jaw, 1.546, 0.028]), [0.025, 0.029, 0.038], 'jaw'),
      E(m([0.038, 1.587, 0.055]), [0.022 * p.cheek, 0.016 * p.cheek, 0.019], 'head'),
      E(m([0.078 * p.head, 1.594, 0.0]), [0.009, 0.023, 0.015], 'head'),
    );
  }
  const features: SdfNode[] = [
    // Nose: narrow bridge, rounded tip, soft nostrils.
    E([0, 1.59, 0.089], [0.0062 * p.nose, 0.02 * p.noseLen, 0.008], 'head', -0.42),
    E([0, 1.571, 0.0985], [0.0088 * p.nose, 0.0078, 0.0085], 'head'),
    // Lips.
    E([0, 1.5505, 0.0912], [0.0135 * p.lipW, 0.0034 * p.lip, 0.0055], 'head', 0.3),
    E([0, 1.5418, 0.09], [0.012 * p.lipW, 0.0041 * p.lip, 0.0057], 'jaw', -0.25),
  ];
  for (const sx of [1, -1]) {
    const m = mirror(sx);
    features.push(
      E(m([0.0078 * p.nose, 1.5685, 0.0935]), [0.0058, 0.0052, 0.0062], 'head'),
      E(m([ex + 0.001, 1.6265, 0.0765]), [0.024, 0.0075, 0.0105], `brow${sx > 0 ? 'L' : 'R'}`, 0, sx * -0.12),
    );
  }
  let head: SdfNode = union(skull, 0.018 * k);
  const feat = union(features, 0.003 * k);
  const headSkull = head;
  head = {
    box: union([headSkull, feat]).box,
    eval: (x, y, z) => smin(headSkull.eval(x, y, z), feat.eval(x, y, z), 0.0055 * k),
  };
  // Eye sockets fitted to the eyeballs.
  for (const sx of [1, -1]) head = subtract(head, ellipsoid(s3([sx * ex, ey, eyeZ], k), s3([0.0142 * p.eye, 0.0118 * p.eye, 0.0135], k)), 0.004 * k);

  // --- Arms ----------------------------------------------------------------------------------
  const arms: SdfNode[] = [];
  for (const sx of [1, -1]) {
    const m = mirror(sx);
    const side = sx > 0 ? 'L' : 'R';
    const sh = p.shoulder;
    const fingers: SdfNode[] = [];
    for (const [i, z] of [0.02, 0.0065, -0.0065, -0.019].entries()) {
      const len = [0.046, 0.052, 0.049, 0.04][i]!;
      fingers.push(C(m([0.243 * sh, 0.818, z]), m([0.247 * sh + 0.004, 0.818 - len, z * 1.12 + 0.004]), 0.0072, 0.0058, `hand${side}`));
    }
    fingers.push(C(m([0.238 * sh, 0.865, 0.027]), m([0.235 * sh, 0.826, 0.042]), 0.0085, 0.007, `hand${side}`));
    const arm = union(
      [
        C(m([0.162 * sh, 1.385, -0.015]), m([0.205 * sh, 1.125, -0.025]), 0.046 * p.arm, 0.033 * p.arm, `upperArm${side}`),
        E(m([0.17 * sh, 1.335, -0.012]), [0.046 * p.arm, 0.062, 0.049 * p.arm], `upperArm${side}`),
        C(m([0.205 * sh, 1.125, -0.025]), m([0.232 * sh, 0.895, -0.006]), 0.032 * p.arm, 0.0215, `foreArm${side}`),
        E(m([0.213 * sh, 1.06, -0.017]), [0.032 * p.arm, 0.068, 0.031 * p.arm], `foreArm${side}`),
        E(m([0.243 * sh, 0.85, 0.002]), [0.0165, 0.042, 0.034], `hand${side}`),
        union(fingers, 0.004 * k),
      ],
      0.016 * k,
    );
    arms.push(arm);
  }

  // --- Legs ----------------------------------------------------------------------------------
  const legs: SdfNode[] = [];
  for (const sx of [1, -1]) {
    const m = mirror(sx);
    const side = sx > 0 ? 'L' : 'R';
    legs.push(
      union(
        [
          C(m([0.086 * p.hip, 0.9, 0.0]), m([0.098, 0.505, 0.012]), 0.079 * p.thigh, 0.048, `thigh${side}`),
          E(m([0.106 * p.hip, 0.81, -0.004]), [0.058 * p.thigh, 0.13, 0.068 * p.thigh], `thigh${side}`),
          E(m([0.098, 0.505, 0.024]), [0.043, 0.048, 0.043], `shin${side}`),
          C(m([0.098, 0.49, 0.008]), m([0.104, 0.092, -0.014]), 0.043, 0.026, `shin${side}`),
          E(m([0.103, 0.37, -0.028]), [0.045 * p.calf, 0.095, 0.048 * p.calf], `shin${side}`),
          E(m([0.104, 0.075, -0.018]), [0.028, 0.035, 0.032], `foot${side}`),
          E(m([0.105, 0.04, 0.035]), [0.036, 0.032, 0.088], `foot${side}`),
          E(m([0.105, 0.03, 0.1]), [0.034, 0.022, 0.035], `toe${side}`),
        ],
        0.03 * k,
      ),
    );
  }

  const torsoSdf = union(torso, 0.045 * k);
  const legsSdf: SdfNode = {
    box: union(legs).box,
    eval: (x, y, z) => Math.min(legs[0]!.eval(x, y, z), legs[1]!.eval(x, y, z)),
  };
  const core: SdfNode = {
    box: union([torsoSdf, legsSdf, neck, head]).box,
    eval(x, y, z) {
      let d = smin(torsoSdf.eval(x, y, z), legsSdf.eval(x, y, z), 0.035 * k);
      if (y > 1.33 * k) {
        d = smin(d, neck.eval(x, y, z), 0.035 * k);
        if (y > 1.43 * k) d = smin(d, head.eval(x, y, z), 0.025 * k);
      }
      return d;
    },
  };
  const sdf: SdfNode = {
    box: union([core, ...arms]).box,
    eval(x, y, z) {
      let d = core.eval(x, y, z);
      // Arms blend only above the hip line so hands never fuse with the thighs.
      for (const a of arms) {
        const da = a.eval(x, y, z);
        d = y > 1.15 * k ? smin(d, da, 0.022 * k) : Math.min(d, da);
      }
      return d;
    },
  };
  const trunk: SdfNode = {
    box: union([torsoSdf, legsSdf]).box,
    eval(x, y, z) {
      let d = smin(torsoSdf.eval(x, y, z), legsSdf.eval(x, y, z), 0.035 * k);
      if (y > 1.33 * k) d = smin(d, neck.eval(x, y, z), 0.035 * k);
      return d;
    },
  };
  const anchors: Record<string, V3> = {
    eyeL: s3([ex, ey, eyeZ], k),
    eyeR: s3([-ex, ey, eyeZ], k),
    mouth: s3([0, 1.5462, 0.095], k),
    upperLip: s3([0, 1.5505, 0.0912], k),
    lowerLip: s3([0, 1.5418, 0.09], k),
    cheekL: s3([0.045, 1.575, 0.075], k),
    cheekR: s3([-0.045, 1.575, 0.075], k),
    nose: s3([0, 1.575, 0.1], k),
  };
  void capsule;
  return { sdf, trunk, head, prims, anchors };
}
