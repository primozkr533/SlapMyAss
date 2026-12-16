import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type GameSettings } from '@sma/shared';
import { Game, type GamePlayer } from '../src/index.js';

const players = (n: number): GamePlayer[] =>
  Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, nickname: `P${i + 1}`, avatar: 'bolt', controller: 'motion', unranked: false }));

function makeGame(settings: Partial<GameSettings>, n = 3, seed = 1) {
  let id = 0;
  let now = 1000;
  const g = new Game({
    id: 'g1',
    settings: { ...DEFAULT_SETTINGS, ...settings },
    players: players(n),
    seed,
    now,
    roomRecord: null,
    newId: () => `a${++id}`,
  });
  const advanceTo = (stage: string) => {
    for (let i = 0; i < 50 && g.currentTurn?.stage !== stage && !g.finished; i++) {
      const d = g.nextDeadline();
      if (d === null) break;
      now = Math.max(now, d);
      g.tick(now);
    }
  };
  /** Plays the current turn with the score from `scoreFor` (null = miss by timeout). */
  const playTurn = (scoreFor: (playerId: string) => number | null) => {
    advanceTo('go');
    const t = g.currentTurn!;
    const s = scoreFor(t.playerId);
    if (s === null) {
      now = t.deadline;
      g.tick(now);
    } else {
      now += 400;
      const rec = g.recordAttempt(t.playerId, t.attemptId, { score: s, components: null, outcome: 'scored', peakOffsetMs: 500 }, now);
      expect(rec).not.toBeNull();
    }
    advanceTo('announce');
  };
  const playAll = (scoreFor: (playerId: string, round: number) => number | null, max = 200) => {
    for (let i = 0; i < max && !g.finished; i++) {
      advanceTo('go');
      if (g.finished) break;
      const r = g.currentTurn!.round;
      playTurn((pid) => scoreFor(pid, r));
    }
  };
  return { g, playTurn, playAll, advanceTo, now: () => now, setNow: (t: number) => (now = t) };
}

describe('classic mode', () => {
  it('runs attempts x players turns and picks the best score', () => {
    const { g, playAll } = makeGame({ mode: 'classic', attempts: 3 }, 3);
    const seen: string[] = [];
    playAll((pid, round) => {
      seen.push(`${pid}:${round}`);
      return pid === 'p2' ? 900 - round : 500 + round;
    });
    expect(g.finished).toBe(true);
    expect(seen).toHaveLength(9);
    expect(seen.slice(0, 3)).toEqual(['p1:1', 'p2:1', 'p3:1']);
    expect(g.winnerIds).toEqual(['p2']);
    const lb = g.leaderboard();
    expect(lb[0]!.playerId).toBe('p2');
    expect(lb[0]!.best).toBe(899);
    expect(lb[0]!.attempts).toBe(3);
  });

  it('total-score ranking option', () => {
    const { g, playAll } = makeGame({ mode: 'classic', attempts: 3, rankBy: 'total' }, 2);
    playAll((pid, round) => (pid === 'p1' ? (round === 1 ? 990 : 100) : 600));
    expect(g.winnerIds).toEqual(['p2']);
  });

  it('a tie for first triggers a tie-break attempt', () => {
    const { g, playAll } = makeGame({ mode: 'classic', attempts: 1 }, 3);
    let tb = 0;
    playAll((pid) => {
      if (g.currentTurn?.tieBreak) {
        tb++;
        return pid === 'p3' ? 700 : 600;
      }
      return pid === 'p1' ? 300 : 800;
    });
    expect(tb).toBe(2);
    expect(g.winnerIds).toEqual(['p3']);
    expect(g.leaderboard()[0]!.playerId).toBe('p3');
  });

  it('single player game works', () => {
    const { g, playAll } = makeGame({ mode: 'classic', attempts: 3 }, 1);
    playAll(() => 555);
    expect(g.finished).toBe(true);
    expect(g.winnerIds).toEqual(['p1']);
  });

  it('missed attempts record no score and do not crash', () => {
    const { g, playAll } = makeGame({ mode: 'classic', attempts: 1 }, 2);
    playAll((pid) => (pid === 'p1' ? null : 400));
    expect(g.allHistory()[0]!.outcome).toBe('missed');
    expect(g.allHistory()[0]!.score).toBeNull();
    expect(g.winnerIds).toEqual(['p2']);
  });
});

