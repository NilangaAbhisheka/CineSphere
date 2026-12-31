import { randomUUID } from 'node:crypto';
import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL_NAME,
  EMBEDDING_MODEL_VERSION,
} from '@cinesphere/shared';
import { VectorRepository } from './vector.repository';
import { PrismaService } from './prisma.service';

describe('VectorRepository', () => {
  let repository: VectorRepository;
  let prismaService: jest.Mocked<PrismaService>;

  beforeEach(() => {
    prismaService = {
      $queryRaw: jest.fn(),
    } as unknown as jest.Mocked<PrismaService>;

    repository = new VectorRepository(prismaService);
  });

  it('validates only the ranked prefix and fills gaps without changing distance order', async () => {
    const active = Array.from({ length: 6 }, () => ({
      id: randomUUID(),
      movieId: randomUUID(),
      tvShowId: null,
      metadataRevision: 1,
      contentHash: 'hash',
    }));
    const ranked = [...active].reverse().map(({ id }, i) => ({ id, distance: i / 10 }));
    const tx = {
      recommendationFeedback: { findMany: jest.fn().mockResolvedValue([]) },
      $executeRaw: jest.fn(),
      $queryRaw: jest.fn().mockResolvedValue(ranked),
      embeddingCoordination: {
        findUnique: async () => ({
          activeModelName: EMBEDDING_MODEL_NAME,
          activeModelVersion: EMBEDDING_MODEL_VERSION,
          activeDimensions: EMBEDDING_DIMENSIONS,
          cutoverInProgress: false,
        }),
      },
      mediaEmbedding: { findMany: async () => active },
    };
    const repo = new VectorRepository({
      $transaction: (read: (client: typeof tx) => unknown) => read(tx),
    } as unknown as PrismaService);
    const validate = jest
      .spyOn(repo.embeddings, 'similarityTitles')
      .mockImplementation(async (_, scope) =>
        active
          .filter((r) => scope?.movies.includes(r.movieId) && r !== active[5])
          .map((r) => ({
            mediaType: 'MOVIE' as const,
            mediaId: r.movieId,
            embeddingId: r.id,
            metadataRevision: 1,
            contentHash: r.contentHash,
          })),
      );
    const result = await repo.preferenceCandidates(
      randomUUID(),
      [1, ...Array<number>(767).fill(0)],
      2,
    );
    expect(result.map((r) => r.title.embeddingId)).toEqual([active[4].id, active[3].id]);
    expect(result.map((r) => r.cosineSimilarity)).toEqual([0.9, 0.8]);
    expect(validate.mock.calls.flatMap(([, scope]) => scope!.movies)).toEqual(
      active
        .slice(2)
        .reverse()
        .map((r) => r.movieId),
    );
    tx.recommendationFeedback.findMany.mockResolvedValue([
      { feedbackType: 'already_watched', recommendation: active[4] },
    ]);
    tx.$queryRaw.mockImplementation(async (sql, ids: string[]) =>
      ranked.filter((r) => ids.includes(r.id)),
    );
    expect(
      (await repo.preferenceCandidates(randomUUID(), [1, ...Array<number>(767).fill(0)], 2)).map(
        (r) => r.title.embeddingId,
      ),
    ).toEqual([active[3].id, active[2].id]);
  });

  it('scores unrated feedback once and lets a neutral library rating override praise', async () => {
    const movieId = randomUUID(),
      tvShowId = randomUUID();
    const tx = {
      $executeRaw: jest.fn(),
      userLibraryEntry: {
        findMany: async () => [
          { movieId, tvShowId: null, personalRating: { toNumber: () => 6 }, viewingEvents: [] },
        ],
      },
      recommendationFeedback: {
        findMany: async () => [
          { recommendation: { movieId, tvShowId: null }, feedbackType: 'watched_and_loved' },
          { recommendation: { movieId: null, tvShowId }, feedbackType: 'not_my_type' },
          { recommendation: { movieId: null, tvShowId }, feedbackType: 'watched_and_loved' },
        ],
      },
    };
    const repo = new VectorRepository({
      $transaction: (read: (client: typeof tx) => unknown) => read(tx),
    } as unknown as PrismaService);
    const items = [
      { title: { mediaType: 'MOVIE', mediaId: movieId } },
      { title: { mediaType: 'TV', mediaId: tvShowId } },
    ];
    const current = jest
      .spyOn(repo.embeddings, 'currentMedia')
      .mockResolvedValue(items as Awaited<ReturnType<typeof repo.embeddings.currentMedia>>);
    const snapshot = await repo.scoringSnapshot(randomUUID(), [], new Date(0), new Date(), []);
    expect(current).toHaveBeenCalledWith(tx, expect.objectContaining({ shows: [tvShowId] }));
    expect(snapshot.rated).toEqual([
      { item: items[0], rating: 6 },
      { item: items[1], rating: 4 },
    ]);
  });

  describe('isPgvectorInstalled', () => {
    it('should return installed: true with version when pg_extension returns vector', async () => {
      prismaService.$queryRaw.mockResolvedValueOnce([
        {
          name: 'vector',
          installed_version: '0.8.0',
          comment: 'vector data type and ivfflat and hnsw access methods',
        },
      ]);

      const result = await repository.isPgvectorInstalled();

      expect(result.installed).toBe(true);
      expect(result.version).toBe('0.8.0');
      expect(result.comment).toContain('vector data type');
    });

    it('should return installed: false when pg_extension does not find vector', async () => {
      prismaService.$queryRaw.mockResolvedValueOnce([]);

      const result = await repository.isPgvectorInstalled();

      expect(result.installed).toBe(false);
      expect(result.version).toBeNull();
    });

    it('should handle database errors gracefully without throwing', async () => {
      prismaService.$queryRaw.mockRejectedValueOnce(new Error('Connection terminated'));

      const result = await repository.isPgvectorInstalled();

      expect(result.installed).toBe(false);
      expect(result.comment).toBe('Database query failed');
      expect(JSON.stringify(result)).not.toContain('Connection terminated');
    });
  });

  describe('testVectorCosineSimilarity', () => {
    it('should correctly calculate sample cosine distance and similarity for collinear vectors', async () => {
      // For collinear vectors [1,2,3] <=> [2,4,6], distance is 0.0
      prismaService.$queryRaw.mockResolvedValueOnce([{ distance: 0.0 }]);

      const result = await repository.testVectorCosineSimilarity();

      expect(result.success).toBe(true);
      expect(result.sampleCosineDistance).toBe(0.0);
      expect(result.sampleCosineSimilarity).toBe(1.0);
    });

    it('should return success: false when vector calculation query fails', async () => {
      prismaService.$queryRaw.mockRejectedValueOnce(new Error('Syntax error'));

      const result = await repository.testVectorCosineSimilarity();

      expect(result.success).toBe(false);
      expect(result.sampleCosineDistance).toBe(-1);
    });
  });

  describe('serializeVector', () => {
    it('should serialize valid number array to pgvector literal format', () => {
      const res = repository.serializeVector([0.1, 0.25, -0.75]);
      expect(res.valid).toBe(true);
      expect(res.serialized).toBe('[0.1,0.25,-0.75]');
    });

    it('should reject non-array or empty array', () => {
      expect(repository.serializeVector([]).valid).toBe(false);
      expect(repository.serializeVector(null as unknown as number[]).valid).toBe(false);
    });

    it('should reject arrays containing NaN or Infinity', () => {
      expect(repository.serializeVector([1.0, NaN, 2.0]).valid).toBe(false);
      expect(repository.serializeVector([1.0, Infinity]).valid).toBe(false);
    });

    it('should reject all-zero vectors where cosine similarity is undefined', () => {
      const res = repository.serializeVector([0, 0, 0]);
      expect(res.valid).toBe(false);
      expect(res.error).toContain('all-zero');
    });

    it('should enforce expected dimension when specified', () => {
      expect(repository.serializeVector([1, 2], 3).valid).toBe(false);
      expect(repository.serializeVector([1, 2, 3], 3).valid).toBe(true);
    });
  });

  describe('deserializeVector', () => {
    it('should parse valid vector strings into number arrays', () => {
      const vec = repository.deserializeVector('[0.1, 0.25, -0.75]');
      expect(vec).toEqual([0.1, 0.25, -0.75]);
    });

    it('should return null for invalid, non-string, or malformed inputs', () => {
      expect(repository.deserializeVector(null)).toBeNull();
      expect(repository.deserializeVector('invalid')).toBeNull();
      expect(repository.deserializeVector('[1, abc]')).toBeNull();
    });

    it('should handle empty brackets gracefully', () => {
      expect(repository.deserializeVector('[]')).toEqual([]);
    });
  });

  describe('distanceToSimilarity', () => {
    it('should accurately convert distance to similarity', () => {
      expect(repository.distanceToSimilarity(0)).toBe(1);
      expect(repository.distanceToSimilarity(1)).toBe(0);
      expect(repository.distanceToSimilarity(2)).toBe(-1);
    });

    it('should clamp values to [-1, 1] range', () => {
      expect(repository.distanceToSimilarity(-0.0001)).toBe(1);
      expect(repository.distanceToSimilarity(2.0001)).toBe(-1);
    });

    it('should return 0 for NaN or infinite distances', () => {
      expect(repository.distanceToSimilarity(NaN)).toBe(0);
      expect(repository.distanceToSimilarity(Infinity)).toBe(0);
    });
  });

  it.each([
    ['not-a-uuid', 32, 20],
    [null, 0, 20],
    [null, 129, 20],
    [null, 1.5, 20],
    [null, 32, 0],
    [null, 32, 101],
    [null, 32, NaN],
  ] as const)(
    'rejects invalid similarity bounds before database access (%s, %s, %s)',
    async (after, take, topN) => {
      await expect(repository.computeSimilarityBatch(after, take, topN)).rejects.toThrow(
        'INVALID_SIMILARITY_BATCH',
      );
    },
  );
});
