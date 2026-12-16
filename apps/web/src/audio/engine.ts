import { voiceLines, type AudioSettings, type CharacterId, type Language, type VoiceCue } from '@sma/shared';

/**
 * TV audio: procedural music and synthesized sound effects (Web Audio, no files), plus
 * character voice lines (pre-rendered files listed in a manifest, falling back to the
 * browser's speech synthesis when a file is missing).
 *
 * Browsers block audio until a user gesture; `unlock()` must be called from one (the TV's
 * "press OK" banner). Before that, everything is silently skipped and the game still works.
 */

export type Sfx =
  | 'slap'
  | 'whoosh'
  | 'tick'
  | 'go'
  | 'ding'
  | 'drumroll'
  | 'cheer'
  | 'aww'
  | 'fanfare'
  | 'pop'
  | 'chime'
  | 'sting'
  | 'buzz'
  | 'swoosh'
  | 'select'
  | 'boom'
  | 'count'
  | 'shimmer';

type Theme = 'tropical' | 'nightlife' | 'fitness';

interface VoiceManifest {
  /** character -> cue -> list of { id, file, text } */
  [character: string]: Record<string, { id: string; file: string; text: string }[]>;
}

export class AudioEngine {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private musicBus!: GainNode;
  private sfxBus!: GainNode;
  private voiceBus!: GainNode;
  private duck!: GainNode;
  private noise!: AudioBuffer;
  private settings: AudioSettings = { master: 0.9, music: 0.45, sfx: 0.9, voice: 1, musicOn: true, voiceOn: true };
  private manifest: VoiceManifest | null = null;
  private lastLine = new Map<string, string>();
  private music: MusicLoop | null = null;
  private theme: Theme = 'tropical';
  private buffers = new Map<string, Promise<AudioBuffer | null>>();
  language: Language = 'en';
  unlocked = false;
  onUnlockChange?: (v: boolean) => void;