describe('attempt validation', () => {
  it('rejects duplicate, stale and out-of-turn attempts', () => {
    const { g, advanceTo, now } = makeGame({ mode: 'classic', attempts: 2 }, 2);
    advanceTo('go');
    const t = g.currentTurn!;
    expect(g.checkAttempt('p2', t.attemptId, now())).toBe('not_your_turn');
    expect(g.checkAttempt('p1', 'bogus', now())).toBe('stale_attempt');
    expect(g.recordAttempt('p1', t.attemptId, { score: 500, components: null, outcome: 'scored' }, now())).not.toBeNull();
    expect(g.checkAttempt('p1', t.attemptId, now())).toBe('attempt_used');
    expect(g.recordAttempt('p1', t.attemptId, { score: 999, components: null, outcome: 'scored' }, now())).toBeNull();
  });

  it('closes the window after the deadline', () => {
    const { g, advanceTo } = makeGame({ mode: 'classic', attempts: 1 }, 1);
    advanceTo('go');
    const t = g.currentTurn!;
    expect(g.checkAttempt('p1', t.attemptId, t.deadline + 5000)).toBe('window_closed');
  });

  it('clamps scores into 0..999', () => {
    const { g, advanceTo, now } = makeGame({ mode: 'classic', attempts: 1 }, 1);
    advanceTo('go');
    const t = g.currentTurn!;
    const rec = g.recordAttempt('p1', t.attemptId, { score: 5000, components: null, outcome: 'scored' }, now());
    expect(rec!.score).toBe(999);
  });

  it('emits personal best, room record, legendary and perfect events', () => {
    const { g, playAll } = makeGame({ mode: 'classic', attempts: 3 }, 1);
    const seq = [500, 960, 999];
    playAll(() => seq.shift()!);
    const kinds = g.toPublic(0).events.map((e) => e.kind);
    expect(kinds).toContain('personalBest');
    expect(kinds).toContain('roomRecord');
    expect(kinds).toContain('legendary');
    expect(kinds).toContain('perfect');
  });
});

describe('tournament mode', () => {
  it('eliminates the lowest each round until one winner remains', () => {
    const { g, playAll } = makeGame({ mode: 'tournament' }, 5);
    const skill: Record<string, number> = { p1: 100, p2: 200, p3: 300, p4: 400, p5: 500 };
    playAll((pid) => skill[pid]!);
    expect(g.finished).toBe(true);
    expect(g.winnerIds).toEqual(['p5']);
    const lb = g.leaderboard();
    expect(lb.map((e) => e.playerId)).toEqual(['p5', 'p4', 'p3', 'p2', 'p1']);
    expect(lb.filter((e) => e.eliminated)).toHaveLength(4);
    expect(lb.find((e) => e.playerId === 'p1')!.eliminatedRound).toBe(1);
  });

  it('tied lowest scores enter a sudden-death tie-break', () => {
    const { g, playAll } = makeGame({ mode: 'tournament' }, 3);
    let tieBreaks = 0;
    playAll((pid) => {
      if (g.currentTurn?.tieBreak) {
        tieBreaks++;
        return pid === 'p1' ? 100 : 200;
      }
      return pid === 'p3' ? 900 : 400;
    });
    expect(tieBreaks).toBeGreaterThanOrEqual(2);
    expect(g.leaderboard().find((e) => e.playerId === 'p1')!.eliminatedRound).toBe(1);
    expect(g.winnerIds).toEqual(['p3']);
  });

  it('ten players complete a tournament', () => {
    const { g, playAll } = makeGame({ mode: 'tournament' }, 10);
    playAll((pid, round) => (Number(pid.slice(1)) * 37 + round * 11) % 999, 400);
    expect(g.finished).toBe(true);
    expect(g.winnerIds).toHaveLength(1);
    expect(g.leaderboard().filter((e) => e.eliminated)).toHaveLength(9);
  });
});

describe('precision mode', () => {
  it('smallest total absolute difference wins', () => {
    const { g, playAll } = makeGame({ mode: 'precision', rounds: 3, precisionDifficulty: 'normal' }, 3);
    playAll((pid) => {
      const target = g.currentTurn!.challenge!.target!;
      return pid === 'p2' ? target + 3 : pid === 'p1' ? target - 50 : target + 200;
    });
    expect(g.winnerIds).toEqual(['p2']);
    const lb = g.leaderboard();
    expect(lb[0]!.diffTotal).toBe(9);
    expect(lb[1]!.diffTotal).toBe(150);
  });

  it('targets respect difficulty ranges', () => {
    for (const d of ['easy', 'normal', 'hard'] as const) {
      const { g, advanceTo } = makeGame({ mode: 'precision', rounds: 3, precisionDifficulty: d }, 1, 7);
      advanceTo('announce');
      const t = g.currentTurn!.challenge!.target!;
      expect(t).toBeGreaterThanOrEqual(90);
      expect(t).toBeLessThanOrEqual(960);
      if (d === 'easy') expect(t % 50).toBe(0);
    }
  });
});

