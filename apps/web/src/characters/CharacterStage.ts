import gsap from 'gsap';
import { CHARACTER_IDS, type CharacterId } from '@sma/shared';
import './stage.css';
import { ArtLibrary } from './assets';
import { ALIGNMENT } from './alignment.generated';
import { LOBBY, LOBBY_SLOTS, lookFor } from './config';
import { PERFECT_HOLD, REACTION_HOLD, poseFor, reactionTierFor, transition, type CharEvent, type CharState, type ReactionTier } from './machine';
import { FxLayer } from './fx';
import { bakeBeam, bakeBokeh, bakeHalo, bakeRays } from './bake';
import type { CharacterAlignment, CharacterLook, Framing, Pose } from './types';

export type StageView = 'lobby' | 'gameplay' | 'victory' | 'summary';
export type QualityTier = 'high' | 'medium' | 'low' | 'compat';

/** Screen-space layout of one actor, tweened by GSAP and applied every frame. */
interface Lay {
  x: number; // px, horizontal position of the figure anchor (leg centre)
  y: number; // px, floor line (soles)
  h: number; // px, figure height (head top to soles)
  bright: number; // 0..1 brightness multiplier
  alpha: number;
  light: number; // spotlight / glow strength 0..1
}

interface Actor {
  id: CharacterId;
  look: CharacterLook;
  align: CharacterAlignment;
  el: HTMLDivElement;
  /** Lights + contact shadow, in a layer behind every figure so light never washes over a neighbour. */
  back: HTMLDivElement;
  figure: HTMLDivElement;
  cone: HTMLDivElement;
  pool: HTMLDivElement;
  glow: HTMLDivElement;
  shadow: HTMLDivElement;
  crown: HTMLDivElement;
  imgs: Map<Pose, HTMLImageElement>;
  pose: Pose | null;
  state: CharState;
  lay: Lay;
  tl: gsap.core.Timeline | null;
  jolt: { x: number; r: number };
  pop: number;
  appliedBright: number;
  appliedAlpha: number;
  visible: boolean;
  swapToken: number;
  /** Current reaction is the 999 maximum-score celebration (wider framing for the crown). */
  perfect: boolean;
}

const SWAP_FADE = 0.09; // s: short enough to never read as a double exposure
const BURST_WORDS: [number, string][] = [
  [0.85, 'KA-POW!'],
  [0.6, 'WHAM!'],
  [0.35, 'SLAP!'],
  [0, 'PAT!'],
];

let svgSeq = 0;
const BURST_SVG = (fill: string, stroke: string, word: string) => {
  const gid = `csb${++svgSeq}`;
  const pts: string[] = [];
  const n = 16;
  for (let i = 0; i < n * 2; i++) {
    const a = (i / (n * 2)) * Math.PI * 2 - Math.PI / 2;
    const r = i % 2 ? 30 + ((i * 7) % 5) : 48 - ((i * 5) % 6);
    pts.push(`${(50 + Math.cos(a) * r).toFixed(1)},${(50 + Math.sin(a) * r).toFixed(1)}`);
  }
  const fs = word.length > 5 ? 15 : 19;
  return `<svg viewBox="0 0 100 100" width="100%" height="100%" aria-hidden="true">
<defs><radialGradient id="${gid}" cx="50%" cy="45%" r="60%"><stop offset="0" stop-color="#fffbe6"/><stop offset=".45" stop-color="${fill}"/><stop offset="1" stop-color="${stroke}"/></radialGradient></defs>
<polygon points="${pts.join(' ')}" fill="#0b0710" transform="translate(1.5 3)"/>
<polygon points="${pts.join(' ')}" fill="url(#${gid})" stroke="#0b0710" stroke-width="2.2" stroke-linejoin="round"/>
<text x="50" y="${50 + fs * 0.36}" text-anchor="middle" font-size="${fs}" fill="#fff" stroke="#0b0710" stroke-width="2.6" transform="rotate(-8 50 50)">${word}</text>
</svg>`;
};

const CROWN_SVG = (gid: string) => `<svg viewBox="0 0 120 84" width="100%" height="100%" aria-hidden="true">
<defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff3b0"/><stop offset=".45" stop-color="#ffd23f"/><stop offset="1" stop-color="#c98a00"/></linearGradient></defs>
<path d="M8 74 L4 22 L32 46 L60 6 L88 46 L116 22 L112 74 Z" fill="url(#${gid})" stroke="#5a3a00" stroke-width="4" stroke-linejoin="round"/>
<rect x="8" y="66" width="104" height="14" rx="4" fill="url(#${gid})" stroke="#5a3a00" stroke-width="4"/>
<circle cx="60" cy="52" r="7" fill="#ff2e63" stroke="#5a3a00" stroke-width="3"/><circle cx="32" cy="58" r="5" fill="#3fe0d0" stroke="#5a3a00" stroke-width="3"/><circle cx="88" cy="58" r="5" fill="#3fe0d0" stroke="#5a3a00" stroke-width="3"/>
<circle cx="4" cy="20" r="5" fill="#fff3b0"/><circle cx="60" cy="5" r="5" fill="#fff3b0"/><circle cx="116" cy="20" r="5" fill="#fff3b0"/>
</svg>`;

/** Writes a style property only when its value actually changes (avoids needless style recalcs). */
function setStyle(el: HTMLElement, prop: 'transform' | 'opacity', value: string) {
  const k = `_${prop}` as const;
  const rec = el as HTMLElement & { _transform?: string; _opacity?: string };
  if (rec[k] === value) return;
  rec[k] = value;
  el.style[prop] = value;
}

