import type {
  RecommendationEvaluation,
  RecommendationFeedbackType,
  RecommendationMetrics,
} from '@cinesphere/shared';

interface Outcome {
  recommendationId: string;
  rank: number;
  exposed: boolean;
  feedback: RecommendationFeedbackType | null;
  personalRating: number | null;
  watchlisted: boolean;
}
export interface EvaluationBatch {
  batchId: string;
  algorithmVersion: string;
  generatedAt: string;
  items: Outcome[];
}

function ratio(total: number, count: number): number | null {
  return count ? total / count : null;
}

function relevance(item: Outcome): number | null {
  if (item.personalRating !== null)
    return item.personalRating >= 9
      ? 3
      : item.personalRating >= 7
        ? 2
        : item.personalRating > 4
          ? 1
          : 0;
  switch (item.feedback) {
    case 'watched_and_loved':
      return 3;
    case 'interested':
      return 2;
    case 'not_my_type':
    case 'watched_and_disappointed':
    case 'not_interested':
      return 0;
    default:
      return null;
  }
}

function dcg(grades: number[]): number {
  return grades.slice(0, 10).reduce((sum, g, i) => sum + (2 ** g - 1) / Math.log2(i + 2), 0);
}

function ranking(
  items: Outcome[],
): Pick<RecommendationMetrics, 'judgedAt10' | 'precisionAt10' | 'ndcgAt10'> {
  const grades = [...items].sort((a, b) => a.rank - b.rank).map(relevance);
  const top = grades.slice(0, 10);
  const judgedAt10 = top.filter((g) => g !== null).length;
  if (top.length < 10 || !judgedAt10) return { judgedAt10, precisionAt10: null, ndcgAt10: null };
  const gains = grades.map((g) => g ?? 0);
  return {
    judgedAt10,
    precisionAt10: top.filter((g) => g !== null && g >= 2).length / 10,
    ndcgAt10: ratio(dcg(gains), dcg([...gains].sort((a, b) => b - a))),
  };
}

function outcomes(
  items: Outcome[],
): Omit<RecommendationMetrics, 'judgedAt10' | 'precisionAt10' | 'ndcgAt10'> {
  const exposed = items.filter((i) => i.exposed).length;
  const decisions = items.filter(
    (i) => i.feedback !== null && i.feedback !== 'already_watched',
  ).length;
  const accepted = items.filter(
    (i) => i.feedback === 'interested' || i.feedback === 'watched_and_loved',
  ).length;
  const watchlistConversions = items.filter((i) => i.watchlisted).length;
  const ratings = items.filter((i) => i.personalRating !== null).length;
  return {
    recommendations: items.length,
    exposed,
    judged: items.filter((i) => relevance(i) !== null).length,
    decisions,
    accepted,
    acceptanceRate: ratio(accepted, decisions),
    watchlistConversions,
    watchlistConversionRate: ratio(watchlistConversions, exposed),
    ratings,
    meanPersonalRating: ratio(
      items.reduce((s, i) => s + (i.personalRating ?? 0), 0),
      ratings,
    ),
  };
}

export function evaluate(batches: EvaluationBatch[]): RecommendationEvaluation {
  const groups = new Map<string, EvaluationBatch[]>();
  const reports = batches.map(({ items, ...batch }) => {
    const group = groups.get(batch.algorithmVersion) ?? [];
    group.push({ ...batch, items });
    groups.set(batch.algorithmVersion, group);
    return {
      ...batch,
      ...outcomes(items),
      ...ranking(items),
      outcomes: items.map(({ recommendationId, personalRating, watchlisted }) => ({
        recommendationId,
        personalRating,
        watchlisted,
      })),
    };
  });
  const versions = [...groups].map(([algorithmVersion, group]) => {
    const lists = reports.filter((r) => r.algorithmVersion === algorithmVersion);
    const precision = lists.filter((r) => r.precisionAt10 !== null);
    const ndcg = lists.filter((r) => r.ndcgAt10 !== null);
    return {
      algorithmVersion,
      batches: group.length,
      ...outcomes(group.flatMap((b) => b.items)),
      judgedAt10: lists.reduce((s, b) => s + b.judgedAt10, 0),
      precisionBatches: precision.length,
      precisionAt10: ratio(
        precision.reduce((s, r) => s + (r.precisionAt10 ?? 0), 0),
        precision.length,
      ),
      ndcgBatches: ndcg.length,
      ndcgAt10: ratio(
        ndcg.reduce((s, r) => s + (r.ndcgAt10 ?? 0), 0),
        ndcg.length,
      ),
    };
  });
  return { batches: reports, versions };
}
