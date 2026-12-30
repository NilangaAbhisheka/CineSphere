import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { explain, savedWeights } from './explanation.js';
import { evaluate } from './evaluation.js';
import { evaluationSnapshot } from './evaluation-snapshot.js';
import type {
  CurrentRecommendations,
  RecommendationHistoryBatch,
  RecommendationEvaluation,
  RecommendationPreference,
  RecommendationBatchDTO,
} from '@cinesphere/shared';
import { discoveryCategories } from '@cinesphere/shared';
import type { Prisma } from '@prisma/client';
import {
  mediaKey,
  latestFirst,
  latestFeedback,
  suppressed,
} from '../database/recommendation-feedback.js';
import { PrismaService } from '../database/prisma.service.js';
import { SingleUserBootstrap } from '../database/single-user-bootstrap.js';
import { VectorRepository } from '../database/vector.repository.js';
import { modeWeights } from '../library/diversity.js';
import { ScoredPool, ScoringService } from '../library/scoring.service.js';
import { PIPELINE_NAMES, PIPELINE_ERROR_CODES } from '../observability/observability.constants.js';
import { PipelineTrackingService } from '../observability/pipeline-tracking.service.js';
import type {
  FeedbackDto,
  GenerateRecommendationsDto,
  ImpressionDto,
} from './recommendations.dto.js';

const orderedRecords = {
  records: {
    orderBy: { rank: 'asc' },
    include: { feedback: { orderBy: latestFirst, take: 1, select: { feedbackType: true } } },
  },
} as const;

function present(
  batch: Prisma.RecommendationBatchGetPayload<{ include: typeof orderedRecords }>,
): RecommendationBatchDTO {
  if (batch.status !== 'READY' && batch.status !== 'NO_POSITIVE_PROFILE')
    throw new Error('INVALID_BATCH');
  const weights = savedWeights(batch.weights);
  const mode = batch.diversityMode;
  if (mode !== 'balanced' && mode !== 'safe' && mode !== 'experimental')
    throw new Error('INVALID_DIVERSITY_MODE');
  return {
    id: batch.id,
    diversityMode: mode,
    category: discoveryCategories.find((category) => category === batch.source) ?? null,
    generatedAt: batch.generatedAt.toISOString(),
    algorithmVersion: batch.algorithmVersion,
    status: batch.status,
    items: batch.records.map((r) => ({
      id: r.id,
      feedbackType: r.feedback[0]?.feedbackType ?? null,
      rank: r.rank,
      mediaType: r.movieId ? 'movie' : 'tv',
      mediaId: r.movieId ?? r.tvShowId!,
      title: r.title,
      posterPath: r.posterPath,
      reason: r.reason,
      explanation: weights ? explain(r, weights) : null,
      diversityMode: mode,
      score: {
        semanticSimilarity: r.semanticSimilarity,
        preferenceMatch: r.preferenceMatch,
        moodMatch: r.moodMatch,
        qualitySignal: r.qualitySignal,
        noveltyScore: r.noveltyScore,
        totalScore: r.totalScore,
      },
    })),
  };
}

