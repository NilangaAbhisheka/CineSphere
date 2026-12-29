import { contentHash } from '../embeddings/canonical-text.js';
import { PrismaService } from './prisma.service.js';
import {
  VectorEmbeddingRepository,
  validateAttemptOutput,
  validateGeneratedEmbedding,
} from './vector-embedding.repository.js';
import type { EmbeddingInput, EmbeddingOutput } from '@cinesphere/shared';
const input: EmbeddingInput = {
  mediaId: '12345678-1234-4234-8234-123456789abc',
  mediaType: 'MOVIE',
  metadataRevision: 1,
  provenance: 'TMDB',
  title: 'Title',
  originalTitle: null,
  year: 2020,
  genres: [],
  cast: [],
  keywords: [],
  overview: 'Plot',
  tagline: null,
};
function output(): EmbeddingOutput {
  return {
    runId: input.mediaId,
    mediaId: input.mediaId,
    mediaType: 'MOVIE',
    metadataRevision: 1,
    modelName: 'sentence-transformers/all-mpnet-base-v2',
    modelVersion: '9a3225965996d404b775526de6dbfe85d3368642',
    dimension: 768,
    contentHash: contentHash(input),
    generatedAt: new Date().toISOString(),
    status: 'COMPLETED',
    embedding: [1, ...new Array<number>(767).fill(0)],
    error: null,
  };
}
describe('preference snapshot', () => {
  it('binds current vectors by title and type, excluding mismatched canonical content', async () => {
    const id = input.mediaId;
    const row = {
      id,
      metadataRevision: 1,
      provenance: 'TMDB',
      genres: [],
      keywords: [],
      tagline: null,
      overview: 'Plot',
    };
    const active = {
      metadataRevision: 1,
      contentHash: contentHash({ ...input, cast: ['Alice', 'Éva'] }),
      id: 'movie',
      movieId: id,
      tvShowId: null,
    };
    const readVectors = jest.fn().mockResolvedValue([
      { id: 'show', value: '[0,1]' },
      { id: 'movie', value: '[1,0]' },
    ]);
    const tx = {
      $executeRaw: jest.fn(),
      userLibraryEntry: {
        findMany: jest.fn().mockResolvedValue([
          { movieId: id, tvShowId: null, personalRating: { toNumber: () => 8.5 } },
          { movieId: null, tvShowId: id, personalRating: null },
        ]),
      },
      recommendationFeedback: { findMany: jest.fn().mockResolvedValue([]) },
      embeddingCoordination: {
        findUnique: async () => ({
          activeModelName: output().modelName,
          activeModelVersion: output().modelVersion,
          activeDimensions: 768,
          cutoverInProgress: false,
        }),
      },
      mediaEmbedding: {
        findMany: jest.fn().mockResolvedValue([
          active,
          {
            ...active,
            id: 'show',
            movieId: null,
            tvShowId: id,
            contentHash: contentHash({ ...input, mediaType: 'TV' }),
          },
        ]),
      },
      movie: {
        findMany: async () => [
          { ...row, title: 'Title', originalTitle: null, releaseDate: new Date('2020-01-01') },
        ],
      },
      tvShow: {
        findMany: async () => [
          { ...row, name: 'Title', originalName: null, firstAirDate: new Date('2020-01-01') },
        ],
      },
      $queryRaw: jest.fn((sql: TemplateStringsArray, parent?: { sql: string }) => {
        if (sql.join('').includes('person_credits')) {
          if (parent?.sql === 'c."tvShowId"') return [];
          return [
            { id, name: 'Éva', tmdbId: 2 },
            { id: 'different', name: 'Other', tmdbId: 3 },
            { id, name: 'Alice', tmdbId: 1 },
          ];
        }
        return readVectors();
      }),
    };
    const $transaction = jest.fn(async (read: (client: typeof tx) => Promise<unknown>) => read(tx));
    const repo = new VectorEmbeddingRepository({ $transaction } as unknown as PrismaService);
    const movie = { mediaType: 'MOVIE', mediaId: id, rating: 8.5, embedding: [1, 0] };
    const show = { mediaType: 'TV', mediaId: id, rating: null, embedding: [0, 1] };
    expect(await repo.preferenceSnapshot('owner')).toEqual([movie, show]);
    expect($transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ isolationLevel: 'RepeatableRead' }),
    );
    expect(tx.$executeRaw.mock.calls[0][0][0]).toBe('SET TRANSACTION READ ONLY');
    expect(tx.userLibraryEntry.findMany).toHaveBeenCalledWith({
      where: { userId: 'owner' },
      select: { movieId: true, tvShowId: true, personalRating: true },
    });
    expect(tx.mediaEmbedding.findMany.mock.calls[0][0].where).toMatchObject({
      lifecycleStage: 'ACTIVE',
      status: 'COMPLETED',
      embeddingStale: false,
      OR: [{ movieId: { in: [id] } }, { tvShowId: { in: [id] } }],
    });
    tx.recommendationFeedback.findMany.mockResolvedValueOnce([
      { recommendation: { movieId: id, tvShowId: null }, feedbackType: 'not_my_type' },
      { recommendation: { movieId: null, tvShowId: id }, feedbackType: 'already_watched' },
    ]);
    expect(await repo.preferenceSnapshot('owner')).toEqual([
      { ...movie, feedback: 'not_my_type' },
      { ...show, feedback: 'already_watched' },
    ]);
    tx.userLibraryEntry.findMany.mockResolvedValueOnce([]);
    tx.recommendationFeedback.findMany.mockResolvedValueOnce([
      { recommendation: { movieId: id, tvShowId: null }, feedbackType: 'watched_and_loved' },
      { recommendation: { movieId: null, tvShowId: id }, feedbackType: 'not_my_type' },
    ]);
    expect(await repo.preferenceSnapshot('owner')).toEqual([
      { ...movie, rating: null, feedback: 'watched_and_loved' },
      { ...show, feedback: 'not_my_type' },
    ]);
    active.contentHash = 'outdated';
    expect(await repo.preferenceSnapshot('owner')).toEqual([show]);
    readVectors.mockResolvedValueOnce([]);
    await expect(repo.preferenceSnapshot('owner')).rejects.toThrow('INVALID_PREFERENCE_SNAPSHOT');
  });
});

