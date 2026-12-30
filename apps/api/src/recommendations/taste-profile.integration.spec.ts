import { TasteEvolutionService } from './taste-evolution.service.js';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { SingleUserBootstrap } from '../database/single-user-bootstrap.js';
import { PrismaService } from '../database/prisma.service.js';
import { TasteProfileService, tasteInputs } from './taste-profile.service.js';
import { buildTasteProfile } from './taste-profile.js';

describe('taste profile snapshot', () => {
  const url = process.env.CINESPHERE_E2E_DATABASE_URL || process.env.DATABASE_URL;
  if (!url || new URL(url).pathname !== '/cinesphere_test')
    throw new Error('Requires cinesphere_test');
  const db = new PrismaService();
  beforeAll(async () => {
    const [row] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
    expect(row.name).toBe('cinesphere_test');
  });
  afterAll(async () => db.$disconnect());
  it('reads an empty profile through the real transaction', async () => {
    const id = randomUUID();
    const service = new TasteProfileService(
      db,
      { getUserId: () => id } as SingleUserBootstrap,
      new ConfigService({ HOSTED_MODE: 'false' }),
    );
    expect(await service.current()).toMatchObject({
      positiveTitles: 0,
      negativeTitles: 0,
      neutralTitles: 0,
      confidenceScore: 0,
    });
  });
  it('resolves current owner feedback and ratings once per typed title without private fields', async () => {
    const rollback = new Error('ROLLBACK_FIXTURE');
    await expect(
      db.$transaction(
        async (tx) => {
          const { id: userId } = await tx.user.create({ data: {} });
          const tmdbId = 875000000 + Math.floor(Math.random() * 1000000);
          const { id: movieId } = await tx.movie.create({
            data: {
              title: 'Private movie',
              tmdbId,
              provenance: 'TMDB',
              genres: { create: { tmdbId, name: 'Mystery' } },
            },
          });
          const { id: tvShowId } = await tx.tvShow.create({
            data: {
              name: 'Private show',
              id: movieId,
              tmdbId,
              provenance: 'TMDB',
              keywords: { create: { tmdbId, name: 'detective' } },
            },
          });
          const ignored = await tx.movie.create({ data: { title: 'Unknown', tmdbId: tmdbId + 1 } });
          await tx.userLibraryEntry.create({
            data: {
              userId,
              movieId: ignored.id,
              status: 'COMPLETED',
              mediaType: 'MOVIE',
              personalRating: 10,
            },
          });
          const entry = await tx.userLibraryEntry.create({
            data: {
              userId,
              movieId,
              status: 'DROPPED',
              mediaType: 'MOVIE',
              notes: 'Private notes',
            },
          });
          const read = async () => buildTasteProfile(await tasteInputs(tx, userId), new Date(0));
          expect(await read()).toMatchObject({
            neutralTitles: 1,
            positiveTitles: 0,
            negativeTitles: 0,
          });
          const batch = await tx.recommendationBatch.create({
            data: { userId, status: 'READY', algorithmVersion: 'test', weights: {} },
          });
          const base = {
            batchId: batch.id,
            reason: 'fixture',
            title: 'fixture',
            semanticSimilarity: 1,
            preferenceMatch: 1,
            moodMatch: 1,
            qualitySignal: 1,
            noveltyScore: 1,
            totalScore: 1,
          };
          const movie = await tx.recommendationRecord.create({
            data: { ...base, movieId, rank: 1 },
          });
          const show = await tx.recommendationRecord.create({
            data: { ...base, tvShowId, rank: 2 },
          });
          await tx.recommendationFeedback.createMany({
            data: [
              { id: randomUUID(), recommendationId: movie.id, feedbackType: 'not_my_type' },
              {
                id: randomUUID(),
                recommendationId: show.id,
                feedbackType: 'watched_and_disappointed',
                submittedAt: new Date(0),
              },
              {
                id: randomUUID(),
                recommendationId: show.id,
                feedbackType: 'watched_and_loved',
                submittedAt: new Date(1),
              },
            ],
          });
          const result = await read();
          expect(result).toMatchObject({ positiveTitles: 1, negativeTitles: 1, neutralTitles: 0 });
          expect(result.dimensions.genres.negative[0].label).toBe('Mystery');
          expect(result.dimensions.characterTypes.positive[0].label).toBe('Detectives');
          expect(JSON.stringify(result)).not.toContain('Private');
          expect(await tasteInputs(tx, randomUUID())).toEqual([]);
          await tx.userLibraryEntry.update({
            where: { id: entry.id },
            data: { personalRating: 6 },
          });
          expect(await read()).toMatchObject({
            positiveTitles: 1,
            negativeTitles: 0,
            neutralTitles: 1,
          });
          await tx.recommendationFeedback.create({
            data: { id: randomUUID(), recommendationId: show.id, feedbackType: 'already_watched' },
          });
          expect(await read()).toMatchObject({
            positiveTitles: 0,
            negativeTitles: 0,
            neutralTitles: 2,
          });
          throw rollback;
        },
        { timeout: 20000 },
      ),
    ).rejects.toBe(rollback);
  });

  it('captures only once across concurrent starts and keeps older owner evidence intact', async () => {
    const { id } = await db.user.create({ data: {} });
    const service = new TasteEvolutionService(
      db,
      { getUserId: () => id } as SingleUserBootstrap,
      new ConfigService({ HOSTED_MODE: 'false', TASTE_SNAPSHOTS_ENABLED: 'true' }),
    );
    try {
      const old = new Date('2020-01-01T00:00:00Z');
      await db.tasteProfileSnapshot.create({
        data: {
          userId: id,
          snapshotDay: old,
          createdAt: old,
          libraryCount: 9,
          profileData: JSON.parse(JSON.stringify(buildTasteProfile([], old))),
        },
      });
      await Promise.all([service.onApplicationBootstrap(), service.capture()]);
      await service.capture();
      const rows = await service.history();
      expect(rows).toHaveLength(2);
      expect(rows[0].libraryCount).toBe(0);
      expect(rows[1]).toEqual({ libraryCount: 9, profile: buildTasteProfile([], old) });
      expect(await db.tasteProfileSnapshot.count({ where: { userId: id } })).toBe(2);
    } finally {
      await db.tasteProfileSnapshot.deleteMany({ where: { userId: id } });
      await db.user.delete({ where: { id } });
    }
  });
});
