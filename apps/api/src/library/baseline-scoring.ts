import type { RecommendationScoreBreakdown } from '@cinesphere/shared';
import type { CurrentMedia } from '../database/vector-embedding.repository.js';

const defaults = { S: 0.35, P: 0.25, M: 0.2, Q: 0.1, N: 0.1 };
type Weights = typeof defaults;

export function scoringWeights(raw?: string): Weights {
  if (raw === undefined) return { ...defaults };
  try {
    const weights = JSON.parse(raw) as Weights;
    const names = Object.keys(defaults) as (keyof Weights)[];
    if (
      Object.keys(weights).length === names.length &&
      names.every((k) => Number.isFinite(weights[k]) && weights[k] >= 0 && weights[k] <= 1) &&
      Math.abs(names.reduce((sum, k) => sum + weights[k], 0) - 1) < 1e-12
    )
      return weights;
  } catch {
    // Never echo configuration in diagnostics.
  }
  throw new Error('INVALID_RECOMMENDATION_WEIGHTS');
}

export const moods = {
  light: ['comedy', 'family', 'animation', 'feel-good'],
  tense: ['thriller', 'horror', 'mystery', 'suspense'],
  adventurous: ['adventure', 'action', 'action & adventure', 'exploration'],
  romantic: ['romance', 'romantic comedy', 'love story'],
  reflective: ['drama', 'documentary', 'coming of age'],
};
export type Mood = keyof typeof moods;
type Features = Pick<CurrentMedia, 'genres' | 'keywords'>;

function unit(n: number): number {
  if (!Number.isFinite(n)) throw new Error('INVALID_SCORING_INPUT');
  return Math.min(1, Math.max(0, n));
}

function tags(values: string[]): string[] {
  return [...new Set(values.map((v) => v.trim().toLowerCase()).filter(Boolean))];
}

/** Keep support and opposition separate. One title contributes once per tag. */
export class AttributePreferences {
  private readonly evidence = new Map<string, { positive: number; negative: number }>();

  public add(item: Features, rating: number): void {
    if (rating > 4 && rating < 7) return;
    for (const field of ['genres', 'keywords'] as const) {
      for (const tag of tags(item[field])) {
        const key = field + ':' + tag;
        const totals = this.evidence.get(key) ?? { positive: 0, negative: 0 };
        if (rating >= 7) totals.positive += rating;
        else totals.negative += 11 - rating;
        this.evidence.set(key, totals);
      }
    }
  }

  public match(item: Features): number {
    const matches: number[] = [];
    for (const field of ['genres', 'keywords'] as const) {
      const values = tags(item[field]);
      if (!values.length) continue;
      let sum = 0;
      for (const tag of values) {
        const evidence = this.evidence.get(field + ':' + tag);
        sum += evidence
          ? (evidence.positive + 5) / (evidence.positive + evidence.negative + 10)
          : 0.5;
      }
      matches.push(sum / values.length);
    }
    return matches.length ? matches.reduce((a, b) => a + b, 0) / matches.length : 0.5;
  }
}

function moodMatch(item: Features, mood?: Mood): number {
  if (mood === undefined) return 0.5;
  if (!Object.hasOwn(moods, mood)) throw new Error('INVALID_MOOD');
  const values = tags([...item.genres, ...item.keywords]);
  return values.length ? Number(values.some((tag) => moods[mood].includes(tag))) : 0.5;
}

function quality(item: CurrentMedia, now: Date): number {
  if (item.voteAverage === null || item.popularity === null) return 0.5;
  const age = item.released
    ? Math.max(0, now.getTime() - item.released.getTime()) / 86400000
    : Infinity;
  const popularity = Math.max(0, item.popularity);
  return (
    unit(item.voteAverage / 10) *
    unit(popularity / (popularity + 50)) *
    (0.9 + 0.1 * 2 ** (-age / 365))
  );
}

export function scoreCandidate(
  item: CurrentMedia,
  cosine: number,
  recentSimilarity: number | null,
  preferences: AttributePreferences,
  weights: Weights,
  now: Date,
  mood?: Mood,
): RecommendationScoreBreakdown {
  const semanticSimilarity = unit(cosine);
  const preferenceMatch = preferences.match(item);
  const moodScore = moodMatch(item, mood);
  const qualitySignal = quality(item, now);
  const noveltyScore = recentSimilarity === null ? 0.5 : 1 - unit(recentSimilarity);
  const totalScore = unit(
    weights.S * semanticSimilarity +
      weights.P * preferenceMatch +
      weights.M * moodScore +
      weights.Q * qualitySignal +
      weights.N * noveltyScore,
  );
  return {
    semanticSimilarity,
    preferenceMatch,
    moodMatch: moodScore,
    qualitySignal,
    noveltyScore,
    totalScore,
  };
}
