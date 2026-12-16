import * as THREE from 'three';

/**
 * Runtime materials for the generated characters. The GLBs carry geometry, skinning and
 * vertex colours; surface detail (denim twill, stitching, knit, hair strands, iris) is
 * procedural and computed in the shaders from the bind-pose position, so textures stay
 * glued to the fabric while the mesh deforms.
 */

type Shader = Parameters<NonNullable<THREE.Material['onBeforeCompile']>>[0];

function withBindPos(shader: Shader) {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vBindPos;\nvarying vec3 vBindNormal;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBindPos = position;\nvBindNormal = normal;');
  shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vBindPos;\nvarying vec3 vBindNormal;\n' + NOISE);
}

const NOISE = /* glsl */ `
float h31(vec3 p){ p = fract(p*0.3183099+.1); p*=17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
float vnoise(vec3 x){ vec3 i=floor(x); vec3 f=fract(x); f=f*f*(3.0-2.0*f);
  return mix(mix(mix(h31(i+vec3(0,0,0)),h31(i+vec3(1,0,0)),f.x),mix(h31(i+vec3(0,1,0)),h31(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(h31(i+vec3(0,0,1)),h31(i+vec3(1,0,1)),f.x),mix(h31(i+vec3(0,1,1)),h31(i+vec3(1,1,1)),f.x),f.y),f.z); }
`;

export interface MaterialSet {
  skin: THREE.Material;
  byName: (meshName: string, material: string | undefined) => THREE.Material;
  dispose(): void;
}

function irisTexture(color: string, ring: string): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  // Sphere UV: v = angle from the front pole / PI. Iris covers v < 0.16.
  g.fillStyle = '#f3efe9';
  g.fillRect(0, 0, S, S);
  const grad = g.createLinearGradient(0, 0, 0, S);
  const irisV = 0.165;
  grad.addColorStop(0, '#050506');
  grad.addColorStop(0.055, '#050506');
  grad.addColorStop(0.065, color);
  grad.addColorStop(irisV * 0.82, color);
  grad.addColorStop(irisV, ring);
  grad.addColorStop(irisV + 0.012, '#f3efe9');
  grad.addColorStop(0.5, '#efe6df');
  grad.addColorStop(1, '#e8d9d4');
  g.fillStyle = grad;
  g.fillRect(0, 0, S, S);
  // Radial fibres.
  for (let i = 0; i < 160; i++) {
    const x = Math.random() * S;
    g.strokeStyle = `rgba(255,255,255,${0.05 + Math.random() * 0.12})`;
    g.beginPath();
    g.moveTo(x, S * 0.06);
    g.lineTo(x + (Math.random() - 0.5) * 6, S * irisV * 0.95);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.flipY = false;
  return t;
}