  async unlock(): Promise<boolean> {
    if (!this.ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return false;
      this.ctx = new Ctor({ latencyHint: 'interactive' });
      const c = this.ctx;
      this.master = c.createGain();
      const comp = c.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.ratio.value = 4;
      this.master.connect(comp).connect(c.destination);
      this.duck = c.createGain();
      this.duck.connect(this.master);
      this.musicBus = c.createGain();
      this.musicBus.connect(this.duck);
      this.sfxBus = c.createGain();
      this.sfxBus.connect(this.master);
      this.voiceBus = c.createGain();
      this.voiceBus.connect(this.master);
      const len = c.sampleRate * 2;
      this.noise = c.createBuffer(1, len, c.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this.applySettings();
      void this.loadManifest();
    }
    if (this.ctx.state !== 'running') await this.ctx.resume().catch(() => undefined);
    this.unlocked = this.ctx.state === 'running';
    this.onUnlockChange?.(this.unlocked);
    if (this.unlocked && this.settings.musicOn) this.startMusic(this.theme);
    return this.unlocked;
  }

  private async loadManifest() {
    try {
      const r = await fetch('/assets/audio/voices/manifest.json');
      if (r.ok) this.manifest = (await r.json()) as VoiceManifest;
    } catch {
      this.manifest = null;
    }
  }

  setSettings(s: AudioSettings) {
    const musicWasOn = this.settings.musicOn;
    this.settings = s;
    this.applySettings();
    if (!this.ctx || !this.unlocked) return;
    if (s.musicOn && !musicWasOn) this.startMusic(this.theme);
    if (!s.musicOn) this.stopMusic();
  }

  private applySettings() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.settings.master, t, 0.05);
    this.musicBus.gain.setTargetAtTime(this.settings.musicOn ? this.settings.music * 0.55 : 0, t, 0.1);
    this.sfxBus.gain.setTargetAtTime(this.settings.sfx, t, 0.05);
    this.voiceBus.gain.setTargetAtTime(this.settings.voiceOn ? this.settings.voice : 0, t, 0.05);
  }

  setTheme(theme: Theme) {
    if (theme === this.theme && this.music) return;
    this.theme = theme;
    if (this.unlocked && this.settings.musicOn) this.startMusic(theme);
  }

  /** Music intensity 0..1 (lobby calm, gameplay more drive). */
  setIntensity(v: number) {
    this.music?.setIntensity(v);
  }

  private startMusic(theme: Theme) {
    if (!this.ctx) return;
    this.music?.stop();
    this.music = new MusicLoop(this.ctx, this.musicBus, theme, this.noise);
    this.music.start();
  }

  stopMusic() {
    this.music?.stop();
    this.music = null;
  }

  private duckFor(seconds: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.duck.gain.cancelScheduledValues(t);
    this.duck.gain.setTargetAtTime(0.35, t, 0.05);
    this.duck.gain.setTargetAtTime(1, t + seconds, 0.3);
  }

  // ---------------------------------------------------------------------------------- Voices

  private voiceSrc: AudioBufferSourceNode | null = null;
  private voiceToken = 0;

  /**
   * Plays a character line. A new line replaces the one still playing (never two voices at once);
   * with `ifIdle` the new line is skipped instead when another line is still playing.
   */
  async voice(character: CharacterId, cue: VoiceCue, opts: { ifIdle?: boolean } = {}): Promise<void> {
    if (!this.ctx || !this.unlocked || !this.settings.voiceOn) return;
    if (opts.ifIdle && (this.voiceSrc || (typeof speechSynthesis !== 'undefined' && speechSynthesis.speaking))) return;
    const token = ++this.voiceToken;
    const fromManifest = this.manifest?.[character]?.[cue];
    const key = `${character}:${cue}`;
    const last = this.lastLine.get(key);
    if (fromManifest && fromManifest.length && this.language === 'en') {
      const pool = fromManifest.length > 1 ? fromManifest.filter((l) => l.id !== last) : fromManifest;
      const line = pool[Math.floor(Math.random() * pool.length)]!;
      this.lastLine.set(key, line.id);
      const buf = await this.buffer(line.file);
      if (token !== this.voiceToken) return; // a newer line was requested while this one loaded
      if (buf) {
        this.stopVoice();
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        src.connect(this.voiceBus);
        src.onended = () => {
          if (this.voiceSrc === src) this.voiceSrc = null;
        };
        this.voiceSrc = src;
        src.start();
        this.duckFor(buf.duration + 0.1);
        return;
      }
    }
    // Fallback: speech synthesis (also used for SL/IT, which have no recorded packs yet).
    const lines = voiceLines(character, cue);
    if (!lines.length || !('speechSynthesis' in window)) return;
    const pool = lines.length > 1 ? lines.filter((l) => l.id !== last) : lines;
    const line = pool[Math.floor(Math.random() * pool.length)]!;
    this.lastLine.set(key, line.id);
    if (this.language !== 'en') return; // scripts are English; don't read English with an SL/IT voice
    const u = new SpeechSynthesisUtterance(line.text);
    u.lang = 'en-US';
    u.pitch = character === 'valentina' ? 0.95 : character === 'kira' ? 1.1 : 1.25;
    u.rate = character === 'valentina' ? 0.95 : 1.08;
    u.volume = Math.min(1, this.settings.master * this.settings.voice);
    const female = speechSynthesis.getVoices().find((v) => v.lang.startsWith('en') && /female|samantha|zira|victoria|karen|moira|tessa|google uk english female/i.test(v.name));
    if (female) u.voice = female;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
    this.duckFor(2);
  }

  stopVoice() {
    if (this.voiceSrc) {
      try {
        this.voiceSrc.stop();
      } catch {
        /* already stopped */
      }
      this.voiceSrc = null;
    }
  }

  /** Decodes a character's voice files ahead of time so reaction lines start on cue. */
  preloadVoices(character: CharacterId) {
    if (!this.ctx || !this.manifest || this.language !== 'en') return;
    for (const lines of Object.values(this.manifest[character] ?? {})) for (const l of lines) void this.buffer(l.file);
  }

  private buffer(url: string): Promise<AudioBuffer | null> {
    let p = this.buffers.get(url);
    if (!p) {
      p = fetch(url)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
        .then((b) => this.ctx!.decodeAudioData(b))
        .catch(() => null);
      this.buffers.set(url, p);
    }
    return p;
  }

  // ---------------------------------------------------------------------------------- SFX

  play(kind: Sfx, intensity = 0.6): void {
    const c = this.ctx;
    if (!c || !this.unlocked) return;
    const t = c.currentTime + 0.005;
    switch (kind) {
      case 'slap':
        return this.slap(t, intensity);
      case 'whoosh':
        return this.noiseSweep(t, 0.28, 600, 3200, 0.5);
      case 'swoosh':
        return this.noiseSweep(t, 0.5, 2400, 300, 0.35);
      case 'tick':
        return this.tone(t, 880, 0.09, 'square', 0.18);
      case 'go':
        this.tone(t, 523, 0.5, 'sawtooth', 0.22);
        this.tone(t, 659, 0.5, 'sawtooth', 0.18);
        return this.tone(t, 784, 0.5, 'sawtooth', 0.18);
      case 'ding':
        this.tone(t, 1318, 0.8, 'sine', 0.3);
        return this.tone(t + 0.08, 1760, 0.9, 'sine', 0.22);
      case 'drumroll':
        return this.drumroll(t, 1.1);
      case 'cheer':
        return this.crowd(t, 1.2 + intensity * 2.2, 0.25 + intensity * 0.5);
      case 'aww':
        return this.wahwah(t);
      case 'fanfare':
        return this.fanfare(t);
      case 'pop':
        return this.tone(t, 660, 0.12, 'triangle', 0.3, 1320);
      case 'chime':
        this.tone(t, 988, 0.35, 'sine', 0.22);
        return this.tone(t + 0.1, 1480, 0.45, 'sine', 0.2);
      case 'sting':
        this.fanfare(t);
        return this.crowd(t, 3, 0.9);
      case 'buzz':
        return this.tone(t, 110, 0.35, 'sawtooth', 0.22, 90);
      case 'select':
        // Bright arcade "character locked in": rising arpeggio over a soft swoosh.
        this.noiseSweep(t, 0.22, 900, 4200, 0.22);
        [784, 988, 1175, 1568].forEach((f, k) => this.tone(t + k * 0.045, f, 0.22, 'triangle', 0.16));
        return;
      case 'boom':
        // Deep body hit for strong reactions.
        this.tone(t, 120, 0.5, 'sine', 0.5 + intensity * 0.3, 38);
        return this.noiseSweep(t, 0.35, 1600, 160, 0.3);
      case 'count':
        // Score counter blip; pitch follows the counted value (intensity 0..1).
        return this.tone(t, 420 + intensity * 900, 0.045, 'square', 0.07);
      case 'shimmer':
        // Legendary sparkle: a quick cascade of high bell tones.
        for (let k = 0; k < 8; k++) this.tone(t + k * 0.06, 1568 * Math.pow(1.122, k % 5), 0.5, 'sine', 0.09);
        return;
    }
  }

  private env(g: GainNode, t: number, a: number, peak: number, d: number) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
  }

  private tone(t: number, f: number, dur: number, type: OscillatorType, vol: number, fEnd?: number) {
    const c = this.ctx!;
    const o = c.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f, t);
    if (fEnd) o.frequency.exponentialRampToValueAtTime(fEnd, t + dur);
    const g = c.createGain();
    this.env(g, t, 0.008, vol, dur);
    o.connect(g).connect(this.sfxBus);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  private noiseSrc(t: number, dur: number) {
    const s = this.ctx!.createBufferSource();
    s.buffer = this.noise;
    s.start(t, Math.random() * 1.2);
    s.stop(t + dur);
    return s;
  }

  /** Cartoon slap: a bright band-passed crack plus a low thump; scales with intensity. */
  private slap(t: number, i: number) {
    const c = this.ctx!;
    const crack = this.noiseSrc(t, 0.25);
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1800 + i * 1400;
    bp.Q.value = 0.9;
    const g = c.createGain();
    this.env(g, t, 0.002, 0.5 + i * 0.6, 0.09 + i * 0.12);
    crack.connect(bp).connect(g).connect(this.sfxBus);
    const o = c.createOscillator();
    o.frequency.setValueAtTime(180, t);
    o.frequency.exponentialRampToValueAtTime(60, t + 0.15);
    const og = c.createGain();
    this.env(og, t, 0.003, 0.25 + i * 0.5, 0.16);
    o.connect(og).connect(this.sfxBus);
    o.start(t);
    o.stop(t + 0.3);
  }

  private noiseSweep(t: number, dur: number, f0: number, f1: number, vol: number) {
    const c = this.ctx!;
    const s = this.noiseSrc(t, dur + 0.05);
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(f0, t);
    bp.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + dur * 0.6);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(bp).connect(g).connect(this.sfxBus);
  }

  private drumroll(t: number, dur: number) {
    const c = this.ctx!;
    const s = this.noiseSrc(t, dur + 0.1);
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 900;
    bp.Q.value = 0.7;
    const g = c.createGain();
    g.gain.setValueAtTime(0, t);
    const hits = Math.floor(dur * 22);
    for (let k = 0; k < hits; k++) {
      const ht = t + k / 22;
      const v = 0.08 + (k / hits) * 0.22;
      g.gain.setValueAtTime(v, ht);
      g.gain.exponentialRampToValueAtTime(0.002, ht + 0.04);
    }
    s.connect(bp).connect(g).connect(this.sfxBus);
  }

  /** Crowd: several detuned band-passed noise layers with a "yay" pitch glide. */
  private crowd(t: number, dur: number, vol: number) {
    const c = this.ctx!;
    for (let k = 0; k < 3; k++) {
      const s = this.noiseSrc(t, dur + 0.3);
      const bp = c.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 2.5;
      bp.frequency.setValueAtTime(500 + k * 380, t);
      bp.frequency.linearRampToValueAtTime(800 + k * 500, t + 0.3);
      bp.frequency.linearRampToValueAtTime(600 + k * 400, t + dur);
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol * 0.5, t + 0.25);
      g.gain.setTargetAtTime(0.0001, t + dur * 0.6, dur * 0.25);
      const lfo = c.createOscillator();
      lfo.frequency.value = 6 + k * 3;
      const lg = c.createGain();
      lg.gain.value = vol * 0.15;
      lfo.connect(lg).connect(g.gain);
      lfo.start(t);
      lfo.stop(t + dur + 0.3);
      s.connect(bp).connect(g).connect(this.sfxBus);
    }
  }

  private wahwah(t: number) {
    const notes = [392, 370, 349, 330];
    notes.forEach((f, k) => this.tone(t + k * 0.32, f, k === 3 ? 0.9 : 0.3, 'sawtooth', 0.12, k === 3 ? f * 0.94 : undefined));
  }

  private fanfare(t: number) {
    const seq: [number, number, number][] = [
      [523, 0, 0.14],
      [659, 0.14, 0.14],
      [784, 0.28, 0.14],
      [1047, 0.42, 0.7],
    ];
    for (const [f, dt, d] of seq) {
      this.tone(t + dt, f, d, 'square', 0.12);
      this.tone(t + dt, f * 1.005, d, 'sawtooth', 0.08);
    }
  }

  dispose() {
    this.music?.stop();
    void this.ctx?.close();
  }
}

