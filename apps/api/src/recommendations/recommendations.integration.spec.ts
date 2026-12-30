import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import { ConfigService } from '@nestjs/config';
import { SingleUserBootstrap } from '../database/single-user-bootstrap.js';
import { VectorRepository } from '../database/vector.repository.js';
import { ScoringService } from '../library/scoring.service.js';
import { PipelineTrackingService } from '../observability/pipeline-tracking.service.js';
import { recommendationHistory, RecommendationsService } from './recommendations.service.js';
import { evaluationSnapshot } from './evaluation-snapshot.js';
import { evaluate } from './evaluation.js';
import { recommendationFeedbackTypes } from '@cinesphere/shared';
import { latestFeedback, suppressed, feedbackRating } from '../database/recommendation-feedback.js';

describe('recommendation history constraints', () => {
  const url = process.env.CINESPHERE_E2E_DATABASE_URL || process.env.DATABASE_URL;
  if (!url || new URL(url).pathname !== '/cinesphere_test')
    throw new Error('Requires cinesphere_test');
  const db = new PrismaService();
  beforeAll(async () => {
    const [row] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
    expect(row.name).toBe('cinesphere_test');
  });
  afterAll(async () => db.$disconnect());

  it('persists the saved preference across service instances for its owner only', async () => {
    const userId = randomUUID();
    const service = (id = userId): RecommendationsService =>
      new RecommendationsService(
        db,
        { getUserId: () => id } as SingleUserBootstrap,
        {} as ScoringService,
        new VectorRepository(db),
        new PipelineTrackingService(db),
        new ConfigService({ HOSTED_MODE: 'false' }),
      );
    try {
      expect(await service().preference()).toEqual({ diversityMode: 'balanced' });
      await service().savePreference({ diversityMode: 'experimental' });
      expect(await service().preference()).toEqual({ diversityMode: 'experimental' });
      await service().savePreference({ diversityMode: 'safe' });
      expect(await service().preference()).toEqual({ diversityMode: 'safe' });
      expect(await service(randomUUID()).preference()).toEqual({ diversityMode: 'balanced' });
    } finally {
      await db.systemConfig.deleteMany({ where: { key: 'recommendation_diversity:' + userId } });
    }
  });

  it('reads a private empty report without producing a batch', async () => {
    const userId = randomUUID();
    const service = new RecommendationsService(
      db,
      { getUserId: () => userId } as SingleUserBootstrap,
      {} as ScoringService,
      new VectorRepository(db),
      new PipelineTrackingService(db),
      new ConfigService({ HOSTED_MODE: 'false' }),
    );
    expect(await service.history()).toEqual([]);
    expect(await service.evaluation()).toEqual({ batches: [], versions: [] });
    expect(await db.recommendationBatch.count({ where: { userId } })).toBe(0);
  });

  it('credits a watchlist transition and later rating once, only after exposure', async () => {
    const rollback = new Error('ROLLBACK_EVALUATION');
    await expect(
      db.$transaction(
        async (tx) => {
          const { id: userId } = await tx.user.create({ data: {} });
          const tmdbId = 870000000 + Math.floor(Math.random() * 1000000);
          const { id: movieId } = await tx.movie.create({ data: { title: 'Fixture', tmdbId } });
          const { id: tvShowId } = await tx.tvShow.create({
            data: { id: movieId, name: 'Same UUID', tmdbId },
          });
          for (const i of [1, 2, 3]) {
            const batch = await tx.recommendationBatch.create({
              data: {
                userId,
                status: 'READY',
                algorithmVersion: 'v' + i,
                weights: {},
                generatedAt: new Date(i * 1000),
              },
            });
            const record = await tx.recommendationRecord.create({
              data: {
                batchId: batch.id,
                movieId,
                rank: 1,
                title: 'Fixture',
                reason: 'Fixture',
                semanticSimilarity: 1,
                preferenceMatch: 1,
                moodMatch: 1,
                qualitySignal: 1,
                noveltyScore: 1,
                totalScore: 1,
              },
            });
            for (const position of [1, 2])
              await tx.recommendationImpression.create({
                data: {
                  recommendationId: record.id,
                  id: randomUUID(),
                  shownAt: new Date(i * 1000 + position),
                  position,
                },
              });
          }
          const other = await tx.userLibraryEntry.create({
            data: {
              userId,
              tvShowId,
              mediaType: 'TV',
              status: 'PLAN_TO_WATCH',
              personalRating: 2,
              createdAt: new Date(2500),
            },
          });
          expect(
            await tx.watchlistAddition.findUnique({ where: { libraryEntryId: other.id } }),
          ).not.toBeNull();
          const entry = await tx.userLibraryEntry.create({
            data: {
              userId,
              movieId,
              mediaType: 'MOVIE',
              status: 'WATCHING',
              createdAt: new Date(2500),
            },
          });
          const history = () => recommendationHistory(tx, userId);
          const initial = await history();
          expect(initial.map((b) => b.algorithmVersion)).toEqual(['v3', 'v2', 'v1']);
          expect(initial[0].items[0]).toMatchObject({
            rank: 1,
            firstShownAt: new Date(3001).toISOString(),
            libraryAddedAt: new Date(2500).toISOString(),
            watched: false,
            personalRating: null,
          });
          expect(await recommendationHistory(tx, randomUUID())).toEqual([]);
          const where = { id: entry.id };
          const report = async () => evaluate(await evaluationSnapshot(tx, userId));
          expect((await report()).versions.map((v) => v.watchlistConversions)).toEqual([0, 0, 0]);
          await tx.userLibraryEntry.update({ where, data: { status: 'PLAN_TO_WATCH' } });
          const watch = { libraryEntryId: entry.id };
          const first = await tx.watchlistAddition.findUniqueOrThrow({ where: watch });
          for (const status of ['WATCHING', 'PLAN_TO_WATCH', 'COMPLETED'] as const)
            await tx.userLibraryEntry.update({ where, data: { status, personalRating: 9 } });
          expect(await tx.watchlistAddition.findUnique({ where: watch })).toEqual(first);
          expect((await history())[1].items[0]).toEqual({
            ...initial[1].items[0],
            watched: true,
            personalRating: 9,
          });
          const { versions, batches } = await report();
          expect(versions.map((v) => v.watchlistConversions)).toEqual([0, 1, 0]);
          expect(versions.map((v) => v.meanPersonalRating)).toEqual([null, 9, null]);
          expect(batches[1]).toMatchObject({
            algorithmVersion: 'v2',
            exposed: 1,
            watchlistConversionRate: 1,
            outcomes: [{ personalRating: 9, watchlisted: true }],
          });
          expect(await evaluationSnapshot(tx, randomUUID())).toEqual([]);
          await tx.userLibraryEntry.delete({ where });
          expect(await tx.watchlistAddition.findUnique({ where: watch })).toBeNull();
          expect((await history())[0].items[0]).toMatchObject({
            libraryAddedAt: null,
            personalRating: null,
            watched: false,
          });
          throw rollback;
        },
        { timeout: 20000 },
      ),
    ).rejects.toBe(rollback);
  });

  it('resolves feedback once per owner and title across batches, preserving retries and scores', async () => {
    const rollback = new Error('ROLLBACK_FIXTURE');
    await expect(
      db.$transaction(
        async (tx) => {
          const { id: userId } = await tx.user.create({ data: {} });
          const { id: movieId } = await tx.movie.create({
            data: { title: 'Synthetic', tmdbId: 860000000 + Math.floor(Math.random() * 1000000) },
          });
          const record = async (date: Date): Promise<string> => {
            const batch = await tx.recommendationBatch.create({
              data: {
                userId,
                generatedAt: date,
                status: 'READY',
                algorithmVersion: 'fixture',
                weights: {},
              },
            });
            return (
              await tx.recommendationRecord.create({
                data: {
                  batchId: batch.id,
                  movieId,
                  rank: 1,
                  title: 'Original',
                  reason: 'Fixture',
                  semanticSimilarity: 1,
                  preferenceMatch: 1,
                  moodMatch: 1,
                  qualitySignal: 1,
                  noveltyScore: 1,
                  totalScore: 1,
                },
              })
            ).id;
          };
          const first = await record(new Date(0)),
            second = await record(new Date(1));
          const client = tx as unknown as PrismaService;
          const service = (id: string): RecommendationsService =>
            new RecommendationsService(
              client,
              { getUserId: () => id } as SingleUserBootstrap,
              {} as ScoringService,
              new VectorRepository(client),
              new PipelineTrackingService(client),
              new ConfigService({ HOSTED_MODE: 'false' }),
            );
          const owner = service(userId);
          const input = { eventId: randomUUID(), feedbackType: 'interested' as const };
          await expect(service(randomUUID()).feedback(first, input)).rejects.toMatchObject({
            status: 404,
          });
          await owner.feedback(first, input);
          await expect(owner.feedback(second, input)).rejects.toMatchObject({ status: 409 });
          await expect(
            owner.feedback(first, { ...input, feedbackType: 'already_watched' }),
          ).rejects.toMatchObject({ status: 409 });
          for (const feedbackType of recommendationFeedbackTypes) {
            const event = { eventId: randomUUID(), feedbackType };
            await owner.feedback(second, event);
            await owner.feedback(second, event);
            const latest = await latestFeedback(tx, userId);
            expect(latest.size).toBe(1);
            const decision = latest.get('MOVIE:' + movieId)?.feedbackType;
            expect(decision).toBe(feedbackType);
            expect(suppressed(decision)).toBe(feedbackType !== 'interested');
            expect(feedbackRating(decision)).toEqual(
              (
                { watched_and_loved: 10, watched_and_disappointed: 1, not_my_type: 4 } as Record<
                  string,
                  number
                >
              )[feedbackType] ?? null,
            );
          }
          await owner.feedback(first, input);
          expect(
            await tx.recommendationFeedback.count({ where: { recommendationId: second } }),
          ).toBe(6);
          expect(await owner.current()).toMatchObject({
            items: [
              { id: second, feedbackType: 'watched_and_disappointed', score: { totalScore: 1 } },
            ],
          });
          expect((await latestFeedback(tx, randomUUID())).size).toBe(0);
          throw rollback;
        },
        { timeout: 20000 },
      ),
    ).rejects.toBe(rollback);
  });

  // Each expected error rolls back its entire fixture, including immutable rows.
  it.each([
    'update',
    'delete',
    'impression',
    'batch',
    'owner',
    'score',
    'position',
    'rank',
    'changeFeedback',
    'deleteFeedback',
  ])('rejects invalid %s and rolls back', async (operation) => {
    const userId = randomUUID();
    await expect(
      db.$transaction(async (tx) => {
        await tx.user.create({ data: { id: userId } });
        const movie = await tx.movie.create({
          data: { tmdbId: 850000000 + Math.floor(Math.random() * 1000000), title: 'Synthetic' },
        });
        const batch = await tx.recommendationBatch.create({
          data: { userId, status: 'READY', algorithmVersion: 'fixture', weights: {} },
        });
        const data = {
          batchId: batch.id,
          movieId: movie.id,
          rank: 1,
          title: 'Original',
          reason: 'Fixture',
          semanticSimilarity: 1,
          preferenceMatch: 1,
          moodMatch: 1,
          qualitySignal: 1,
          noveltyScore: 1,
          totalScore: 1,
        };
        const record = await tx.recommendationRecord.create({ data });
        const event = await tx.recommendationImpression.create({
          data: { id: randomUUID(), recommendationId: record.id, position: 1 },
        });
        const feedback = await tx.recommendationFeedback.create({
          data: { id: randomUUID(), recommendationId: record.id, feedbackType: 'interested' },
        });
        const statements: Record<string, Prisma.Sql> = {
          changeFeedback: Prisma.sql`UPDATE recommendation_feedback SET feedback_type='not_interested' WHERE id=${feedback.id}::uuid`,
          deleteFeedback: Prisma.sql`DELETE FROM recommendation_feedback WHERE id=${feedback.id}::uuid`,
          update: Prisma.sql`UPDATE recommendation_records SET reason='changed' WHERE id=${record.id}::uuid`,
          delete: Prisma.sql`DELETE FROM recommendation_records WHERE id=${record.id}::uuid`,
          impression: Prisma.sql`UPDATE recommendation_impressions SET position=2 WHERE id=${event.id}::uuid`,
          batch: Prisma.sql`UPDATE recommendation_batches SET algorithm_version='changed' WHERE id=${batch.id}::uuid`,
          owner: Prisma.sql`INSERT INTO recommendation_records(batch_id,rank,title,reason,score_s,score_p,score_m,score_q,score_n,total_score) VALUES (${batch.id}::uuid,2,'x','x',1,1,1,1,1,1)`,
          score: Prisma.sql`INSERT INTO recommendation_records(batch_id,movie_id,rank,title,reason,score_s,score_p,score_m,score_q,score_n,total_score) VALUES (${batch.id}::uuid,${movie.id}::uuid,2,'x','x',1,1,1,1,1,2)`,
          position: Prisma.sql`INSERT INTO recommendation_impressions(id,recommendation_id,position) VALUES (gen_random_uuid(),${record.id}::uuid,0)`,
          rank: Prisma.sql`INSERT INTO recommendation_records(batch_id,movie_id,rank,title,reason,score_s,score_p,score_m,score_q,score_n,total_score) VALUES (${batch.id}::uuid,${movie.id}::uuid,0,'x','x',1,1,1,1,1,1)`,
        };
        await tx.$executeRaw(statements[operation]);
        throw new Error('Constraint did not reject operation');
      }),
    ).rejects.toMatchObject({ code: 'P2010', meta: { code: '23514' } });
    expect(await db.user.findUnique({ where: { id: userId } })).toBeNull();
  });
});