export function createMaterials(opts: { iris: string; irisRing: string; scale: number; satin?: string; quality: 'high' | 'medium' | 'low' }): MaterialSet {
  const hq = opts.quality === 'high';
  const P = hq ? THREE.MeshPhysicalMaterial : THREE.MeshStandardMaterial;
  const mats: THREE.Material[] = [];
  const track = <T extends THREE.Material>(m: T) => (mats.push(m), m);

  const skin = track(
    new P({
      vertexColors: true,
      roughness: 0.52,
      ...(hq ? { sheen: 0.35, sheenRoughness: 0.6, sheenColor: new THREE.Color('#ffb59a'), clearcoat: 0.06, clearcoatRoughness: 0.5 } : {}),
    }),
  );
  // Cheap subsurface approximation: wrap lighting + warm terminator.
  skin.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <lights_fragment_end>',
      `#include <lights_fragment_end>
       reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(0.10, 0.035, 0.02);`,
    );
  };

  const hair = track(
    new P({
      vertexColors: true,
      roughness: 0.34,
      ...(hq ? { sheen: 0.8, sheenRoughness: 0.35, clearcoat: 0.25, clearcoatRoughness: 0.35 } : {}),
    }),
  );
  hair.onBeforeCompile = (shader) => {
    withBindPos(shader);
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
       float strands = vnoise(vec3(vBindPos.x * 520.0, vBindPos.y * 9.0, vBindPos.z * 520.0));
       diffuseColor.rgb *= 0.92 + 0.16 * strands;`,
    );
  };

  const denim = track(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }));
  denim.onBeforeCompile = (shader) => {
    withBindPos(shader);
    shader.uniforms.uScale = { value: opts.scale };
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uScale;').replace(
      '#include <color_fragment>',
      `#include <color_fragment>
       vec3 bp = vBindPos / uScale;
       // 3x1 twill: diagonal ribs + slub noise
       float tw = sin((bp.x * 1.0 + bp.y) * 1400.0 + bp.z * 900.0);
       float slub = vnoise(bp * vec3(60.0, 900.0, 60.0));
       diffuseColor.rgb *= 0.86 + 0.08 * tw + 0.14 * slub;
       // Gold topstitching: back pockets, yoke, waistband, side seams
       float stitch = 0.0;
       if (bp.z < -0.03) {
         float ax = abs(bp.x) - 0.074;
         float bottom = 0.858 + 0.018 * (abs(ax) / 0.042);
         float inX = 0.042 - abs(ax);
         float inY = min(0.958 - bp.y, bp.y - bottom);
         float edge = min(inX, inY);
         if (edge > 0.0 && edge < 0.0045) stitch = step(0.5, fract(length(bp.xy) * 700.0));
         if (abs(edge - 0.007) < 0.0012 && edge > 0.0) stitch = max(stitch, step(0.5, fract((bp.x + bp.y) * 700.0)));
         float yoke = 0.985 - 0.035 * smoothstep(0.0, 0.11, abs(bp.x));
         if (abs(bp.y - yoke) < 0.0013) stitch = max(stitch, step(0.4, fract(bp.x * 800.0)));
         if (abs(bp.x) < 0.0016 && bp.y > 0.86) stitch = max(stitch, step(0.4, fract(bp.y * 800.0)));
       }
       if (abs(bp.y - 1.013) < 0.0012 || abs(bp.y - 1.045) < 0.0012) stitch = max(stitch, step(0.4, fract(atan(bp.z, bp.x) * 140.0)));
       if (abs(vBindNormal.z) < 0.09 && abs(vBindNormal.x) > 0.9 && bp.y < 1.0) stitch = max(stitch, step(0.4, fract(bp.y * 700.0)) * 0.9);
       diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.58, 0.22), stitch * 0.9);`,
    );
  };

  const satin = track(
    new P({
      color: new THREE.Color(opts.satin ?? '#c41642'),
      roughness: 0.26,
      metalness: 0.0,
      ...(hq ? { sheen: 1, sheenRoughness: 0.25, sheenColor: new THREE.Color('#ff8fb0'), clearcoat: 0.4, clearcoatRoughness: 0.2 } : {}),
    }),
  );

  const swim = track(new P({ vertexColors: true, roughness: 0.42, ...(hq ? { sheen: 0.6, sheenRoughness: 0.4, clearcoat: 0.35, clearcoatRoughness: 0.25 } : {}) }));
  const athletic = track(new P({ vertexColors: true, roughness: 0.55, ...(hq ? { sheen: 0.7, sheenRoughness: 0.3, sheenColor: new THREE.Color('#ffffff') } : {}) }));
  athletic.onBeforeCompile = (shader) => {
    withBindPos(shader);
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
       float knit = sin(vBindPos.y * 2600.0) * sin(vBindPos.x * 2600.0 + vBindPos.z * 2600.0);
       diffuseColor.rgb *= 0.94 + 0.06 * knit;`,
    );
  };
  const leather = track(new P({ vertexColors: true, roughness: 0.32, ...(hq ? { clearcoat: 0.8, clearcoatRoughness: 0.2 } : {}) }));
  const shoe = track(new P({ vertexColors: true, roughness: 0.5, ...(hq ? { clearcoat: 0.2 } : {}) }));
  const plastic = track(new P({ vertexColors: true, roughness: 0.3 }));
  const eye = track(
    new P({
      map: irisTexture(opts.iris, opts.irisRing),
      roughness: 0.12,
      ...(hq ? { clearcoat: 1, clearcoatRoughness: 0.03 } : {}),
    }),
  );
  const flat = track(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 }));
  const brow = track(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2 }));
  const mouth = track(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, polygonOffset: true, polygonOffsetFactor: -2 }));

  return {
    skin,
    byName(name, material) {
      if (name === 'body' || name === 'head') return skin;
      if (name.startsWith('eye')) return eye;
      if (name.startsWith('lid')) return skin;
      if (name.startsWith('brow')) return brow;
      if (name === 'mouth') return mouth;
      switch (material) {
        case 'hair':
          return hair;
        case 'denim':
          return denim;
        case 'satin':
          return satin;
        case 'swim':
          return swim;
        case 'athletic':
          return athletic;
        case 'leather':
          return leather;
        case 'shoe':
          return shoe;
        case 'plastic':
          return plastic;
        default:
          return flat;
      }
    },
    dispose() {
      for (const m of mats) {
        const mm = m as THREE.MeshStandardMaterial;
        mm.map?.dispose();
        m.dispose();
      }
    },
  };
}
