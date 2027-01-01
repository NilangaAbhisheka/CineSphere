import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  IngestMovieResult,
  IngestTvShowResult,
  TmdbMovieSearchResult,
  TmdbSearchResponse,
  TmdbTvSearchResult,
} from '@cinesphere/shared';
import { TmdbHttpClient } from './tmdb-http.client.js';
import { feedPath, ONGOING_TV_STATUSES } from './catalogue-discovery.js';
import type { SyncLease } from './catalogue-sync.repository.js';
import { TmdbMapper } from './tmdb.mapper.js';
import { CatalogueRepository, CatalogueSyncResult } from './catalogue.repository.js';
import {
  RawTmdbSearchResponse,
  TmdbMovieDetailsResponse,
  TmdbSeasonDetailsResponse,
  TmdbTvShowDetailsResponse,
} from './tmdb.types.js';

@Injectable()
export class TmdbService {
  private readonly logger = new Logger(TmdbService.name);

  constructor(
    private readonly httpClient: TmdbHttpClient,
    private readonly catalogueRepo: CatalogueRepository,
  ) {}

  private movieDetails(tmdbId: number): Promise<TmdbMovieDetailsResponse> {
    return this.httpClient.get<TmdbMovieDetailsResponse>(`/movie/${tmdbId}`, {
      append_to_response: 'credits,keywords',
    });
  }

  private tvDetails(tmdbId: number): Promise<TmdbTvShowDetailsResponse> {
    return this.httpClient.get<TmdbTvShowDetailsResponse>(`/tv/${tmdbId}`, {
      append_to_response: 'aggregate_credits,credits,keywords',
    });
  }

  // A missing appended response must not erase existing relationships.
  public async syncCandidate(
    media: 'movie' | 'tv',
    tmdbId: number,
    lease: SyncLease,
    daily?: { ongoing: boolean; maintain: () => Promise<void> },
  ): Promise<CatalogueSyncResult> {
    if (media === 'movie') {
      const raw = await this.movieDetails(tmdbId);
      if (
        raw.id !== tmdbId ||
        !raw.title?.trim() ||
        raw.overview === undefined ||
        !Array.isArray(raw.genres) ||
        !Array.isArray(raw.keywords?.keywords) ||
        !Array.isArray(raw.credits?.cast)
      ) {
        throw new Error('Incomplete or mismatched TMDB movie response');
      }
      return this.catalogueRepo.syncHeader(TmdbMapper.mapMovie(raw), lease);
    }
    const raw = await this.tvDetails(tmdbId);
    if (
      raw.id !== tmdbId ||
      !raw.name?.trim() ||
      (daily?.ongoing && !raw.status?.trim()) ||
      raw.overview === undefined ||
      !Array.isArray(raw.genres) ||
      !Array.isArray(raw.keywords?.results) ||
      !Array.isArray(raw.aggregate_credits?.cast)
    ) {
      throw new Error('Incomplete or mismatched TMDB TV response');
    }
    const mapped = TmdbMapper.mapTvShow(raw);
    const result = await this.catalogueRepo.syncHeader(mapped, lease);
    if (
      !daily ||
      result.outcome === 'protected' ||
      (!daily.ongoing && !ONGOING_TV_STATUSES.includes(mapped.status ?? ''))
    )
      return result;
    if (!Array.isArray(raw.seasons)) return { ...result, partialTv: true };

    const counts = await this.catalogueRepo.seasonCounts(result.id);
    const numbers = raw.seasons.map((s) => s.season_number);
    if (
      numbers.some((n) => !Number.isInteger(n) || n < 0) ||
      new Set(numbers).size !== numbers.length
    )
      return { ...result, partialTv: true };
    const latest = Math.max(0, ...numbers);
    let incomplete =
      raw.number_of_seasons != null &&
      numbers.filter((n) => n > 0).length !== raw.number_of_seasons;
    for (const season of raw.seasons) {
      const number = season.season_number;
      if (!Number.isSafeInteger(season.id) || !season.id || season.id < 1) {
        incomplete = true;
        continue;
      }
      // Refresh the latest season even if only air dates or titles changed.
      if (number !== latest && counts.has(number) && counts.get(number) === season.episode_count)
        continue;
      await daily.maintain();
      try {
        const received = await this.ingestTvSeason(result.id, tmdbId, number, {
          lease,
          seasonId: season.id,
          expectedEpisodes: season.episode_count,
          existingEpisodes: counts.get(number) ?? 0,
        });
        if (season.episode_count != null && received !== season.episode_count) incomplete = true;
      } catch {
        incomplete = true;
        await daily.maintain();
      }
    }
    return incomplete ? { ...result, partialTv: true } : result;
  }

