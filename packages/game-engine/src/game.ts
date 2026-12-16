import {
  categoryFor,
  mulberry32,
  TURN_TIMING,
  type AttemptRecord,
  type AvatarId,
  type Challenge,
  type ControllerKind,
  type GameEvent,
  type GameMode,
  type GamePhase,
  type GamePublic,
  type GameSettings,
  type LeaderboardEntry,
  type PartyChallengeId,
  type ScoreComponents,
  type TurnPublic,
  type TurnStage,
} from '@sma/shared';
import { PARTY_POINTS, partyChallenge, precisionTarget } from './modes.js';

/**
 * Pure, deterministic game state machine. No timers and no I/O: the server calls
 * `tick(now)` when `nextDeadline()` passes and forwards validated attempts.
 * Everything is driven by an explicit `now` so tests can run with a fake clock.
 */

export interface GamePlayer {
  id: string;
  nickname: string;
  avatar: AvatarId;
  controller: ControllerKind;
  /** Touch players when the Host disabled competitive touch play. */
  unranked: boolean;
}

interface Slot {
  playerId: string;
  round: number;
  attemptNumber: number;
  attemptsThisTurn: number;
  tieBreak: boolean;
}

export interface GameTiming {
  announceMs: number;
  countdownMs: number;
  resultMs: number;
  roundSummaryMs: number;
  introMs: number;
  reconnectGraceMs: number;
}

export const DEFAULT_TIMING: GameTiming = {
  announceMs: TURN_TIMING.announceMs,
  countdownMs: TURN_TIMING.countdownMs,
  resultMs: TURN_TIMING.resultMs,
  roundSummaryMs: 4500,
  introMs: 3500,
  reconnectGraceMs: TURN_TIMING.reconnectGraceMs,
};

export interface AttemptInput {
  score: number | null;
  components: ScoreComponents | null;
  outcome: AttemptRecord['outcome'];
  /** ms between GO and the acceleration peak (rhythm challenge). */
  peakOffsetMs?: number;
}

export interface GameOptions {
  id: string;
  settings: GameSettings;
  players: GamePlayer[];
  seed: number;
  now: number;
  roomRecord: number | null;
  newId: () => string;
  timing?: Partial<GameTiming>;
}

const MAX_TIEBREAK_ROUNDS = 3;

export class Game {
  readonly id: string;
  readonly mode: GameMode;
  readonly settings: GameSettings;
  private players: Map<string, GamePlayer>;
  private order: string[];
  private rand: () => number;
  private newId: () => string;
  private timing: GameTiming;

  phase: GamePhase = 'intro';
  paused = false;
  private pausedAt: number | null = null;
  round = 0;
  private slots: Slot[] = [];
  private slotIndex = -1;
  private turn: TurnPublic | null = null;
  private phaseDeadline: number;
  private history: AttemptRecord[] = [];
  private events: GameEvent[] = [];
  private eliminated = new Map<string, number>();
  private usedAttemptIds = new Set<string>();
  private roundChallenge: Challenge | null = null;
  private lastChallengeId: PartyChallengeId | null = null;
  private points = new Map<string, number>();
  private diffs = new Map<string, number>();
  private tieBreakRounds = 0;
  private tieBreakPlayers: string[] | null = null;
  private winners: string[] = [];
  private roomRecord: number | null;
  private startedAt: number;
  private finishedAt: number | null = null;
  private disconnected = new Set<string>();

  constructor(opts: GameOptions) {
    this.id = opts.id;
    this.settings = opts.settings;
    this.mode = opts.settings.mode;
    this.players = new Map(opts.players.map((p) => [p.id, p]));
    this.order = opts.players.map((p) => p.id);
    this.rand = mulberry32(opts.seed);
    this.newId = opts.newId;
    this.timing = { ...DEFAULT_TIMING, ...opts.timing };
    this.roomRecord = opts.roomRecord;
    this.startedAt = opts.now;
    this.phaseDeadline = opts.now + this.timing.introMs;
    for (const id of this.order) {
      this.points.set(id, 0);
      this.diffs.set(id, 0);
    }
  }

  get totalRounds(): number | null {
    switch (this.mode) {
      case 'classic':
        return this.settings.attempts;
      case 'precision':
      case 'party':
        return this.settings.rounds;
      case 'tournament':
        return null;
    }
  }

  get currentTurn(): TurnPublic | null {
    return this.turn;
  }