describe('embedding promotion output boundary', () => {
  it('rejects a hash unrelated to the captured text', () =>
    expect(() =>
      validateGeneratedEmbedding(input, { ...output(), contentHash: 'wrong' }),
    ).toThrow());
  it.each(
    [
      [],
      [NaN, ...Array<number>(767).fill(0)],
      [Infinity, ...Array<number>(767).fill(0)],
      new Array<number>(768).fill(0),
    ].map((vector) => ({ vector })),
  )('rejects invalid vectors', ({ vector }) =>
    expect(() => validateGeneratedEmbedding(input, { ...output(), embedding: vector })).toThrow(),
  );
  it('rejects a different model revision', () =>
    expect(() =>
      validateGeneratedEmbedding(input, { ...output(), modelVersion: 'latest' }),
    ).toThrow());
});

describe('inference attempt boundaries', () => {
  const start = Date.parse('2026-01-01T00:00:00.000Z');
  const attempt = { runId: input.mediaId, startedAtMs: start, finishedAtMs: start + 1000 };
  it.each([
    { mediaType: 'TV' as const },
    { mediaId: 'unexpected' },
    { modelName: 'other' },
    { modelVersion: 'latest' },
    { dimension: 767 },
    { metadataRevision: 2 },
    { contentHash: 'stale' },
  ])('rejects a mismatched candidate or model %j', (change) => {
    expect(() =>
      validateAttemptOutput(
        input,
        { ...output(), ...change, generatedAt: new Date(start).toISOString() },
        attempt,
      ),
    ).toThrow('OUTPUT_IDENTITY_MISMATCH');
  });
  it('rejects failed output with a unit vector', () => {
    expect(() =>
      validateAttemptOutput(
        input,
        {
          ...output(),
          status: 'FAILED',
          error: 'INVALID_VECTOR',
          generatedAt: new Date(start).toISOString(),
        },
        attempt,
      ),
    ).toThrow('INVALID_EMBEDDING_OUTPUT');
  });
  it.each(['COMPLETED', 'FAILED'] as const)(
    'validates %s timestamps and run identity',
    (status) => {
      const result = {
        ...output(),
        status,
        generatedAt: new Date(start).toISOString(),
        ...(status === 'FAILED' ? { embedding: null, error: 'INVALID_VECTOR' } : {}),
      };
      expect(() => validateAttemptOutput(input, result, attempt)).not.toThrow();
      for (const generatedAt of [
        '',
        'invalid',
        new Date(start - 1).toISOString(),
        new Date(start + 1001).toISOString(),
      ]) {
        expect(() => validateAttemptOutput(input, { ...result, generatedAt }, attempt)).toThrow(
          'INVALID_ATTEMPT_TIMESTAMP',
        );
      }
      expect(() => validateAttemptOutput(input, { ...result, runId: 'other' }, attempt)).toThrow(
        'OUTPUT_IDENTITY_MISMATCH',
      );
    },
  );
});
