import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { approvedFixture, PortfolioData, PortfolioModule } from './portfolio.module.js';

const id = 'f2381000-a1d6-49bf-b898-ce3189aea50c';
const target = '11e418ce-19e0-4259-9800-42d5d2b8a34a';
const fixture = {
  catalogue: [id, target].map((embeddingId, i) => ({
    embeddingId,
    mediaId: embeddingId,
    mediaType: i ? ('TV' as const) : ('MOVIE' as const),
    title: i ? 'Second' : 'First',
    genres: ['Drama'],
    year: 2000,
    overview: 'Sample',
    embedding: [1, 2],
    contentHash: 'private',
    notes: 'private',
    libraryStatus: 'private',
  })),
  points: [id, target].map((embeddingId, i) => ({ embeddingId, x: i * 1000000, y: 0 })),
  assignments: [
    { embeddingId: id, clusterId: null },
    { embeddingId: target, clusterId: 1 },
  ],
  clusters: [{ clusterId: 1, label: 'Drama', description: 'Group', size: 1, internal: 'private' }],
  neighbours: { [id]: [{ embeddingId: target, score: 0.8, rank: 1, internal: 'private' }] },
  fictionalFavourites: [id],
  similarPicks: [{ sourceId: id, embeddingId: target, internal: 'private' }],
};

describe('isolated portfolio API', () => {
  let app: INestApplication;
  let base: string;
  beforeAll(async () => {
    app = await NestFactory.create(PortfolioModule.register(new PortfolioData(fixture)), {
      logger: false,
    });
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }),
    );
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });
  afterAll(async () => {
    await app.close();
  });

  it('rejects unknown bytes before parsing', () => {
    expect(() => approvedFixture(Buffer.from('wrong'))).toThrow('Unapproved portfolio fixture');
  });

  it('only returns projected fields, including nested data', async () => {
    for (const path of [
      '/portfolio',
      '/universe/clusters',
      '/universe/items',
      '/universe/item/' + id + '/neighbours',
    ]) {
      const response = await fetch(base + path);
      expect(response.status).toBe(200);
      expect(await response.text()).not.toMatch(/private|libraryStatus|contentHash|"embedding"/);
    }
  });

  it('supports pinned versions, filters, viewports, noise and pagination', async () => {
    const { version } = await (await fetch(base + '/universe/clusters')).json();
    const request = (query: string): Promise<Response> => fetch(base + '/universe/items?' + query);
    const filtered = await request(
      'version=' + version + '&genre=drama&mediaType=tv&q=SEC&bbox=1,0,2,1',
    );
    expect(await filtered.json()).toMatchObject({ total: 1, items: [{ id: target, x: 1 }] });
    expect(await (await request('cluster=0')).json()).toMatchObject({ total: 1, items: [{ id }] });
    expect(await (await request('limit=1&page=2')).json()).toMatchObject({
      total: 2,
      items: [{ id: target }],
    });
    expect((await request('version=' + id)).status).toBe(404);
    for (const query of ['bbox=1,2,0,0', 'limit=501', 'includeLibrary=true'])
      expect((await request(query)).status).toBe(400);
  });

  it('does not register personal reads or writes', async () => {
    for (const path of [
      '/library',
      '/recommendations',
      '/export/json',
      '/profile/taste',
      '/health',
    ])
      expect((await fetch(base + path)).status).toBe(404);
    for (const path of ['/portfolio', '/library', '/recommendations/generate', '/import/json'])
      expect((await fetch(base + path, { method: 'POST' })).status).toBe(404);
  });
});
