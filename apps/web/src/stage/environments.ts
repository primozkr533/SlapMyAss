import * as THREE from 'three';
import type { CharacterManifest } from '@sma/shared';

/**
 * Procedural stage sets: a shared game-show platform plus a themed backdrop per character
 * (tropical beach at sunset, neon city rooftop, sports arena). Everything is generated in code;
 * no external textures are needed.
 */

export interface StageSet {
  group: THREE.Group;
  update(t: number, dt: number): void;
  /** 0..1 extra brightness pulse on impacts. */
  pulse(amount: number): void;
  dispose(): void;
}

type Tier = 'high' | 'medium' | 'low';

const skyVert = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 p = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * p;
}`;

const skyFrag = /* glsl */ `
uniform vec3 top; uniform vec3 mid; uniform vec3 bottom; uniform vec3 sunColor; uniform vec3 sunDir; uniform float sunSize; uniform float time; uniform float stars;
varying vec3 vDir;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  float h = vDir.y;
  vec3 c = h > 0.08 ? mix(mid, top, smoothstep(0.08, 0.6, h)) : mix(bottom, mid, smoothstep(-0.15, 0.08, h));
  float s = max(dot(normalize(vDir), normalize(sunDir)), 0.0);
  c += sunColor * (smoothstep(1.0 - sunSize, 1.0 - sunSize * 0.6, s) * 1.4 + pow(s, 18.0) * 0.5);
  if (stars > 0.0 && h > 0.15) {
    vec2 g = floor(vec2(atan(vDir.z, vDir.x) * 160.0, h * 160.0));
    float st = step(0.996, hash(g)) * (0.6 + 0.4 * sin(time * 2.0 + hash(g + 3.0) * 20.0));
    c += vec3(st) * stars * smoothstep(0.15, 0.4, h);
  }
  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function sky(top: string, mid: string, bottom: string, sun: string, sunDir: THREE.Vector3, sunSize: number, stars: number) {
  const mat = new THREE.ShaderMaterial({
    vertexShader: skyVert,
    fragmentShader: skyFrag,
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      top: { value: new THREE.Color(top) },
      mid: { value: new THREE.Color(mid) },
      bottom: { value: new THREE.Color(bottom) },
      sunColor: { value: new THREE.Color(sun) },
      sunDir: { value: sunDir },
      sunSize: { value: sunSize },
      time: { value: 0 },
      stars: { value: stars },
    },
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(60, 32, 16), mat);
  mesh.renderOrder = -10;
  return { mesh, mat };
}

/** Circular game-show platform with an emissive rim and floor ring lights. */
function platform(accent: string, glow: string) {
  const g = new THREE.Group();
  const top = new THREE.Mesh(
    new THREE.CylinderGeometry(1.6, 1.68, 0.12, 64),
    new THREE.MeshStandardMaterial({ color: '#1b1022', roughness: 0.32, metalness: 0.4 }),
  );
  top.position.y = -0.06;
  top.receiveShadow = true;
  g.add(top);
  const rimMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(glow).multiplyScalar(1.6), toneMapped: false });
  const rim = new THREE.Mesh(new THREE.TorusGeometry(1.66, 0.016, 8, 96), rimMat);
  rim.rotation.x = Math.PI / 2;
  rim.position.y = -0.005;
  g.add(rim);
  const innerMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(accent).multiplyScalar(1.2), transparent: true, opacity: 0.55, toneMapped: false });
  const inner = new THREE.Mesh(new THREE.RingGeometry(0.72, 0.745, 64), innerMat);
  inner.rotation.x = -Math.PI / 2;
  inner.position.y = 0.002;
  g.add(inner);
  return { group: g, rimMat, innerMat };
}

function glowSprite(color: string, size: number) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const x = c.getContext('2d')!;
  const gr = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = gr;
  x.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  const m = new THREE.SpriteMaterial({ map: tex, color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false });
  const s = new THREE.Sprite(m);
  s.scale.setScalar(size);
  return s;
}

// ------------------------------------------------------------------------------------------ Beach

