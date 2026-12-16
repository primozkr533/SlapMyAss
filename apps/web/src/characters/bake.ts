/**
 * Decorative stage layers rendered once into small canvases. The browser then only moves, rotates
 * or fades them (compositor work) instead of re-evaluating gradients, masks, blurs and blend modes
 * every frame, which is what makes weak Smart-TV GPUs drop frames.
 */

const cache = new Map<string, HTMLCanvasElement>();

function canvas(key: string, w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  const hit = cache.get(key);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d')!);
  cache.set(key, c);
  return c;
}

/** Copies a cached bake into a fresh canvas element (a node can only be in one place). */
function clone(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  c.getContext('2d')!.drawImage(src, 0, 0);
  return c;
}

function rgba(hex: string, a: number): string {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.replace(/./g, (c) => c + c) : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/** Radial light rays fading out from the centre (legendary / victory burst). */
export function bakeRays(color: string, size = 768): HTMLCanvasElement {
  return clone(
    canvas(`rays:${color}:${size}`, size, size, (g) => {
      const r = size / 2;
      const n = 22;
      g.translate(r, r);
      for (let i = 0; i < n; i++) {
        const a0 = (i / n) * Math.PI * 2;
        const a1 = a0 + (Math.PI * 2) / n / 2.6;
        const grd = g.createRadialGradient(0, 0, r * 0.05, 0, 0, r);
        grd.addColorStop(0, rgba(color, 0.85));
        grd.addColorStop(0.45, rgba(color, 0.35));
        grd.addColorStop(1, rgba(color, 0));
        g.fillStyle = grd;
        g.beginPath();
        g.moveTo(0, 0);
        g.arc(0, 0, r, a0, a1);
        g.closePath();
        g.fill();
      }
      const core = g.createRadialGradient(0, 0, 0, 0, 0, r * 0.4);
      core.addColorStop(0, rgba('#ffffff', 0.35));
      core.addColorStop(1, rgba(color, 0));
      g.fillStyle = core;
      g.fillRect(-r, -r, size, size);
    }),
  );
}

/** Concentric arcade target rings behind the gameplay focus. */
export function bakeHalo(color: string, size = 768): HTMLCanvasElement {
  return clone(
    canvas(`halo:${color}:${size}`, size, size, (g) => {
      const r = size / 2;
      g.translate(r, r);
      for (let k = 1; k <= 8; k++) {
        const rr = (k / 8.4) * r;
        g.strokeStyle = rgba(color, 0.9 * (1 - k / 9));
        g.lineWidth = size * 0.004;
        g.beginPath();
        g.arc(0, 0, rr, 0, Math.PI * 2);
        g.stroke();
      }
    }),
  );
}

/** Soft stage spotlight beam (narrow at the rig, wide at the floor). */
export function bakeBeam(color: string): HTMLCanvasElement {
  return clone(
    canvas(`beam:${color}`, 128, 512, (g) => {
      const grd = g.createLinearGradient(0, 0, 0, 512);
      grd.addColorStop(0, rgba(color, 0.9));
      grd.addColorStop(0.55, rgba(color, 0.25));
      grd.addColorStop(1, rgba(color, 0));
      g.fillStyle = grd;
      // Soft edges: a few stacked trapezoids of decreasing width.
      for (let k = 0; k < 4; k++) {
        const inset = k * 6;
        g.globalAlpha = 0.28;
        g.beginPath();
        g.moveTo(56 + inset * 0.15, 0);
        g.lineTo(72 - inset * 0.15, 0);
        g.lineTo(128 - inset, 512);
        g.lineTo(inset, 512);
        g.closePath();
        g.fill();
      }
    }),
  );
}

/** Out-of-focus background lights. */
export function bakeBokeh(colors: string[], w = 480, h = 270): HTMLCanvasElement {
  return clone(
    canvas(`bokeh:${colors.join(',')}`, w, h, (g) => {
      const spots = [
        [0.12, 0.3, 0.07],
        [0.82, 0.18, 0.06],
        [0.7, 0.72, 0.05],
        [0.25, 0.8, 0.045],
        [0.48, 0.12, 0.035],
        [0.92, 0.55, 0.055],
        [0.06, 0.62, 0.04],
        [0.6, 0.4, 0.03],
      ];
      spots.forEach(([x, y, r], i) => {
        const c = colors[i % colors.length]!;
        const R = r! * w;
        const grd = g.createRadialGradient(x! * w, y! * h, 0, x! * w, y! * h, R);
        grd.addColorStop(0, rgba(c, 0.55));
        grd.addColorStop(0.6, rgba(c, 0.3));
        grd.addColorStop(1, rgba(c, 0));
        g.fillStyle = grd;
        g.fillRect(x! * w - R, y! * h - R, R * 2, R * 2);
      });
    }),
  );
}
