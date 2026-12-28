import { ConfigService } from '@nestjs/config';
import { discoverCatalogueCandidates, feedPath } from './catalogue-discovery.js';
import { TmdbHttpClient } from './tmdb-http.client.js';

describe('bounded TMDB catalogue discovery', () => {
  let client: TmdbHttpClient;
  let fetchMock: jest.SpiedFunction<typeof fetch>;
  const empty = { page: 1, total_pages: 0, total_results: 0, results: [] };
  const page = (ids: number[], current = 1, pages = 1): Response =>
    Response.json({
      page: current,
      total_pages: pages,
      total_results: pages * ids.length,
      results: ids.map((id) => ({ id })),
    });

  beforeEach(() => {
    jest.useFakeTimers();
    client = new TmdbHttpClient(
      new ConfigService({ TMDB_BASE_URL: 'https://tmdb.invalid', TMDB_READ_ACCESS_TOKEN: 'test' }),
    );
    fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async () => Response.json(empty));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('bounds paging, stops short feeds and deduplicates within each media type in first-seen order', async () => {
    fetchMock
      .mockResolvedValueOnce(page([9, 3], 1, 3))
      .mockResolvedValueOnce(page([3, 2], 2, 3))
      .mockResolvedValueOnce(page([9, 4]))
      .mockResolvedValueOnce(page([3]))
      .mockResolvedValueOnce(page([3, 8]));
    const result = discoverCatalogueCandidates(client, 2);
    await jest.runAllTimersAsync();
    expect(
      fetchMock.mock.calls.map(([url]) => String(url).replace('https://tmdb.invalid', '')),
    ).toEqual([
      '/trending/movie/day?page=1',
      '/trending/movie/day?page=2',
      '/movie/popular?page=1',
      '/trending/tv/day?page=1',
      '/tv/popular?page=1',
    ]);
    expect(await result).toEqual({
      candidates: [
        { media: 'movie', tmdbId: 9 },
        { media: 'movie', tmdbId: 3 },
        { media: 'movie', tmdbId: 2 },
        { media: 'movie', tmdbId: 4 },
        { media: 'tv', tmdbId: 3 },
        { media: 'tv', tmdbId: 8 },
      ],
      pagesRead: 5,
      duplicates: 3,
      invalidRecords: 0,
      failedPages: [],
      complete: true,
    });
    expect(feedPath('movie', 'trending', 'week')).toBe('/trending/movie/week');
  });

  it('uses client Retry-After pacing and accepts valid empty feeds', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { 'Retry-After': '2' } }),
    );
    const result = discoverCatalogueCandidates(client, 2);
    await jest.advanceTimersByTimeAsync(1999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await jest.runAllTimersAsync();
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(await result).toMatchObject({ complete: true, candidates: [], pagesRead: 4 });
  });

  it('keeps successful work after exhausted retries and rediscovers the missing page on a new sweep', async () => {
    fetchMock.mockResolvedValueOnce(page([7], 1, 2));
    for (let i = 0; i < 4; i++)
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    fetchMock.mockResolvedValueOnce(page([8]));
    const first = discoverCatalogueCandidates(client, 2);
    await jest.runAllTimersAsync();
    expect(await first).toMatchObject({
      complete: false,
      candidates: [
        { media: 'movie', tmdbId: 7 },
        { media: 'movie', tmdbId: 8 },
      ],
      failedPages: [{ media: 'movie', feed: 'trending', page: 2, reason: 'request' }],
    });
    fetchMock.mockResolvedValueOnce(page([7], 1, 2)).mockResolvedValueOnce(page([8], 2, 2));
    const second = discoverCatalogueCandidates(client, 2);
    await jest.runAllTimersAsync();
    expect(await second).toMatchObject({ complete: true, candidates: (await first).candidates });
  });

  it('reports malformed pages and records without losing valid candidates', async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(page([1], 2, 2))
      .mockResolvedValueOnce(Response.json({ ...empty, total_results: 8, total_pages: 1 }))
      .mockResolvedValueOnce(
        Response.json({
          page: 1,
          total_pages: 1,
          total_results: 6,
          results: [
            null,
            { id: -1 },
            { id: 2147483648 },
            { id: '3' },
            { id: 3, media_type: 'movie' },
            { id: 4 },
          ],
        }),
      );
    const result = discoverCatalogueCandidates(client, 1);
    await jest.runAllTimersAsync();
    expect(await result).toMatchObject({
      complete: false,
      invalidRecords: 5,
      candidates: [{ media: 'tv', tmdbId: 4 }],
      failedPages: [
        { media: 'movie', feed: 'trending', page: 1, reason: 'payload' },
        { media: 'movie', feed: 'popular', page: 1, reason: 'payload' },
        { media: 'tv', feed: 'trending', page: 1, reason: 'payload' },
      ],
    });
  });

  it.each([0, -1, 1.5, 501, NaN])(
    'rejects an invalid page budget of %s before dispatch',
    async (limit) => {
      await expect(discoverCatalogueCandidates(client, limit)).rejects.toThrow(RangeError);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});