  get finished(): boolean {
    return this.phase === 'finished';
  }

  get winnerIds(): string[] {
    return this.winners;
  }

  remaining(): string[] {
    return this.order.filter((id) => !this.eliminated.has(id) && this.players.has(id));
  }

  /** Earliest time at which tick() has work to do, or null when waiting on a player / paused. */
  nextDeadline(): number | null {
    if (this.paused || this.phase === 'finished') return null;
    if (this.phase !== 'playing' || !this.turn) return this.phaseDeadline;
    if (this.turn.waitingForReconnectUntil !== null) return this.turn.waitingForReconnectUntil;
    if (this.turn.stage === 'resolving') return null;
    return this.turn.stage === 'go' ? this.turn.deadline : this.phaseDeadline;
  }

  // ---------------------------------------------------------------------------------------
  // Flow

  tick(now: number): boolean {
    if (this.paused || this.phase === 'finished') return false;
    const deadline = this.nextDeadline();
    if (deadline === null || now < deadline) return false;
    if (this.phase === 'intro' || this.phase === 'roundSummary') {
      this.startNextRound(now);
      return true;
    }
    const t = this.turn;
    if (!t) return false;
    if (t.waitingForReconnectUntil !== null && now >= t.waitingForReconnectUntil) {
      // Grace expired: skip; never award a score for a failed connection.
      this.recordInternal(t, { score: null, components: null, outcome: 'skipped' }, now);
      return true;
    }
    switch (t.stage) {
      case 'announce':
        this.setStage('countdown', now, this.timing.countdownMs);
        t.goAt = now + this.timing.countdownMs;
        t.deadline = t.goAt + this.settings.turnSeconds * 1000;
        return true;
      case 'countdown':
        this.setStage('go', now, 0);
        return true;
      case 'go':
        // Window closed without a valid gesture.
        this.recordInternal(t, { score: null, components: null, outcome: 'missed' }, now);
        return true;
      case 'result':
        this.advanceSlot(now);
        return true;
      default:
        return false;
    }
  }

  private setStage(stage: TurnStage, now: number, durationMs: number): void {
    if (!this.turn) return;
    this.turn.stage = stage;
    this.turn.stageStartedAt = now;
    this.phaseDeadline = now + durationMs;
  }

  private startNextRound(now: number): void {
    if (this.tieBreakPlayers) {
      this.buildTieBreakRound(this.tieBreakPlayers);
    } else {
      this.round++;
      this.buildRound();
    }
    this.phase = 'playing';
    this.events.push({ kind: 'roundStart', playerIds: [], round: this.round, at: now });
    this.slotIndex = -1;
    this.advanceSlot(now);
  }

  private buildRound(): void {
    const ids = this.remaining();
    this.roundChallenge = null;
    if (this.mode === 'precision') {
      this.roundChallenge = { id: 'precision', target: precisionTarget(this.rand, this.settings.precisionDifficulty), attemptsPerPlayer: 1, multiplier: 1 };
    } else if (this.mode === 'party') {
      this.roundChallenge = partyChallenge(this.rand, this.lastChallengeId);
      this.lastChallengeId = this.roundChallenge.id as PartyChallengeId;
    }
    const per = this.roundChallenge?.attemptsPerPlayer ?? 1;
    this.slots = [];
    for (const id of ids) {
      for (let a = 1; a <= per; a++) {
        this.slots.push({
          playerId: id,
          round: this.round,
          attemptNumber: this.mode === 'classic' ? this.round : a,
          attemptsThisTurn: per,
          tieBreak: false,
        });
      }
    }
  }

  private buildTieBreakRound(ids: string[]): void {
    if (this.mode === 'precision' || this.mode === 'party') {
      this.roundChallenge = { id: this.mode === 'precision' ? 'precision' : 'closest', target: precisionTarget(this.rand, 'normal'), attemptsPerPlayer: 1, multiplier: 1 };
    }
    this.slots = ids.map((id) => ({ playerId: id, round: this.round, attemptNumber: 1, attemptsThisTurn: 1, tieBreak: true }));
  }

