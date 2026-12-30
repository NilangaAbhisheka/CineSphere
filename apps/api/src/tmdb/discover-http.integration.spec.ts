import { Logger, Module, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { CatalogueRepository } from './catalogue.repository.js';
import { DiscoverController } from './discover.controller.js';
import { TmdbHttpClient } from './tmdb-http.client.js';
import { TmdbService } from './tmdb.service.js';

// Only the upstream transport is stubbed. No database or live TMDB configuration.
@Module({
  controllers: [DiscoverController],
  providers: [
    TmdbService,
    TmdbHttpClient,
    { provide: CatalogueRepository, useValue: {} },
    {
      provide: ConfigService,
      useValue: {
        get: (key: string) =>
          key === 'TMDB_BASE_URL' ? 'https://tmdb.invalid/3' : 'fixture-token',
      },
    },
  ],
})
class DiscoveryTestModule {}

describe('TMDB search over HTTP', () => {
  const localFetch = global.fetch;
  let app: Awaited<ReturnType<typeof NestFactory.create>>;
  beforeAll(async () => {
    app = await NestFactory.create(DiscoveryTestModule, { logger: false, abortOnError: false });
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.listen(0, '127.0.0.1');
  });
  afterAll(async () => {
    await app?.close();
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });
  async function search(path: string): Promise<Response> {
    return localFetch((await app.getUrl()) + '/api/discover/tmdb/' + path, {
      headers: { connection: 'close' },
    });
  }
  it.each([
    ['movies', 'movie', 'year', 'year'],
    ['tv', 'tv', 'firstAirDateYear', 'first_air_date_year'],
  ])('maps %s filters and keeps search terms out of logs', async (route, kind, year, field) => {
    const logs = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const transport = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(
        Response.json({ page: 2, total_pages: 4, total_results: 61, results: [{ id: 42 }] }),
      );
    const term = 'private-query & + ?';
    const result = await search(
      route +
        '?query=' +
        encodeURIComponent(' ' + term + ' ') +
        '&page=2&includeAdult=false&' +
        year +
        '=2010',
    );
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({
      page: 2,
      totalPages: 4,
      totalResults: 61,
      results: [{ id: 42 }],
    });
    expect(transport).toHaveBeenCalledTimes(1);
    const [input, options] = transport.mock.calls[0];
    const url = new URL(String(input));
    expect(url.origin + url.pathname).toBe('https://tmdb.invalid/3/search/' + kind);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      query: term,
      page: '2',
      include_adult: 'false',
      [field]: '2010',
    });
    expect(options?.headers).toMatchObject({ Authorization: 'Bearer fixture-token' });
    expect(JSON.stringify(logs.mock.calls)).not.toMatch(/private-query|fixture-token/);
  });
  it.each([
    'movies?query=%20',
    'tv?query=X&includeAdult=maybe',
    'movies?query=X&unknown=1',
    'tv?query=X&page=0',
    'movies?query=A&query=B',
  ])('rejects %s before dispatch', async (path) => {
    const upstream = jest
      .spyOn(global, 'fetch')
      .mockRejectedValue(new Error('unexpected dispatch'));
    expect((await search(path)).status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });
});
