/**
 * Canvas 2D effects layer: ambient stage motes, impact sparks, star sparkles, energy rings,
 * golden dust and confetti. One canvas, pooled particles, pre-rendered sprites, additive blending
 * only where it adds light. Budgets scale with the quality tier and the adaptive performance level.
 */

type Kind = 'spark' | 'star' | 'confetti' | 'mote' | 'gold';

interface P {
  kind: Kind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  rot: number;
  spin: number;
  color: string;
  drag: number;
  gravity: number;
}

interface Ring {
  x: number;
  y: number;
  r: number;
  vr: number;
  life: number;
  max: number;
  color: string;
  width: number;
}

const rand = (a: number, b: number) => a + Math.random() * (b - a);

export class FxLayer {
  readonly canvas = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  private ps: P[] = [];
  private rings: Ring[] = [];
  private sprites = new Map<string, HTMLCanvasElement>();
  private w = 1;
  private h = 1;
  private dpr = 1;
  private moteColors: string[] = ['#ffffff'];
  private moteTarget = 0;
  /** 1 = full budget; lowered by the stage when frames are slow. */
  budget = 1;
  reducedMotion = false;

  constructor(private maxParticles: number) {
    this.canvas.className = 'cs-fx';
    this.ctx = this.canvas.getContext('2d', { alpha: true })!;
  }

  resize(w: number, h: number, dpr: number) {
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
  }

  /** Soft glow dot / 4-point star sprites, rendered once per colour. */
  private sprite(kind: 'dot' | 'star', color: string): HTMLCanvasElement {
    const k = `${kind}:${color}`;
    let c = this.sprites.get(k);
    if (c) return c;
    c = document.createElement('canvas');
    const s = 64;
    c.width = c.height = s;
    const g = c.getContext('2d')!;
    if (kind === 'dot') {
      const grd = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      grd.addColorStop(0, '#ffffff');
      grd.addColorStop(0.25, color);
      grd.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grd;
      g.fillRect(0, 0, s, s);
    } else {
      const grd = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      grd.addColorStop(0, 'rgba(255,255,255,0.9)');
      grd.addColorStop(0.3, color);
      grd.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grd;
      g.beginPath();
      const r = s / 2;
      g.moveTo(r, 0);
      g.quadraticCurveTo(r * 1.08, r * 0.92, s, r);
      g.quadraticCurveTo(r * 1.08, r * 1.08, r, s);
      g.quadraticCurveTo(r * 0.92, r * 1.08, 0, r);
      g.quadraticCurveTo(r * 0.92, r * 0.92, r, 0);
      g.fill();
    }
    this.sprites.set(k, c);
    return c;
  }

  private add(p: Omit<P, 'max'>) {
    if (this.ps.length >= this.maxParticles * this.budget) {
      // Recycle the oldest non-ambient particle.
      const i = this.ps.findIndex((q) => q.kind !== 'mote');
      if (i < 0) return;
      this.ps.splice(i, 1);
    }
    this.ps.push({ ...p, max: p.life });
  }

  /** Ambient floating motes in the character's colours (count is a fraction of the budget). */
  ambient(colors: string[], amount: number) {
    this.moteColors = colors.length ? colors : ['#ffffff'];
    this.moteTarget = Math.round(this.maxParticles * 0.18 * amount);
  }

  /** Directional spark burst from an impact point (screen px). */
  impact(x: number, y: number, intensity: number, colors: string[]) {
    const n = Math.round((14 + intensity * 46) * this.budget * (this.reducedMotion ? 0.4 : 1));
    for (let i = 0; i < n; i++) {
      const a = rand(0, Math.PI * 2);
      const sp = rand(0.35, 1) * (380 + intensity * 900) * (this.h / 1080);
      this.add({
        kind: i % 3 === 0 ? 'star' : 'spark',
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - 120,
        life: rand(0.35, 0.75 + intensity * 0.35),
        size: rand(6, 14 + intensity * 14) * (this.h / 1080),
        rot: a,
        spin: rand(-6, 6),
        color: colors[i % colors.length]!,
        drag: 2.6,
        gravity: 900 * (this.h / 1080),
      });
    }
  }

  ring(x: number, y: number, color: string, size = 1) {
    if (this.reducedMotion && this.rings.length) return;
    this.rings.push({ x, y, r: 10, vr: 1500 * size * (this.h / 1080), life: 0.55, max: 0.55, color, width: 14 * size * (this.h / 1080) });
  }

  /** Rising golden dust around a point. */
  gold(x: number, y: number, spread: number, amount: number, color = '#ffd76a') {
    const n = Math.round(amount * this.budget);
    for (let i = 0; i < n; i++) {
      this.add({
        kind: 'gold',
        x: x + rand(-spread, spread),
        y: y + rand(-spread * 0.6, spread * 0.6),
        vx: rand(-40, 40),
        vy: rand(-260, -60) * (this.h / 1080),
        life: rand(1.2, 2.6),
        size: rand(10, 26) * (this.h / 1080),
        rot: 0,
        spin: 0,
        color,
        drag: 0.6,
        gravity: -30,
      });
    }
  }