  private advanceSlot(now: number): void {
    this.slotIndex++;
    // Skip slots of players that left the game.
    while (this.slotIndex < this.slots.length && !this.players.has(this.slots[this.slotIndex]!.playerId)) this.slotIndex++;
    if (this.slotIndex >= this.slots.length) {
      this.turn = null;
      this.endRound(now);
      return;
    }
    const slot = this.slots[this.slotIndex]!;
    const attemptId = this.newId();
    this.turn = {
      playerId: slot.playerId,
      attemptId,
      round: slot.round,
      attemptNumber: slot.attemptNumber,
      attemptsThisTurn: slot.attemptsThisTurn,
      tieBreak: slot.tieBreak,
      stage: 'announce',
      stageStartedAt: now,
      goAt: now + this.timing.announceMs + this.timing.countdownMs,
      deadline: now + this.timing.announceMs + this.timing.countdownMs + this.settings.turnSeconds * 1000,
      challenge: this.publicChallenge(),
      waitingForReconnectUntil: null,
      lastResult: null,
    };
    this.phaseDeadline = now + this.timing.announceMs;
    if (this.disconnected.has(slot.playerId)) this.turn.waitingForReconnectUntil = now + this.timing.reconnectGraceMs;
  }

  private publicChallenge(): Challenge | null {
    const c = this.roundChallenge;
    if (!c) return null;
    if (c.hidden) {
      const { target: _hidden, ...rest } = c;
      return rest;
    }
    return { ...c };
  }

  // ---------------------------------------------------------------------------------------
  // Attempts

  /** Validates that an attempt id is the live one for the player and the window is open. */
  checkAttempt(playerId: string, attemptId: string, now: number): 'ok' | 'not_your_turn' | 'stale_attempt' | 'attempt_used' | 'window_closed' | 'bad_state' {
    if (this.usedAttemptIds.has(attemptId)) return 'attempt_used';
    if (this.paused || this.phase !== 'playing' || !this.turn) return 'bad_state';
    if (this.turn.playerId !== playerId) return 'not_your_turn';
    if (this.turn.attemptId !== attemptId) return 'stale_attempt';
    if (this.turn.stage !== 'go' && this.turn.stage !== 'countdown') return 'window_closed';
    if (now > this.turn.deadline + 1500) return 'window_closed';
    return 'ok';
  }

  /** Marks the live attempt as being resolved (impact received, waiting for the final submission). */
  markResolving(now: number): void {
    if (this.turn && this.turn.stage === 'go') this.setStage('resolving', now, 0);
  }

  /** Returns to GO when a submission was rejected and the player may retry. */
  reopen(now: number): void {
    if (this.turn && this.turn.stage === 'resolving') {
      this.turn.stage = 'go';
      this.turn.stageStartedAt = now;
    }
  }

  recordAttempt(playerId: string, attemptId: string, input: AttemptInput, now: number): AttemptRecord | null {
    const check = this.checkAttempt(playerId, attemptId, now);
    if (check !== 'ok' && !(check === 'window_closed' && this.turn?.stage === 'resolving')) return null;
    return this.recordInternal(this.turn!, input, now);
  }

  private recordInternal(t: TurnPublic, input: AttemptInput, now: number): AttemptRecord {
    this.usedAttemptIds.add(t.attemptId);
    const player = this.players.get(t.playerId);
    const prevBest = this.bestOf(t.playerId);
    const score = input.score === null ? null : Math.max(0, Math.min(999, Math.round(input.score)));
    const isPB = score !== null && (prevBest === null || score > prevBest);
    const isRecord = score !== null && !player?.unranked && (this.roomRecord === null || score > this.roomRecord);
    const rec: AttemptRecord = {
      attemptId: t.attemptId,
      playerId: t.playerId,
      round: t.round,
      attemptNumber: t.attemptNumber,
      score,
      category: score === null ? null : categoryFor(score).id,
      components: input.components,
      outcome: input.outcome,
      controller: player?.controller ?? 'motion',
      tieBreak: t.tieBreak,
      isPersonalBest: isPB && prevBest !== null,
      isRoomRecord: isRecord,
      at: now,
    };
    if (input.peakOffsetMs !== undefined) rec.detail = { reactionMs: Math.round(input.peakOffsetMs) };
    const c = this.roundChallenge;
    if (score !== null && c?.target !== undefined && (this.mode === 'precision' || c.id === 'closest' || c.id === 'mystery')) {
      rec.detail = { ...rec.detail, diff: Math.abs(score - c.target) };
    }
    if (isRecord && score !== null) this.roomRecord = score;
    this.history.push(rec);
    if (score !== null) {
      if (rec.isPersonalBest) this.events.push({ kind: 'personalBest', playerIds: [t.playerId], value: score, at: now });
      if (isRecord) this.events.push({ kind: 'roomRecord', playerIds: [t.playerId], value: score, at: now });
      if (score === 999) this.events.push({ kind: 'perfect', playerIds: [t.playerId], value: score, at: now });
      else if (score >= 950) this.events.push({ kind: 'legendary', playerIds: [t.playerId], value: score, at: now });
      else if (score > 900) this.events.push({ kind: 'over900', playerIds: [t.playerId], value: score, at: now });
    }
    if (this.events.length > 60) this.events.splice(0, this.events.length - 60);
    t.lastResult = rec;
    t.waitingForReconnectUntil = null;
    this.setStage('result', now, this.timing.resultMs);
    return rec;
  }