function rgba(hex: string, a: number): string {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.replace(/./g, (c) => c + c) : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/**
 * The TV's character stage: the illustrated characters, their poses, lighting, camera framing
 * and arcade effects. DOM images (GPU-composited transforms) for the art, one canvas for
 * particles, GSAP for choreography. It knows nothing about rooms or sockets: the TV app maps game
 * events onto the small API below.
 */
export class CharacterStage {
  private root = document.createElement('div');
  private world = document.createElement('div');
  private lights = document.createElement('div');
  private figures = document.createElement('div');
  private overlay = document.createElement('div');
  private tints = new Map<CharacterId, HTMLDivElement>();
  private bokeh = document.createElement('div');
  private beams = document.createElement('div');
  private floor = document.createElement('div');
  private grid = document.createElement('div');
  private rays = document.createElement('div');
  private halo = document.createElement('div');
  private flash = document.createElement('div');
  private wipe = document.createElement('div');
  private dim = document.createElement('div');
  private fx: FxLayer;
  private lib: ArtLibrary;
  private actors = new Map<CharacterId, Actor>();
  private W = 1;
  private H = 1;
  private view: StageView = 'lobby';
  private selected: CharacterId = 'luna';
  private focus: CharacterId | null = null;
  private attractIdx = 0;
  private attractTimer: ReturnType<typeof setInterval> | null = null;
  private cam = { zoom: 1, ox: 0, oy: 0, shake: 0, px: 0.5, py: 0.5 };
  private raf = 0;
  private last = 0;
  private t = 0;
  private running = false;
  private frameWaiters: ((now: number) => void)[] = [];
  private frameTimes: number[] = [];
  private reactionTimer: ReturnType<typeof setTimeout> | null = null;
  private lastReaction: string | null = null;
  private disposed = false;
  private viewTl: gsap.core.Timeline | null = null;
  private readonly lite: boolean;
  reducedMotion = false;
  /** Called with (character, pose) when a pose had to fall back (missing / failed asset). */
  onAssetFallback?: (id: CharacterId, pose: Pose, shown: Pose) => void;

  constructor(
    private container: HTMLElement,
    readonly tier: QualityTier = 'high',
  ) {
    this.lite = tier === 'low' || tier === 'compat';
    this.lib = new ArtLibrary(this.lite ? 'lite' : 'full');
    this.fx = new FxLayer(tier === 'high' ? 420 : tier === 'medium' ? 260 : 120);
    this.root.className = 'cs-root';
    this.root.dataset.lite = this.lite ? '1' : '0';
    this.root.setAttribute('aria-hidden', 'true');

    const base = this.layer('cs-base');
    this.root.append(base);
    for (const id of CHARACTER_IDS) {
      const t = this.layer('cs-tint');
      const c = lookFor(id).colors;
      t.style.background = `radial-gradient(60% 75% at var(--tx, 50%) 42%, ${rgba(c.key, 0.5)} 0%, ${rgba(c.mid, 0.18)} 45%, rgba(0,0,0,0) 75%), radial-gradient(90% 50% at 50% 100%, ${rgba(c.deep, 0.9)} 0%, rgba(0,0,0,0) 70%)`;
      this.tints.set(id, t);
      this.root.append(t);
    }
    this.bokeh.className = 'cs-layer cs-bokeh';
    this.beams.className = 'cs-layer cs-beams';
    const beamDefs = [
      { x: 18, from: -22, to: 8, dur: 13, delay: -3, c: '--k1' },
      { x: 36, from: -10, to: 16, dur: 9.5, delay: -6, c: '--k3' },
      { x: 64, from: 12, to: -14, dur: 11, delay: -1, c: '--k2' },
      { x: 82, from: 20, to: -8, dur: 14, delay: -8, c: '--k1' },
    ];
    for (const b of beamDefs.slice(0, this.lite ? 2 : 4)) {
      const d = document.createElement('div');
      d.className = 'cs-beam';
      d.style.left = `${b.x}%`;
      d.style.setProperty('--from', `${b.from}deg`);
      d.style.setProperty('--to', `${b.to}deg`);
      d.style.setProperty('--dur', `${b.dur}s`);
      d.style.setProperty('--delay', `${b.delay}s`);
      d.dataset.tone = b.c;
      this.beams.append(d);
    }
    this.grid.className = 'cs-floor-grid';
    this.floor.className = 'cs-floor';
    this.rays.className = 'cs-rays';
    this.halo.className = 'cs-halo';
    this.root.append(this.bokeh, this.beams, this.grid, this.floor, this.halo, this.rays);

    this.world.className = 'cs-layer cs-world';
    this.lights.className = 'cs-layer';
    this.figures.className = 'cs-layer';
    this.world.append(this.lights, this.figures);
    this.dim.className = 'cs-layer cs-spotlight-dim';
    // The winner-spotlight dimmer sits under the characters: it darkens the stage, never the art.
    this.root.append(this.dim, this.world);
    this.root.append(this.fx.canvas);
    this.flash.className = 'cs-layer cs-flash';
    this.overlay.className = 'cs-layer';
    this.wipe.className = 'cs-wipe';
    this.overlay.append(this.wipe);
    gsap.set(this.wipe, { xPercent: -160, skewX: -18 });
    const vignette = this.layer('cs-vignette');
    this.root.append(vignette, this.flash, this.overlay);
    container.appendChild(this.root);
    this.resize();
    window.addEventListener('resize', this.resize);
  }

  private layer(cls: string) {
    const d = document.createElement('div');
    d.className = `cs-layer ${cls}`;
    return d;
  }

  // ------------------------------------------------------------------ loading

  /**
   * Loading order: the three idle poses (lobby can render), then the selected poses, then the
   * rear/reaction set of the selected character. Other rear sets are only HTTP-prefetched.
   */
  async load(onProgress?: (done: number, total: number) => void): Promise<void> {
    await this.lib.init();
    for (const id of CHARACTER_IDS) this.createActor(id);
    const total = 6;
    let done = 0;
    await Promise.all(
      CHARACTER_IDS.map(async (id) => {
        await this.ensurePose(id, 'idle');
        onProgress?.(++done, total);
      }),
    );
    for (const id of CHARACTER_IDS) this.showPose(this.actors.get(id)!, 'idle', 'cut');
    this.applyLayout(true);
    await Promise.all(
      CHARACTER_IDS.map(async (id) => {
        await this.ensurePose(id, 'selected');
        onProgress?.(++done, total);
      }),
    );
    this.applyLayout(true);
    void this.ensureRearSet(this.selected);
    const later = this.lib.characters.flatMap((c) => (c.id === this.selected ? [] : (['back', 'reactionSoft', 'reactionMedium', 'reactionStrong'] as Pose[]).map((p) => c.assets[p]!).filter(Boolean)));
    this.lib.prefetch(later);
  }

  private createActor(id: CharacterId) {
    if (this.actors.has(id)) return;
    const look = lookFor(id);
    const align = ALIGNMENT[id] ?? ALIGNMENT.valentina!;
    const el = document.createElement('div');
    el.className = 'cs-actor';
    el.dataset.character = id;
    el.style.setProperty('--a-key', look.colors.key);
    el.style.setProperty('--a-mid', look.colors.mid);
    el.style.setProperty('--a-hi', look.colors.hi);
    const mk = (cls: string) => {
      const d = document.createElement('div');
      d.className = cls;
      return d;
    };
    const glow = mk('cs-spot cs-glow');
    const cone = mk('cs-spot cs-cone');
    const pool = mk('cs-spot cs-pool');
    const shadow = mk('cs-shadow');
    const figure = mk('cs-figure');
    const crown = mk('cs-crown');
    crown.innerHTML = CROWN_SVG(`csc-${id}`);
    const back = document.createElement('div');
    back.className = 'cs-actor';
    back.style.setProperty('--a-key', look.colors.key);
    back.style.setProperty('--a-mid', look.colors.mid);
    back.style.setProperty('--a-hi', look.colors.hi);
    back.append(cone, glow, pool, shadow);
    el.append(figure, crown);
    this.lights.append(back);
    this.figures.append(el);
    this.actors.set(id, {
      id,
      look,
      align,
      el,
      back,
      figure,
      cone,
      pool,
      glow,
      shadow,
      crown,
      imgs: new Map(),
      pose: null,
      state: 'IDLE',
      lay: { x: this.W * LOBBY_SLOTS[id], y: this.H * LOBBY.floor, h: this.H * LOBBY.height, bright: 1, alpha: 0, light: 0.3 },
      tl: null,
      jolt: { x: 0, r: 0 },
      pop: 0,
      appliedBright: -1,
      appliedAlpha: -1,
      visible: true,
      swapToken: 0,
      perfect: false,
    });
    this.sizeActor(this.actors.get(id)!);
  }

  /** Loads + decodes a pose and mounts its <img>, positioned by the measured alignment. */
  private async ensurePose(id: CharacterId, pose: Pose): Promise<HTMLImageElement | null> {
    const a = this.actors.get(id);
    if (!a) return null;
    const have = a.imgs.get(pose);
    if (have) return have;
    const r = await this.lib.pose(id, pose);
    if (!r || this.disposed) return null;
    if (r.shown !== pose) this.onAssetFallback?.(id, pose, r.shown);
    const existing = a.imgs.get(pose);
    if (existing) return existing;
    // An element can only live in one place: clone if this image already serves another pose (fallback).
    const img = [...a.imgs.values()].includes(r.img) ? (r.img.cloneNode() as HTMLImageElement) : r.img;
    img.className = 'cs-pose';
    img.dataset.pose = pose;
    img.dataset.shown = r.shown;
    a.imgs.set(pose, img);
    this.placeImg(a, pose, img, r.shown);
    a.figure.append(img);
    return img;
  }

  private ensureRearSet(id: CharacterId): Promise<unknown> {
    return Promise.all((['back', 'reactionSoft', 'reactionMedium', 'reactionStrong'] as Pose[]).map((p) => this.ensurePose(id, p)));
  }

  /** Base unit: the actor's content is laid out for a figure height of H0 px, then scaled. */
  private get H0() {
    return this.H;
  }

  private placeImg(a: Actor, pose: Pose, img: HTMLImageElement, shown: Pose = pose) {
    const al = a.align.poses[shown] ?? a.align.poses[pose];
    const k = (this.H0 / a.align.refHeight) * (al?.scale ?? 1);
    const ax = al?.anchorX ?? a.align.width / 2;
    const ay = al?.anchorY ?? a.align.height * 0.96;
    img.style.width = `${a.align.width * k}px`;
    img.style.height = `${a.align.height * k}px`;
    img.style.left = `${-ax * k}px`;
    img.style.top = `${-ay * k}px`;
  }

  private sizeActor(a: Actor) {
    const H = this.H0;
    const set = (d: HTMLElement, l: number, t: number, w: number, h: number) => {
      d.style.left = `${l * H}px`;
      d.style.top = `${t * H}px`;
      d.style.width = `${w * H}px`;
      d.style.height = `${h * H}px`;
    };
    set(a.cone, -0.55, -1.35, 1.1, 1.4);
    set(a.glow, -0.62, -1.05, 1.24, 0.95);
    set(a.pool, -0.5, -0.07, 1.0, 0.14);
    set(a.shadow, -0.24, -0.035, 0.48, 0.07);
    set(a.crown, -0.11, -1.17, 0.22, 0.154);
    for (const [pose, img] of a.imgs) this.placeImg(a, pose, img, (img.dataset.shown as Pose) ?? pose);
  }

  // ------------------------------------------------------------------ pose switching

  /**
   * Switches the visible pose. 'cut' swaps in one frame; 'fade' crossfades for 90 ms (too short to
   * read as two overlapping characters). The old image is hidden as soon as the fade ends.
   */
  private showPose(a: Actor, pose: Pose, mode: 'cut' | 'fade' = 'fade') {
    const token = ++a.swapToken;
    const img = a.imgs.get(pose);
    if (!img) {
      // Not decoded yet: keep the current pose and swap as soon as it is ready (never show a blank).
      void this.ensurePose(a.id, pose).then((i) => i && token === a.swapToken && this.showPose(a, pose, mode));
      return;
    }
    const hideOthers = (keep: HTMLImageElement[]) => {
      for (const o of a.imgs.values()) {
        if (keep.includes(o)) continue;
        gsap.killTweensOf(o);
        o.style.display = 'none';
      }
    };
    if (a.pose === pose && img.style.display === 'block') {
      // Same pose requested again (e.g. rapid re-selection): finish any fade and drop leftovers.
      if (!gsap.isTweening(img)) {
        img.style.opacity = '1';
        hideOthers([img]);
      }
      return;
    }
    const prev = a.pose ? a.imgs.get(a.pose) : null;
    a.pose = pose;
    // At most two images are ever visible: the outgoing one and the incoming one.
    hideOthers(prev && prev !== img ? [img, prev] : [img]);
    gsap.killTweensOf(img);
    img.style.display = 'block';
    img.style.zIndex = '2';
    if (prev && prev !== img) {
      prev.style.zIndex = '1';
      prev.style.opacity = '1';
    }
    if (mode === 'cut' || !prev || prev === img || this.reducedMotion) {
      img.style.opacity = '1';
      hideOthers([img]);
      return;
    }
    gsap.fromTo(img, { opacity: 0 }, {
      opacity: 1,
      duration: SWAP_FADE,
      ease: 'none',
      onComplete: () => {
        if (token !== a.swapToken) return;
        hideOthers([img]);
      },
    });
  }

  private send(a: Actor, ev: CharEvent) {
    a.state = transition(a.state, ev);
    a.el.dataset.state = a.state;
  }

  // ------------------------------------------------------------------ layout / camera

  private resize = () => {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    const changed = Math.abs(h - this.H) > 0.5 || Math.abs(w - this.W) > 0.5;
    this.W = w;
    this.H = h;
    const dpr = Math.min(window.devicePixelRatio || 1, this.tier === 'high' ? 1.5 : 1);
    this.fx.resize(w, h, this.lite ? Math.min(dpr, 0.75) : dpr);
    if (changed) {
      for (const a of this.actors.values()) this.sizeActor(a);
      this.applyLayout(true);
    }
  };

  private framed(f: Framing): Pick<Lay, 'x' | 'y' | 'h'> {
    const h = this.H / f.span;
    return { x: f.screenX * this.W, y: f.screenY * this.H + (1 - f.focusY) * h, h };
  }

  private lobbyLay(id: CharacterId): Lay {
    const sel = this.focus;
    const on = sel === id;
    const k = sel === null ? 1 : on ? LOBBY.selectedScale : LOBBY.backScale;
    const nudge = lookFor(id).lobbyNudge;
    const attractOn = sel === null && CHARACTER_IDS[this.attractIdx % CHARACTER_IDS.length] === id;
    return {
      x: (LOBBY_SLOTS[id] + nudge.x) * this.W,
      y: (LOBBY.floor + (on ? LOBBY.selectedDrop : sel ? -0.01 : 0) + nudge.y) * this.H,
      h: LOBBY.height * this.H * k,
      bright: sel === null || on ? 1 : LOBBY.dimBrightness,
      alpha: 1,
      light: on ? 1 : sel === null ? (attractOn ? 0.75 : 0.35) : 0.15,
    };
  }

  /** Target layout of every actor for the current view and state. */
  private targetLay(a: Actor): Lay {
    const hidden: Lay = { ...a.lay, alpha: 0, light: 0 };
    switch (this.view) {
      case 'lobby':
        return this.lobbyLay(a.id);
      case 'gameplay': {
        if (a.id !== this.selected) return hidden;
        const f = this.reactionFraming(a) ?? a.look.gameplay;
        return { ...this.framed(f), bright: 1, alpha: 1, light: 0.55 };
      }
      case 'victory':
        if (a.id !== this.selected) return hidden;
        return { x: 0.535 * this.W, y: 0.97 * this.H, h: 0.86 * this.H, bright: 1, alpha: 1, light: 1 };
      case 'summary':
        if (a.id !== this.selected) return hidden;
        return { x: 0.27 * this.W, y: 0.95 * this.H, h: 0.82 * this.H, bright: 1, alpha: 1, light: 0.7 };
    }
  }

  private reactionFraming(a: Actor): Framing | null {
    switch (a.state) {
      case 'REACTION_SOFT':
        return a.look.reaction.soft;
      case 'REACTION_MEDIUM':
        return a.look.reaction.medium;
      case 'REACTION_STRONG':
        return a.look.reaction.strong;
      case 'REACTION_LEGENDARY':
        return a.perfect ? { ...a.look.reaction.legendary, span: a.look.reaction.legendary.span * 1.12, screenY: a.look.reaction.legendary.screenY + 0.06 } : a.look.reaction.legendary;
      default:
        return null;
    }
  }

  private applyLayout(instant = false, duration = 0.6, ease = 'power3.out') {
    for (const a of this.actors.values()) {
      const target = this.targetLay(a);
      a.el.style.zIndex = String(a.id === (this.view === 'lobby' ? this.focus : this.selected) ? 3 : a.id === 'valentina' ? 2 : 1);
      if (instant || this.reducedMotion) {
        gsap.killTweensOf(a.lay);
        Object.assign(a.lay, target);
      } else gsap.to(a.lay, { ...target, duration, ease, overwrite: 'auto' });
    }
    this.applyBackdrop();
  }

  /** Tints, beams, floor and rays follow the focused character and the view. */
  private bakedFor = '';

  /** Re-bakes the canvas layers when the colour scheme changes (cached per colour). */
  private bakeLayers(c: CharacterLook['colors'], key: string) {
    if (this.bakedFor === key) return;
    this.bakedFor = key;
    const put = (host: HTMLElement, cv: HTMLCanvasElement) => {
      cv.className = 'cs-bake';
      host.replaceChildren(cv);
    };
    const all = CHARACTER_IDS.map((id) => lookFor(id).colors);
    put(this.bokeh, bakeBokeh(key === 'all' ? all.flatMap((x) => [x.key, x.hi]) : [c.key, c.mid, c.hi]));
    const tone: Record<string, string> = { '--k1': c.key, '--k2': c.mid, '--k3': c.hi };
    for (const d of this.beams.children) put(d as HTMLElement, bakeBeam(tone[(d as HTMLElement).dataset.tone!] ?? c.key));
    put(this.halo, bakeHalo(c.key, this.lite ? 384 : 768));
  }

  private setRays(color: string) {
    if (this.rays.dataset.color === color) return;
    this.rays.dataset.color = color;
    const cv = bakeRays(color, this.lite ? 384 : 768);
    cv.className = 'cs-bake';
    this.rays.replaceChildren(cv);
  }

  private applyBackdrop() {
    const focus = this.view === 'lobby' ? this.focus : this.selected;
    const lobby = this.view === 'lobby';
    for (const [id, t] of this.tints) {
      const op = lobby ? (focus === null ? 0.55 : id === focus ? 1 : 0.18) : id === focus ? 1 : 0;
      t.style.opacity = String(op);
      t.style.setProperty('--tx', lobby ? `${LOBBY_SLOTS[id] * 100}%` : this.view === 'summary' ? '27%' : '50%');
    }
    const c = lookFor(focus ?? 'valentina').colors;
    this.bakeLayers(c, focus ?? 'all');
    const s = this.root.style;
    s.setProperty('--k1', c.key);
    s.setProperty('--k2', c.mid);
    s.setProperty('--k3', c.hi);
    s.setProperty('--kd', c.deep);
    this.floor.style.opacity = lobby || this.view === 'victory' || this.view === 'summary' ? '1' : '0';
    this.grid.style.opacity = lobby ? '' : '0';
    this.bokeh.style.opacity = this.view === 'gameplay' ? '0.55' : '';
    const sel = this.actors.get(this.selected);
    if (this.view === 'gameplay' && sel) {
      const g = sel.look.gameplay;
      this.halo.style.left = `${g.screenX * 100}%`;
      this.halo.style.top = `${g.screenY * 100}%`;
      this.halo.style.opacity = this.lite ? '0.12' : '0.2';
    } else this.halo.style.opacity = '0';
    this.fx.ambient(focus === null ? CHARACTER_IDS.map((id) => lookFor(id).colors.hi) : [c.hi, c.key, '#ffffff'], this.view === 'gameplay' ? 0.7 : 1);
  }

  // ------------------------------------------------------------------ public API

  /** The game's character (gameplay, results). */
  setSelected(id: CharacterId): void {
    if (!this.actors.size) {
      this.selected = id;
      return;
    }
    const prev = this.selected;
    this.selected = id;
    if (prev !== id) {
      void this.ensureRearSet(id);
      this.releaseUnused();
    }
    if (this.view !== 'lobby') this.applyLayout();
  }

  /**
   * Lobby focus: null = attract mode (all three idle, a slow highlight wanders between them);
   * a character = it is the host's current choice. `animate` plays the selection sequence.
   */
  setLobbyFocus(id: CharacterId | null, animate = true): void {
    const changed = this.focus !== id;
    this.focus = id;
    if (id) this.setSelected(id);
    this.updateAttract();
    if (this.view !== 'lobby' || !this.actors.size) return;
    for (const a of this.actors.values()) {
      this.send(a, { type: 'lobby', selected: id === null ? null : a.id === id, highlighted: id === null && CHARACTER_IDS[this.attractIdx % 3] === a.id });
      a.tl?.kill();
      a.tl = null;
      this.showPose(a, poseFor(a.state), animate ? 'fade' : 'cut');
    }
    this.applyLayout(!animate, 0.55, 'power3.out');
    if (animate && changed && id) this.selectionBurst(id);
  }

  /** Short arcade selection accent: pose pop, sparkles and a floor ring. */
  private selectionBurst(id: CharacterId) {
    const a = this.actors.get(id)!;
    const target = this.lobbyLay(id);
    a.tl?.kill();
    a.tl = gsap.timeline();
    if (!this.reducedMotion) a.tl.fromTo(a, { pop: 0 }, { pop: 1, duration: 0.18, ease: 'power2.out' }).to(a, { pop: 0, duration: 0.5, ease: 'elastic.out(1, 0.5)' });
    const cx = target.x;
    const cy = target.y - target.h * 0.55;
    const c = a.look.colors;
    this.fx.impact(cx, cy, 0.25, [c.hi, '#ffffff', c.key]);
    this.fx.ring(target.x, target.y - target.h * 0.01, c.hi, 0.55);
    this.fx.gold(cx, cy, target.h * 0.3, 10, c.hi);
  }

  preview(id: CharacterId, kind: 'select' | 'voice' | 'reaction', score?: number): void {
    if (this.view !== 'lobby') return;
    if (kind === 'reaction') {
      this.setLobbyFocus(id, this.focus !== id);
      // Lobby demo of the reaction: a quick turn-around into the reaction pose and back.
      const a = this.actors.get(id);
      if (!a) return;
      const tier = reactionTierFor(score ?? 700);
      const pose: Pose = tier === 'soft' ? 'reactionSoft' : tier === 'medium' ? 'reactionMedium' : 'reactionStrong';
      void this.ensurePose(id, pose).then(() => {
        if (this.view !== 'lobby' || this.focus !== id) return;
        a.tl?.kill();
        const lay = this.lobbyLay(id);
        this.hitFx(lay.x + lay.h * 0.02, lay.y - lay.h * 0.5, (score ?? 700) / 999, a);
        this.showPose(a, pose, 'cut');
        a.tl = gsap.timeline().to({}, { duration: 1.6 }).call(() => this.showPose(a, poseFor(a.state)));
      });
      return;
    }
    if (this.focus !== id) this.setLobbyFocus(id, true);
    else this.selectionBurst(id);
  }

  setView(view: StageView, opts: { instant?: boolean } = {}): void {
    const from = this.view;
    if (from === view && view !== 'gameplay') return;
    this.view = view;
    this.cancelReaction();
    this.viewTl?.kill();
    this.viewTl = null;
    this.rays.style.opacity = '0';
    this.dim.style.opacity = '0';
    for (const a of this.actors.values()) gsap.set(a.crown, { opacity: 0 });
    if (!this.actors.size) return;
    if (view === 'lobby') {
      for (const a of this.actors.values()) {
        a.visible = true;
        void this.ensurePose(a.id, 'idle');
        void this.ensurePose(a.id, 'selected');
        this.send(a, { type: 'lobby', selected: this.focus === null ? null : a.id === this.focus });
        this.showPose(a, poseFor(a.state), 'cut');
      }
      this.applyLayout(!!opts.instant || from === 'lobby', 0.9, 'power3.inOut');
      this.updateAttract();
      return;
    }
    this.updateAttract();
    if (view === 'gameplay') {
      if (from === 'lobby' && !opts.instant && !this.reducedMotion) this.enterGame();
      else if (from !== 'gameplay' || this.actors.get(this.selected)?.state !== 'GAME_IDLE') this.cutToGameplay();
      else this.applyLayout();
      return;
    }
    for (const a of this.actors.values()) {
      this.send(a, view === 'victory' ? { type: 'celebrate', selected: a.id === this.selected } : { type: 'summary', selected: a.id === this.selected });
      if (a.id === this.selected) this.showPose(a, poseFor(a.state), 'cut');
    }
    this.flashOnce(this.actors.get(this.selected)!.look.colors.hi, 0.22, 0.4);
    this.applyLayout(true);
    if (view === 'victory') {
      const a = this.actors.get(this.selected)!;
      this.setRays('#ffd76a');
      this.placeRays(0.535 * this.W, 0.52 * this.H);
      gsap.fromTo(this.rays, { opacity: 0 }, { opacity: this.lite ? 0.35 : 0.5, duration: 1.2 });
      if (!this.reducedMotion) gsap.fromTo(a.lay, { h: a.lay.h * 0.92 }, { h: a.lay.h, duration: 0.9, ease: 'back.out(1.6)' });
    }
    this.releaseUnused();
  }

  private cutToGameplay() {
    for (const a of this.actors.values()) {
      this.send(a, { type: 'enterGame', selected: a.id === this.selected });
      this.send(a, { type: 'entered' });
      a.visible = a.id === this.selected;
      if (a.visible) this.showPose(a, 'back', 'cut');
    }
    this.applyLayout(true);
    this.releaseUnused();
  }

  /**
   * Lobby -> gameplay (about 1.3 s, no network waits): the chosen character steps forward and to
   * the centre while the others slide away, an arcade wipe sweeps across and hides the pose change,
   * and the camera settles on the rear gameplay framing.
   */
  private enterGame() {
    const sel = this.actors.get(this.selected)!;
    const c = sel.look.colors;
    void this.ensureRearSet(sel.id);
    for (const a of this.actors.values()) {
      a.tl?.kill();
      this.send(a, { type: 'enterGame', selected: a.id === sel.id });
    }
    this.showPose(sel, 'selected');
    const tl = gsap.timeline();
    this.viewTl = tl;
    for (const a of this.actors.values()) {
      if (a === sel) continue;
      const dir = LOBBY_SLOTS[a.id] < LOBBY_SLOTS[sel.id] ? -1 : 1;
      tl.to(a.lay, { x: a.lay.x + dir * this.W * 0.35, alpha: 0, bright: 0.4, duration: 0.5, ease: 'power2.in' }, 0);
    }
    tl.to(sel.lay, { x: this.W * 0.5, y: this.H * (LOBBY.floor + 0.04), h: this.H * LOBBY.height * 1.22, bright: 1, light: 1, duration: 0.55, ease: 'power3.inOut' }, 0.05);
    // Arcade wipe: hides the swap to the rear pose and the jump to the close framing.
    this.wipe.style.setProperty('--k1', c.key);
    tl.set(this.wipe, { visibility: 'visible' }, 0.5);
    tl.fromTo(this.wipe, { xPercent: -160 }, { xPercent: 160, duration: 0.62, ease: 'power2.inOut' }, 0.5);
    tl.set(this.wipe, { visibility: 'hidden' }, 1.12);
    tl.call(
      () => {
        this.send(sel, { type: 'entered' });
        this.showPose(sel, 'back', 'cut');
        const g = this.framed(sel.look.gameplay);
        // Land slightly wide, then settle in: reads as a camera dolly instead of a cut.
        Object.assign(sel.lay, { ...g, h: g.h * 0.9, y: g.y - (g.h * 0.1) * (1 - sel.look.gameplay.focusY) });
        for (const a of this.actors.values()) a.visible = a === sel;
        this.applyBackdrop();
        this.fx.impact(this.W * 0.5, this.H * 0.5, 0.3, [c.hi, c.key, '#ffffff']);
      },
      [],
      0.84,
    );
    tl.to(sel.lay, { ...this.framed(sel.look.gameplay), duration: 0.55, ease: 'power3.out' }, 0.86);
    tl.call(() => {
      this.releaseUnused();
      this.viewTl = null;
    });
  }

  /** Instant hit feedback on the low-latency impact event (before the score is known). */
  impact(intensity: number): void {
    const a = this.actors.get(this.selected);
    if (!a || this.view !== 'gameplay') return;
    const lay = a.lay;
    const px = lay.x + a.look.impactPoint.x * lay.h;
    const py = lay.y - (1 - a.look.impactPoint.y) * lay.h;
    this.hitFx(px, py, intensity, a);
  }

  private hitFx(px: number, py: number, intensity: number, a: Actor) {
    const c = a.look.colors;
    const i = Math.max(0, Math.min(1, intensity));
    this.fx.impact(px, py, i, [c.hi, '#ffffff', c.key, '#ffd23f']);
    this.fx.ring(px, py, c.hi, 0.5 + i * 0.7);
    this.burst(px, py, i, c);
    this.flashOnce(c.hi, 0.12 + i * 0.16, 0.28);
    if (!this.reducedMotion) {
      this.cam.shake = Math.max(this.cam.shake, 0.15 + i * 0.5);
      this.cam.px = px / this.W;
      this.cam.py = py / this.H;
      gsap.fromTo(this.cam, { zoom: 1 + 0.02 + i * 0.035 }, { zoom: 1, duration: 0.45, ease: 'power3.out', overwrite: 'auto' });
      gsap.fromTo(a.jolt, { x: (0.006 + i * 0.012) * a.lay.h, r: 0.4 + i * 1.1 }, { x: 0, r: 0, duration: 0.6, ease: 'elastic.out(1, 0.35)', overwrite: true });
    }
  }

  /** Comic starburst with a word sized to the hit. */
  private burst(x: number, y: number, i: number, c: CharacterLook['colors']) {
    const word = BURST_WORDS.find(([t]) => i >= t)![1];
    const el = document.createElement('div');
    el.className = 'cs-burst';
    el.innerHTML = BURST_SVG(c.hi, c.key, word);
    const size = 0.55 + i * 0.6;
    const side = Math.random() < 0.5 ? -1 : 1;
    el.style.transform = `translate(${x + side * this.H * 0.16}px, ${y - this.H * 0.08}px)`;
    this.overlay.append(el);
    const rot = side * (6 + Math.random() * 10);
    gsap
      .timeline({ onComplete: () => el.remove() })
      .fromTo(el, { scale: 0.2, rotate: rot * 2, opacity: 1 }, { scale: size * 1.12, rotate: rot, duration: 0.16, ease: 'back.out(3)' })
      .to(el, { scale: size, duration: 0.18, ease: 'power2.out' })
      .to(el, { opacity: 0, scale: size * 1.18, duration: 0.3, ease: 'power2.in' }, 0.55 + i * 0.35);
  }

  private flashOnce(color: string, strength: number, duration: number) {
    if (this.reducedMotion) strength *= 0.4;
    this.flash.style.background = `radial-gradient(circle at ${this.cam.px * 100}% ${this.cam.py * 100}%, ${color} 0%, ${rgba(color, 0.35)} 35%, rgba(0,0,0,0) 75%)`;
    gsap.fromTo(this.flash, { opacity: Math.min(0.45, strength) }, { opacity: 0, duration, ease: 'power2.out', overwrite: true });
  }

  /**
   * Character reaction on the authoritative score. Exactly one per attempt (duplicates of the same
   * attempt id are ignored); a newer attempt interrupts an older reaction.
   */
  react(score: number, attemptId?: string): ReactionTier | null {
    const key = attemptId ?? `${score}:${performance.now()}`;
    if (attemptId && this.lastReaction === key) return null;
    this.lastReaction = key;
    const a = this.actors.get(this.selected);
    if (!a || this.view !== 'gameplay') return null;
    this.cancelReaction(false);
    const tier = reactionTierFor(score);
    const perfect = score >= 999;
    a.perfect = perfect;
    this.send(a, { type: 'react', tier });
    const c = a.look.colors;
    this.showPose(a, poseFor(a.state), 'fade');
    const f = this.framed(this.reactionFraming(a)!);
    const dur = tier === 'soft' ? 0.45 : tier === 'medium' ? 0.55 : 0.7;
    gsap.to(a.lay, { ...f, duration: dur, ease: tier === 'soft' ? 'power2.out' : 'power3.out', overwrite: 'auto' });
    const mid = { x: f.x, y: f.y - f.h * 0.5 };
    if (tier === 'medium') {
      this.fx.impact(mid.x, mid.y, 0.45, [c.hi, c.key, '#ffffff']);
    } else if (tier === 'strong') {
      this.fx.impact(mid.x, mid.y, 0.8, [c.hi, c.key, '#ffffff', '#ffd23f']);
      this.fx.ring(mid.x, mid.y, c.hi, 1.3);
      if (!this.reducedMotion) this.cam.shake = Math.max(this.cam.shake, 0.55);
    } else if (tier === 'legendary') {
      this.legendary(a, f, perfect);
    }
    if (tier !== 'soft' && !this.reducedMotion) {
      gsap.fromTo(a, { pop: 0 }, { pop: tier === 'medium' ? 0.5 : 1, duration: 0.14, yoyo: true, repeat: 1, ease: 'power2.out' });
    }
    const hold = perfect ? PERFECT_HOLD : REACTION_HOLD[tier];
    this.reactionTimer = setTimeout(() => this.returnToIdle(), hold);
    return tier;
  }

  private legendary(a: Actor, f: Pick<Lay, 'x' | 'y' | 'h'>, perfect: boolean) {
    const c = a.look.colors;
    const gold = ['#ffd23f', '#fff3b0', '#ffb800', c.hi];
    this.placeRays(f.x, f.y - f.h * 0.55);
    this.setRays(perfect ? '#ffd23f' : c.hi);
    gsap.fromTo(this.rays, { opacity: 0, scale: 0.6 }, { opacity: this.lite ? 0.4 : 0.65, scale: 1, duration: 0.8, ease: 'power2.out' });
    this.fx.impact(f.x, f.y - f.h * 0.5, 1, gold);
    this.fx.ring(f.x, f.y - f.h * 0.5, '#ffd23f', 1.6);
    this.fx.gold(f.x, f.y - f.h * 0.5, f.h * 0.35, 40);
    this.fx.confetti([c.key, c.mid, c.hi, '#ffd23f', '#ffffff'], perfect ? 1 : 0.6);
    this.flashOnce('#ffd76a', 0.3, 0.9);
    if (!this.reducedMotion) this.cam.shake = Math.max(this.cam.shake, 0.4);
    const dimPos = () => {
      this.dim.style.setProperty('--sx', `${(f.x / this.W) * 100}%`);
      this.dim.style.setProperty('--sy', `${((f.y - f.h * 0.62) / this.H) * 100}%`);
    };
    dimPos();
    gsap.to(this.dim, { opacity: perfect ? 0.85 : 0.5, duration: 0.6, delay: 0.2 });
    // Second wave of gold so the celebration builds instead of firing everything at once.
    const wave = gsap.delayedCall(0.9, () => this.fx.gold(f.x, f.y - f.h * 0.6, f.h * 0.4, 30));
    this.pending.push(wave);
    if (perfect) {
      gsap.fromTo(a.crown, { opacity: 0, y: -this.H * 0.25, rotate: -14 }, { opacity: 1, y: 0, rotate: -6, duration: 0.7, delay: 0.5, ease: 'bounce.out' });
      this.pending.push(gsap.delayedCall(1.2, () => this.fx.confetti(['#ffd23f', '#fff3b0', '#ffffff', c.key], 0.7)));
      this.pending.push(gsap.delayedCall(1.25, () => this.fx.gold(f.x, f.y - f.h * 0.95, f.h * 0.15, 24)));
    }
  }

  private pending: gsap.core.Tween[] = [];

  private placeRays(x: number, y: number) {
    this.rays.style.left = `${x}px`;
    this.rays.style.top = `${y}px`;
  }

  private returnToIdle() {
    this.reactionTimer = null;
    const a = this.actors.get(this.selected);
    if (!a || this.view !== 'gameplay') return;
    this.send(a, { type: 'reactionDone' });
    this.showPose(a, 'back', 'fade');
    gsap.to(this.rays, { opacity: 0, duration: 0.6 });
    gsap.to(this.dim, { opacity: 0, duration: 0.6 });
    gsap.to(a.crown, { opacity: 0, duration: 0.4 });
    gsap.to(a.lay, {
      ...this.framed(a.look.gameplay),
      duration: 0.75,
      ease: 'power3.inOut',
      overwrite: 'auto',
      onComplete: () => this.send(a, { type: 'returned' }),
    });
  }

  private cancelReaction(resetVisuals = true) {
    if (this.reactionTimer) clearTimeout(this.reactionTimer);
    this.reactionTimer = null;
    for (const p of this.pending) p.kill();
    this.pending = [];
    if (!resetVisuals) return;
    gsap.killTweensOf([this.rays, this.dim]);
    this.rays.style.opacity = '0';
    this.dim.style.opacity = '0';
    const a = this.actors.get(this.selected);
    if (a && a.state.startsWith('REACTION_')) {
      this.send(a, { type: 'reactionDone' });
      this.send(a, { type: 'returned' });
    }
  }

  /** Called when the next turn is announced: makes sure the gameplay framing is restored. */
  settle(): void {
    if (this.view !== 'gameplay') return;
    const a = this.actors.get(this.selected);
    if (!a || !a.state.startsWith('REACTION_')) return;
    this.cancelReaction(false);
    this.returnToIdle();
  }

  celebrate(color = '#ffd23f'): void {
    const a = this.actors.get(this.selected);
    const c = a?.look.colors ?? lookFor('luna').colors;
    this.fx.confetti([color, c.key, c.mid, c.hi, '#ffd23f', '#ffffff'], 1);
    this.pending.push(gsap.delayedCall(1.4, () => this.fx.confetti([c.hi, '#ffd23f', '#ffffff'], 0.5)));
    if (a) this.fx.gold(a.lay.x, a.lay.y - a.lay.h * 0.6, a.lay.h * 0.35, 30);
  }

  /** Only the images the current screen can show stay decoded. */
  private releaseUnused() {
    const view = this.view;
    const sel = this.selected;
    const keep = (id: CharacterId, pose: Pose) => {
      if (view === 'lobby') return pose === 'idle' || pose === 'selected' || id === sel;
      return id === sel;
    };
    const dropped = this.lib.release(keep);
    for (const k of dropped) {
      const [id, pose] = k.split(':') as [CharacterId, Pose];
      const a = this.actors.get(id);
      const img = a?.imgs.get(pose);
      if (!a || !img || a.pose === pose) continue;
      img.remove();
      img.removeAttribute('src');
      a.imgs.delete(pose);
    }
  }

  private updateAttract() {
    const want = this.view === 'lobby' && this.focus === null && !this.reducedMotion;
    if (want && !this.attractTimer) {
      this.attractTimer = setInterval(() => {
        this.attractIdx++;
        if (this.view !== 'lobby' || this.focus !== null) return;
        for (const a of this.actors.values()) this.send(a, { type: 'lobby', selected: null, highlighted: CHARACTER_IDS[this.attractIdx % 3] === a.id });
        this.applyLayout(false, 1.6, 'sine.inOut');
      }, 4200);
    } else if (!want && this.attractTimer) {
      clearInterval(this.attractTimer);
      this.attractTimer = null;
    }
  }

  // ------------------------------------------------------------------ frame loop

  start(): void {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    const loop = (now: number) => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);
      this.frame(now);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  /** Advances and renders exactly one frame (tests / screenshots with the loop stopped). */
  step(dt: number): void {
    this.advance(dt);
  }

  private frame(now: number) {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const t0 = performance.now();
    this.advance(dt);
    if (this.frameWaiters.length) {
      const w = this.frameWaiters;
      this.frameWaiters = [];
      w.forEach((fn) => fn(now));
    }
    this.adapt(performance.now() - t0, dt);
  }

  private advance(dt: number) {
    this.t += dt;
    const t = this.t;
    const motion = this.reducedMotion ? 0 : 1;
    for (const a of this.actors.values()) {
      const L = a.lay;
      const show = a.visible && L.alpha > 0.005;
      if (show !== (a.el.style.display !== 'none')) a.el.style.display = a.back.style.display = show ? '' : 'none';
      if (!show) continue;
      const s = L.h / this.H0;
      // Idle life: slow breathing and a hint of weight shift, different period per character.
      const ph = (t / a.look.idlePeriod) * Math.PI * 2 + a.look.idlePhase;
      const calm = this.view === 'gameplay' ? 0.45 : 1;
      const breathe = 1 + Math.sin(ph) * 0.0045 * motion * calm + a.pop * 0.035;
      const sway = (Math.sin(ph * 0.5 + 0.6) * 0.22 + Math.sin(ph * 1.37) * 0.06) * motion * calm + a.jolt.r;
      const lift = Math.sin(ph) * 0.0015 * L.h * motion * calm;
      // Quantised so a calm idle only touches the DOM a few times per second (cheap on weak TVs).
      const q = (v: number, step: number) => Math.round(v / step) * step;
      setStyle(a.el, 'transform', `translate3d(${(L.x + a.jolt.x).toFixed(1)}px, ${L.y.toFixed(1)}px, 0) scale(${s.toFixed(4)})`);
      setStyle(a.back, 'transform', `translate3d(${L.x.toFixed(1)}px, ${L.y.toFixed(1)}px, 0) scale(${s.toFixed(4)})`);
      setStyle(a.figure, 'transform', `translate3d(0, ${q(-lift / s, 0.5).toFixed(1)}px, 0) rotate(${q(sway, 0.02).toFixed(2)}deg) scale(${q(breathe, 0.0006).toFixed(4)})`);
      setStyle(a.shadow, 'transform', `scale(${q(1 - (breathe - 1) * 3 - Math.abs(sway) * 0.02, 0.004).toFixed(3)})`);
      const glow = q(L.light * (0.85 + Math.sin(t * 1.3 + a.look.idlePhase) * 0.15), 0.025);
      setStyle(a.cone, 'opacity', (glow * (this.view === 'lobby' ? 0.22 : 0.12)).toFixed(3));
      setStyle(a.glow, 'opacity', (glow * (this.view === 'gameplay' ? 0.3 : 0.42)).toFixed(3));
      setStyle(a.pool, 'opacity', (0.2 + glow * 0.55).toFixed(3));
      const b = Math.round(L.bright * 100) / 100;
      if (b !== a.appliedBright) {
        a.appliedBright = b;
        a.figure.style.filter = b >= 0.995 ? '' : this.lite ? '' : `brightness(${b}) saturate(${(0.7 + b * 0.3).toFixed(2)})`;
        if (this.lite) a.figure.style.opacity = b >= 0.995 ? '1' : String(0.45 + b * 0.5);
      }
      const al = Math.round(L.alpha * 100) / 100;
      if (al !== a.appliedAlpha) {
        a.appliedAlpha = al;
        a.el.style.opacity = String(al);
        a.back.style.opacity = String(al);
      }
    }
    // Camera: punch zoom around the hit point + decaying shake (bounded, never violent).
    this.cam.shake = Math.max(0, this.cam.shake - dt * 1.8);
    const sh = this.cam.shake * this.cam.shake * this.H * 0.012 * motion;
    const sx = Math.sin(t * 53) * sh;
    const sy = Math.cos(t * 47) * sh * 0.8;
    this.world.style.transformOrigin = `${this.cam.px * 100}% ${this.cam.py * 100}%`;
    this.world.style.transform = this.cam.zoom === 1 && sh < 0.05 ? '' : `translate3d(${sx.toFixed(2)}px, ${sy.toFixed(2)}px, 0) scale(${this.cam.zoom.toFixed(4)})`;
    this.fx.update(dt, t);
    this.fx.draw();
  }

  /** Lowers the effects budget if frames are consistently slow (weak Smart TVs). */
  private adapt(cpuMs: number, dt: number) {
    this.frameTimes.push(Math.max(cpuMs, dt * 1000));
    if (this.frameTimes.length < 90) return;
    const avg = this.frameTimes.reduce((x, y) => x + y, 0) / this.frameTimes.length;
    this.frameTimes = [];
    if (avg > 28 && this.fx.budget > 0.3) {
      this.fx.budget *= 0.7;
      if (this.fx.budget < 0.5) this.root.dataset.lite = '1';
    }
  }

  nextFrame(): Promise<number> {
    return new Promise((r) => this.frameWaiters.push(r));
  }

  /** Debug / QA snapshot of what is on screen. */
  debug() {
    return {
      view: this.view,
      selected: this.selected,
      focus: this.focus,
      decoded: this.lib.decodedKeys,
      particles: this.fx.active,
      actors: [...this.actors.values()].map((a) => ({ id: a.id, state: a.state, pose: a.pose, shown: a.pose ? a.imgs.get(a.pose)?.dataset.shown : null, visible: a.visible && a.lay.alpha > 0.01, lay: { ...a.lay }, mounted: [...a.imgs.keys()] })),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
    this.cancelReaction(false);
    this.viewTl?.kill();
    if (this.attractTimer) clearInterval(this.attractTimer);
    window.removeEventListener('resize', this.resize);
    for (const a of this.actors.values()) {
      a.tl?.kill();
      gsap.killTweensOf([a.lay, a, a.jolt, a.crown, ...a.imgs.values()]);
      for (const img of a.imgs.values()) img.removeAttribute('src');
    }
    gsap.killTweensOf([this.cam, this.rays, this.dim, this.flash, this.wipe]);
    this.lib.release(() => false);
    this.fx.dispose();
    this.root.remove();
  }
}