describe('party mode', () => {
  it('awards points per challenge and finishes after the configured rounds', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const { g, playAll } = makeGame({ mode: 'party', rounds: 5 }, 4, seed);
      const challenges = new Set<string>();
      playAll((pid) => {
        challenges.add(g.currentTurn!.challenge!.id);
        return 250 + Number(pid.slice(1)) * 120;
      }, 400);
      expect(g.finished).toBe(true);
      expect(g.winnerIds.length).toBeGreaterThanOrEqual(1);
      const totalPoints = g.leaderboard().reduce((a, e) => a + e.points, 0);
      expect(totalPoints).toBeGreaterThan(0);
    }
  });

  it('hides mystery targets from clients until the round ends', () => {
    for (let seed = 1; seed < 80; seed++) {
      const { g, advanceTo } = makeGame({ mode: 'party', rounds: 3 }, 2, seed);
      advanceTo('announce');
      const c = g.currentTurn!.challenge!;
      if (c.id === 'mystery') {
        expect(c.target).toBeUndefined();
        expect(c.hidden).toBe(true);
        return;
      }
    }
    throw new Error('no mystery challenge generated in 80 seeds');
  });

  it('two-attempt challenges give each player two consecutive swings', () => {
    for (let seed = 1; seed < 80; seed++) {
      const { g, advanceTo, playTurn } = makeGame({ mode: 'party', rounds: 1 }, 2, seed);
      advanceTo('announce');
      const c = g.currentTurn!.challenge!;
      if (c.attemptsPerPlayer === 2) {
        const order: string[] = [];
        for (let i = 0; i < 4; i++) {
          order.push(g.currentTurn!.playerId);
          playTurn(() => 500);
        }
        expect(order).toEqual(['p1', 'p1', 'p2', 'p2']);
        return;
      }
    }
    throw new Error('no two-attempt challenge generated');
  });
});

describe('pause, skip and reconnection', () => {
  it('pause freezes deadlines and resume restarts the countdown', () => {
    const { g, advanceTo, now } = makeGame({ mode: 'classic', attempts: 1 }, 2);
    advanceTo('go');
    g.pause(now());
    expect(g.nextDeadline()).toBeNull();
    expect(g.tick(now() + 1e6)).toBe(false);
    g.resume(now() + 10000);
    expect(g.currentTurn!.stage).toBe('announce');
  });

  it('host skip records no score and moves on', () => {
    const { g, advanceTo, now } = makeGame({ mode: 'classic', attempts: 1 }, 2);
    advanceTo('go');
    expect(g.skip('p1', now())).toBe(true);
    expect(g.allHistory()[0]!.outcome).toBe('skipped');
    expect(g.allHistory()[0]!.score).toBeNull();
  });

  it('disconnect during a turn waits for the grace period, then skips without a score', () => {
    const { g, advanceTo, now } = makeGame({ mode: 'classic', attempts: 1 }, 2);
    advanceTo('go');
    g.setConnected('p1', false, now());
    const until = g.currentTurn!.waitingForReconnectUntil!;
    expect(until).toBeGreaterThan(now());
    g.tick(until);
    expect(g.allHistory()[0]!.outcome).toBe('skipped');
  });

  it('reconnect within the grace period restores the same attempt with a fresh countdown', () => {
    const { g, advanceTo, now } = makeGame({ mode: 'classic', attempts: 1 }, 2);
    advanceTo('go');
    const id = g.currentTurn!.attemptId;
    g.setConnected('p1', false, now());
    g.setConnected('p1', true, now() + 3000);
    expect(g.currentTurn!.attemptId).toBe(id);
    expect(g.currentTurn!.stage).toBe('announce');
    expect(g.currentTurn!.waitingForReconnectUntil).toBeNull();
  });

  it('removing the active player advances the turn', () => {
    const { g, advanceTo, now } = makeGame({ mode: 'classic', attempts: 1 }, 3);
    advanceTo('go');
    g.removePlayer('p1', now());
    expect(g.currentTurn!.playerId).toBe('p2');
  });
});

describe('touch players', () => {
  it('unranked players never win', () => {
    let id = 0;
    const g = new Game({
      id: 'g',
      settings: { ...DEFAULT_SETTINGS, mode: 'classic', attempts: 1 },
      players: [
        { id: 't', nickname: 'T', avatar: 'bolt', controller: 'touch', unranked: true },
        { id: 'm', nickname: 'M', avatar: 'bolt', controller: 'motion', unranked: false },
      ],
      seed: 1,
      now: 0,
      roomRecord: null,
      newId: () => `a${++id}`,
    });
    let now = 0;
    for (let i = 0; i < 100 && !g.finished; i++) {
      const d = g.nextDeadline();
      if (d === null) {
        const t = g.currentTurn!;
        g.recordAttempt(t.playerId, t.attemptId, { score: t.playerId === 't' ? 990 : 300, components: null, outcome: 'scored' }, now);
        continue;
      }
      now = d;
      g.tick(now);
      const t = g.currentTurn;
      if (t?.stage === 'go') g.recordAttempt(t.playerId, t.attemptId, { score: t.playerId === 't' ? 990 : 300, components: null, outcome: 'scored' }, now);
    }
    expect(g.winnerIds).toEqual(['m']);
    expect(g.leaderboard().at(-1)!.playerId).toBe('t');
  });
});
