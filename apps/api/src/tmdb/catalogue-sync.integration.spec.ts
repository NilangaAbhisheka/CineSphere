import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../database/prisma.service.js';
import { PipelineTrackingService } from '../observability/pipeline-tracking.service.js';
import { CatalogueRepository } from './catalogue.repository.js';
import { CatalogueSyncRepository, SyncLease } from './catalogue-sync.repository.js';
import { CatalogueSyncService } from './catalogue-sync.service.js';
import { TmdbHttpClient } from './tmdb-http.client.js';
import { TmdbService } from './tmdb.service.js';

describe('CatalogueSyncService with PostgreSQL', () => {
  const url = process.env.CINESPHERE_E2E_DATABASE_URL || process.env.DATABASE_URL;
  if (!url || new URL(url).pathname !== '/cinesphere_test')
    throw new Error('Requires cinesphere_test');
  const db = new PrismaService();
  const repository = new CatalogueSyncRepository(db);
  const tracking = new PipelineTrackingService(db);
  const http = new TmdbHttpClient(new ConfigService({ TMDB_READ_ACCESS_TOKEN: 'fixture' }));
  const tmdb = new TmdbService(http, new CatalogueRepository(db));
  const sync = new CatalogueSyncService(http, tmdb, repository, tracking);
  const key = 'sync_catalogue_pending_v1';
  const configKeys = [key, 'sync_watermark_movie', 'sync_watermark_tv'];
  const id = 930000000 + Math.floor(Math.random() * 1000000);
  const ids = [id, id + 1];
  const runIds: string[] = [];
  const readRun = (runId: string) => db.pipelineRun.findUniqueOrThrow({ where: { id: runId } });
  const page = (...items: number[]) => ({
    page: 1,
    total_pages: 1,
    total_results: items.length,
    results: items.map((id) => ({ id })),
  });
  const detail = (id: number) => ({
    id,
    title: 'Movie',
    name: 'Show',
    overview: 'Overview',
    genres: [],
    credits: { id, cast: [] },
    aggregate_credits: { id, cast: [] },
    keywords: { id, keywords: [], results: [] },
  });
  let get: jest.SpiedFunction<TmdbHttpClient['get']>;
  let safe = false;

  beforeAll(async () => {
    const [target] = await db.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
    expect(target.db).toBe('cinesphere_test');
    expect(await db.systemConfig.findUnique({ where: { key } })).toBeNull();
    expect(await db.systemConfig.count({ where: { key: { in: configKeys } } })).toBe(0);
    expect(await db.jobLease.findUnique({ where: { leaseName: 'sync_catalogue' } })).toMatchObject({
      status: 'AVAILABLE',
    });
    expect(await db.movie.count({ where: { tmdbId: { in: ids } } })).toBe(0);
    expect(await db.tvShow.count({ where: { tmdbId: { in: ids } } })).toBe(0);
    safe = true;
  });
  beforeEach(() => {
    get = jest.spyOn(http, 'get').mockResolvedValue(page());
    const start = tracking.startRun.bind(tracking);
    jest.spyOn(tracking, 'startRun').mockImplementation(async (input) => {
      const runId = await start(input);
      if (runId) runIds.push(runId);
      return runId;
    });
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    if (!safe) return;
    await db.movie.deleteMany({ where: { tmdbId: { in: ids } } });
    await db.tvShow.deleteMany({ where: { tmdbId: { in: ids } } });
    await db.systemConfig.deleteMany({ where: { key: { in: configKeys } } });
    await db.pipelineRun.deleteMany({ where: { id: { in: runIds.splice(0) } } });
  });
  afterAll(async () => db.$disconnect());

  it('keeps watched episode IDs through a TMDB number swap and rejects an ambiguous replacement', async () => {
    const show = await db.tvShow.create({
      data: { tmdbId: id, name: 'Show', status: 'Returning Series', provenance: 'TMDB' },
    });
    const season = await db.season.create({
      data: { tvShowId: show.id, tmdbId: id, seasonNumber: 1 },
    });
    const watched = await db.episode.create({
      data: { seasonId: season.id, tmdbId: id, episodeNumber: 1 },
    });
    await db.episode.create({ data: { seasonId: season.id, tmdbId: id + 1, episodeNumber: 2 } });
    const user = await db.user.create({ data: { displayName: 'Fixture' } });
    try {
      const entry = await db.userLibraryEntry.create({
        data: { userId: user.id, mediaType: 'TV', tvShowId: show.id, status: 'WATCHING' },
      });
      await db.episodeProgress.create({
        data: { libraryEntryId: entry.id, episodeId: watched.id },
      });
      let ambiguous = true;
      get.mockImplementation(async (path) => {
        if (path === `/tv/${id}`)
          return {
            ...detail(id),
            status: 'Returning Series',
            seasons: [{ id, season_number: 1, episode_count: 3 }],
          };
        if (path === `/tv/${id}/season/1`)
          return {
            id,
            season_number: 1,
            episodes: [
              { id: id + (ambiguous ? 3 : 1), episode_number: 1 },
              { id, episode_number: 2 },
              { id: id + 2, episode_number: 3 },
            ],
          };
        return page();
      });
      expect((await sync.run('SCHEDULED', 1, 'daily')).status).toBe('PARTIAL_SUCCESS');
      expect(await db.episode.findUnique({ where: { id: watched.id } })).toMatchObject({
        episodeNumber: 1,
      });
      ambiguous = false;
      expect((await sync.run('SCHEDULED', 1, 'daily')).status).toBe('SUCCEEDED');
      expect(
        await db.episodeProgress.findFirst({
          where: { libraryEntryId: entry.id },
          include: { episode: true },
        }),
      ).toMatchObject({
        episodeId: watched.id,
        episode: { tmdbId: id, episodeNumber: 2, seasonId: season.id },
      });
      expect(await db.episode.count({ where: { seasonId: season.id } })).toBe(3);
    } finally {
      await db.userLibraryEntry.deleteMany({ where: { userId: user.id } });
      await db.user.delete({ where: { id: user.id } });
    }
  });

  it.each([1, 3])(
    'adds validated details without overwriting existing episodes when the summary reports %i',
    async (count) => {
      const show = await db.tvShow.create({
        data: { tmdbId: id, name: 'Show', status: 'Returning Series', provenance: 'TMDB' },
      });
      const season = await db.season.create({
        data: { tvShowId: show.id, tmdbId: id, seasonNumber: 1 },
      });
      await db.episode.create({
        data: { seasonId: season.id, tmdbId: id, episodeNumber: 1, name: 'Original' },
      });
      get.mockImplementation(async (path) => {
        if (path === `/tv/${id}`)
          return {
            ...detail(id),
            status: 'Returning Series',
            seasons: [{ id, season_number: 1, episode_count: count }],
          };
        if (path === `/tv/${id}/season/1`)
          return {
            id,
            season_number: 1,
            episodes: [
              { id, episode_number: 1, name: 'Different' },
              { id: id + 1, episode_number: 2, name: 'New' },
            ],
          };
        return page();
      });
      expect((await sync.run('SCHEDULED', 1, 'daily')).status).toBe('PARTIAL_SUCCESS');
      expect(
        await db.episode.findMany({
          where: { seasonId: season.id },
          orderBy: { episodeNumber: 'asc' },
          select: { name: true },
        }),
      ).toEqual([{ name: 'Original' }, { name: 'New' }]);
      expect(await repository.pending()).toEqual([
        { media: 'tv', tmdbId: id, refreshSeasons: true },
      ]);
    },
  );

  it('refreshes ongoing shows outside the feeds, preserves IDs and retries a partial finale', async () => {
    const show = await db.tvShow.create({
      data: { tmdbId: id, name: 'Show', status: 'Returning Series', provenance: 'TMDB' },
    });
    const ended = await db.tvShow.create({
      data: { tmdbId: id + 1, name: 'Ended', status: 'Ended', provenance: 'TMDB' },
    });
    const season = await db.season.create({
      data: { tvShowId: show.id, seasonNumber: 1, tmdbId: id },
    });
    const ep = await db.episode.create({
      data: { seasonId: season.id, episodeNumber: 1, tmdbId: id, name: 'Existing' },
    });
    let finale = false;
    let collision = false;
    get.mockImplementation(async (path) => {
      if (path === `/tv/${id}`)
        return {
          ...detail(id),
          status: finale ? 'Ended' : 'Returning Series',
          number_of_seasons: 2,
          number_of_episodes: 3,
          seasons: [
            { id, season_number: 1, episode_count: 2 },
            { id: id + 1, season_number: 2, episode_count: 1 },
          ],
        };
      if (path === `/tv/${id}/season/1`)
        return {
          id,
          season_number: 1,
          episodes: [
            { id, episode_number: 1, name: 'Updated' },
            { id: id + 1, episode_number: 2, name: 'New' },
          ],
        };
      if (path === `/tv/${id}/season/2`)
        return {
          id: id + 1,
          season_number: 2,
          episodes: [
            {
              id: collision ? id + 3 : id + 2,
              episode_number: 1,
              name: finale ? 'Finale' : 'Next',
            },
          ],
        };
      return page();
    });
    expect(await sync.run('SCHEDULED', 1, 'daily')).toMatchObject({ status: 'SUCCEEDED' });
    expect(get.mock.calls.some(([path]) => path === `/tv/${ended.tmdbId}`)).toBe(false);
    expect(await db.episode.findUnique({ where: { id: ep.id } })).toMatchObject({
      name: 'Updated',
    });
    expect(await db.episode.count({ where: { season: { tvShowId: show.id } } })).toBe(3);
    get.mockClear();
    finale = collision = true;
    expect(await sync.run('SCHEDULED', 1, 'daily')).toMatchObject({ status: 'PARTIAL_SUCCESS' });
    expect(get.mock.calls.some(([path]) => path === `/tv/${id}/season/1`)).toBe(false);
    expect(await repository.pending()).toEqual([{ media: 'tv', tmdbId: id, refreshSeasons: true }]);
    expect(await db.episode.findUnique({ where: { tmdbId: id + 2 } })).toMatchObject({
      name: 'Next',
    });
    collision = false;
    expect(await sync.run('SCHEDULED', 1, 'daily')).toMatchObject({ status: 'SUCCEEDED' });
    expect(await db.episode.findUnique({ where: { tmdbId: id + 2 } })).toMatchObject({
      name: 'Finale',
    });
    expect(await repository.pending()).toEqual([]);
    expect(await db.season.count({ where: { tvShowId: show.id } })).toBe(2);
  });

  it('checks daily history under the lease and ignores feed-only and failed runs', async () => {
    const due = new Date(0);
    expect(await sync.run('MANUAL')).toMatchObject({ status: 'SUCCEEDED' });
    get.mockRejectedValue(new Error('network failure'));
    expect(await sync.run('SCHEDULED', 1, 'daily', due)).toMatchObject({ status: 'FAILED' });
    expect(await sync.lastDailyStart()).toBeNull();
    get.mockResolvedValue(page());
    expect(await sync.run('SCHEDULED', 1, 'daily', due)).toMatchObject({ status: 'SUCCEEDED' });
    const completed = await readRun(runIds[2]);
    expect(completed).toMatchObject({
      triggerType: 'SCHEDULED',
      metadata: { completionScope: 'daily' },
    });
    expect(await sync.lastDailyStart()).toEqual(completed.startedAt);
    get.mockClear();
    expect(await sync.run('SCHEDULED', 1, 'daily', completed.startedAt)).toEqual({
      status: 'UP_TO_DATE',
    });
    expect(get).not.toHaveBeenCalled();
    expect(runIds).toHaveLength(3);
    expect(await db.jobLease.findUnique({ where: { leaseName: 'sync_catalogue' } })).toMatchObject({
      status: 'AVAILABLE',
    });
  });

  it('refuses overlap, deduplicates across feeds and reports inserts, updates and skips', async () => {
    let title = 'Original';
    get.mockImplementation(async (path) => {
      if (path === '/trending/movie/day')
        expect(await sync.run('MANUAL')).toEqual({ status: 'BUSY' });
      if (path === `/movie/${id}`) return { ...detail(id), title };
      if (path === `/tv/${id}`) return detail(id);
      return page(id);
    });
    const first = await sync.run('SCHEDULED');
    expect(first).toMatchObject({
      status: 'SUCCEEDED',
      counters: { recordsInserted: 2, recordsRead: 2 },
    });
    expect(runIds).toHaveLength(1);
    expect(await readRun(runIds[0])).toMatchObject({
      pipelineName: 'sync_catalogue',
      triggerType: 'SCHEDULED',
      status: 'SUCCEEDED',
      recordsInserted: 2,
      metadata: { pagesProcessed: 4, duplicateCount: 2 },
      completedAt: expect.any(Date),
    });
    title = 'Changed';
    expect(await sync.run('MANUAL')).toMatchObject({
      status: 'SUCCEEDED',
      counters: { recordsUpdated: 1, recordsSkipped: 1 },
    });
    expect(await readRun(runIds[1])).toMatchObject({ metadata: { unchangedCount: 1 } });
  });

  it('retains successes and retries failed IDs even after they leave the feed', async () => {
    get.mockImplementation(async (path) => {
      if (path === '/trending/movie/day') return page(...ids);
      if (path === `/movie/${id}`) throw new Error('private details');
      if (path === `/movie/${id + 1}`) return detail(id + 1);
      if (path === '/tv/popular') throw new Error('private page failure');
      return page();
    });
    const result = await sync.run('MANUAL');
    expect(result).toMatchObject({
      status: 'PARTIAL_SUCCESS',
      counters: { recordsRead: 2, recordsInserted: 1, recordsRejected: 1 },
      failedPages: [{ media: 'tv', feed: 'popular', page: 1, reason: 'request' }],
      failedCandidates: [{ media: 'movie', tmdbId: id }],
    });
    expect(await readRun(runIds[0])).toMatchObject({
      status: 'PARTIAL_SUCCESS',
      metadata: { pagesFailed: 1, unresolvedCount: 1 },
    });
    expect(await repository.pending()).toEqual([{ media: 'movie', tmdbId: id }]);
    get.mockImplementation(async (path) => (path === `/movie/${id}` ? detail(id) : page()));
    expect(await sync.run('SCHEDULED')).toMatchObject({
      status: 'SUCCEEDED',
      counters: { recordsRead: 1, recordsInserted: 1 },
    });
    expect(await repository.pending()).toEqual([]);
    expect(await readRun(runIds[1])).toMatchObject({ metadata: { retryCount: 1 } });
  });

  it('retains the checkpoint if terminal telemetry fails and replays committed titles as unchanged', async () => {
    get.mockImplementation(async (path) => {
      if (path === '/trending/movie/day') return page(id);
      return path === `/movie/${id}` ? detail(id) : page();
    });
    jest.spyOn(tracking, 'completeRun').mockRejectedValueOnce(new Error('terminal failure'));
    await expect(sync.run('MANUAL')).rejects.toThrow('CATALOGUE_SYNC_ABORTED');
    expect(await repository.pending()).toEqual([{ media: 'movie', tmdbId: id }]);
    expect(await readRun(runIds[0])).toMatchObject({ status: 'FAILED', recordsInserted: 1 });
    expect(await sync.run('MANUAL')).toMatchObject({
      status: 'SUCCEEDED',
      counters: { recordsSkipped: 1, recordsInserted: 0 },
    });
    expect(await repository.pending()).toEqual([]);
  });

  it('resumes a failed release page independently of TV and deduplicates trending hits', async () => {
    const [row] = await db.$queryRaw<{ day: string }[]>`
      SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date - 1,'YYYY-MM-DD') AS day`;
    let fail = true;
    get.mockImplementation(async (path, params) => {
      if (path === '/trending/movie/day') return page(id);
      if (path === '/discover/movie') {
        if (params?.page === 1) return { ...page(id), total_pages: 2, total_results: 2 };
        if (fail) throw new Error('interrupted');
        return { ...page(id + 1), page: 2, total_pages: 2, total_results: 2 };
      }
      if (path === '/discover/tv') return page(id);
      if (path === `/movie/${id + 1}`) return detail(id + 1);
      if (path === `/movie/${id}` || path === `/tv/${id}`) return detail(id);
      return page();
    });
    expect(await sync.run('SCHEDULED', 2, 'daily')).toMatchObject({
      status: 'PARTIAL_SUCCESS',
      counters: { recordsRead: 2, recordsInserted: 2 },
      failedPages: [{ media: 'movie', feed: 'releases', page: 2, reason: 'request' }],
    });
    expect(get).toHaveBeenCalledWith(
      '/discover/movie',
      expect.objectContaining({
        'primary_release_date.gte': row.day,
        'primary_release_date.lte': row.day,
        page: 1,
      }),
    );
    expect(get).toHaveBeenCalledWith(
      '/discover/tv',
      expect.objectContaining({
        'first_air_date.gte': row.day,
        'first_air_date.lte': row.day,
        page: 1,
      }),
    );
    fail = false;
    get.mockClear();
    expect(await sync.run('MANUAL', 2, 'daily')).toMatchObject({
      status: 'SUCCEEDED',
      counters: { recordsInserted: 1, recordsSkipped: 1 },
    });
    expect(get.mock.calls.filter(([path]) => path.startsWith('/discover/'))).toEqual([
      [
        '/discover/movie',
        expect.objectContaining({ page: 2, 'primary_release_date.gte': row.day }),
      ],
    ]);
  });

  it('bounds release catch-up and reports remaining days even when a day has no titles', async () => {
    const [row] = await db.$queryRaw<{ day: string }[]>`
      SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date - 2,'YYYY-MM-DD') AS day`;
    await db.systemConfig.create({
      data: { key: 'sync_watermark_movie', value: JSON.stringify({ day: row.day, page: 1 }) },
    });
    expect(await sync.run('SCHEDULED', 1, 'daily')).toMatchObject({ status: 'PARTIAL_SUCCESS' });
    expect(await readRun(runIds[0])).toMatchObject({
      metadata: { reconciliationStatus: 'RELEASE_BACKLOG', pagesProcessed: 6, pagesFailed: 0 },
    });
    expect(await sync.run('SCHEDULED', 1, 'daily', new Date(0))).toEqual({ status: 'UP_TO_DATE' });
    expect(runIds).toHaveLength(1);
    expect(await sync.run('MANUAL', 1, 'daily')).toMatchObject({ status: 'SUCCEEDED' });
    expect(await readRun(runIds[1])).toMatchObject({ metadata: { pagesProcessed: 5 } });
  });

  it('never reports a failed sweep as an empty success', async () => {
    get.mockRejectedValue(new Error('private failure'));
    expect(await sync.run('MANUAL')).toMatchObject({ status: 'FAILED' });
    const row = await readRun(runIds[0]);
    expect(row).toMatchObject({
      status: 'FAILED',
      errorCode: 'CATALOGUE_SYNC_FAILED',
      metadata: { pagesFailed: 4 },
    });
    expect(JSON.stringify(row)).not.toContain('private');
  });

  it('fences a stale worker inside persistence and preserves the replacement lease and checkpoint', async () => {
    let replacement: SyncLease | null = null;
    get.mockImplementation(async (path) => {
      if (path === '/trending/movie/day') return page(id);
      if (path !== `/movie/${id}`) return page();
      await db.jobLease.update({
        where: { leaseName: 'sync_catalogue' },
        data: { expiresAt: new Date(0) },
      });
      replacement = await repository.acquire();
      return detail(id);
    });
    try {
      await expect(sync.run('MANUAL')).rejects.toThrow('CATALOGUE_SYNC_ABORTED');
      expect(await db.movie.findUnique({ where: { tmdbId: id } })).toBeNull();
      expect(await readRun(runIds[0])).toMatchObject({ status: 'FAILED' });
      expect(await repository.pending()).toEqual([{ media: 'movie', tmdbId: id }]);
      expect(replacement).not.toBeNull();
      await repository.renew(replacement!);
    } finally {
      if (replacement) await repository.release(replacement);
    }
  });
});