  /** Host skip (e.g. inactive player). Records no score. */
  skip(playerId: string, now: number): boolean {
    if (!this.turn || this.turn.playerId !== playerId || this.phase !== 'playing') return false;
    if (this.turn.stage === 'result') {
      this.advanceSlot(now);
      return true;
    }
    this.recordInternal(this.turn, { score: null, components: null, outcome: 'skipped' }, now);
    return true;
  }

  setConnected(playerId: string, connected: boolean, now: number): void {
    if (connected) this.disconnected.delete(playerId);
    else this.disconnected.add(playerId);
    const t = this.turn;
    if (!t || t.playerId !== playerId || this.phase !== 'playing') return;
    if (!connected && t.stage !== 'result') {
      t.waitingForReconnectUntil = now + this.timing.reconnectGraceMs;
    } else if (connected && t.waitingForReconnectUntil !== null) {
      // Restore the turn: re-announce with a fresh countdown, same attempt id.
      t.waitingForReconnectUntil = null;
      if (t.stage !== 'result') {
        t.stage = 'announce';
        t.stageStartedAt = now;
        this.phaseDeadline = now + this.timing.announceMs;
        t.goAt = now + this.timing.announceMs + this.timing.countdownMs;
        t.deadline = t.goAt + this.settings.turnSeconds * 1000;
      }
    }
  }

  removePlayer(playerId: string, now: number): void {
    if (!this.players.has(playerId)) return;
    const wasActive = this.turn?.playerId === playerId;
    this.players.delete(playerId);
    this.order = this.order.filter((id) => id !== playerId);
    if (this.tieBreakPlayers) this.tieBreakPlayers = this.tieBreakPlayers.filter((id) => id !== playerId);
    if (this.phase === 'finished') return;
    if (this.remaining().length === 0) {
      this.finish(now);
      return;
    }
    if (wasActive && this.phase === 'playing') this.advanceSlot(now);
    if (this.mode === 'tournament' && this.remaining().length === 1 && this.phase !== 'playing') this.finish(now);
  }

  pause(now: number): void {
    if (this.paused || this.phase === 'finished') return;
    this.paused = true;
    this.pausedAt = now;
  }

  resume(now: number): void {
    if (!this.paused) return;
    const delta = now - (this.pausedAt ?? now);
    this.paused = false;
    this.pausedAt = null;
    this.phaseDeadline += delta;
    if (this.turn) {
      // A paused GO window restarts with a fresh countdown so nobody is surprised.
      if (this.turn.stage === 'go' || this.turn.stage === 'countdown') {
        this.turn.stage = 'announce';
        this.turn.stageStartedAt = now;
        this.phaseDeadline = now + this.timing.announceMs;
        this.turn.goAt = now + this.timing.announceMs + this.timing.countdownMs;
        this.turn.deadline = this.turn.goAt + this.settings.turnSeconds * 1000;
      }
      if (this.turn.waitingForReconnectUntil !== null) this.turn.waitingForReconnectUntil += delta;
    }
  }

  // ---------------------------------------------------------------------------------------
  // Round resolution

  private roundRecords(round: number, tieBreak: boolean): AttemptRecord[] {
    return this.history.filter((h) => h.round === round && h.tieBreak === tieBreak);
  }

