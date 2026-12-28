import { contentHash } from '../embeddings/canonical-text.js';
import {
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
