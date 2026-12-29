import type { RecommendationExplanation, RecommendationScoreBreakdown } from '@cinesphere/shared';
import { scoringWeights } from '../library/baseline-scoring.js';

type Weights = ReturnType<typeof scoringWeights>;

/** A legacy snapshot may not have usable weights. Never substitute today's configuration. */
export function savedWeights(value: unknown): Weights | null {
  if (!value || typeof value !== 'object') return null;
  try {
    return scoringWeights(JSON.stringify(value));
  } catch {
    return null;
  }
}

export function explain(
  score: RecommendationScoreBreakdown,
  weights: Weights,
): RecommendationExplanation {
  const factors = [
    { label: 'Similarity to your favourites', contribution: weights.S * score.semanticSimilarity },
    {
      label:
        score.preferenceMatch === 0.5
          ? 'Neutral genre and keyword score'
          : 'Genre and keyword preferences',
      contribution: weights.P * score.preferenceMatch,
    },
    {
      label: score.moodMatch === 0.5 ? 'Neutral mood score' : 'Mood match',
      contribution: weights.M * score.moodMatch,
    },
    {
      label: score.qualitySignal === 0.5 ? 'Midpoint quality score' : 'Catalogue quality',
      contribution: weights.Q * score.qualitySignal,
    },
    {
      label:
        score.noveltyScore === 0.5 ? 'Midpoint novelty score' : 'Novelty relative to recent titles',
      contribution: weights.N * score.noveltyScore,
    },
  ].sort((a, b) => b.contribution - a.contribution);
  const [first, second] = factors;
  let summary = 'No scoring factor added points to this pick.';
  if (first.contribution > 0) {
    const tied = factors.filter(
      (f) => Math.abs(f.contribution - first.contribution) < 1e-12 && f.contribution > 0,
    );
    if (tied.length > 1)
      summary =
        tied.length === factors.length
          ? 'All five factors contributed equally.'
          : new Intl.ListFormat('en').format(tied.map((f) => f.label)) +
            ' tied for the largest contribution.';
    else {
      summary = first.label + ' contributed the most points.';
      if (second.contribution > 0 && second.contribution - factors[2].contribution > 1e-12)
        summary += ' ' + second.label + ' came next.';
    }
  }
  return { summary, factors };
}
