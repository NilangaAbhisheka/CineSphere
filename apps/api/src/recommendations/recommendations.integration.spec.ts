import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';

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

  // Each expected error rolls back its entire fixture, including immutable rows.
  it.each(['update', 'delete', 'impression', 'batch', 'owner', 'score', 'position', 'rank'])(
    'rejects invalid %s and rolls back',
    async (operation) => {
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
          const statements: Record<string, Prisma.Sql> = {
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
    },
  );
});