  public async ingestMovie(tmdbId: number): Promise<IngestMovieResult> {
    this.logger.log('Fetching TMDB movie...');

    let rawMovie: TmdbMovieDetailsResponse;
    try {
      rawMovie = await this.movieDetails(tmdbId);
    } catch (err: unknown) {
      const error = err as Error;
      if (error.message?.includes('404')) {
        throw new NotFoundException(`Movie with TMDB ID ${tmdbId} was not found on TMDB.`);
      }
      throw error;
    }

    const mapped = TmdbMapper.mapMovie(rawMovie);
    const { id, syncedAt } = await this.catalogueRepo.saveMovie(mapped);

    this.logger.log('Successfully ingested movie.');

    return {
      id,
      tmdbId: mapped.tmdbId,
      title: mapped.title,
      genresCount: mapped.genres.length,
      keywordsCount: mapped.keywords.length,
      castCount: mapped.cast.length,
      syncedAt,
    };
  }

  public async ingestTvShow(tmdbId: number): Promise<IngestTvShowResult> {
    this.logger.log('Fetching TMDB TV show...');

    let rawShow: TmdbTvShowDetailsResponse;
    try {
      rawShow = await this.tvDetails(tmdbId);
    } catch (err: unknown) {
      const error = err as Error;
      if (error.message?.includes('404')) {
        throw new NotFoundException(`TV show with TMDB ID ${tmdbId} was not found on TMDB.`);
      }
      throw error;
    }

    const mappedShow = TmdbMapper.mapTvShow(rawShow);
    const { id: showId, syncedAt } = await this.catalogueRepo.saveTvShowHeader(mappedShow);

    let totalEpisodes = 0;
    let seasonsSaved = 0;

    // Ingest each season and its episodes in isolated transactions
    for (const s of mappedShow.seasons) {
      try {
        totalEpisodes += await this.ingestTvSeason(showId, tmdbId, s.seasonNumber);
        seasonsSaved++;
      } catch {
        this.logger.warn('Could not fetch or persist a season.');
      }
    }

    this.logger.log(
      `Successfully ingested TV show -> ${seasonsSaved}/${mappedShow.seasons.length} seasons, ${totalEpisodes} episodes`,
    );

    const isPartial = seasonsSaved < mappedShow.seasons.length;

    return {
      id: showId,
      tmdbId: mappedShow.tmdbId,
      name: mappedShow.name,
      seasonsCount: seasonsSaved,
      episodesCount: totalEpisodes,
      genresCount: mappedShow.genres.length,
      keywordsCount: mappedShow.keywords.length,
      castCount: mappedShow.cast.length,
      syncedAt,
      isPartial,
    };
  }

  public async ingestTvSeason(
    showId: string,
    tmdbId: number,
    seasonNumber: number,
    sync?: {
      lease: SyncLease;
      seasonId: number;
      expectedEpisodes?: number | null;
      existingEpisodes: number;
    },
  ): Promise<number> {
    const raw = await this.httpClient.get<TmdbSeasonDetailsResponse>(
      `/tv/${tmdbId}/season/${seasonNumber}`,
    );
    if (raw.season_number !== seasonNumber) throw new Error('TMDB returned a different season.');
    if (
      sync &&
      (raw.id !== sync.seasonId ||
        !Array.isArray(raw.episodes) ||
        raw.episodes.some(
          (ep) =>
            !Number.isSafeInteger(ep.id) ||
            !ep.id ||
            ep.id < 1 ||
            !Number.isInteger(ep.episode_number) ||
            ep.episode_number < 1,
        ) ||
        new Set(raw.episodes.map((ep) => ep.episode_number)).size !== raw.episodes.length ||
        new Set(raw.episodes.map((ep) => ep.id)).size !== raw.episodes.length)
    )
      throw new Error('Incomplete or mismatched TMDB season response');
    // TMDB's series summary can lag the season endpoint in either direction.
    // Keep a discrepancy pending and only add unambiguous new episodes.
    const appendOnly =
      sync?.expectedEpisodes != null && raw.episodes.length !== sync.expectedEpisodes;
    if (sync && appendOnly && raw.episodes.length <= sync.existingEpisodes)
      throw new Error('Inconsistent TMDB episode count');
    const { episodeCount } = await this.catalogueRepo.saveSeasonAndEpisodes(
      showId,
      TmdbMapper.mapSeason(raw),
      sync ? { lease: sync.lease, tmdbId, appendOnly } : undefined,
    );
    return episodeCount;
  }

