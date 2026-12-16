export type ScoreCategoryId = 'butterfly' | 'rookie' | 'nice' | 'heavy' | 'master' | 'legendary';

export interface ScoreCategory {
  id: ScoreCategoryId;
  min: number;
  max: number;
  /** Reaction intensity 0..1 used by animation + camera + audio. */
  intensity: number;
  color: string;
}

export const SCORE_CATEGORIES: readonly ScoreCategory[] = [
  { id: 'butterfly', min: 0, max: 199, intensity: 0.12, color: '#8FE3FF' },
  { id: 'rookie', min: 200, max: 399, intensity: 0.3, color: '#7CFFB2' },
  { id: 'nice', min: 400, max: 599, intensity: 0.5, color: '#FFD23F' },
  { id: 'heavy', min: 600, max: 799, intensity: 0.7, color: '#FF8A1F' },
  { id: 'master', min: 800, max: 949, intensity: 0.88, color: '#FF2E63' },
  { id: 'legendary', min: 950, max: 999, intensity: 1, color: '#FFE66B' },
];

export function categoryFor(score: number): ScoreCategory {
  const s = Math.max(0, Math.min(999, Math.round(score)));
  for (const c of SCORE_CATEGORIES) if (s >= c.min && s <= c.max) return c;
  return SCORE_CATEGORIES[0]!;
}

/** Voice-line bucket used by the audio system. */
export type VoiceBucket = 'low' | 'medium' | 'high' | 'legendary';
export function voiceBucketFor(cat: ScoreCategoryId): VoiceBucket {
  switch (cat) {
    case 'butterfly':
    case 'rookie':
      return 'low';
    case 'nice':
    case 'heavy':
      return 'medium';
    case 'master':
      return 'high';
    case 'legendary':
      return 'legendary';
  }
}