  private endRound(now: number): void {
    const wasTieBreak = this.tieBreakPlayers !== null;
    const tied = this.tieBreakPlayers;
    this.tieBreakPlayers = null;
    switch (this.mode) {
      case 'classic':
        if (wasTieBreak) return this.resolveWinnerTie(tied!, now, (id) => this.tieScore(id));
        if (this.round < this.settings.attempts) return this.toSummary(now, 600);
        return this.resolveFinal(now);
      case 'tournament':
        return this.endTournamentRound(now, wasTieBreak ? tied! : null);
      case 'precision': {
        if (wasTieBreak) return this.resolveWinnerTie(tied!, now, (id) => -(this.roundRecords(this.round, true).findLast((r) => r.playerId === id)?.detail?.diff ?? 9999));
        for (const r of this.roundRecords(this.round, false)) {
          const diff = r.detail?.diff ?? 999;
          this.diffs.set(r.playerId, (this.diffs.get(r.playerId) ?? 0) + diff);
        }
        // Players who left / were skipped without a record get the maximum penalty.
        for (const id of this.remaining()) {
          if (!this.roundRecords(this.round, false).some((r) => r.playerId === id)) this.diffs.set(id, (this.diffs.get(id) ?? 0) + 999);
        }
        if (this.round < this.settings.rounds) return this.toSummary(now);
        return this.resolveFinal(now);
      }
      case 'party': {
        if (wasTieBreak) return this.resolveWinnerTie(tied!, now, (id) => -(this.roundRecords(this.round, true).findLast((r) => r.playerId === id)?.detail?.diff ?? 9999));
        this.awardPartyPoints();
        if (this.round < this.settings.rounds) return this.toSummary(now);
        return this.resolveFinal(now);
      }
    }
  }

  private toSummary(now: number, ms = this.timing.roundSummaryMs): void {
    this.phase = 'roundSummary';
    this.phaseDeadline = now + ms;
  }

  private tieScore(id: string): number {
    return this.roundRecords(this.round, true).findLast((r) => r.playerId === id)?.score ?? -1;
  }

  /** Higher metric wins. */
  private resolveWinnerTie(ids: string[], now: number, metric: (id: string) => number): void {
    const vals = ids.map((id) => ({ id, v: metric(id) }));
    const best = Math.max(...vals.map((x) => x.v));
    const top = vals.filter((x) => x.v === best).map((x) => x.id);
    if (top.length > 1 && this.tieBreakRounds < MAX_TIEBREAK_ROUNDS) {
      this.startTieBreak(top, now);
      return;
    }
    // Tie-break decides; losers of the tie-break are ranked below via tieBreakBonus.
    this.tieBreakWinners = top;
    this.finish(now);
  }

  private tieBreakWinners: string[] | null = null;

  private startTieBreak(ids: string[], now: number): void {
    this.tieBreakRounds++;
    this.tieBreakPlayers = ids;
    this.events.push({ kind: 'tieBreak', playerIds: ids, round: this.round, at: now });
    this.toSummary(now);
  }

  private resolveFinal(now: number): void {
    const ranked = this.leaderboard().filter((e) => !e.unranked);
    const top = ranked.filter((e) => e.rank === 1).map((e) => e.playerId);
    if (top.length > 1 && this.tieBreakRounds < MAX_TIEBREAK_ROUNDS) return this.startTieBreak(top, now);
    this.finish(now);
  }

  private endTournamentRound(now: number, tiedLowest: string[] | null): void {
    const remaining = this.remaining();
    if (remaining.length <= 1) return this.finish(now);
    const candidates = tiedLowest ?? remaining;
    const recs = this.roundRecords(this.round, tiedLowest !== null);
    const scoreOf = (id: string) => {
      const r = recs.findLast((x) => x.playerId === id);
      return r?.score ?? -1; // missed / skipped counts as lowest
    };
    const lowest = Math.min(...candidates.map(scoreOf));
    const losers = candidates.filter((id) => scoreOf(id) === lowest);
    if (losers.length === 1 || this.tieBreakRounds >= MAX_TIEBREAK_ROUNDS * 2) {
      for (const id of losers.slice(0, 1)) {
        this.eliminated.set(id, this.round);
        this.events.push({ kind: 'eliminated', playerIds: [id], round: this.round, at: now });
      }
      this.tieBreakRounds = 0;
      if (this.remaining().length <= 1) return this.finish(now);
      return this.toSummary(now);
    }
    // Tied lowest scores: sudden-death tie-break among them.
    this.tieBreakRounds++;
    this.tieBreakPlayers = losers;
    this.events.push({ kind: 'tieBreak', playerIds: losers, round: this.round, at: now });
    this.toSummary(now);
  }

