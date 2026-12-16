import type { Challenge, PartyChallengeId, PrecisionDifficulty } from '@sma/shared';
import { pick } from '@sma/shared';

export const PRECISION_RANGES: Record<PrecisionDifficulty, [number, number]> = {
  easy: [350, 750],
  normal: [200, 880],
  hard: [90, 960],
};

export function precisionTarget(rand: () => number, difficulty: PrecisionDifficulty): number {
  const [lo, hi] = PRECISION_RANGES[difficulty];
  const raw = lo + rand() * (hi - lo);
  // Easy targets are round numbers; hard ones are deliberately odd.
  if (difficulty === 'easy') return Math.round(raw / 50) * 50;
  if (difficulty === 'normal') return Math.round(raw / 5) * 5;
  return Math.round(raw);
}

/** Party challenges. None of them rewards maximum force; several reward control and restraint. */
export const PARTY_CHALLENGES: readonly PartyChallengeId[] = [
  'closest',
  'beatPrevious',
  'repeatPrevious',
  'stayBelow',
  'between',
  'rhythm',
  'bestOfTwo',
  'consistent',
  'double',
  'mystery',
];

export function partyChallenge(rand: () => number, previous: PartyChallengeId | null): Challenge {
  let id = pick(rand, PARTY_CHALLENGES);
  if (id === previous) id = PARTY_CHALLENGES[(PARTY_CHALLENGES.indexOf(id) + 1) % PARTY_CHALLENGES.length]!;
  switch (id) {
    case 'closest':
      return { id, target: pick(rand, [250, 420, 500, 555, 700, 850]), attemptsPerPlayer: 1, multiplier: 1 };
    case 'mystery':
      return { id, target: 150 + Math.round(rand() * 760), hidden: true, attemptsPerPlayer: 1, multiplier: 1 };
    case 'stayBelow':
      return { id, high: pick(rand, [300, 400]), attemptsPerPlayer: 1, multiplier: 1 };
    case 'between': {
      const low = pick(rand, [300, 450, 600, 700]);
      return { id, low, high: low + 100, attemptsPerPlayer: 1, multiplier: 1 };
    }
    case 'rhythm':
      return { id, beatMs: 1500, attemptsPerPlayer: 1, multiplier: 1 };
    case 'bestOfTwo':
    case 'consistent':
      return { id, attemptsPerPlayer: 2, multiplier: 1 };
    case 'double':
      return { id, attemptsPerPlayer: 1, multiplier: 2 };
    default:
      return { id, attemptsPerPlayer: 1, multiplier: 1 };
  }
}

/** Points by placement for party rounds; any valid attempt outside the podium earns 1. */
export const PARTY_POINTS = [5, 3, 2] as const;