/** Retained library state is descriptive. Evaluation handles conversion attribution. */
export async function recommendationHistory(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<RecommendationHistoryBatch[]> {
  const batches = await tx.recommendationBatch.findMany({
    where: { userId },
    orderBy: [{ generatedAt: 'desc' }, { id: 'desc' }],
    include: {
      records: {
        ...orderedRecords.records,
        include: {
          ...orderedRecords.records.include,
          impressions: { orderBy: { shownAt: 'asc' }, take: 1, select: { shownAt: true } },
        },
      },
    },
  });
  if (!batches.length) return [];
  const entries = await tx.userLibraryEntry.findMany({
    where: { userId },
    select: {
      movieId: true,
      tvShowId: true,
      createdAt: true,
      personalRating: true,
      status: true,
      viewingEvents: { select: { id: true }, take: 1 },
    },
  });
  const library = new Map(entries.map((e) => [mediaKey(e), e]));
  return batches.map((batch) => {
    const saved = present(batch);
    return {
      ...saved,
      source: batch.source,
      items: saved.items.map((item, i) => {
        const row = batch.records[i];
        const entry = library.get(mediaKey(row));
        return {
          ...item,
          firstShownAt: row.impressions[0]?.shownAt.toISOString() ?? null,
          libraryAddedAt: entry?.createdAt.toISOString() ?? null,
          watched: entry?.status === 'COMPLETED' || Boolean(entry?.viewingEvents.length),
          personalRating: entry?.personalRating?.toNumber() ?? null,
        };
      }),
    };
  });
}

@Injectable()
export class RecommendationsService {
  private generating = false;
  constructor(
    private readonly db: PrismaService,
    private readonly owner: SingleUserBootstrap,
    private readonly scoring: ScoringService,
    private readonly vectors: VectorRepository,
    private readonly tracker: PipelineTrackingService,
    private readonly config: ConfigService,
  ) {}

  private localUser(): string {
    if (this.config.get<string>('HOSTED_MODE', 'false') !== 'false') throw new ForbiddenException();
    return this.owner.getUserId();
  }

  public async preference(): Promise<RecommendationPreference> {
    const key = 'recommendation_diversity:' + this.localUser();
    try {
      const row = await this.db.systemConfig.findUnique({ where: { key } });
      const diversityMode = row?.value ?? 'balanced';
      if (
        diversityMode !== 'balanced' &&
        diversityMode !== 'safe' &&
        diversityMode !== 'experimental'
      )
        throw new Error('INVALID_DIVERSITY_MODE');
      return { diversityMode };
    } catch {
      throw new ServiceUnavailableException('Recommendation preference unavailable');
    }
  }

  public async savePreference({
    diversityMode,
  }: RecommendationPreference): Promise<RecommendationPreference> {
    const key = 'recommendation_diversity:' + this.localUser();
    try {
      await this.db.systemConfig.upsert({
        where: { key },
        create: { key, value: diversityMode },
        update: { value: diversityMode },
      });
      return { diversityMode };
    } catch {
      throw new ServiceUnavailableException('Recommendation preference unavailable');
    }
  }

  public async evaluation(): Promise<RecommendationEvaluation> {
    const userId = this.localUser();
    try {
      const batches = await this.db.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET TRANSACTION READ ONLY`;
          return evaluationSnapshot(tx, userId);
        },
        { isolationLevel: 'RepeatableRead', timeout: 15000 },
      );
      return evaluate(batches);
    } catch {
      throw new ServiceUnavailableException('Recommendation evaluation unavailable');
    }
  }

  public async history(): Promise<RecommendationHistoryBatch[]> {
    const userId = this.localUser();
    try {
      return await this.db.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET TRANSACTION READ ONLY`;
          return recommendationHistory(tx, userId);
        },
        { isolationLevel: 'RepeatableRead', timeout: 15000 },
      );
    } catch {
      throw new ServiceUnavailableException('Recommendation history unavailable');
    }
  }

  public async current(): Promise<CurrentRecommendations> {
    const userId = this.localUser();
    try {
      const batch = await this.db.recommendationBatch.findFirst({
        where: { userId },
        orderBy: [{ generatedAt: 'desc' }, { id: 'desc' }],
        include: orderedRecords,
      });
      return batch ? present(batch) : { status: 'NOT_GENERATED', items: [] };
    } catch {
      throw new ServiceUnavailableException('Recommendation history unavailable');
    }
  }

  public async generate({
    limit = 10,
    mood,
    diversityMode: override,
    category,
  }: GenerateRecommendationsDto): Promise<RecommendationBatchDTO> {
    const userId = this.localUser();
    if (this.generating) throw new ConflictException('Generation in progress');
    this.generating = true;
    let runId: string | null = null;
    let failurePhase = 'history';
    try {
      const diversityMode = override ?? (await this.preference()).diversityMode;
      runId = await this.tracker.startRun({
        pipelineName: PIPELINE_NAMES.RECOMMENDATIONS,
        triggerType: 'MANUAL',
      });
      if (!runId) throw new Error('TRACKING_UNAVAILABLE');
      const recent = await this.db.recommendationRecord.findMany({
        where: { batch: { userId, generatedAt: { gte: new Date(Date.now() - 30 * 86400000) } } },
        select: { movieId: true, tvShowId: true },
        distinct: ['movieId', 'tvShowId'],
      });
      const weights = modeWeights(this.config.get<string>('RECOMMENDATION_WEIGHTS'), diversityMode);
      failurePhase = 'ranking';
      const ranked = await this.scoring.rank({
        category,
        diversity: { mode: diversityMode, limit },
        mood,
        recentRecommendations: recent.map((r) => ({
          mediaType: r.movieId ? 'MOVIE' : 'TV',
          mediaId: r.movieId ?? r.tvShowId!,
        })),
      });
      // Keep Python and candidate retrieval outside the short publication transaction.
      failurePhase = 'publication';
      return await this.db.$transaction(
        async (tx) => {
          const rows = await this.snapshot(tx, userId, ranked.candidates.slice(0, limit), weights);
          const batch = await tx.recommendationBatch.create({
            data: {
              userId,
              algorithmVersion: category ? 'discovery-v1' : 'diversity-v1',
              source: category ?? 'content_based',
              diversityMode,
              weights,
              mood,
              status: ranked.status,
              records: rows.length ? { createMany: { data: rows } } : undefined,
            },
            include: orderedRecords,
          });
          const evaluated = ranked.status === 'READY' ? ranked.evaluated : 0;
          await this.tracker.completeRun(
            runId,
            {
              recordsRead: evaluated,
              recordsInserted: rows.length,
              recordsSkipped: evaluated - rows.length,
            },
            tx,
          );
          return present(batch);
        },
        { isolationLevel: 'RepeatableRead', timeout: 15000 },
      );
    } catch (error) {
      if (runId)
        await this.tracker.failRun(runId, {
          errorCode:
            error instanceof Error && 'code' in error && error.code === 'P2028'
              ? 'RECOMMENDATION_TRANSACTION_P2028'
              : PIPELINE_ERROR_CODES.UNEXPECTED_ERROR,
          metadata: { failurePhase },
        });
      if (
        error instanceof ConflictException ||
        (error instanceof Error && error.message === 'STALE_CANDIDATE_POOL')
      )
        throw new ConflictException('Candidate pool changed');
      throw new ServiceUnavailableException('Recommendation generation unavailable');
    } finally {
      this.generating = false;
    }
  }

  private async snapshot(
    tx: Prisma.TransactionClient,
    userId: string,
    selected: ScoredPool['candidates'],
    weights: ReturnType<typeof modeWeights>,
  ): Promise<Prisma.RecommendationRecordCreateManyBatchInput[]> {
    if (!selected.length) return [];
    const movies = selected
      .filter((c) => c.title.mediaType === 'MOVIE')
      .map((c) => c.title.mediaId);
    const shows = selected.filter((c) => c.title.mediaType === 'TV').map((c) => c.title.mediaId);
    const conflict = await tx.userLibraryEntry.findFirst({
      where: { userId, OR: [{ movieId: { in: movies } }, { tvShowId: { in: shows } }] },
      select: { id: true },
    });
    if (conflict) throw new ConflictException();
    const feedback = await latestFeedback(tx, userId);
    if (
      selected.some(({ title }) =>
        suppressed(feedback.get(title.mediaType + ':' + title.mediaId)?.feedbackType),
      )
    )
      throw new ConflictException();
    const current = await this.vectors.embeddings.currentMedia(tx, { movies, shows });
    const byId = new Map(current.map((row) => [row.title.embeddingId, row]));
    return selected.map(({ title, score }, index) => {
      const item = byId.get(title.embeddingId);
      if (
        !item ||
        item.title.mediaId !== title.mediaId ||
        item.title.mediaType !== title.mediaType ||
        item.title.metadataRevision !== title.metadataRevision ||
        item.title.contentHash !== title.contentHash
      )
        throw new ConflictException();
      return {
        rank: index + 1,
        movieId: title.mediaType === 'MOVIE' ? title.mediaId : null,
        tvShowId: title.mediaType === 'TV' ? title.mediaId : null,
        title: item.displayTitle,
        posterPath: item.posterPath,
        reason: explain(score, weights).summary,
        ...score,
      };
    });
  }

  public async feedback(id: string, { eventId, feedbackType }: FeedbackDto): Promise<void> {
    const userId = this.localUser();
    try {
      const record = await this.db.recommendationRecord.findFirst({
        where: { id, batch: { userId } },
        select: { id: true },
      });
      if (!record) throw new NotFoundException();
      const data = { id: eventId, recommendationId: id, feedbackType };
      const inserted = await this.db.recommendationFeedback.createMany({
        data: [data],
        skipDuplicates: true,
      });
      if (
        !inserted.count &&
        !(await this.db.recommendationFeedback.findFirst({ where: data, select: { id: true } }))
      )
        throw new ConflictException('Feedback event already used');
    } catch (error) {
      if (error instanceof NotFoundException || error instanceof ConflictException) throw error;
      throw new ServiceUnavailableException('Recommendation feedback unavailable');
    }
  }

  public async impression(id: string, { eventId, position }: ImpressionDto): Promise<void> {
    const userId = this.localUser();
    try {
      const record = await this.db.recommendationRecord.findFirst({
        where: { id, batch: { userId } },
        select: { id: true },
      });
      if (!record) throw new NotFoundException();
      const result = await this.db.recommendationImpression.createMany({
        data: [{ id: eventId, recommendationId: id, position }],
        skipDuplicates: true,
      });
      if (result.count === 0) {
        const same = await this.db.recommendationImpression.findFirst({
          where: { id: eventId, recommendationId: id, position },
          select: { id: true },
        });
        if (!same) throw new ConflictException('Impression event already used');
      }
    } catch (error) {
      if (error instanceof NotFoundException || error instanceof ConflictException) throw error;
      throw new ServiceUnavailableException('Impression tracking unavailable');
    }
  }
}