function beach(m: CharacterManifest, tier: Tier): StageSet {
  const group = new THREE.Group();
  const disposables: { dispose(): void }[] = [];
  const s = sky('#2a1450', '#ff7a59', '#ffb36b', '#ffe2a0', new THREE.Vector3(0, 0.07, 1), 0.035, 0.25);
  group.add(s.mesh);
  // Sea with animated glints.
  const seaMat = new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 } },
    vertexShader: `varying vec2 vUv; varying vec3 vW; void main(){ vUv=uv; vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }`,
    fragmentShader: `uniform float time; varying vec2 vUv; varying vec3 vW;
      float h(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
      void main(){ float d=clamp((vW.z-6.)/40.,0.,1.); vec3 deep=vec3(.12,.07,.28); vec3 near=vec3(.95,.42,.38);
        vec3 c=mix(near,deep,pow(d,.6));
        vec2 g=floor(vec2(vW.x*3.,vW.z*1.2)); float gl=step(.985,h(g+floor(time*2.)))*(1.-d)*smoothstep(4.,-4.,abs(vW.x));
        c+=vec3(1.,.85,.6)*gl*1.5; c+=vec3(1.,.7,.4)*pow(1.-abs(vW.x)/30.,8.)*.35*(1.-d*.5);
        gl_FragColor=vec4(c,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(120, 60), seaMat);
  sea.rotation.x = -Math.PI / 2;
  sea.position.set(0, -0.35, 36);
  group.add(sea);
  // Sand.
  const sand = new THREE.Mesh(new THREE.CircleGeometry(14, 48), new THREE.MeshStandardMaterial({ color: '#d9a273', roughness: 1 }));
  sand.rotation.x = -Math.PI / 2;
  sand.position.set(0, -0.12, 2);
  sand.receiveShadow = true;
  group.add(sand);
  // Palms (stylised silhouettes).
  const trunkMat = new THREE.MeshStandardMaterial({ color: '#4a2a22', roughness: 0.9 });
  const leafMat = new THREE.MeshStandardMaterial({ color: '#1f3a2c', roughness: 0.8, side: THREE.DoubleSide });
  const palm = (x: number, z: number, h: number, lean: number) => {
    const p = new THREE.Group();
    const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(lean * 0.4, h * 0.55, 0), new THREE.Vector3(lean, h, 0));
    const trunk = new THREE.Mesh(new THREE.TubeGeometry(curve, 12, 0.09, 6), trunkMat);
    p.add(trunk);
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      const leaf = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 0.32, 6, 1), leafMat);
      const pos = leaf.geometry.attributes.position as THREE.BufferAttribute;
      for (let v = 0; v < pos.count; v++) {
        const lx = pos.getX(v);
        pos.setY(v, pos.getY(v) * (1 - Math.abs(lx) / 0.95) - ((lx + 0.9) ** 2) * 0.22);
      }
      leaf.geometry.translate(0.9, 0, 0);
      leaf.position.set(lean, h, 0);
      leaf.rotation.set(0.25, a, -0.25);
      p.add(leaf);
    }
    p.position.set(x, -0.12, z);
    group.add(p);
    return p;
  };
  const palms = [palm(-4.2, 3.5, 4.4, 0.6), palm(4.6, 4.5, 5, -0.8), palm(-6.5, 8, 5.4, 0.4), palm(6.8, 9, 4.6, -0.3)];
  if (tier !== 'low') {
    // String lights.
    for (let i = 0; i < 14; i++) {
      const t = i / 13;
      const sp = glowSprite(i % 2 ? '#ffcf6b' : '#ff7aa8', 0.35);
      sp.position.set(-4 + t * 8.6, 3.6 - Math.sin(t * Math.PI) * 0.7, 3.8 + t);
      group.add(sp);
    }
  }
  const plat = platform(m.palette.accent, m.palette.glow);
  group.add(plat.group);
  disposables.push(seaMat, s.mat, trunkMat, leafMat);
  let pulse = 0;
  return {
    group,
    update(t, dt) {
      s.mat.uniforms.time!.value = t;
      seaMat.uniforms.time!.value = t;
      palms.forEach((p, i) => (p.rotation.z = Math.sin(t * 0.6 + i) * 0.015));
      pulse = Math.max(0, pulse - dt * 1.8);
      plat.rimMat.color.set(m.palette.glow).multiplyScalar(1.4 + pulse * 2.5);
    },
    pulse(a) {
      pulse = Math.min(1, pulse + a);
    },
    dispose() {
      disposables.forEach((d) => d.dispose());
    },
  };
}

// ------------------------------------------------------------------------------------------ City

function city(m: CharacterManifest, tier: Tier): StageSet {
  const group = new THREE.Group();
  const s = sky('#05040f', '#1a1240', '#3a1a5a', '#ff3d8b', new THREE.Vector3(0.2, 0.02, 1), 0.0, 1);
  group.add(s.mesh);
  const winMat = new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 } },
    vertexShader: `varying vec3 vW; varying vec3 vN; void main(){ vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; vN=normal; gl_Position=projectionMatrix*viewMatrix*w; }`,
    fragmentShader: `uniform float time; varying vec3 vW; varying vec3 vN;
      float h(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
      void main(){ vec2 uv = abs(vN.x)>.5 ? vW.zy : vW.xy; vec2 cell=floor(uv*vec2(2.2,3.)); vec2 f=fract(uv*vec2(2.2,3.));
        float lit=step(.58,h(cell+floor(vW.x*.1)*7.)); float win=step(.18,f.x)*step(f.x,.82)*step(.2,f.y)*step(f.y,.75);
        vec3 warm=mix(vec3(1.,.75,.45),vec3(.55,.75,1.),h(cell*1.7));
        vec3 c=vec3(.025,.02,.05)+warm*lit*win*(.7+.3*sin(time*.5+h(cell)*30.));
        float top=smoothstep(.0,.1,fract(vW.y*.02));
        gl_FragColor=vec4(c,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const rnd = mulberry(7);
  for (let i = 0; i < 46; i++) {
    const w = 1.4 + rnd() * 2.6;
    const h = 4 + rnd() * 16;
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, w), winMat);
    const ang = -1.25 + (i / 45) * 2.5;
    const r = 18 + rnd() * 14;
    b.position.set(Math.sin(ang) * r, h / 2 - 3, Math.cos(ang) * r);
    group.add(b);
  }
  // Rooftop floor (glossy) + railings.
  const floor = new THREE.Mesh(new THREE.CircleGeometry(12, 48), new THREE.MeshStandardMaterial({ color: '#141022', roughness: 0.18, metalness: 0.6 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.12;
  floor.receiveShadow = true;
  group.add(floor);
  // Neon signs.
  const neon = (color: string, x: number, y: number, z: number, w: number, h: number, ry: number) => {
    const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(2), toneMapped: false });
    const frame = new THREE.Group();
    const bar = (bw: number, bh: number, bx: number, by: number) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, 0.04), mat);
      mesh.position.set(bx, by, 0);
      frame.add(mesh);
    };
    bar(w, 0.05, 0, h / 2);
    bar(w, 0.05, 0, -h / 2);
    bar(0.05, h, -w / 2, 0);
    bar(0.05, h, w / 2, 0);
    frame.position.set(x, y, z);
    frame.rotation.y = ry;
    group.add(frame);
    if (tier !== 'low') {
      const light = new THREE.PointLight(color, 6, 7, 2);
      light.position.set(x, y, z - 0.4 * Math.sign(z));
      group.add(light);
    }
    return mat;
  };
  const neons = [neon('#ff2e88', -3.6, 2.4, 4.2, 2.2, 1.2, 0.5), neon('#3d7bff', 3.8, 2.8, 4.6, 1.6, 2, -0.5), neon('#b8c7ff', 0, 4.2, 7.5, 4, 0.6, 0)];
  const plat = platform(m.palette.accent, m.palette.glow);
  group.add(plat.group);
  let pulse = 0;
  return {
    group,
    update(t, dt) {
      s.mat.uniforms.time!.value = t;
      winMat.uniforms.time!.value = t;
      neons.forEach((n, i) => n.color.set(i === 0 ? '#ff2e88' : i === 1 ? '#3d7bff' : '#b8c7ff').multiplyScalar(1.6 + Math.sin(t * (3 + i)) * 0.15 + (Math.sin(t * 17 + i) > 0.97 ? -0.9 : 0) + pulse));
      pulse = Math.max(0, pulse - dt * 1.8);
      plat.rimMat.color.set(m.palette.glow).multiplyScalar(1.4 + pulse * 2.5);
    },
    pulse(a) {
      pulse = Math.min(1, pulse + a);
    },
    dispose() {
      winMat.dispose();
      s.mat.dispose();
    },
  };
}