  private awardPartyPoints(): void {
    const c = this.roundChallenge;
    if (!c) return;
    const recs = this.roundRecords(this.round, false);
    const ids = this.remaining();
    const byPlayer = new Map<string, AttemptRecord[]>();
    for (const id of ids) byPlayer.set(id, recs.filter((r) => r.playerId === id));
    const scores = (id: string) => (byPlayer.get(id) ?? []).map((r) => r.score).filter((s): s is number => s !== null);
    // metric: lower is better; null = no points.
    const metric = new Map<string, number | null>();
    const success = new Map<string, boolean>();
    const prevOwn = (id: string) => {
      const earlier = this.history.filter((h) => h.playerId === id && h.round < this.round && h.score !== null);
      return earlier.length ? earlier[earlier.length - 1]!.score! : 500;
    };
    const orderInRound = recs.slice().sort((a, b) => a.at - b.at);
    for (const id of ids) {
      const s = scores(id);
      const first = s[0];
      let m: number | null = null;
      switch (c.id) {
        case 'closest':
        case 'mystery':
          m = first === undefined ? null : Math.abs(first - (c.target ?? 500));
          break;
        case 'repeatPrevious':
          m = first === undefined ? null : Math.abs(first - prevOwn(id));
          break;
        case 'stayBelow':
          m = first === undefined || first >= (c.high ?? 300) ? null : -first;
          break;
        case 'between': {
          const ok = first !== undefined && first >= (c.low ?? 0) && first <= (c.high ?? 999);
          success.set(id, ok);
          m = ok ? Math.abs(first! - ((c.low ?? 0) + (c.high ?? 999)) / 2) : null;
          break;
        }
        case 'rhythm': {
          const r = (byPlayer.get(id) ?? []).find((x) => x.score !== null);
          m = r?.detail?.reactionMs === undefined ? null : Math.abs(r.detail.reactionMs - (c.beatMs ?? 1500));
          break;
        }
        case 'beatPrevious': {
          const mine = orderInRound.find((r) => r.playerId === id && r.score !== null);
          if (!mine) break;
          const idx = orderInRound.indexOf(mine);
          const before = orderInRound.slice(0, idx).reverse().find((r) => r.score !== null && r.playerId !== id);
          const ref = before?.score ?? 450;
          const ok = mine.score! > ref;
          success.set(id, ok);
          m = ok ? -(mine.score! - ref) : null;
          break;
        }
        case 'bestOfTwo':
        case 'double':
          m = s.length ? -Math.max(...s) : null;
          break;
        case 'consistent':
          m = s.length === 2 ? Math.abs(s[0]! - s[1]!) : null;
          break;
        default:
          m = first === undefined ? null : -first;
      }
      metric.set(id, m);
    }
    const valid = ids.filter((id) => metric.get(id) !== null).sort((a, b) => metric.get(a)! - metric.get(b)!);
    let place = 0;
    let prev: number | null = null;
    valid.forEach((id, i) => {
      const m = metric.get(id)!;
      if (prev === null || m !== prev) place = i;
      prev = m;
      const base = PARTY_POINTS[place] ?? 1;
      const pts = base * c.multiplier;
      this.points.set(id, (this.points.get(id) ?? 0) + pts);
      for (const r of byPlayer.get(id) ?? []) r.detail = { ...r.detail, points: pts, success: success.get(id) ?? true };
    });
    // Reveal hidden targets once the round is over.
    if (c.hidden) this.roundChallenge = { ...c, hidden: false };
    for (const r of recs) {
      if (c.target !== undefined && r.score !== null && (c.id === 'closest' || c.id === 'mystery')) r.detail = { ...r.detail, diff: Math.abs(r.score - c.target) };
    }
  }

  private finish(now: number): void {
    this.phase = 'finished';
    this.turn = null;
    this.finishedAt = now;
    const board = this.leaderboard().filter((e) => !e.unranked);
    this.winners = this.tieBreakWinners ?? board.filter((e) => e.rank === 1).map((e) => e.playerId);
    if (this.mode === 'tournament') {
      const rem = this.remaining().filter((id) => !this.players.get(id)?.unranked);
      if (rem.length >= 1) this.winners = rem.length === 1 ? rem : this.winners;
    }
    this.events.push({ kind: 'winner', playerIds: this.winners, at: now });
  }

