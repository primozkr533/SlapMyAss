import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { DEFAULT_TIMING, Game, type GamePlayer } from '@sma/game-engine';
import type { ShapeProfile } from '@sma/scoring-engine';
import {
  AVATARS,
  CHARACTER_IDS,
  DEFAULT_SETTINGS,
  GAME_MODES,
  hashString,
  MAX_PLAYERS,
  mulberry32,
  sanitizeNickname,
  TURN_TIMING,
  type AudioPatch,
  type AvatarId,
  type CharacterId,
  type ControllerKind,
  type ErrorCode,
  type GameSettings,
  type ImpactBroadcast,
  type JoinResult,
  type PlayerPublic,
  type RejectReason,
  type RoomPublic,
  type SettingsPatch,
  type SubmitMotionPayload,
  type SubmitTouchPayload,
} from '@sma/shared';
import type { Store } from '../persistence/store.js';
import { metrics } from '../metrics.js';
import { botSubmission, scoreMotionSubmission, scoreTouchSubmission, type ScoredAttempt, type RejectedAttempt } from './attemptScoring.js';

export interface PlayerState {
  id: string;
  nickname: string;
  avatar: AvatarId;
  status: 'pending' | 'active';
  isBot: boolean;
  botSkill: number;
  tokenHash: Buffer;
  socketId: string | null;
  connected: boolean;
  controller: ControllerKind | null;
  calibrated: boolean;
  sensitivity: number;
  practice: ShapeProfile | null;
  recent: ShapeProfile[];
  joinedAt: number;
  disconnectedAt: number | null;
}

/** Outbound port so the Room never depends on Socket.IO directly (testable, transport-agnostic). */
export interface RoomTransport {
  broadcastState(room: Room): void;
  toPlayer(playerId: string, event: string, payload?: unknown): void;
  toTv(event: string, payload?: unknown): void;
  toRoom(event: string, payload?: unknown): void;
  closeRoom(reason: 'ended' | 'expired'): void;
}