// ------------------------------------------------------------------------------------------ Arena

function arena(m: CharacterManifest, tier: Tier): StageSet {
  const group = new THREE.Group();
  const s = sky('#020304', '#0a1210', '#111a18', '#000000', new THREE.Vector3(0, 1, 0), 0, 0);
  group.add(s.mesh);
  const floor = new THREE.Mesh(new THREE.CircleGeometry(14, 64), new THREE.MeshStandardMaterial({ color: '#1a2a22', roughness: 0.35, metalness: 0.2 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.12;
  floor.receiveShadow = true;
  group.add(floor);
  // Track lines.
  for (let i = 0; i < 4; i++) {
    const ring = new THREE.Mesh(new THREE.RingGeometry(3.2 + i * 0.9, 3.24 + i * 0.9, 96), new THREE.MeshBasicMaterial({ color: '#d9ffe0', transparent: true, opacity: 0.18 }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = -0.11;
    group.add(ring);
  }
  // Stands with a crowd of bobbing instanced figures.
  const crowdCount = tier === 'low' ? 160 : 520;
  const crowdGeo = new THREE.CapsuleGeometry(0.16, 0.3, 2, 6);
  const crowdMat = new THREE.MeshStandardMaterial({ color: '#2a3a34', roughness: 0.9 });
  const crowd = new THREE.InstancedMesh(crowdGeo, crowdMat, crowdCount);
  const base: THREE.Vector3[] = [];
  const rnd = mulberry(3);
  const col = new THREE.Color();
  const palette = ['#c6ff3d', '#ff6a1f', '#1fe4ff', '#ffffff', '#3a4a44', '#2a3a34', '#4a5a54'];
  for (let i = 0; i < crowdCount; i++) {
    const row = Math.floor(rnd() * 7);
    const ang = -1.2 + rnd() * 2.4;
    const r = 11 + row * 0.9;
    const p = new THREE.Vector3(Math.sin(ang) * r, 0.4 + row * 0.55, Math.cos(ang) * r);
    base.push(p);
    col.set(palette[Math.floor(rnd() * palette.length)]!);
    crowd.setColorAt(i, col);
  }
  group.add(crowd);
  const stands = new THREE.Mesh(
    new THREE.CylinderGeometry(15.5, 10.5, 4.4, 48, 1, true, -1.3, 2.6),
    new THREE.MeshStandardMaterial({ color: '#0d1512', roughness: 1, side: THREE.BackSide }),
  );
  stands.position.y = 1.2;
  group.add(stands);
  // Big LED ribbon.
  const ledMat = new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 }, a: { value: new THREE.Color(m.palette.primary) }, b: { value: new THREE.Color(m.palette.secondary) }, boost: { value: 0 } },
    vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `uniform float time; uniform vec3 a; uniform vec3 b; uniform float boost; varying vec2 vUv;
      void main(){ vec2 g=fract(vUv*vec2(420.,14.)); float dot_=smoothstep(.5,.2,length(g-.5));
        float w=sin(vUv.x*40.-time*3.)*.5+.5; vec3 c=mix(a,b,w)*(0.7+boost);
        gl_FragColor=vec4(c*dot_*1.6,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const led = new THREE.Mesh(new THREE.CylinderGeometry(10.4, 10.4, 0.6, 64, 1, true, -1.3, 2.6), ledMat);
  led.position.y = 0.25;
  group.add(led);
  // Floodlight glows.
  for (const x of [-7, 7]) {
    const g = glowSprite('#f2ffe8', 3);
    g.position.set(x, 9, 12);
    group.add(g);
  }
  const plat = platform(m.palette.accent, m.palette.glow);
  group.add(plat.group);
  const dummy = new THREE.Object3D();
  let pulse = 0;
  let cheer = 0;
  return {
    group,
    update(t, dt) {
      ledMat.uniforms.time!.value = t;
      pulse = Math.max(0, pulse - dt * 1.5);
      cheer = Math.max(0, cheer - dt * 0.6);
      ledMat.uniforms.boost!.value = pulse;
      for (let i = 0; i < crowdCount; i++) {
        const b = base[i]!;
        const j = Math.max(0, Math.sin(t * (5 + (i % 5)) + i)) * (0.03 + cheer * 0.25);
        dummy.position.set(b.x, b.y + j, b.z);
        dummy.rotation.y = Math.atan2(-b.x, -b.z);
        dummy.updateMatrix();
        crowd.setMatrixAt(i, dummy.matrix);
      }
      crowd.instanceMatrix.needsUpdate = true;
      plat.rimMat.color.set(m.palette.glow).multiplyScalar(1.4 + pulse * 2.5);
    },
    pulse(a) {
      pulse = Math.min(1, pulse + a);
      cheer = Math.min(1, cheer + a);
    },
    dispose() {
      ledMat.dispose();
      crowdGeo.dispose();
      crowdMat.dispose();
      s.mat.dispose();
    },
  };
}

export function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createSet(m: CharacterManifest, tier: Tier): StageSet {
  if (m.background === 'beach') return beach(m, tier);
  if (m.background === 'city') return city(m, tier);
  return arena(m, tier);
}