  // ---------------------------------------------------------------------------------------
  // Read models

  private bestOf(id: string): number | null {
    let best: number | null = null;
    for (const h of this.history) if (h.playerId === id && h.score !== null && (best === null || h.score > best)) best = h.score;
    return best;
  }

  leaderboard(): LeaderboardEntry[] {
    const entries: LeaderboardEntry[] = [];
    for (const id of this.order) {
      const p = this.players.get(id);
      if (!p) continue;
      const recs = this.history.filter((h) => h.playerId === id);
      const scored = recs.filter((h) => h.score !== null && !h.tieBreak);
      entries.push({
        playerId: id,
        nickname: p.nickname,
        avatar: p.avatar,
        rank: 0,
        best: this.bestOf(id),
        latest: recs.length ? recs[recs.length - 1]!.score : null,
        total: scored.reduce((a, h) => a + h.score!, 0),
        attempts: recs.length,
        points: this.points.get(id) ?? 0,
        diffTotal: this.diffs.get(id) ?? 0,
        eliminated: this.eliminated.has(id),
        eliminatedRound: this.eliminated.get(id) ?? null,
        unranked: p.unranked,
        controller: p.controller,
      });
    }
    const tb = (id: string) => this.history.filter((h) => h.playerId === id && h.tieBreak).reduce((a, h) => Math.max(a, h.score ?? -1), -2);
    const winnersFirst = (id: string) => (this.tieBreakWinners?.includes(id) ? 1 : 0);
    const key = (e: LeaderboardEntry): number[] => {
      switch (this.mode) {
        case 'classic':
          return this.settings.rankBy === 'total' ? [e.total, e.best ?? -1] : [e.best ?? -1, e.total];
        case 'tournament':
          return [e.eliminated ? 0 : 1, e.eliminatedRound ?? 1e6, e.best ?? -1];
        case 'precision':
          return [-e.diffTotal, e.best ?? -1];
        case 'party':
          return [e.points, e.best ?? -1];
      }
    };
    const cmpBase = (a: LeaderboardEntry, b: LeaderboardEntry) => {
      if (a.unranked !== b.unranked) return a.unranked ? 1 : -1;
      const ka = key(a);
      const kb = key(b);
      // Primary key decides ranks; secondary only orders within equal ranks visually.
      return kb[0]! - ka[0]! || (this.mode === 'tournament' ? kb[1]! - ka[1]! : 0);
    };
    const cmp = (a: LeaderboardEntry, b: LeaderboardEntry) =>
      cmpBase(a, b) || winnersFirst(b.playerId) - winnersFirst(a.playerId) || tb(b.playerId) - tb(a.playerId);
    entries.sort((a, b) => cmp(a, b) || key(b)[1]! - key(a)[1]!);
    let rank = 0;
    entries.forEach((e, i) => {
      if (i === 0 || cmp(entries[i - 1]!, e) !== 0) rank = i + 1;
      e.rank = rank;
    });
    return entries;
  }

  stats(now: number) {
    const scored = this.history.filter((h) => h.score !== null);
    return {
      attempts: scored.length,
      average: scored.length ? Math.round(scored.reduce((a, h) => a + h.score!, 0) / scored.length) : 0,
      best: scored.reduce((a, h) => Math.max(a, h.score!), 0),
      legendaryCount: scored.filter((h) => h.score! >= 950).length,
      durationMs: (this.finishedAt ?? now) - this.startedAt,
    };
  }

  queue(): string[] {
    if (!this.slots.length) return this.remaining();
    return this.slots.slice(Math.max(0, this.slotIndex + 1)).map((s) => s.playerId).filter((id, i, arr) => arr.indexOf(id) === i);
  }

  allHistory(): AttemptRecord[] {
    return this.history;
  }

  toPublic(now: number): GamePublic {
    return {
      id: this.id,
      mode: this.mode,
      phase: this.phase,
      paused: this.paused,
      round: this.round,
      totalRounds: this.totalRounds,
      turn: this.turn ? { ...this.turn, challenge: this.publicChallenge() } : null,
      queue: this.queue(),
      leaderboard: this.leaderboard(),
      events: this.events.slice(-20),
      winnerIds: this.winners,
      stats: this.phase === 'finished' ? this.stats(now) : null,
      startedAt: this.startedAt,
      roundChallenge: this.publicChallenge(),
      history: this.history.slice(-40),
    };
  }
}
