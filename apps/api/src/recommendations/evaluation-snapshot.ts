import type { Prisma } from '@prisma/client';
import { latestFirst, mediaKey } from '../database/recommendation-feedback.js';
import type { EvaluationBatch } from './evaluation.js';

/** Newest generated, exposed recommendation before library creation gets sole credit. */
export async function evaluationSnapshot(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<EvaluationBatch[]> {
  const batches = await tx.recommendationBatch.findMany({
    where: { userId, status: 'READY' },
    orderBy: [{ generatedAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      algorithmVersion: true,
      generatedAt: true,
      records: {
        orderBy: { rank: 'asc' },
        select: {
          id: true,
          rank: true,
          movieId: true,
          tvShowId: true,
          feedback: { orderBy: latestFirst, select: { feedbackType: true, submittedAt: true } },
          impressions: { orderBy: { shownAt: 'asc' }, take: 1, select: { shownAt: true } },
        },
      },
    },
  });
  const entries = await tx.userLibraryEntry.findMany({
    where: { userId },
    select: {
      movieId: true,
      tvShowId: true,
      createdAt: true,
      personalRating: true,
      watchlistAddition: { select: { addedAt: true } },
    },
  });
  const library = new Map(entries.map((e) => [mediaKey(e), e]));
  return batches.map((batch) => ({
    batchId: batch.id,
    algorithmVersion: batch.algorithmVersion,
    generatedAt: batch.generatedAt.toISOString(),
    items: batch.records.map((record) => {
      const key = mediaKey(record);
      const entry = library.get(key);
      const shown = record.impressions[0]?.shownAt;
      const firstDecision = record.feedback.at(-1)?.submittedAt;
      const credited =
        entry &&
        batch.generatedAt < entry.createdAt &&
        ((shown && shown < entry.createdAt) || (firstDecision && firstDecision < entry.createdAt))
          ? entry
          : null;
      if (credited) library.delete(key);
      return {
        recommendationId: record.id,
        rank: record.rank,
        exposed: Boolean(shown || firstDecision),
        feedback: record.feedback[0]?.feedbackType ?? null,
        personalRating: credited?.personalRating?.toNumber() ?? null,
        watchlisted: Boolean(credited?.watchlistAddition),
      };
    }),
  }));
}
