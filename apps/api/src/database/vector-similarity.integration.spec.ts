import { randomUUID } from 'node:crypto';
import * as clustering from '../scripts/evaluate-clustering.js';
import { publishClusters } from '../scripts/persist-clustering.js';
import { ConfigService } from '@nestjs/config';
import { CandidateService } from '../library/candidate.service.js';
import { PreferenceService } from '../library/preference.service.js';
import { ScoringService } from '../library/scoring.service.js';
import { RecommendationsService } from '../recommendations/recommendations.service.js';
import { SingleUserBootstrap } from './single-user-bootstrap.js';
import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL_NAME,
  EMBEDDING_MODEL_VERSION,
  EmbeddingInput,
  DiscoveryCategory,
} from '@cinesphere/shared';
import { contentHash } from '../embeddings/canonical-text.js';
import { PipelineTrackingService } from '../observability/pipeline-tracking.service.js';
import { refreshSimilarities } from '../scripts/refresh-similarities.js';
import { PrismaService } from './prisma.service.js';
import { VectorRepository } from './vector.repository.js';

describe('exact pgvector similarity', () => {
  const url = process.env.CINESPHERE_E2E_DATABASE_URL || process.env.DATABASE_URL;
  if (!url || new URL(url).pathname !== '/cinesphere_test')
    throw new Error('Requires cinesphere_test');
  const db = new PrismaService();
  const repository = new VectorRepository(db);
  const movies: string[] = [];
  const shows: string[] = [];
  let tmdbId = 960000000 + Math.floor(Math.random() * 1000000);

  beforeAll(async () => {
    const [row] = await db.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
    expect(row.db).toBe('cinesphere_test');
    expect(await db.mediaEmbedding.count({ where: { lifecycleStage: 'ACTIVE' } })).toBe(0);
    expect(await db.$queryRaw`SELECT 1 FROM media_similarities LIMIT 1`).toEqual([]);
  });

  afterEach(async () => {
    await db.movie.deleteMany({ where: { id: { in: movies.splice(0) } } });
    await db.tvShow.deleteMany({ where: { id: { in: shows.splice(0) } } });
  });
  afterAll(async () => db.$disconnect());

  async function fixture(
    mediaType: EmbeddingInput['mediaType'],
    x: number,
    y: number,
    options: {
      id?: string;
      provenance?: EmbeddingInput['provenance'];
      overview?: string;
      stale?: boolean;
      revision?: number;
      hash?: string;
      version?: string;
      stage?: string;
      gem?: boolean;
      genre?: { tmdbId: number; name: string };
    } = {},
  ): Promise<string> {
    const id = options.id ?? randomUUID();
    const title = 'Similarity fixture';
    const overview = options.overview ?? 'Synthetic geometry';
    const provenance = options.provenance ?? 'TMDB';
    const data = {
      id,
      tmdbId: ++tmdbId,
      overview,
      provenance,
      ...(options.gem && { voteAverage: 8, voteCount: 250, popularity: 12 }),
      ...(options.genre && { genres: { connect: { tmdbId: options.genre.tmdbId } } }),
    };
    if (mediaType === 'MOVIE') {
      await db.movie.create({ data: { ...data, title } });
      movies.push(id);
    } else {
      await db.tvShow.create({ data: { ...data, name: title } });
      shows.push(id);
    }
    const revision = options.genre
      ? (mediaType === 'MOVIE'
          ? await db.movie.findUniqueOrThrow({ where: { id } })
          : await db.tvShow.findUniqueOrThrow({ where: { id } })
        ).metadataRevision
      : 0;
    const hash = contentHash({
      mediaType,
      mediaId: id,
      metadataRevision: revision,
      title,
      overview,
      provenance,
      genres: options.genre ? [options.genre.name] : [],
      keywords: [],
      cast: [],
      originalTitle: null,
      tagline: null,
      year: null,
    });
    const vector = JSON.stringify([x, y, ...Array(EMBEDDING_DIMENSIONS - 2).fill(0)]);
    await db.$executeRaw`INSERT INTO media_embeddings
      (movie_id,tv_show_id,embedding,model_name,model_version,dimensions,content_hash,
       metadata_revision,lifecycle_stage,status,embedding_stale,generated_at)
      VALUES (${mediaType === 'MOVIE' ? id : null}::uuid,${mediaType === 'TV' ? id : null}::uuid,
        ${vector}::vector,${EMBEDDING_MODEL_NAME},${options.version ?? EMBEDDING_MODEL_VERSION},
        ${EMBEDDING_DIMENSIONS},${options.hash ?? hash},${options.revision ?? revision},
        ${options.stage ?? 'ACTIVE'},'COMPLETED',${options.stale ?? false},clock_timestamp())`;
    return id;
  }

  it('publishes complete versioned G assignments atomically on the isolated target', async () => {
    for (let i = 0; i < 30; i++)
      await fixture(i % 2 ? 'TV' : 'MOVIE', i < 15 ? 1 : 0, i < 15 ? 0 : 1);
    const identity = await db.checkConnection();
    const oid = String(identity.databaseOid);
    const system = String(identity.systemIdentifier);
    const snapshot = () => repository.clusteringSnapshot(oid, system, 'cinesphere_test');
    const first = await snapshot();
    let digest = 'a'.repeat(64);
    const worker = jest.spyOn(clustering, 'fit').mockImplementation((_, items, size, samples) => {
      expect([size, samples]).toEqual([5, 2]);
      const lines = [
        {
          type: 'cluster',
          clusterId: 1,
          label: 'one',
          description: 'fixture',
          size: 5,
          representativeIds: items.slice(0, 5).map((x) => x.embeddingId),
        },
        ...items.map(({ embeddingId }, i) => ({
          type: 'assignment',
          embeddingId,
          clusterId: i < 5 ? 1 : null,
          noise: i >= 5,
          strength: i < 5 ? 0.9 : 0,
        })),
        {
          type: 'summary',
          config: clustering.header(items.length, size, samples),
          inputSha256: digest,
          sklearnVersion: 'fixture',
          numpyVersion: 'fixture',
          metric: 'euclidean',
          selection: 'eom',
          clusterCount: 1,
          noiseCount: items.length - 5,
          minSize: 5,
          medianSize: 5,
          maxSize: 5,
        },
      ];
      return clustering.reconcile(
        lines.map((x) => JSON.stringify(x)).join('\n'),
        items,
        size,
        samples,
      );
    });
    const publish = (expected = digest) =>
      publishClusters(db, 'cinesphere_test', oid, system, 'fixture', expected);
    const ids: string[] = [];
    const where = { inputSha256: { in: [digest, 'b'.repeat(64)] } };
    try {
      await expect(publish('0'.repeat(64))).rejects.toThrow('CLUSTER_DIGEST_MISMATCH');
      const saved = await publish();
      ids.push(saved.runId);
      expect(saved).toMatchObject({ groupCount: 1, itemCount: 30, noiseCount: 25 });
      const runId = saved.runId;
      const read = () =>
        db.clusterVersion.findUniqueOrThrow({
          where: { runId },
          include: { clusters: true, assignments: { orderBy: { embeddingId: 'asc' } }, run: true },
        });
      const original = await read();
      expect(original.run).toMatchObject({
        recordsRead: 30,
        recordsInserted: 30,
        status: 'SUCCEEDED',
      });
      expect(original.clusters[0].representativeIds).toEqual(
        first.slice(0, 5).map((i) => i.embeddingId),
      );
      expect(original.assignments.map((a) => a.embeddingId)).toEqual(
        first.map((i) => i.embeddingId),
      );
      expect(
        original.assignments.filter((a) => a.clusterNumber === null && a.strength === 0),
      ).toHaveLength(25);
      await expect(publish()).rejects.toMatchObject({ code: 'P2002' });
      await fixture('MOVIE', 1, 0);
      await expect(repository.withCurrentClusterInput(first, async () => true)).rejects.toThrow(
        'STALE_CLUSTER_INPUT',
      );
      digest = 'b'.repeat(64);
      const finish = jest
        .spyOn(PipelineTrackingService.prototype, 'completeRun')
        .mockRejectedValueOnce(new Error('rollback'));
      await expect(publish()).rejects.toThrow('rollback');
      finish.mockRestore();
      expect(await db.clusterVersion.count({ where })).toBe(1);
      const second = await publish();
      ids.push(second.runId);
      expect(second.itemCount).toBe(31);
      expect(await read()).toEqual(original);
      await expect(
        db.clusterAssignment.update({
          where: { runId_embeddingId: { runId, embeddingId: first[0].embeddingId } },
          data: { clusterNumber: 2 },
        }),
      ).rejects.toMatchObject({ code: 'P2003' });
    } finally {
      worker.mockRestore();
      const runId = { in: ids };
      await db.clusterAssignment.deleteMany({ where: { runId } });
      await db.cluster.deleteMany({ where: { runId } });
      await db.clusterVersion.deleteMany({ where: { runId } });
    }
  });

  const stored = async (): Promise<unknown[]> => db.$queryRaw`
    SELECT source_id AS source, target_id AS target, rank, cosine_similarity AS score
    FROM media_similarities ORDER BY source_id, rank`;

  async function expectExactCache(): Promise<void> {
    const batch = await repository.computeSimilarityBatch();
    expect(batch.nextAfter).toBeNull();
    expect(await stored()).toEqual(
      batch.results.flatMap(({ source, neighbours }) =>
        neighbours.map((n) => ({
          source: source.embeddingId,
          target: n.target.embeddingId,
          rank: n.rank,
          score: n.cosineSimilarity,
        })),
      ),
    );
  }

  it('guards the CLI target and commits cache changes only with successful telemetry', async () => {
    const identity = await db.checkConnection();
    expect(identity.connected).toBe(true);
    const args = [
      '--refresh',
      'cinesphere_test',
      String(identity.databaseOid),
      String(identity.systemIdentifier),
    ];
    const start = jest.spyOn(PipelineTrackingService.prototype, 'startRun');
    const complete = jest.spyOn(PipelineTrackingService.prototype, 'completeRun');
    try {
      await expect(refreshSimilarities([])).rejects.toThrow('INVALID_REFRESH_ARGUMENTS');
      await expect(refreshSimilarities([...args.slice(0, 3), args[3] + '0'])).rejects.toThrow(
        'REFRESH_TARGET_MISMATCH',
      );
      expect(start).not.toHaveBeenCalled();
      await fixture('MOVIE', 1, 0);
      await fixture('TV', 0, 1);
      start.mockResolvedValueOnce(null);
      await expect(refreshSimilarities(args)).rejects.toThrow('REFRESH_TRACKING_UNAVAILABLE');
      expect(await stored()).toEqual([]);
      complete.mockRejectedValueOnce(new Error('sensitive error details'));
      await expect(refreshSimilarities(args)).rejects.toThrow('SIMILARITY_REFRESH_FAILED');
      expect(await stored()).toEqual([]);
      const failedId = await start.mock.results[1].value;
      const failed = await db.pipelineRun.findUniqueOrThrow({ where: { id: failedId } });
      expect(failed).toMatchObject({ status: 'FAILED', errorCode: 'SIMILARITY_REFRESH_FAILED' });
      expect(failed.errorSummary).not.toContain('sensitive');
      const first = await refreshSimilarities(args);
      await expectExactCache();
      expect(await db.pipelineRun.findUniqueOrThrow({ where: { id: first.runId } })).toMatchObject({
        pipelineName: 'refresh_similarities',
        triggerType: 'CLI',
        status: 'SUCCEEDED',
        recordsRead: 2,
        recordsUpdated: 2,
        recordsSkipped: 0,
        metadata: { recomputedSources: 2, rerankedSources: 0, removedEdges: 0 },
      });
      const replay = await refreshSimilarities(args);
      expect(await db.pipelineRun.findUniqueOrThrow({ where: { id: replay.runId } })).toMatchObject(
        {
          status: 'SUCCEEDED',
          recordsRead: 2,
          recordsUpdated: 0,
          recordsSkipped: 2,
        },
      );
    } finally {
      const runs = start.mock.results.map((r) => r.value as Promise<string | null>);
      start.mockRestore();
      complete.mockRestore();
      const ids = (await Promise.all(runs)).filter((id): id is string => id !== null);
      await db.pipelineRun.deleteMany({
        where: { id: { in: ids }, pipelineName: 'refresh_similarities' },
      });
    }
  });

  it('persists exact lists, reranks reverse neighbours on insertion and refills on staleness', async () => {
    await fixture('MOVIE', 1, 0);
    for (let i = 0; i < 20; i++) await fixture('TV', 0, 1);
    expect(await repository.refreshSimilarities()).toMatchObject({ recomputed: 21, replaced: 21 });
    await expectExactCache();
    expect(await repository.refreshSimilarities()).toEqual({
      eligibleCount: 21,
      recomputed: 0,
      reranked: 0,
      replaced: 0,
      removedEdges: 0,
    });
    const added = await fixture('TV', 0.8, 0.6);
    expect(await repository.refreshSimilarities()).toMatchObject({
      recomputed: 1,
      reranked: 21,
      replaced: 22,
    });
    await expectExactCache();
    await db.tvShow.update({ where: { id: added }, data: { overview: 'Edited' } });
    expect(await repository.refreshSimilarities()).toMatchObject({
      eligibleCount: 21,
      recomputed: 21,
      removedEdges: 41,
    });
    await expectExactCache();
  });

  it('rolls back a rejected replacement and can resume from committed lists', async () => {
    await fixture('MOVIE', 1, 0);
    await fixture('TV', -1, 0);
    await repository.refreshSimilarities();
    const before = await stored();
    await fixture('TV', 0, 1);
    const invalid = jest.spyOn(repository, 'distanceToSimilarity').mockReturnValueOnce(2);
    try {
      await expect(repository.refreshSimilarities()).rejects.toMatchObject({
        code: 'P2010',
        meta: { code: '23514' },
      });
    } finally {
      invalid.mockRestore();
    }
    expect(await stored()).toEqual(before);
    await repository.refreshSimilarities();
    await expectExactCache();
  });

  it('clears invalid endpoints even when the eligible pool becomes empty', async () => {
    const id = await fixture('MOVIE', 1, 0);
    await repository.refreshSimilarities();
    expect(await stored()).toEqual([]);
    await fixture('TV', -1, 0, { id });
    await repository.refreshSimilarities();
    expect(await stored()).toHaveLength(2);
    await db.movie.update({ where: { id }, data: { overview: 'Changed' } });
    await db.tvShow.update({ where: { id }, data: { overview: 'Changed' } });
    expect(await repository.refreshSimilarities()).toMatchObject({
      eligibleCount: 0,
      removedEdges: 2,
    });
    expect(await stored()).toEqual([]);
  });

  it('defaults to 20 distinct neighbours per source and resolves ties identically across runs', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 22; i++) ids.push(await fixture('MOVIE', 1, 0));
    ids.sort();
    const first = await repository.computeSimilarityBatch();
    expect(first.results).toHaveLength(22);
    for (const { source, neighbours } of first.results) {
      expect(neighbours.map((n) => n.target.mediaId)).toEqual(
        ids.filter((id) => id !== source.mediaId).slice(0, 20),
      );
    }
    expect(await repository.computeSimilarityBatch()).toEqual(first);
  });

  it('handles zero or one eligible title without manufacturing pairs', async () => {
    expect(await repository.computeSimilarityBatch()).toEqual({
      eligibleCount: 0,
      nextAfter: null,
      results: [],
    });
    const id = await fixture('MOVIE', 1, 0);
    expect(await repository.computeSimilarityBatch()).toMatchObject({
      eligibleCount: 1,
      nextAfter: null,
      results: [{ source: { mediaId: id }, neighbours: [] }],
    });
  });

  it('ranks across types, excludes self, breaks ties by stable identity and pages without overlap', async () => {
    const id = await fixture('MOVIE', 1, 0);
    await fixture('TV', 1, 0, { id });
    const tied = [await fixture('MOVIE', 0.8, 0.6), await fixture('MOVIE', 0.8, 0.6)].sort();
    const orthogonal = await fixture('TV', 0, 1);
    const opposite = await fixture('MOVIE', -1, 0);
    const all = await repository.computeSimilarityBatch();
    expect(all.eligibleCount).toBe(6);
    const source = all.results.find(
      (r) => r.source.mediaType === 'MOVIE' && r.source.mediaId === id,
    )!;
    expect(source.neighbours.map((n) => n.target.mediaId)).toEqual([
      id,
      ...tied,
      orthogonal,
      opposite,
    ]);
    expect(source.neighbours[0].target.mediaType).toBe('TV');
    expect(source.neighbours.map((n) => n.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(source.neighbours.map((n) => n.cosineSimilarity)).toEqual([
      1,
      expect.closeTo(0.8),
      expect.closeTo(0.8),
      0,
      -1,
    ]);
    const first = await repository.computeSimilarityBatch(null, 3, 2);
    expect(first.nextAfter).toBe(first.results[2].source.embeddingId);
    const second = await repository.computeSimilarityBatch(first.nextAfter, 3, 2);
    expect(second.nextAfter).toBeNull();
    expect([...first.results, ...second.results]).toEqual(
      all.results.map((r) => ({ ...r, neighbours: r.neighbours.slice(0, 2) })),
    );
  });

  it('excludes the user library before limiting exact cross-media profile matches', async () => {
    const user = await db.user.create({ data: {} });
    try {
      const watched = await fixture('MOVIE', 1, 0);
      const planned = await fixture('TV', 1, 0);
      const dropped = await fixture('MOVIE', 1, 0);
      const movie = await fixture('MOVIE', 0.8, 0.6);
      const show = await fixture('TV', 0.8, 0.6, { id: watched });
      const closer = await fixture('TV', 1, 0);
      await fixture('MOVIE', 1, 0, { stale: true });
      await fixture('TV', 1, 0, { provenance: 'UNKNOWN' });
      await db.userLibraryEntry.createMany({
        data: [
          {
            userId: user.id,
            mediaType: 'MOVIE',
            movieId: watched,
            status: 'COMPLETED',
            personalRating: 9,
          },
          { userId: user.id, mediaType: 'TV', tvShowId: planned, status: 'PLAN_TO_WATCH' },
          { userId: user.id, mediaType: 'MOVIE', movieId: dropped, status: 'DROPPED' },
        ],
      });
      const records = await repository.embeddings.preferenceSnapshot(user.id);
      expect(records).toHaveLength(3);
      const positive = records.find((r) => r.rating === 9)!.embedding;
      const pool = (take: number) => repository.preferenceCandidates(user.id, positive, take);
      const all = await pool(100);
      expect(all.map((r) => r.title.mediaId)).toEqual([closer, movie, show]);
      expect(all.map((r) => r.cosineSimilarity)).toEqual([
        1,
        expect.closeTo(0.8),
        expect.closeTo(0.8),
      ]);
      expect(await pool(2)).toEqual(all.slice(0, 2));
      await db.userLibraryEntry.create({
        data: { userId: user.id, mediaType: 'TV', tvShowId: closer, status: 'WATCHING' },
      });
      expect(await pool(2)).toEqual(all.slice(1));
      expect(await stored()).toEqual([]);
    } finally {
      await db.user.delete({ where: { id: user.id } });
    }
  });

  it('publishes a ranked batch with telemetry and reads it back without retaining fixture history', async () => {
    const user = await db.user.create({ data: {} });
    try {
      const source = await fixture('MOVIE', 1, 0);
      const first = await fixture('TV', 1, 0);
      const second = await fixture('MOVIE', 0, 1);
      await fixture('TV', 1, 0, { stale: true });
      await db.userLibraryEntry.create({
        data: {
          userId: user.id,
          mediaType: 'MOVIE',
          movieId: source,
          status: 'COMPLETED',
          personalRating: 9,
        },
      });
      const owner = { getUserId: () => user.id } as SingleUserBootstrap;
      const [record] = await repository.embeddings.preferenceSnapshot(user.id);
      const candidates = new CandidateService(
        { current: async () => ({ positive: record.embedding }) } as unknown as PreferenceService,
        repository,
        owner,
      );
      const config = new ConfigService();
      const scoring = new ScoringService(candidates, repository, owner, config);
      const rollback = new Error('ROLLBACK_GENERATION');
      await expect(
        db.$transaction(
          async (tx) => {
            // Immutable history cannot be deleted. Bind publication and telemetry to this
            // rollback-only transaction while ranking reads the committed synthetic fixtures.
            const client = {
              recommendationBatch: tx.recommendationBatch,
              recommendationRecord: tx.recommendationRecord,
              $transaction: (publish: (transaction: typeof tx) => Promise<unknown>) => publish(tx),
            } as unknown as PrismaService;
            const tracker = new PipelineTrackingService(tx as unknown as PrismaService);
            const start = jest.spyOn(tracker, 'startRun');
            const service = new RecommendationsService(
              client,
              owner,
              scoring,
              repository,
              tracker,
              config,
            );
            const batch = await service.generate({ diversityMode: 'balanced', limit: 2 });
            expect(batch).toMatchObject({
              status: 'READY',
              diversityMode: 'balanced',
              items: [
                { rank: 1, mediaId: first, mediaType: 'tv' },
                { rank: 2, mediaId: second, mediaType: 'movie' },
              ],
            });
            expect(batch.items[0].score.totalScore).toBeGreaterThan(
              batch.items[1].score.totalScore,
            );
            expect(await service.current()).toEqual(batch);
            const runId = await start.mock.results[0].value;
            expect(await tx.pipelineRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({
              pipelineName: 'generate_recommendations',
              status: 'SUCCEEDED',
              recordsRead: 2,
              recordsInserted: 2,
              recordsSkipped: 0,
            });
            throw rollback;
          },
          { isolationLevel: 'RepeatableRead', timeout: 15000 },
        ),
      ).rejects.toBe(rollback);
      expect(await db.recommendationBatch.count({ where: { userId: user.id } })).toBe(0);
    } finally {
      await db.user.delete({ where: { id: user.id } });
    }
  });

  it('scores current candidates against recent viewing and recommendation history without writes', async () => {
    const user = await db.user.create({ data: {} });
    try {
      const source = await fixture('MOVIE', 1, 0);
      const close = await fixture('TV', 0.8, 0.6);
      const different = await fixture('MOVIE', 0, 1);
      const entry = await db.userLibraryEntry.create({
        data: {
          userId: user.id,
          mediaType: 'MOVIE',
          movieId: source,
          status: 'COMPLETED',
          personalRating: 9,
        },
      });
      const owner = { getUserId: () => user.id } as SingleUserBootstrap;
      const [record] = await repository.embeddings.preferenceSnapshot(user.id);
      const candidates = new CandidateService(
        { current: async () => ({ positive: record.embedding }) } as unknown as PreferenceService,
        repository,
        owner,
      );
      const config = new ConfigService({
        RECOMMENDATION_WEIGHTS: '{"S":0,"P":0,"M":0,"Q":0,"N":1}',
      });
      const scoring = new ScoringService(candidates, repository, owner, config);
      const old = new Date(Date.now() - 31 * 86400000);
      await db.viewingEvent.create({ data: { libraryEntryId: entry.id, watchedAt: old } });
      const initial = await scoring.rank();
      expect(initial.candidates.map((c) => c.title.mediaId)).toEqual([close, different]);
      expect(initial.candidates.map((c) => c.score.noveltyScore)).toEqual([0.5, 0.5]);
      await db.viewingEvent.create({ data: { libraryEntryId: entry.id, watchedAt: new Date() } });
      const ranked = await scoring.rank();
      expect(ranked.candidates.map((c) => c.title.mediaId)).toEqual([different, close]);
      expect(ranked.candidates.map((c) => c.score.totalScore)).toEqual([1, expect.closeTo(0.2)]);
      const repeat = await scoring.rank({
        recentRecommendations: [{ mediaType: 'MOVIE', mediaId: different }],
      });
      expect(repeat.candidates.find((c) => c.title.mediaId === different)?.score.noveltyScore).toBe(
        0,
      );
      expect(await stored()).toEqual([]);
      const previous = await candidates.generate();
      await db.tvShow.update({
        where: { id: close },
        data: { overview: 'Changed after retrieval' },
      });
      await expect(
        repository.scoringSnapshot(user.id, previous.candidates, old, new Date(), []),
      ).rejects.toThrow('STALE_CANDIDATE_POOL');
    } finally {
      await db.user.delete({ where: { id: user.id } });
    }
  });

  it('keeps discovery lists distinct, eligible and deterministic even with sparse matches', async () => {
    const user = await db.user.create({ data: {} });
    const genre = await db.genre.create({ data: { tmdbId: ++tmdbId, name: 'Synthetic genre' } });
    try {
      const anchor = await fixture('MOVIE', 1, 0, { genre, gem: true });
      await db.userLibraryEntry.create({
        data: {
          userId: user.id,
          mediaType: 'MOVIE',
          movieId: anchor,
          status: 'COMPLETED',
          personalRating: 9,
        },
      });
      const movie = await fixture('MOVIE', 0.8, 0.6);
      const show = await fixture('TV', 0.8, 0.6);
      const gem = await fixture('TV', 1, 0, { gem: true });
      const surprise = await fixture('MOVIE', 0.5, Math.sqrt(0.75), { genre });
      await fixture('TV', 0.5, Math.sqrt(0.75));
      await fixture('MOVIE', 1, 0, { stale: true });
      await fixture('TV', 1, 0, { provenance: 'UNKNOWN' });
      const owner = { getUserId: () => user.id } as SingleUserBootstrap;
      const [record] = await repository.embeddings.preferenceSnapshot(user.id);
      const preferences = {
        current: async () => ({ positive: record.embedding }),
      } as unknown as PreferenceService;
      const scoring = new ScoringService(
        new CandidateService(preferences, repository, owner),
        repository,
        owner,
        new ConfigService(),
      );
      const ids = async (category: DiscoveryCategory): Promise<string[]> =>
        (
          await scoring.rank({ category, diversity: { mode: 'balanced', limit: 10 } })
        ).candidates.map((c) => c.title.mediaId);
      expect(await ids('hidden_gems')).toEqual([gem]);
      expect(await ids('unexpected_discoveries')).toEqual([surprise]);
      expect(await ids('similar_to_favourites')).toEqual([movie, show]);
      expect(await ids('similar_to_favourites')).toEqual([movie, show]);
      await db.tvShow.update({ where: { id: gem }, data: { voteCount: 0 } });
      expect(await ids('hidden_gems')).toEqual([]);
    } finally {
      await db.user.delete({ where: { id: user.id } });
      await db.genre.delete({ where: { tmdbId: genre.tmdbId } });
    }
  });

  it('diversifies across media using current vectors without changing relevance scores', async () => {
    const user = await db.user.create({ data: {} });
    try {
      const first = await fixture('MOVIE', 0.8, 0.6);
      const copy = await fixture('TV', 0.79, Math.sqrt(1 - 0.79 ** 2));
      const alternative = await fixture('MOVIE', 0.7, -Math.sqrt(0.51));
      const owner = { getUserId: () => user.id } as SingleUserBootstrap;
      const preferences = {
        current: async () => ({ positive: [1, ...Array<number>(767).fill(0)] }),
      } as unknown as PreferenceService;
      const scoring = new ScoringService(
        new CandidateService(preferences, repository, owner),
        repository,
        owner,
        new ConfigService({ RECOMMENDATION_WEIGHTS: '{"S":1,"P":0,"M":0,"Q":0,"N":0}' }),
      );
      const safe = await scoring.rank({ diversity: { mode: 'safe', limit: 2 } });
      const balanced = await scoring.rank({ diversity: { mode: 'balanced', limit: 2 } });
      expect(safe.candidates.map((c) => c.title.mediaId)).toEqual([first, copy, alternative]);
      expect(balanced.candidates.map((c) => c.title.mediaId)).toEqual([first, alternative, copy]);
      expect(balanced.candidates[1].score.totalScore).toBeCloseTo(0.7);
    } finally {
      await db.user.delete({ where: { id: user.id } });
    }
  });

  it('filters both sides by current canonical input, provenance, revision, model and lifecycle', async () => {
    const movie = await fixture('MOVIE', 1, 0);
    const show = await fixture('TV', 0, 1);
    await fixture('MOVIE', 1, 0, { provenance: 'UNKNOWN' });
    await fixture('TV', 1, 0, { provenance: 'SYNTHETIC' });
    await fixture('MOVIE', 1, 0, { overview: '  ' });
    await fixture('MOVIE', 1, 0, { stale: true });
    await fixture('TV', 1, 0, { revision: 1 });
    await fixture('MOVIE', 1, 0, { hash: '0'.repeat(64) });
    await fixture('TV', 1, 0, { version: 'different' });
    await fixture('MOVIE', 1, 0, { stage: 'STAGED' });
    await fixture('TV', 1, 0, { stage: 'HISTORICAL' });
    const batch = await repository.computeSimilarityBatch();
    expect(batch.eligibleCount).toBe(2);
    expect(batch.results.map((r) => r.neighbours[0].target.mediaId).sort()).toEqual(
      [movie, show].sort(),
    );
    await db.tvShow.update({ where: { id: show }, data: { overview: 'Changed' } });
    expect(await repository.computeSimilarityBatch()).toMatchObject({
      eligibleCount: 1,
      results: [{ source: { mediaId: movie }, neighbours: [] }],
    });
  });
});
