import { CHARACTER_IDS, type CharacterId } from '@sma/shared';
import { POSES, type ArtManifest, type CharacterArt, type Pose } from './types';
import { POSE_FALLBACK } from './machine';

const MANIFEST_URL = '/assets/characters/manifest.json';
const FILE: Record<Pose, string> = {
  idle: 'idle',
  selected: 'selected',
  back: 'back',
  reactionSoft: 'reaction-soft',
  reactionMedium: 'reaction-medium',
  reactionStrong: 'reaction-strong',
};

/** Convention-based manifest used when manifest.json cannot be fetched. */
export function defaultManifest(): ArtManifest {
  return {
    version: 1,
    characters: CHARACTER_IDS.map((id) => ({
      id,
      name: id[0]!.toUpperCase() + id.slice(1),
      assets: Object.fromEntries(POSES.map((p) => [p, `/assets/characters/${id}/${FILE[p]}.webp`])) as Record<Pose, string>,
    })),
  };
}

export function parseManifest(json: unknown): ArtManifest | null {
  const m = json as Partial<ArtManifest> | null;
  if (!m || !Array.isArray(m.characters)) return null;
  const characters: CharacterArt[] = [];
  for (const c of m.characters) {
    if (!c || typeof c.id !== 'string' || !c.assets || typeof c.assets !== 'object') continue;
    const assets: Partial<Record<Pose, string>> = {};
    for (const p of POSES) {
      const u = (c.assets as Record<string, unknown>)[p];
      if (typeof u === 'string' && u.startsWith('/')) assets[p] = u;
    }
    characters.push({ id: c.id as CharacterId, name: typeof c.name === 'string' ? c.name : c.id, assets });
  }
  return characters.length ? { version: Number(m.version) || 1, characters } : null;
}

export async function loadManifest(): Promise<ArtManifest> {
  try {
    const r = await fetch(MANIFEST_URL, { cache: 'no-cache' });
    if (r.ok) {
      const m = parseManifest(await r.json());
      if (m) return m;
    }
  } catch {
    /* fall through */
  }
  return defaultManifest();
}

/** Derived downscaled variant written by scripts/character-art/analyze.py (lite: TVs, thumb: phones). */
export function variantUrl(url: string, variant: 'full' | 'lite' | 'thumb'): string {
  if (variant === 'full') return url;
  const i = url.lastIndexOf('/');
  return `${url.slice(0, i)}/${variant}${url.slice(i)}`;
}

/** Phone thumbnail for a character pose (240x360 WebP). */
export function thumbUrl(id: CharacterId, pose: Pose = 'idle'): string {
  return variantUrl(`/assets/characters/${id}/${FILE[pose]}.webp`, 'thumb');
}

export interface LoadedPose {
  pose: Pose;
  /** The pose actually shown (differs when we fell back to another image). */
  shown: Pose;
  img: HTMLImageElement;
}

/**
 * Loads and decodes character images before they are shown, keeps one decoded element per
 * (character, pose) and releases what the current screen does not need. Decoded texture memory is
 * width*height*4 bytes (12.4 MB per full image, 3.1 MB per lite one), so we never decode all 18.
 */
export class ArtLibrary {
  private manifest: ArtManifest = defaultManifest();
  private decoded = new Map<string, Promise<HTMLImageElement | null>>();
  private failed = new Set<string>();
  onLoadError?: (url: string) => void;

  constructor(readonly variant: 'full' | 'lite') {}

  async init(): Promise<void> {
    this.manifest = await loadManifest();
  }

  get characters(): CharacterArt[] {
    return this.manifest.characters;
  }

  art(id: CharacterId): CharacterArt | undefined {
    return this.manifest.characters.find((c) => c.id === id);
  }

  private key(id: CharacterId, pose: Pose) {
    return `${id}:${pose}`;
  }

  private loadUrl(url: string): Promise<HTMLImageElement | null> {
    return new Promise((resolve) => {
      const img = new Image();
      img.decoding = 'async';
      img.draggable = false;
      img.alt = '';
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        if (!ok) this.onLoadError?.(url);
        resolve(ok ? img : null);
      };
      img.onerror = () => done(false);
      img.onload = () => {
        // decode() guarantees the bitmap is ready before first paint (no flicker / white frames).
        if (typeof img.decode === 'function') img.decode().then(() => done(true), () => done(img.naturalWidth > 0));
        else done(true);
      };
      img.src = url;
    });
  }

  /** Decoded element for one pose (tries the other resolution before giving up). */
  private image(id: CharacterId, pose: Pose): Promise<HTMLImageElement | null> {
    const k = this.key(id, pose);
    let p = this.decoded.get(k);
    if (!p) {
      const url = this.art(id)?.assets[pose];
      if (!url) p = Promise.resolve(null);
      else {
        const first = variantUrl(url, this.variant);
        p = this.loadUrl(first).then((img) => img ?? (first !== url ? this.loadUrl(url) : null));
      }
      p = p.then((img) => {
        if (!img) {
          this.failed.add(k);
          this.decoded.delete(k);
        }
        return img;
      });
      this.decoded.set(k, p);
    }
    return p;
  }

  /** Loads a pose, falling back to the closest available pose so a character never vanishes. */
  async pose(id: CharacterId, pose: Pose): Promise<LoadedPose | null> {
    for (const candidate of [pose, ...POSE_FALLBACK[pose]]) {
      if (this.failed.has(this.key(id, candidate))) continue;
      const img = await this.image(id, candidate);
      if (img) return { pose, shown: candidate, img };
    }
    return null;
  }

  isFailed(id: CharacterId, pose: Pose): boolean {
    return this.failed.has(this.key(id, pose));
  }

  /** Lets the browser drop decoded bitmaps the current screen no longer needs. */
  release(keep: (id: CharacterId, pose: Pose) => boolean): string[] {
    const dropped: string[] = [];
    for (const [k, p] of this.decoded) {
      const [id, pose] = k.split(':') as [CharacterId, Pose];
      if (keep(id, pose)) continue;
      this.decoded.delete(k);
      dropped.push(k);
      void p.then((img) => {
        if (img && !img.isConnected) img.removeAttribute('src');
      });
    }
    return dropped;
  }

  /** Warms the HTTP cache (no decode, so no texture memory) for later screens. */
  prefetch(urls: string[]): void {
    const idle = (window as Window & { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 400));
    idle(() => {
      for (const u of urls) void fetch(variantUrl(u, this.variant), { priority: 'low' } as RequestInit).catch(() => undefined);
    });
  }

  get decodedKeys(): string[] {
    return [...this.decoded.keys()];
  }
}