/** Simple step-sequenced party loop per theme with a look-ahead scheduler. */
class MusicLoop {
  private timer: ReturnType<typeof setInterval> | null = null;
  private step = 0;
  private nextT = 0;
  private intensity = 0.4;
  private bpm: number;
  private out: GainNode;
  constructor(
    private ctx: AudioContext,
    bus: GainNode,
    private theme: Theme,
    private noise: AudioBuffer,
  ) {
    this.bpm = theme === 'tropical' ? 108 : theme === 'nightlife' ? 100 : 124;
    this.out = ctx.createGain();
    this.out.gain.value = 0;
    this.out.connect(bus);
  }
  setIntensity(v: number) {
    this.intensity = Math.max(0, Math.min(1, v));
  }
  start() {
    this.nextT = this.ctx.currentTime + 0.1;
    this.out.gain.setTargetAtTime(1, this.ctx.currentTime, 0.6);
    this.timer = setInterval(() => this.schedule(), 50);
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    const t = this.ctx.currentTime;
    this.out.gain.setTargetAtTime(0, t, 0.3);
    setTimeout(() => this.out.disconnect(), 1500);
  }
  private schedule() {
    const spb = 60 / this.bpm / 4; // 16th notes
    while (this.nextT < this.ctx.currentTime + 0.2) {
      this.note(this.step, this.nextT, spb);
      this.nextT += spb;
      this.step = (this.step + 1) % 64;
    }
  }
  private note(s: number, t: number, spb: number) {
    const bar = Math.floor(s / 16);
    const i = s % 16;
    // I - vi - IV - V in C (tropical/fitness) or i - VI - III - VII in A minor (nightlife).
    const roots = this.theme === 'nightlife' ? [220, 174.6, 130.8, 196] : [130.8, 110, 174.6, 196];
    const root = roots[bar]!;
    const minor = this.theme === 'nightlife' ? bar === 0 : bar === 1;
    const third = root * (minor ? 1.189 : 1.26);
    const fifth = root * 1.498;
    const hard = this.intensity > 0.55;
    // Kick
    if (i % 4 === 0 && (this.theme === 'fitness' || i % 8 === 0 || hard)) this.kick(t);
    // Clap/snare on 2 and 4
    if (i === 4 || i === 12) this.snare(t, this.theme === 'nightlife' ? 0.09 : 0.12);
    // Hats
    if (i % 2 === 1 || (hard && i % 2 === 0)) this.hat(t, i % 4 === 2 ? 0.05 : 0.03);
    // Bass
    const bassPattern = this.theme === 'tropical' ? [0, 3, 6, 10, 12] : this.theme === 'nightlife' ? [0, 7, 10] : [0, 2, 4, 6, 8, 10, 12, 14];
    if (bassPattern.includes(i)) this.pluck(t, root / 2, spb * 1.8, 'triangle', 0.22);
    // Chords / plucks
    if (this.theme === 'tropical') {
      if ([2, 5, 8, 11, 14].includes(i)) [root * 2, third * 2, fifth * 2].forEach((f) => this.pluck(t, f, spb * 1.2, 'sine', 0.05));
    } else if (this.theme === 'nightlife') {
      if (i === 0) [root * 2, third * 2, fifth * 2].forEach((f) => this.pad(t, f, spb * 15, 0.035));
      if ([3, 6, 11].includes(i)) this.pluck(t, fifth * 4, spb, 'square', 0.025);
    } else {
      if (i % 4 === 2) [root * 2, third * 2, fifth * 2].forEach((f) => this.pluck(t, f, spb * 0.9, 'sawtooth', 0.025));
    }
  }
  private kick(t: number) {
    const o = this.ctx.createOscillator();
    o.frequency.setValueAtTime(140, t);
    o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.5, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    o.connect(g).connect(this.out);
    o.start(t);
    o.stop(t + 0.25);
  }
  private snare(t: number, v: number) {
    const s = this.ctx.createBufferSource();
    s.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = 1200;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
    s.connect(f).connect(g).connect(this.out);
    s.start(t, Math.random());
    s.stop(t + 0.16);
  }
  private hat(t: number, v: number) {
    const s = this.ctx.createBufferSource();
    s.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = 7000;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.04);
    s.connect(f).connect(g).connect(this.out);
    s.start(t, Math.random());
    s.stop(t + 0.05);
  }
  private pluck(t: number, f: number, d: number, type: OscillatorType, v: number) {
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.value = f;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(v, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    o.connect(g).connect(this.out);
    o.start(t);
    o.stop(t + d + 0.02);
  }
  private pad(t: number, f: number, d: number, v: number) {
    for (const det of [-6, 6]) {
      const o = this.ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.detune.value = det;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 1400;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(v, t + 0.3);
      g.gain.linearRampToValueAtTime(0.0001, t + d);
      o.connect(lp).connect(g).connect(this.out);
      o.start(t);
      o.stop(t + d + 0.05);
    }
  }
}