/** Session tokens are only stored as SHA-256 digests. */
function tokenDigest(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

export function newToken(): string {
  return randomBytes(24).toString('base64url');
}

export class Room {
  readonly id = randomUUID();
  readonly createdAt = Date.now();
  lastActivity = Date.now();
  readonly code: string;
  joinUrl: string;
  private tvTokenHash: Buffer;
  tvSocketId: string | null = null;
  tvConnected = false;
  locked = false;
  hostId: string | null = null;
  players = new Map<string, PlayerState>();
  characterId: CharacterId = 'luna';
  previewCharacterId: CharacterId | null = null;
  settings: GameSettings = structuredClone(DEFAULT_SETTINGS);
  game: Game | null = null;
  record: { score: number; nickname: string } | null = null;
  sessionEnded = false;
  readonly demo: boolean;
  private timer: NodeJS.Timeout | null = null;
  private impactTimer: NodeJS.Timeout | null = null;
  private hostTimer: NodeJS.Timeout | null = null;
  private botTimers = new Set<NodeJS.Timeout>();
  private demoTimer: NodeJS.Timeout | null = null;
  private broadcastQueued = false;
  private seq = 0;
  private rand: () => number;
  private demoCycle = 0;
  private lastTurnKey = '';
  private readonly timingScale: number;
  private readonly hostGraceMs: number;

  constructor(
    code: string,
    tvToken: string,
    joinBase: string,
    private readonly transport: RoomTransport,
    private readonly store: Store,
    opts: { demo?: boolean; timingScale?: number; hostGraceMs?: number } = {},
  ) {
    this.timingScale = opts.timingScale ?? 1;
    this.hostGraceMs = opts.hostGraceMs ?? TURN_TIMING.hostGraceMs;
    this.code = code;
    this.tvTokenHash = tokenDigest(tvToken);
    this.joinUrl = `${joinBase}/j/${code}`;
    this.demo = !!opts.demo;
    this.rand = mulberry32(hashString(code) ^ Date.now());
    if (this.demo) this.setupDemo();
  }

  now(): number {
    return Date.now();
  }

  touch(): void {
    this.lastActivity = Date.now();
  }

  checkTvToken(token: string): boolean {
    const d = tokenDigest(token);
    return d.length === this.tvTokenHash.length && timingSafeEqual(d, this.tvTokenHash);
  }

  // ---------------------------------------------------------------------------------------
  // Read model

  activePlayers(): PlayerState[] {
    return [...this.players.values()].filter((p) => p.status === 'active');
  }

  toPublic(): RoomPublic {
    const now = this.now();
    return {
      code: this.code,
      joinUrl: this.joinUrl,
      locked: this.locked,
      hostId: this.hostId,
      players: [...this.players.values()]
        .sort((a, b) => a.joinedAt - b.joinedAt)
        .map(
          (p): PlayerPublic => ({
            id: p.id,
            nickname: p.nickname,
            avatar: p.avatar,
            status: p.status,
            isHost: p.id === this.hostId,
            isBot: p.isBot,
            connected: p.connected,
            controller: p.controller,
            calibrated: p.calibrated,
            joinedAt: p.joinedAt,
          }),
        ),
      characterId: this.characterId,
      previewCharacterId: this.previewCharacterId,
      settings: this.settings,
      game: this.game ? this.game.toPublic(now) : null,
      record: this.record,
      tvConnected: this.tvConnected,
      serverTime: now,
      sessionEnded: this.sessionEnded,
    };
  }

  /** Coalesces several mutations in the same tick into one broadcast. */
  changed(): void {
    this.touch();
    if (this.broadcastQueued) return;
    this.broadcastQueued = true;
    queueMicrotask(() => {
      this.broadcastQueued = false;
      this.transport.broadcastState(this);
    });
  }

  // ---------------------------------------------------------------------------------------
  // Membership

  join(nicknameRaw: string, avatar: AvatarId, socketId: string): { ok: true; result: JoinResult; token: string } | { ok: false; error: ErrorCode } {
    if (this.sessionEnded) return { ok: false, error: 'session_ended' };
    const nickname = sanitizeNickname(nicknameRaw);
    if (!nickname) return { ok: false, error: 'invalid_payload' };
    // Host assignment is atomic: Node processes this synchronous block without interleaving,
    // so exactly one concurrent joiner can observe hostId === null.
    const becomesHost = this.hostId === null || !this.players.get(this.hostId) || this.players.get(this.hostId)!.isBot;
    if (!becomesHost && this.locked) return { ok: false, error: 'room_locked' };
    if (this.players.size >= MAX_PLAYERS) {
      // Demo bots make room for real people.
      const bot = [...this.players.values()].find((p) => p.isBot);
      if (bot && !this.game) this.players.delete(bot.id);
      else return { ok: false, error: 'room_full' };
    }
    const token = newToken();
    const p: PlayerState = {
      id: randomUUID().slice(0, 12),
      nickname: this.uniqueNickname(nickname),
      avatar: AVATARS.includes(avatar) ? avatar : 'bolt',
      status: becomesHost ? 'active' : 'pending',
      isBot: false,
      botSkill: 0,
      tokenHash: tokenDigest(token),
      socketId,
      connected: true,
      controller: null,
      calibrated: false,
      sensitivity: 1,
      practice: null,
      recent: [],
      joinedAt: this.now() + this.seq++ / 1000,
      disconnectedAt: null,
    };
    this.players.set(p.id, p);
    if (becomesHost) {
      this.hostId = p.id;
      if (this.demo) this.stopDemo();
    } else if (this.hostId) {
      this.transport.toPlayer(this.hostId, 'host:request', { playerId: p.id, nickname: p.nickname, avatar: p.avatar });
    }
    this.transport.toTv('sfx', { kind: 'join' });
    this.changed();
    return { ok: true, token, result: { playerId: p.id, sessionToken: token, status: p.status, isHost: becomesHost } };
  }

  private uniqueNickname(n: string): string {
    const taken = new Set([...this.players.values()].map((p) => p.nickname.toLowerCase()));
    if (!taken.has(n.toLowerCase())) return n;
    for (let i = 2; i < 99; i++) {
      const c = `${n.slice(0, 11)} ${i}`;
      if (!taken.has(c.toLowerCase())) return c;
    }
    return n;
  }

  findByToken(token: string): PlayerState | null {
    const d = tokenDigest(token);
    for (const p of this.players.values()) if (p.tokenHash.length === d.length && timingSafeEqual(p.tokenHash, d)) return p;
    return null;
  }

  resume(p: PlayerState, socketId: string): void {
    p.socketId = socketId;
    p.connected = true;
    p.disconnectedAt = null;
    if (p.id === this.hostId && this.hostTimer) {
      clearTimeout(this.hostTimer);
      this.hostTimer = null;
    }
    this.game?.setConnected(p.id, true, this.now());
    this.reschedule();
    this.changed();
  }

  disconnect(socketId: string): void {
    if (this.tvSocketId === socketId) {
      this.tvConnected = false;
      this.tvSocketId = null;
      this.changed();
      return;
    }
    const p = [...this.players.values()].find((x) => x.socketId === socketId);
    if (!p) return;
    p.connected = false;
    p.socketId = null;
    p.disconnectedAt = this.now();
    if (p.status === 'pending') {
      // A waiting player that leaves before approval is forgotten after a minute.
      setTimeout(() => {
        const cur = this.players.get(p.id);
        if (cur && !cur.connected && cur.status === 'pending') {
          this.players.delete(p.id);
          this.changed();
        }
      }, 60_000).unref();
    }
    this.game?.setConnected(p.id, false, this.now());
    if (p.id === this.hostId) this.scheduleHostTransfer();
    this.reschedule();
    this.changed();
  }

  private scheduleHostTransfer(): void {
    if (this.hostTimer) clearTimeout(this.hostTimer);
    this.hostTimer = setTimeout(() => {
      this.hostTimer = null;
      const host = this.hostId ? this.players.get(this.hostId) : null;
      if (host && host.connected) return;
      const next = this.activePlayers()
        .filter((p) => p.connected && !p.isBot && p.id !== this.hostId)
        .sort((a, b) => a.joinedAt - b.joinedAt)[0];
      if (next) {
        this.hostId = next.id;
        this.notifyPendingToHost();
        this.changed();
      }
    }, this.hostGraceMs);
    this.hostTimer.unref?.();
  }

  private notifyPendingToHost(): void {
    if (!this.hostId) return;
    for (const p of this.players.values()) {
      if (p.status === 'pending') this.transport.toPlayer(this.hostId, 'host:request', { playerId: p.id, nickname: p.nickname, avatar: p.avatar });
    }
  }

  isHost(playerId: string): boolean {
    return this.hostId === playerId;
  }

  approve(playerId: string): ErrorCode | null {
    const p = this.players.get(playerId);
    if (!p || p.status !== 'pending') return 'bad_state';
    p.status = 'active';
    this.transport.toPlayer(p.id, 'player:approved');
    this.transport.toTv('sfx', { kind: 'approve' });
    this.changed();
    return null;
  }

  decline(playerId: string): ErrorCode | null {
    const p = this.players.get(playerId);
    if (!p || p.status !== 'pending') return 'bad_state';
    this.transport.toPlayer(p.id, 'player:declined');
    this.players.delete(p.id);
    this.changed();
    return null;
  }

  remove(playerId: string): ErrorCode | null {
    const p = this.players.get(playerId);
    if (!p || playerId === this.hostId) return 'bad_state';
    this.transport.toPlayer(p.id, 'player:removed');
    this.players.delete(p.id);
    this.game?.removePlayer(p.id, this.now());
    this.afterGameMutation();
    return null;
  }

  leave(playerId: string): void {
    const p = this.players.get(playerId);
    if (!p) return;
    this.players.delete(playerId);
    this.game?.removePlayer(playerId, this.now());
    if (this.hostId === playerId) {
      const next = this.activePlayers().filter((x) => !x.isBot).sort((a, b) => a.joinedAt - b.joinedAt)[0];
      this.hostId = next?.id ?? null;
      this.notifyPendingToHost();
    }
    this.afterGameMutation();
  }

  transferHost(playerId: string): ErrorCode | null {
    const p = this.players.get(playerId);
    if (!p || p.status !== 'active' || p.isBot) return 'bad_state';
    this.hostId = p.id;
    this.notifyPendingToHost();
    this.changed();
    return null;
  }

  setLocked(locked: boolean): void {
    this.locked = locked;
    this.changed();
  }

  setCharacter(id: CharacterId): ErrorCode | null {
    if (!CHARACTER_IDS.includes(id)) return 'invalid_payload';
    if (this.game && !this.game.finished) return 'bad_state';
    this.characterId = id;
    this.previewCharacterId = id;
    this.transport.toTv('tv:preview', { characterId: id, kind: 'select' });
    this.changed();
    return null;
  }

  preview(id: CharacterId, kind: 'select' | 'voice' | 'reaction', score?: number): void {
    this.previewCharacterId = id;
    this.transport.toTv('tv:preview', { characterId: id, kind, score });
    this.changed();
  }

  patchSettings(patch: SettingsPatch): ErrorCode | null {
    if (this.game && !this.game.finished) {
      // Only presentation settings may change mid-game.
      const { language, ...rest } = patch;
      if (Object.keys(rest).length) return 'bad_state';
      if (language) this.settings.language = language;
    } else {
      Object.assign(this.settings, patch);
      if (!GAME_MODES.includes(this.settings.mode)) this.settings.mode = 'classic';
    }
    this.changed();
    return null;
  }

  patchAudio(patch: AudioPatch): void {
    Object.assign(this.settings.audio, patch);
    this.changed();
  }

  setController(playerId: string, c: { controller: ControllerKind; calibrated: boolean; sensitivity?: number; practice?: ShapeProfile }): void {
    const p = this.players.get(playerId);
    if (!p) return;
    p.controller = c.controller;
    p.calibrated = c.calibrated;
    if (c.sensitivity !== undefined) p.sensitivity = Math.min(1.06, Math.max(0.94, c.sensitivity));
    if (c.practice) p.practice = c.practice;
    this.changed();
  }

  addBot(skill?: number): ErrorCode | null {
    if (this.players.size >= MAX_PLAYERS) return 'room_full';
    if (this.game && !this.game.finished) return 'bad_state';
    const names = ['Disco Dan', 'Big Mike', 'Sasha', 'Tomo', 'Giulia', 'Nika', 'Marco', 'Jules', 'Rok', 'Elena', 'Zoe', 'Max'];
    const taken = new Set([...this.players.values()].map((p) => p.nickname));
    const nickname = names.find((n) => !taken.has(n)) ?? `Bot ${this.players.size + 1}`;
    const id = `bot-${randomUUID().slice(0, 8)}`;
    this.players.set(id, {
      id,
      nickname,
      avatar: AVATARS[Math.floor(this.rand() * AVATARS.length)]!,
      status: 'active',
      isBot: true,
      botSkill: skill ?? 0.2 + this.rand() * 0.7,
      tokenHash: tokenDigest(newToken()),
      socketId: null,
      connected: true,
      controller: 'sim',
      calibrated: true,
      sensitivity: 1,
      practice: null,
      recent: [],
      joinedAt: this.now() + this.seq++ / 1000,
      disconnectedAt: null,
    });
    this.changed();
    return null;
  }

  // ---------------------------------------------------------------------------------------
  // Game lifecycle

  readyPlayers(): PlayerState[] {
    return this.activePlayers().filter((p) => p.controller !== null && (p.calibrated || p.controller === 'touch' || p.isBot));
  }

  start(): ErrorCode | null {
    if (this.game && !this.game.finished) return 'bad_state';
    const ready = this.readyPlayers().sort((a, b) => a.joinedAt - b.joinedAt);
    if (ready.length < 1) return 'bad_state';
    if (this.settings.mode === 'tournament' && ready.length < 2) return 'bad_state';
    const players: GamePlayer[] = ready.map((p) => ({
      id: p.id,
      nickname: p.nickname,
      avatar: p.avatar,
      controller: p.controller!,
      unranked: p.controller === 'touch' && !this.settings.allowTouchCompetitive,
    }));
    for (const p of ready) p.recent = [];
    this.clearBotTimers();
    this.game = new Game({
      id: randomUUID(),
      settings: structuredClone(this.settings),
      players,
      seed: Math.floor(this.rand() * 2 ** 31),
      now: this.now(),
      roomRecord: this.record?.score ?? null,
      newId: () => randomBytes(9).toString('base64url'),
      timing: this.scaledTiming(),
    });
    for (const p of ready) if (!p.connected) this.game.setConnected(p.id, false, this.now());
    this.transport.toTv('sfx', { kind: 'start' });
    this.afterGameMutation();
    return null;
  }

  private scaledTiming() {
    const k = this.timingScale;
    if (k === 1) return undefined;
    return {
      announceMs: DEFAULT_TIMING.announceMs * k,
      countdownMs: DEFAULT_TIMING.countdownMs * k,
      resultMs: DEFAULT_TIMING.resultMs * k,
      roundSummaryMs: DEFAULT_TIMING.roundSummaryMs * k,
      introMs: DEFAULT_TIMING.introMs * k,
    };
  }

  rematch(): ErrorCode | null {
    if (this.game && !this.game.finished) return 'bad_state';
    this.game = null;
    return this.start();
  }

  restart(): ErrorCode | null {
    this.game = null;
    return this.start();
  }

  toLobby(): void {
    this.clearBotTimers();
    this.game = null;
    this.afterGameMutation();
  }

  resetScores(): void {
    this.record = null;
    this.toLobby();
  }

  pauseGame(): void {
    this.game?.pause(this.now());
    this.afterGameMutation();
  }

  resumeGame(): void {
    this.game?.resume(this.now());
    this.afterGameMutation();
  }

  skip(playerId?: string): ErrorCode | null {
    const g = this.game;
    const t = g?.currentTurn;
    if (!g || !t) return 'bad_state';
    if (!g.skip(playerId ?? t.playerId, this.now())) return 'bad_state';
    this.afterGameMutation();
    return null;
  }

  endSession(): void {
    this.sessionEnded = true;
    this.clearTimers();
    this.game = null;
    this.changed();
    this.transport.closeRoom('ended');
    void this.store.roomClosed(this.id).catch(() => {});
  }

  /** Called after any change to the game: schedules timers, bots, persistence and broadcasts. */
  afterGameMutation(): void {
    const g = this.game;
    if (g?.finished && !(g as Game & { persisted?: boolean }).persisted) {
      (g as Game & { persisted?: boolean }).persisted = true;
      this.onGameFinished(g);
    }
    this.reschedule();
    this.driveBots();
    this.changed();
  }

  private onGameFinished(g: Game): void {
    const now = this.now();
    for (const h of g.allHistory()) {
      if (h.score !== null && h.isRoomRecord) {
        const p = this.players.get(h.playerId);
        if (!this.record || h.score > this.record.score) this.record = { score: h.score, nickname: p?.nickname ?? '?' };
      }
    }
    const players = [...this.players.values()].filter((p) => g.leaderboard().some((e) => e.playerId === p.id));
    void this.store
      .gameFinished({
        id: g.id,
        roomId: this.id,
        mode: g.mode,
        characterId: this.characterId,
        settings: g.settings,
        players: players.map((p) => ({ id: p.id, nickname: p.nickname })),
        winners: g.winnerIds,
        stats: g.stats(now),
        history: g.allHistory(),
        startedAt: g.toPublic(now).startedAt,
        finishedAt: now,
      })
      .catch((e: unknown) => console.error('persist game failed', e));
    if (this.demo) this.scheduleDemoNext();
  }

  private reschedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const g = this.game;
    if (!g) return;
    const d = g.nextDeadline();
    if (d === null) return;
    this.timer = setTimeout(() => this.onTimer(), Math.max(0, d - this.now()) + 5);
    this.timer.unref?.();
  }

  private onTimer(): void {
    const g = this.game;
    if (!g) return;
    if (g.tick(this.now())) {
      this.updateRecordLive();
      this.afterGameMutation();
    } else this.reschedule();
  }

  private updateRecordLive(): void {
    const last = this.game?.currentTurn?.lastResult;
    if (last && last.isRoomRecord && last.score !== null && (!this.record || last.score > this.record.score)) {
      this.record = { score: last.score, nickname: this.players.get(last.playerId)?.nickname ?? '?' };
    }
  }

  // ---------------------------------------------------------------------------------------
  // Attempts

  impact(playerId: string, attemptId: string, peakAcc: number, peakAtServer?: number): ErrorCode | null {
    const g = this.game;
    if (!g) return 'bad_state';
    const check = g.checkAttempt(playerId, attemptId, this.now());
    if (check !== 'ok') return check;
    if (g.currentTurn!.stage !== 'go') return 'window_closed';
    g.markResolving(this.now());
    const payload: ImpactBroadcast = { attemptId, playerId, intensity: Math.max(0.1, Math.min(1, peakAcc / 40)), at: this.now() };
    if (peakAtServer !== undefined) {
      metrics.phoneToServer.push(this.now() - peakAtServer);
      (payload as ImpactBroadcast & { peakAt?: number }).peakAt = peakAtServer;
    }
    this.transport.toRoom('turn:impact', payload);
    // If the full submission does not arrive, reopen the window (the attempt is not consumed).
    if (this.impactTimer) clearTimeout(this.impactTimer);
    this.impactTimer = setTimeout(() => {
      this.impactTimer = null;
      if (this.game === g && g.currentTurn?.attemptId === attemptId && g.currentTurn.stage === 'resolving') {
        g.reopen(this.now());
        this.afterGameMutation();
      }
    }, 3000);
    this.impactTimer.unref?.();
    this.changed();
    return null;
  }

  submit(playerId: string, kind: 'motion', payload: SubmitMotionPayload): ErrorCode | RejectReason | null;
  submit(playerId: string, kind: 'touch', payload: SubmitTouchPayload): ErrorCode | RejectReason | null;
  submit(playerId: string, kind: 'motion' | 'touch', payload: SubmitMotionPayload | SubmitTouchPayload): ErrorCode | RejectReason | null {
    const t0 = performance.now();
    const g = this.game;
    const p = this.players.get(playerId);
    if (!g || !p) return 'bad_state';
    const check = g.checkAttempt(playerId, payload.attemptId, this.now());
    const turn = g.currentTurn;
    if (check !== 'ok' && !(check === 'window_closed' && turn?.stage === 'resolving' && turn.attemptId === payload.attemptId)) return check;
    if (!turn) return 'bad_state';
    const ctx = { sensitivity: p.sensitivity, practice: p.practice, recent: p.recent };
    const res: ScoredAttempt | RejectedAttempt =
      kind === 'motion'
        ? scoreMotionSubmission(payload as SubmitMotionPayload, turn, ctx)
        : scoreTouchSubmission(payload as SubmitTouchPayload, turn, ctx);
    if (this.impactTimer) {
      clearTimeout(this.impactTimer);
      this.impactTimer = null;
    }
    if (!res.ok) {
      g.reopen(this.now());
      this.transport.toPlayer(playerId, 'turn:rejected', { attemptId: payload.attemptId, reason: res.reason, retry: true });
      this.transport.toTv('turn:rejected', { attemptId: payload.attemptId, reason: res.reason, retry: true });
      this.afterGameMutation();
      return res.reason;
    }
    const rec = g.recordAttempt(
      playerId,
      payload.attemptId,
      { score: res.result.score, components: res.result.components, outcome: 'scored', peakOffsetMs: res.peakOffsetMs },
      this.now(),
    );
    if (!rec) return 'attempt_used';
    p.recent.push(res.shape);
    if (p.recent.length > 4) p.recent.shift();
    this.updateRecordLive();
    metrics.serverProcessing.push(performance.now() - t0);
    this.afterGameMutation();
    return null;
  }

  // ---------------------------------------------------------------------------------------
  // Bots (demo players)

  private driveBots(): void {
    const g = this.game;
    const t = g?.currentTurn;
    if (!g || !t || g.paused) return;
    const key = `${t.attemptId}:${t.stage}:${t.goAt}`;
    if (key === this.lastTurnKey) return;
    this.lastTurnKey = key;
    const bot = this.players.get(t.playerId);
    if (!bot?.isBot || (t.stage !== 'countdown' && t.stage !== 'go')) return;
    const { payload, delayMs } = botSubmission(this.rand, bot.botSkill, t.goAt);
    payload.attemptId = t.attemptId;
    const goIn = Math.max(0, t.goAt - this.now());
    const reaction = delayMs - 1000;
    const impactAt = goIn + reaction + 90;
    const submitAt = goIn + reaction + 520;
    const attemptId = t.attemptId;
    const a = setTimeout(() => {
      this.botTimers.delete(a);
      if (this.game === g && g.currentTurn?.attemptId === attemptId) this.impact(bot.id, attemptId, 25);
    }, impactAt);
    const b = setTimeout(() => {
      this.botTimers.delete(b);
      if (this.game === g && g.currentTurn?.attemptId === attemptId) this.submit(bot.id, 'motion', payload);
    }, submitAt);
    a.unref?.();
    b.unref?.();
    this.botTimers.add(a);
    this.botTimers.add(b);
  }

  private clearBotTimers(): void {
    for (const t of this.botTimers) clearTimeout(t);
    this.botTimers.clear();
    this.lastTurnKey = '';
  }

  // ---------------------------------------------------------------------------------------
  // Demo autopilot

  private setupDemo(): void {
    for (let i = 0; i < 4; i++) this.addBot([0.25, 0.5, 0.75, 0.9][i]);
    this.scheduleDemoNext(7000);
  }

  private scheduleDemoNext(ms = 14000): void {
    if (!this.demo) return;
    if (this.demoTimer) clearTimeout(this.demoTimer);
    this.demoTimer = setTimeout(() => {
      this.demoTimer = null;
      if (this.hostId && !this.players.get(this.hostId)?.isBot) return; // a human took over
      const modes = ['classic', 'party', 'tournament', 'precision'] as const;
      this.demoCycle++;
      this.game = null;
      this.characterId = CHARACTER_IDS[this.demoCycle % CHARACTER_IDS.length]!;
      this.settings.mode = modes[this.demoCycle % modes.length]!;
      this.settings.attempts = 1;
      this.settings.rounds = 3;
      this.transport.toTv('tv:preview', { characterId: this.characterId, kind: 'select' });
      this.changed();
      const t = setTimeout(() => {
        if (this.hostId && !this.players.get(this.hostId)?.isBot) return;
        this.start();
      }, 6000);
      t.unref?.();
    }, ms);
    this.demoTimer.unref?.();
  }

  private stopDemo(): void {
    if (this.demoTimer) clearTimeout(this.demoTimer);
    this.demoTimer = null;
  }

  // ---------------------------------------------------------------------------------------

  private clearTimers(): void {
    for (const t of [this.timer, this.impactTimer, this.hostTimer, this.demoTimer]) if (t) clearTimeout(t);
    this.timer = this.impactTimer = this.hostTimer = this.demoTimer = null;
    this.clearBotTimers();
  }

  dispose(): void {
    this.clearTimers();
  }
}