  public async searchMovies(
    query: string,
    page: number = 1,
    includeAdult: boolean = false,
    year?: number,
    primaryReleaseYear?: number,
  ): Promise<TmdbSearchResponse<TmdbMovieSearchResult>> {
    this.logger.log(`Searching TMDB movies, page=${page}...`);

    const params: Record<string, string | number | boolean | undefined> = {
      query,
      page,
      include_adult: includeAdult,
    };

    if (year !== undefined) {
      params.year = year;
    }
    if (primaryReleaseYear !== undefined) {
      params.primary_release_year = primaryReleaseYear;
    }

    const raw = await this.httpClient.get<RawTmdbSearchResponse<TmdbMovieSearchResult>>(
      '/search/movie',
      params,
    );

    return {
      page: raw.page ?? page,
      totalPages: raw.total_pages ?? 0,
      totalResults: raw.total_results ?? 0,
      results: raw.results ?? [],
    };
  }

  public async searchTvShows(
    query: string,
    page: number = 1,
    includeAdult: boolean = false,
    firstAirDateYear?: number,
  ): Promise<TmdbSearchResponse<TmdbTvSearchResult>> {
    this.logger.log(`Searching TMDB TV shows, page=${page}...`);

    const params: Record<string, string | number | boolean | undefined> = {
      query,
      page,
      include_adult: includeAdult,
    };

    if (firstAirDateYear !== undefined) {
      params.first_air_date_year = firstAirDateYear;
    }

    const raw = await this.httpClient.get<RawTmdbSearchResponse<TmdbTvSearchResult>>(
      '/search/tv',
      params,
    );

    return {
      page: raw.page ?? page,
      totalPages: raw.total_pages ?? 0,
      totalResults: raw.total_results ?? 0,
      results: raw.results ?? [],
    };
  }

  public async getTrendingMovies(
    timeWindow: 'day' | 'week' = 'day',
    page: number = 1,
  ): Promise<TmdbSearchResponse<TmdbMovieSearchResult>> {
    this.logger.log(`Fetching TMDB trending movies (${timeWindow}), page=${page}...`);

    const raw = await this.httpClient.get<RawTmdbSearchResponse<TmdbMovieSearchResult>>(
      feedPath('movie', 'trending', timeWindow),
      { page },
    );

    return {
      page: raw.page ?? page,
      totalPages: raw.total_pages ?? 0,
      totalResults: raw.total_results ?? 0,
      results: raw.results ?? [],
    };
  }

  public async getTrendingTvShows(
    timeWindow: 'day' | 'week' = 'day',
    page: number = 1,
  ): Promise<TmdbSearchResponse<TmdbTvSearchResult>> {
    this.logger.log(`Fetching TMDB trending TV shows (${timeWindow}), page=${page}...`);

    const raw = await this.httpClient.get<RawTmdbSearchResponse<TmdbTvSearchResult>>(
      feedPath('tv', 'trending', timeWindow),
      { page },
    );

    return {
      page: raw.page ?? page,
      totalPages: raw.total_pages ?? 0,
      totalResults: raw.total_results ?? 0,
      results: raw.results ?? [],
    };
  }

  public async getPopularMovies(
    page: number = 1,
  ): Promise<TmdbSearchResponse<TmdbMovieSearchResult>> {
    this.logger.log(`Fetching TMDB popular movies, page=${page}...`);

    const raw = await this.httpClient.get<RawTmdbSearchResponse<TmdbMovieSearchResult>>(
      feedPath('movie', 'popular'),
      { page },
    );

    return {
      page: raw.page ?? page,
      totalPages: raw.total_pages ?? 0,
      totalResults: raw.total_results ?? 0,
      results: raw.results ?? [],
    };
  }

  public async getPopularTvShows(
    page: number = 1,
  ): Promise<TmdbSearchResponse<TmdbTvSearchResult>> {
    this.logger.log(`Fetching TMDB popular TV shows, page=${page}...`);

    const raw = await this.httpClient.get<RawTmdbSearchResponse<TmdbTvSearchResult>>(
      feedPath('tv', 'popular'),
      { page },
    );

    return {
      page: raw.page ?? page,
      totalPages: raw.total_pages ?? 0,
      totalResults: raw.total_results ?? 0,
      results: raw.results ?? [],
    };
  }
}