  confetti(colors: string[], amount: number) {
    const n = Math.round(this.maxParticles * 0.55 * amount * this.budget * (this.reducedMotion ? 0.4 : 1));
    for (let i = 0; i < n; i++) {
      this.add({
        kind: 'confetti',
        x: rand(-0.05, 1.05) * this.w,
        y: rand(-0.45, -0.02) * this.h,
        vx: rand(-60, 60),
        vy: rand(120, 300) * (this.h / 1080),
        life: rand(3.2, 5),
        size: rand(10, 18) * (this.h / 1080),
        rot: rand(0, Math.PI * 2),
        spin: rand(-9, 9),
        color: colors[i % colors.length]!,
        drag: 0.25,
        gravity: 60,
      });
    }
  }

  clear() {
    this.ps = this.ps.filter((p) => p.kind === 'mote');
    this.rings = [];
  }

  get active(): number {
    return this.ps.length + this.rings.length;
  }

  update(dt: number, t: number) {
    // Keep the ambient mote population topped up.
    let motes = 0;
    for (const p of this.ps) if (p.kind === 'mote') motes++;
    const target = Math.round(this.moteTarget * this.budget);
    for (; motes < target; motes++) {
      this.ps.push({
        kind: 'mote',
        x: rand(0, this.w),
        y: rand(0.2, 1.05) * this.h,
        vx: rand(-8, 8),
        vy: rand(-26, -8) * (this.h / 1080),
        life: rand(6, 14),
        max: 0,
        size: rand(6, 22) * (this.h / 1080),
        rot: rand(0, 6.28),
        spin: rand(0.3, 1),
        color: this.moteColors[motes % this.moteColors.length]!,
        drag: 0,
        gravity: 0,
      });
      this.ps[this.ps.length - 1]!.max = this.ps[this.ps.length - 1]!.life;
    }
    if (motes > target) {
      let extra = motes - target;
      this.ps = this.ps.filter((p) => !(p.kind === 'mote' && extra-- > 0 && p.life < p.max * 0.5));
    }
    const out: P[] = [];
    for (const p of this.ps) {
      p.life -= dt;
      if (p.life <= 0) continue;
      p.vx *= 1 - Math.min(1, p.drag * dt);
      p.vy = p.vy * (1 - Math.min(1, p.drag * dt)) + p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.spin * dt;
      if (p.kind === 'mote') p.x += Math.sin(t * p.spin + p.rot) * 6 * dt;
      if (p.kind === 'confetti') p.x += Math.sin(t * 2 + p.rot) * 30 * dt;
      if (p.y > this.h + 60 && p.kind !== 'mote') continue;
      out.push(p);
    }
    this.ps = out;
    this.rings = this.rings.filter((r) => {
      r.life -= dt;
      r.r += r.vr * dt;
      r.vr *= 1 - Math.min(1, 3.2 * dt);
      return r.life > 0;
    });
  }

  draw() {
    const g = this.ctx;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, this.w, this.h);
    if (!this.ps.length && !this.rings.length) return;
    // Confetti: normal blending, flipping like paper.
    for (const p of this.ps) {
      if (p.kind !== 'confetti') continue;
      const a = Math.min(1, p.life / 0.6);
      g.globalAlpha = a;
      g.fillStyle = p.color;
      g.save();
      g.translate(p.x, p.y);
      g.rotate(p.rot);
      g.scale(1, Math.cos(p.rot * 2.3));
      g.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
      g.restore();
    }
    g.globalCompositeOperation = 'lighter';
    for (const r of this.rings) {
      const k = r.life / r.max;
      g.globalAlpha = k * 0.85;
      g.strokeStyle = r.color;
      g.lineWidth = r.width * k + 1;
      g.beginPath();
      g.ellipse(r.x, r.y, r.r, r.r * 0.82, 0, 0, Math.PI * 2);
      g.stroke();
    }
    for (const p of this.ps) {
      const k = p.life / p.max;
      if (p.kind === 'spark') {
        g.globalAlpha = Math.min(1, k * 1.6);
        g.strokeStyle = p.color;
        g.lineWidth = Math.max(1.5, p.size * 0.28);
        g.lineCap = 'round';
        g.beginPath();
        g.moveTo(p.x, p.y);
        g.lineTo(p.x - p.vx * 0.045, p.y - p.vy * 0.045);
        g.stroke();
      } else if (p.kind === 'star' || p.kind === 'gold') {
        g.globalAlpha = Math.min(1, k * 1.8) * (p.kind === 'gold' ? 0.5 + 0.5 * Math.abs(Math.sin(p.life * 7)) : 1);
        const s = p.size * (p.kind === 'star' ? 2.2 : 1.6) * (0.5 + 0.5 * k);
        g.drawImage(this.sprite('star', p.color), p.x - s / 2, p.y - s / 2, s, s);
      } else if (p.kind === 'mote') {
        const fade = Math.min(1, (p.max - p.life) / 1.5, p.life / 1.5);
        g.globalAlpha = fade * 0.35;
        g.drawImage(this.sprite('dot', p.color), p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
      }
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
  }

  dispose() {
    this.ps = [];
    this.rings = [];
    this.sprites.clear();
    this.canvas.remove();
  }
}
