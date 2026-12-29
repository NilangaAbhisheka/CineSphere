import type { DiscoveryCategory, RecommendationScoreBreakdown } from '@cinesphere/shared';
import type { CurrentMedia } from '../database/vector-embedding.repository.js';

/** Assign one category per scoring snapshot. The narrower gem rule wins overlaps. */
export function discoveryCategory(
  item: Pick<CurrentMedia, 'voteAverage' | 'voteCount' | 'popularity'>,
  score: Pick<
    RecommendationScoreBreakdown,
    'semanticSimilarity' | 'preferenceMatch' | 'noveltyScore'
  >,
): DiscoveryCategory | null {
  const { semanticSimilarity, preferenceMatch, noveltyScore } = score;
  if (
    semanticSimilarity >= 0.35 &&
    item.voteAverage !== null &&
    item.voteAverage >= 7 &&
    item.voteCount !== null &&
    item.voteCount >= 100 &&
    item.popularity !== null &&
    item.popularity >= 0 &&
    item.popularity < 50
  )
    return 'hidden_gems';
  if (semanticSimilarity >= 0.6) return 'similar_to_favourites';
  if (semanticSimilarity >= 0.35 && preferenceMatch > 0.5 && noveltyScore >= 0.4) {
    return 'unexpected_discoveries';
  }
  return null;
}
