import { Logger, NotFoundException } from '@nestjs/common';
import { TmdbService } from './tmdb.service.js';
import { TmdbHttpClient } from './tmdb-http.client.js';
import { CatalogueRepository } from './catalogue.repository.js';
import {
  TmdbMovieDetailsResponse,
  TmdbSeasonDetailsResponse,
  TmdbTvShowDetailsResponse,
} from './tmdb.types.js';

describe('TmdbService', () => {
  let service: TmdbService;
  let httpClient: jest.Mocked<TmdbHttpClient>;
  let catalogueRepo: jest.Mocked<CatalogueRepository>;

  beforeEach(() => {
    httpClient = {
      get: jest.fn(),
    } as unknown as jest.Mocked<TmdbHttpClient>;

    catalogueRepo = {
      syncHeader: jest.fn(),
      seasonCounts: jest.fn(),
      saveMovie: jest.fn(),
      saveTvShowHeader: jest.fn(),
      saveSeasonAndEpisodes: jest.fn(),
    } as unknown as jest.Mocked<CatalogueRepository>;

    service = new TmdbService(httpClient, catalogueRepo);
  });

  afterEach(() => {
    jest.resetAllMocks();
  });

  describe('syncCandidate', () => {
    const lease = { owner: 'test-owner', token: 1n };
    it('refreshes a newly discovered ongoing show and retries incomplete season responses', async () => {
      const daily = { ongoing: false, maintain: jest.fn().mockResolvedValue(undefined) };
      const header = {
        id: 23,
        name: 'Show',
        overview: 'Story',
        status: 'In Production',
        genres: [],
        keywords: { id: 23, results: [] },
        aggregate_credits: { id: 23, cast: [] },
        number_of_seasons: 2,
        seasons: [
          { id: 50, season_number: 1, episode_count: 1 },
          { id: 51, season_number: 2, episode_count: 2 },
        ],
      };
      catalogueRepo.syncHeader.mockResolvedValue({ id: 'show', outcome: 'unchanged' });
      catalogueRepo.seasonCounts.mockResolvedValue(
        new Map([
          [1, 1],
          [2, 2],
        ]),
      );
      httpClient.get.mockResolvedValueOnce(header).mockResolvedValueOnce({
        id: 51,
        season_number: 2,
        episodes: [{ id: 100, episode_number: 1 }],
      });
      expect(await service.syncCandidate('tv', 23, lease, daily)).toMatchObject({
        partialTv: true,
      });
      expect(httpClient.get).toHaveBeenCalledTimes(2);
      expect(httpClient.get).toHaveBeenLastCalledWith('/tv/23/season/2');
      expect(catalogueRepo.saveSeasonAndEpisodes).not.toHaveBeenCalled();
    });
    it.each(['movie', 'tv'] as const)(
      'refreshes a %s header without manual ingestion or season requests',
      async (media) => {
        const base = {
          id: 23,
          overview: 'Description',
          genres: [],
          keywords: { id: 23, keywords: [], results: [] },
        };
        const credits = { id: 23, cast: [{ id: 42, name: 'Actor' }] };
        httpClient.get.mockResolvedValue(
          media === 'movie'
            ? { ...base, title: 'Film', credits }
            : {
                ...base,
                name: 'Show',
                aggregate_credits: credits,
                seasons: [{ season_number: 1 }],
              },
        );
        catalogueRepo.syncHeader.mockResolvedValue({ id: 'existing', outcome: 'unchanged' });
        expect(await service.syncCandidate(media, 23, lease)).toEqual({
          id: 'existing',
          outcome: 'unchanged',
        });
        expect(httpClient.get).toHaveBeenCalledTimes(1);
        expect(httpClient.get).toHaveBeenCalledWith(`/${media}/23`, {
          append_to_response:
            media === 'movie' ? 'credits,keywords' : 'aggregate_credits,credits,keywords',
        });
        expect(catalogueRepo.syncHeader).toHaveBeenCalledWith(
          expect.objectContaining({
            tmdbId: 23,
            cast: [{ tmdbId: 42, name: 'Actor' }],
          }),
          lease,
        );
        expect(catalogueRepo.saveMovie).not.toHaveBeenCalled();
        expect(catalogueRepo.saveTvShowHeader).not.toHaveBeenCalled();
      },
    );

    it('rejects mismatched IDs and missing appended data before persistence', async () => {
      const base = {
        id: 24,
        overview: 'Description',
        genres: [],
        title: 'Film',
        credits: { cast: [] },
        keywords: { keywords: [] },
      };
      httpClient.get
        .mockResolvedValueOnce(base)
        .mockResolvedValueOnce({ ...base, id: 23, credits: undefined })
        .mockResolvedValueOnce({ ...base, id: 23, name: 'Show', keywords: { results: [] } });
      for (const media of ['movie', 'movie', 'tv'] as const) {
        await expect(service.syncCandidate(media, 23, lease)).rejects.toThrow(
          'Incomplete or mismatched',
        );
      }
      expect(catalogueRepo.syncHeader).not.toHaveBeenCalled();
    });
  });

  describe('ingestMovie', () => {
    it('keeps requested title IDs out of movie ingestion logs', async () => {
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
      try {
        httpClient.get.mockRejectedValueOnce(new Error('404'));
        await expect(service.ingestMovie(9999999)).rejects.toThrow(NotFoundException);
        expect(log.mock.calls).toEqual([['Fetching TMDB movie...']]);
      } finally {
        log.mockRestore();
      }
    });
    it('fetches, maps, and persists a movie successfully', async () => {
      const mockMovieResponse: TmdbMovieDetailsResponse = {
        id: 550,
        title: 'Fight Club',
        genres: [{ id: 18, name: 'Drama' }],
        keywords: { id: 550, keywords: [{ id: 825, name: 'support group' }] },
        credits: { id: 550, cast: [{ id: 819, name: 'Edward Norton' }] },
      };

      httpClient.get.mockResolvedValueOnce(mockMovieResponse);
      const mockDate = new Date();
      catalogueRepo.saveMovie.mockResolvedValueOnce({
        id: 'mock-movie-uuid',
        syncedAt: mockDate,
      });

      const result = await service.ingestMovie(550);

      expect(httpClient.get).toHaveBeenCalledWith('/movie/550', {
        append_to_response: 'credits,keywords',
      });
      expect(catalogueRepo.saveMovie).toHaveBeenCalledTimes(1);
      expect(result).toEqual({
        id: 'mock-movie-uuid',
        tmdbId: 550,
        title: 'Fight Club',
        genresCount: 1,
        keywordsCount: 1,
        castCount: 1,
        syncedAt: mockDate,
      });
    });

    it('throws NotFoundException when TMDB returns 404', async () => {
      httpClient.get.mockRejectedValueOnce(new Error('Resource not found on TMDB (HTTP 404)'));

      await expect(service.ingestMovie(9999999)).rejects.toThrow(NotFoundException);
    });
  });

  describe('ingestTvShow', () => {
    it('rejects a mismatched season response before updating the catalogue', async () => {
      httpClient.get.mockResolvedValueOnce({ season_number: 2, episodes: [] });
      await expect(service.ingestTvSeason('show-id', 123, 1)).rejects.toThrow('different season');
      expect(catalogueRepo.saveSeasonAndEpisodes).not.toHaveBeenCalled();
    });

    it('fetches, maps, and persists a TV show and seasons', async () => {
      const mockTvResponse: TmdbTvShowDetailsResponse = {
        id: 1399,
        name: 'Game of Thrones',
        seasons: [{ id: 3624, season_number: 1 }],
        genres: [{ id: 10765, name: 'Sci-Fi & Fantasy' }],
      };

      const mockSeasonResponse: TmdbSeasonDetailsResponse = {
        id: 3624,
        season_number: 1,
        name: 'Season 1',
        episodes: [
          { id: 63056, episode_number: 1, name: 'Winter Is Coming' },
          { id: 63057, episode_number: 2, name: 'The Kingsroad' },
        ],
      };

      httpClient.get
        .mockResolvedValueOnce(mockTvResponse)
        .mockResolvedValueOnce(mockSeasonResponse);

      const mockDate = new Date();
      catalogueRepo.saveTvShowHeader.mockResolvedValueOnce({
        id: 'mock-tv-uuid',
        syncedAt: mockDate,
      });
      catalogueRepo.saveSeasonAndEpisodes.mockResolvedValueOnce({
        seasonId: 'mock-season-uuid',
        episodeCount: 2,
      });

      const result = await service.ingestTvShow(1399);

      expect(httpClient.get).toHaveBeenCalledWith('/tv/1399', {
        append_to_response: 'aggregate_credits,credits,keywords',
      });
      expect(httpClient.get).toHaveBeenCalledWith('/tv/1399/season/1');
      expect(catalogueRepo.saveTvShowHeader).toHaveBeenCalledTimes(1);
      expect(catalogueRepo.saveSeasonAndEpisodes).toHaveBeenCalledTimes(1);
      expect(result).toEqual({
        id: 'mock-tv-uuid',
        tmdbId: 1399,
        name: 'Game of Thrones',
        seasonsCount: 1,
        episodesCount: 2,
        genresCount: 1,
        keywordsCount: 0,
        castCount: 0,
        syncedAt: mockDate,
        isPartial: false,
      });
    });
  });

  describe('searchMovies', () => {
    it('calls TMDB search/movie with proper params and returns paginated result', async () => {
      const mockRawResponse = {
        page: 1,
        total_pages: 5,
        total_results: 100,
        results: [
          {
            id: 27205,
            title: 'Inception',
            release_date: '2010-07-16',
            popularity: 85.5,
          },
        ],
      };

      httpClient.get.mockResolvedValueOnce(mockRawResponse);

      const result = await service.searchMovies('Inception', 1, false, 2010, 2010);

      expect(httpClient.get).toHaveBeenCalledWith('/search/movie', {
        query: 'Inception',
        page: 1,
        include_adult: false,
        year: 2010,
        primary_release_year: 2010,
      });

      expect(result).toEqual({
        page: 1,
        totalPages: 5,
        totalResults: 100,
        results: mockRawResponse.results,
      });
    });

    it('defaults adult filtering to false', async () => {
      httpClient.get.mockResolvedValueOnce({
        page: 1,
        total_pages: 1,
        total_results: 0,
        results: [],
      });

      await service.searchMovies('Avatar');

      expect(httpClient.get).toHaveBeenCalledWith(
        '/search/movie',
        expect.objectContaining({
          query: 'Avatar',
          include_adult: false,
          page: 1,
        }),
      );
    });

    it('propagates TMDB API errors', async () => {
      httpClient.get.mockRejectedValueOnce(new Error('TMDB Network failure'));

      await expect(service.searchMovies('Matrix')).rejects.toThrow('TMDB Network failure');
    });
  });

  describe('searchTvShows', () => {
    it('calls TMDB search/tv with proper params and returns paginated result', async () => {
      const mockRawResponse = {
        page: 2,
        total_pages: 3,
        total_results: 50,
        results: [
          {
            id: 1396,
            name: 'Breaking Bad',
            first_air_date: '2008-01-20',
          },
        ],
      };

      httpClient.get.mockResolvedValueOnce(mockRawResponse);

      const result = await service.searchTvShows('Breaking Bad', 2, false, 2008);

      expect(httpClient.get).toHaveBeenCalledWith('/search/tv', {
        query: 'Breaking Bad',
        page: 2,
        include_adult: false,
        first_air_date_year: 2008,
      });

      expect(result).toEqual({
        page: 2,
        totalPages: 3,
        totalResults: 50,
        results: mockRawResponse.results,
      });
    });

    it('propagates TMDB API errors', async () => {
      httpClient.get.mockRejectedValueOnce(new Error('TMDB Service unavailable'));

      await expect(service.searchTvShows('Dark')).rejects.toThrow('TMDB Service unavailable');
    });
  });

  describe('trending and popular discovery', () => {
    it('fetches trending movies', async () => {
      httpClient.get.mockResolvedValueOnce({
        page: 1,
        total_pages: 5,
        total_results: 100,
        results: [{ id: 1, title: 'Trending Movie' }],
      });

      const result = await service.getTrendingMovies('day', 1);

      expect(httpClient.get).toHaveBeenCalledWith('/trending/movie/day', { page: 1 });
      expect(result.results[0].title).toBe('Trending Movie');
    });

    it('fetches trending TV shows', async () => {
      httpClient.get.mockResolvedValueOnce({
        page: 1,
        total_pages: 5,
        total_results: 100,
        results: [{ id: 2, name: 'Trending TV' }],
      });

      const result = await service.getTrendingTvShows('day', 1);

      expect(httpClient.get).toHaveBeenCalledWith('/trending/tv/day', { page: 1 });
      expect(result.results[0].name).toBe('Trending TV');
    });

    it('fetches popular movies', async () => {
      httpClient.get.mockResolvedValueOnce({
        page: 1,
        total_pages: 10,
        total_results: 200,
        results: [{ id: 3, title: 'Popular Movie' }],
      });

      const result = await service.getPopularMovies(1);

      expect(httpClient.get).toHaveBeenCalledWith('/movie/popular', { page: 1 });
      expect(result.results[0].title).toBe('Popular Movie');
    });

    it('fetches popular TV shows', async () => {
      httpClient.get.mockResolvedValueOnce({
        page: 1,
        total_pages: 10,
        total_results: 200,
        results: [{ id: 4, name: 'Popular TV' }],
      });

      const result = await service.getPopularTvShows(1);

      expect(httpClient.get).toHaveBeenCalledWith('/tv/popular', { page: 1 });
      expect(result.results[0].name).toBe('Popular TV');
    });
  });
});
