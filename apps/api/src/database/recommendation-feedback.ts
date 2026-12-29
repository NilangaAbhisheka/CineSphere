import type { FeedbackType, Prisma } from '@prisma/client';

type Media = { movieId: string | null; tvShowId: string | null };
export const latestFirst = [
  { submittedAt: 'desc' },
  { id: 'desc' },
] satisfies Prisma.RecommendationFeedbackOrderByWithRelationInput[];

export function mediaKey(row: Media): string {
  return row.movieId ? 'MOVIE:' + row.movieId : 'TV:' + row.tvShowId;
}

/** Resolve once per title, including repeats across batches. */
export async function latestFeedback(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<Map<string, Media & { feedbackType: FeedbackType }>> {
  const events = await tx.recommendationFeedback.findMany({
    where: { recommendation: { batch: { userId } } },
    select: { feedbackType: true, recommendation: { select: { movieId: true, tvShowId: true } } },
    orderBy: latestFirst,
  });
  const result = new Map<string, Media & { feedbackType: FeedbackType }>();
  for (const { recommendation, feedbackType } of events) {
    const key = mediaKey(recommendation);
    if (!result.has(key)) result.set(key, { ...recommendation, feedbackType });
  }
  return result;
}

export function suppressed(type: FeedbackType | undefined): boolean {
  return type !== undefined && type !== 'interested';
}

/** Match the Python taste weights in AttributePreferences' rating scale. */
export function feedbackRating(type: FeedbackType | undefined): number | null {
  switch (type) {
    case 'watched_and_loved':
      return 10;
    case 'watched_and_disappointed':
      return 1;
    case 'not_my_type':
      return 4;
    default:
      return null;
  }
}
