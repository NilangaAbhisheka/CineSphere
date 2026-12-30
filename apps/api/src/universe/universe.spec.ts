import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../database/prisma.service.js';
import type { SingleUserBootstrap } from '../database/single-user-bootstrap.js';
import type { VectorRepository } from '../database/vector.repository.js';
import { UniverseQuery } from './universe-query.dto.js';
import { UniverseService } from './universe.service.js';

const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
function parse(value: Record<string, unknown>): Promise<UniverseQuery> {
  return pipe.transform(value, {
    type: 'query',
    metatype: UniverseQuery,
  }) as Promise<UniverseQuery>;
}
function fixture(hosted = false) {
  const points = ['old', 'source', 'target'].map((embeddingId, i) => ({
    embeddingId,
    x: i * 1_000_000,
    y: -500000,
    assignment: {
      mediaType: i === 2 ? 'TV' : 'MOVIE',
      mediaId: embeddingId + '-parent',
      metadataRevision: 1,
      contentHash: 'current',
      clusterNumber: i === 2 ? null : 1,
    },
  }));
  const vectors = points.map(({ embeddingId: id, assignment: a }) => ({
    id,
    movieId: a.mediaType === 'MOVIE' ? a.mediaId : null,
    tvShowId: a.mediaType === 'TV' ? a.mediaId : null,
    contentHash: id === 'old' ? 'stale' : 'current',
    metadataRevision: 1,
  }));
  const metadata = { genres: [{ name: 'Drama' }], metadataRevision: 1, posterPath: null };
  const tx = {
    $executeRaw: jest.fn(),
    universeProjection: { findFirst: jest.fn().mockResolvedValue({ clusterRunId: 'map' }) },
    universePoint: { findMany: jest.fn().mockResolvedValue(points) },
    movie: {
      findMany: async () =>
        ['old', 'source'].map((id) => ({ ...metadata, id: id + '-parent', title: id })),
    },
    tvShow: { findMany: async () => [{ ...metadata, id: 'target-parent', name: 'Target' }] },
    userLibraryEntry: {
      findMany: jest.fn().mockResolvedValue([{ movieId: 'source-parent', status: 'WATCHING' }]),
    },
    mediaSimilarity: {
      findMany: jest.fn().mockResolvedValue([
        { targetId: 'old', rank: 1, cosineSimilarity: 0.9 },
        { targetId: 'target', rank: 2, cosineSimilarity: 0.8 },
      ]),
    },
    clusterVersion: {
      findUniqueOrThrow: async () => ({
        noiseCount: 1,
        clusters: [{ number: 1, label: 'Drama', description: 'Drama', size: 2 }],
      }),
    },
  };
  const service = new UniverseService(
    { $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) } as unknown as PrismaService,
    { embeddings: { activeVectors: async () => vectors } } as unknown as VectorRepository,
    { getUserId: () => 'owner' } as SingleUserBootstrap,
    new ConfigService({ HOSTED_MODE: String(hosted) }),
  );
  return { service, tx };
}

describe('Movie Universe', () => {
  it.each([
    { page: '0' },
    { limit: '501' },
    { cluster: '' },
    { mediaType: 'film' },
    { bbox: '1,,2,3' },
    { bbox: '1,2,3,Infinity' },
    { version: 'bad' },
    { extra: true },
    { page: ['1', '2'] },
  ])('rejects invalid input %j', async (value) => {
    await expect(parse(value)).rejects.toMatchObject({ status: 400 });
  });
  it('rejects inverted viewports without a read', async () => {
    const { service, tx } = fixture();
    await expect(service.items(await parse({ bbox: '1,0,0,1' }))).rejects.toMatchObject({
      status: 400,
    });
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });
  it('removes stale points before pagination and overlays only local status', async () => {
    const { service, tx } = fixture();
    const result = await service.items(await parse({ limit: '1' }));
    expect(tx.$executeRaw).toHaveBeenCalledWith(['SET TRANSACTION READ ONLY']);
    expect(result).toMatchObject({
      version: 'map',
      total: 2,
      page: 1,
      items: [{ id: 'source', libraryStatus: 'WATCHING', x: 1, y: -0.5 }],
    });
    expect(tx.universePoint.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { embeddingId: 'asc' } }),
    );
  });
  it('includes boundary points and requests only matching TV noise, without hosted library access', async () => {
    const { service, tx } = fixture(true);
    const result = await service.items(
      await parse({
        bbox: '2,-0.5,2,-0.5',
        cluster: '0',
        mediaType: 'tv',
        genre: 'drama',
        q: 'TAR',
      }),
    );
    expect(result.items).toMatchObject([{ title: 'Target', cluster: null, mediaType: 'tv' }]);
    expect(result.items[0]).not.toHaveProperty('libraryStatus');
    expect(tx.userLibraryEntry.findMany).not.toHaveBeenCalled();
    expect(tx.universePoint.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ assignment: { clusterNumber: null, mediaType: 'TV' } }),
      }),
    );
  });
  it('retains semantic ranks when a cached neighbour is stale', async () => {
    const { service } = fixture();
    expect((await service.neighbours('source')).neighbours).toMatchObject([
      { id: 'target', rank: 2, cosineSimilarity: 0.8 },
    ]);
    await expect(service.neighbours('old')).rejects.toMatchObject({ status: 404 });
  });
  it('returns stable colours and refuses a missing version', async () => {
    const { service, tx } = fixture();
    const legend = await service.clusters();
    expect(legend.clusters[0].colour).not.toEqual(legend.noise.colour);
    expect(await service.clusters()).toEqual(legend);
    tx.universeProjection.findFirst.mockResolvedValue(null);
    await expect(service.clusters('missing')).rejects.toMatchObject({ status: 404 });
  });
});
