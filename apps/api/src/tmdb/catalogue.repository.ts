import { isDeepStrictEqual } from 'node:util';
import { Injectable, Logger } from '@nestjs/common';
import { CatalogueProvenance, Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import { renewSyncLease, SyncLease } from './catalogue-sync.repository.js';
import {
  MappedGenre,
  MappedKeyword,
  MappedMovieData,
  MappedPerson,
  MappedSeasonData,
  MappedTvShowData,
} from './tmdb.mapper.js';

export interface CatalogueSyncResult {
  id: string;
  outcome: 'inserted' | 'updated' | 'unchanged' | 'protected';
  partialTv?: boolean;
}

const namedSelection = { select: { tmdbId: true, name: true } } as const;

function bySourceId(rows: MappedGenre[]): Map<number, string> {
  return new Map(rows.map((row) => [row.tmdbId, row.name]));
}

function links(items: MappedGenre[]): { tmdbId: number }[] {
  return items.map(({ tmdbId }) => ({ tmdbId }));
}

function withoutSeasons<T extends Pick<MappedTvShowData, 'seasons'>>({
  seasons: _seasons,
  ...scalars
}: T): Omit<T, 'seasons'> {
  return scalars;
}

export interface MovieFilterOptions {
  query?: string;
  page?: number;
  limit?: number;
  genreId?: number;
  year?: number;
  minRating?: number;
  maxRating?: number;
  language?: string;
  sortBy?: 'popularity' | 'rating' | 'releaseDate' | 'title';
  sortOrder?: 'asc' | 'desc';
}

export interface TvShowFilterOptions {
  query?: string;
  page?: number;
  limit?: number;
  genreId?: number;
  firstAirDateYear?: number;
  minRating?: number;
  maxRating?: number;
  language?: string;
  status?: string;
  sortBy?: 'popularity' | 'rating' | 'firstAirDate' | 'name';
  sortOrder?: 'asc' | 'desc';
}

@Injectable()
export class CatalogueRepository {
  private readonly logger = new Logger(CatalogueRepository.name);

  constructor(private readonly prisma: PrismaService) {}

  public async upsertGenres(genres: MappedGenre[]): Promise<void> {
    for (const g of genres) {
      await this.prisma.genre.upsert({
        where: { tmdbId: g.tmdbId },
        update: { name: g.name },
        create: { tmdbId: g.tmdbId, name: g.name },
      });
    }
  }

  public async upsertKeywords(keywords: MappedKeyword[]): Promise<void> {
    for (const k of keywords) {
      await this.prisma.keyword.upsert({
        where: { tmdbId: k.tmdbId },
        update: { name: k.name },
        create: { tmdbId: k.tmdbId, name: k.name },
      });
    }
  }

  public async upsertPersons(persons: MappedPerson[]): Promise<Map<number, string>> {
    const personIdMap = new Map<number, string>();

    for (const p of persons) {
      const record = await this.prisma.person.upsert({
        where: { tmdbId: p.tmdbId },
        update: { name: p.name },
        create: { tmdbId: p.tmdbId, name: p.name },
        select: { id: true, tmdbId: true },
      });
      personIdMap.set(record.tmdbId, record.id);
    }

    return personIdMap;
  }

  public async saveMovie(data: MappedMovieData): Promise<{ id: string; syncedAt: Date }> {
    return this.ingestHeader(data);
  }

  public async saveTvShowHeader(data: MappedTvShowData): Promise<{ id: string; syncedAt: Date }> {
    return this.ingestHeader(data);
  }

  private async ingestHeader(
    data: MappedMovieData | MappedTvShowData,
  ): Promise<{ id: string; syncedAt: Date }> {
    const syncedAt = new Date();
    const { id } = await this.persistHeader(data, 'manual', syncedAt);
    return { id, syncedAt };
  }

  public async syncHeader(
    data: MappedMovieData | MappedTvShowData,
    lease: SyncLease,
  ): Promise<CatalogueSyncResult> {
    if (!lease) throw new Error('CATALOGUE_LEASE_REQUIRED');
    return this.persistHeader(data, 'discovery', new Date(), lease);
  }

  private async persistHeader(
    data: MappedMovieData | MappedTvShowData,
    mode: 'manual' | 'discovery',
    syncedAt: Date,
    lease?: SyncLease,
  ): Promise<CatalogueSyncResult> {
    const { tmdbId, genres, keywords, cast, ...header } = data;
    const movie = 'title' in header;
    const include = {
      genres: namedSelection,
      keywords: namedSelection,
      personCredits: { select: { id: true, person: namedSelection } },
    };

    return this.prisma.$transaction(
      async (tx) => {
        if (lease) await renewSyncLease(tx, lease);
        // Serialize even the first insert, when there is no parent row to lock yet.
        const namespace = movie ? 0x43534d : 0x435354;
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(${namespace}::int, ${tmdbId}::int)`;
        const current = movie
          ? await tx.movie.findUnique({ where: { tmdbId }, include })
          : await tx.tvShow.findUnique({ where: { tmdbId }, include });
        if (mode === 'discovery' && current && current.provenance !== CatalogueProvenance.TMDB) {
          return { id: current.id, outcome: 'protected' };
        }

        const oldGenres = bySourceId(current?.genres ?? []);
        const oldKeywords = bySourceId(current?.keywords ?? []);
        const oldCast = bySourceId(current?.personCredits.map((c) => c.person) ?? []);
        const changedGenres = genres.filter((g) => oldGenres.get(g.tmdbId) !== g.name);
        const changedKeywords = keywords.filter((k) => oldKeywords.get(k.tmdbId) !== k.name);
        const changedCast = cast.filter((p) => oldCast.get(p.tmdbId) !== p.name);
        const castIds = new Set(cast.map((p) => p.tmdbId));
        const removed = current?.personCredits.filter((c) => !castIds.has(c.person.tmdbId)) ?? [];
        const setGenres =
          genres.length !== oldGenres.size || genres.some((g) => !oldGenres.has(g.tmdbId));
        const setKeywords =
          keywords.length !== oldKeywords.size || keywords.some((k) => !oldKeywords.has(k.tmdbId));

        // TV season details belong to the separate, explicit season ingestion flow.
        const scalars = 'seasons' in header ? withoutSeasons(header) : header;
        if (
          mode === 'discovery' &&
          current &&
          !setGenres &&
          !setKeywords &&
          !changedGenres.length &&
          !changedKeywords.length &&
          !changedCast.length &&
          !removed.length &&
          Object.entries(scalars).every(([key, value]) =>
            isDeepStrictEqual(Reflect.get(current, key), value),
          )
        ) {
          return { id: current.id, outcome: 'unchanged' };
        }

        for (const g of changedGenres) {
          await tx.genre.upsert({
            where: { tmdbId: g.tmdbId },
            update: { name: g.name },
            create: g,
          });
        }
        for (const k of changedKeywords) {
          await tx.keyword.upsert({
            where: { tmdbId: k.tmdbId },
            update: { name: k.name },
            create: k,
          });
        }

        const fields = { ...scalars, syncedAt };
        const select = { id: true };
        let saved: { id: string };
        if (current) {
          // Check provenance again atomically in case an external writer changed it.
          const where = { id: current.id, tmdbId, provenance: current.provenance };
          const provenance =
            mode === 'manual' && current.provenance === CatalogueProvenance.UNKNOWN
              ? CatalogueProvenance.TMDB
              : undefined;
          const update = {
            ...fields,
            provenance,
            genres: setGenres ? { set: links(genres) } : undefined,
            keywords: setKeywords ? { set: links(keywords) } : undefined,
          };
          saved = movie
            ? await tx.movie.update({ where, data: update, select })
            : await tx.tvShow.update({ where, data: update, select });
        } else {
          const create = {
            ...fields,
            tmdbId,
            provenance: CatalogueProvenance.TMDB,
            genres: { connect: links(genres) },
            keywords: { connect: links(keywords) },
          };
          saved =
            'title' in create
              ? await tx.movie.create({ data: create, select })
              : await tx.tvShow.create({ data: create, select });
        }

        // Long-running shows can have thousands of aggregate credits. Keep the
        // title transaction bounded without bypassing revision triggers on renames.
        if (changedCast.length) {
          const names = bySourceId(changedCast);
          await tx.person.createMany({ data: changedCast, skipDuplicates: true });
          const people = await tx.person.findMany({
            where: { tmdbId: { in: [...names.keys()] } },
            select: { id: true, tmdbId: true, name: true },
            orderBy: { tmdbId: 'asc' },
          });
          if (people.length !== names.size) throw new Error('INCOMPLETE_CAST');
          const parent = movie ? { movieId: saved.id } : { tvShowId: saved.id };
          const additions: Prisma.PersonCreditCreateManyInput[] = [];
          for (const person of people) {
            const name = names.get(person.tmdbId)!;
            if (name !== person.name) {
              await tx.person.update({ where: { id: person.id }, data: { name } });
            }
            if (!oldCast.has(person.tmdbId)) additions.push({ ...parent, personId: person.id });
          }
          if (additions.length) await tx.personCredit.createMany({ data: additions });
        }
        if (removed.length) {
          await tx.personCredit.deleteMany({ where: { id: { in: removed.map((c) => c.id) } } });
        }
        return { id: saved.id, outcome: current ? 'updated' : 'inserted' };
      },
      {
        maxWait: 10000,
        timeout: 20000,
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      },
    );
  }

  public async seasonCounts(tvShowId: string): Promise<Map<number, number>> {
    const seasons = await this.prisma.season.findMany({
      where: { tvShowId },
      select: { seasonNumber: true, _count: { select: { episodes: true } } },
    });
    return new Map(seasons.map((s) => [s.seasonNumber, s._count.episodes]));
  }

  public async saveSeasonAndEpisodes(
    tvShowId: string,
    seasonData: MappedSeasonData,
    sync?: { lease: SyncLease; tmdbId: number; appendOnly?: boolean },
  ): Promise<{ seasonId: string; episodeCount: number }> {
    return this.prisma.$transaction(
      async (tx) => {
        if (sync) {
          await renewSyncLease(tx, sync.lease);
          const owners = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM tv_shows WHERE id=${tvShowId}::uuid AND "tmdbId"=${sync.tmdbId}
              AND provenance='TMDB' FOR SHARE`;
          if (owners.length !== 1) throw new Error('TV_SYNC_OWNER_CHANGED');
        }
        // Never reassign a season number to another TMDB record.
        // 1. Upsert season by composite key [tvShowId, seasonNumber]
        const season = await tx.season.upsert({
          where: {
            ...(sync ? { OR: [{ tmdbId: null }, { tmdbId: seasonData.tmdbId }] } : {}),
            tvShowId_seasonNumber: {
              tvShowId,
              seasonNumber: seasonData.seasonNumber,
            },
          },
          update: sync?.appendOnly
            ? {}
            : {
                tmdbId: seasonData.tmdbId,
                name: seasonData.name,
                overview: seasonData.overview,
                posterPath: seasonData.posterPath,
                airDate: seasonData.airDate,
              },
          create: {
            tvShowId,
            seasonNumber: seasonData.seasonNumber,
            tmdbId: seasonData.tmdbId,
            name: seasonData.name,
            overview: seasonData.overview,
            posterPath: seasonData.posterPath,
            airDate: seasonData.airDate,
          },
          select: { id: true },
        });

        // A long-running season may have hundreds of episodes. Insert new rows
        // together and avoid rewriting unchanged rows on every daily pass.
        const existing = new Map(
          (sync
            ? await tx.episode.findMany({
                where: { seasonId: season.id },
                select: {
                  episodeNumber: true,
                  tmdbId: true,
                  name: true,
                  overview: true,
                  airDate: true,
                  runtime: true,
                },
              })
            : []
          ).map((ep) => [ep.episodeNumber, ep]),
        );
        if (sync && !sync.appendOnly && existing.size) {
          // A numbering correction can swap two occupied positions. Require
          // every original ID in the same season, then free the old positions
          // transactionally. UUIDs, TMDB IDs and progress links never change.
          const positions = new Map(seasonData.episodes.map((ep) => [ep.tmdbId, ep.episodeNumber]));
          const moves = [...existing.values()].filter(
            (ep) =>
              ep.tmdbId != null &&
              positions.has(ep.tmdbId) &&
              positions.get(ep.tmdbId) !== ep.episodeNumber,
          );
          if (moves.length) {
            if ([...existing.values()].some((ep) => !ep.tmdbId || !positions.has(ep.tmdbId)))
              throw new Error('AMBIGUOUS_EPISODE_RENUMBERING');
            let temporary = Math.max(...existing.keys(), ...positions.values());
            if (temporary + moves.length > 2147483647) throw new Error('INVALID_EPISODE_NUMBER');
            for (const ep of moves) {
              await tx.episode.update({
                where: { tmdbId: ep.tmdbId!, seasonId: season.id, episodeNumber: ep.episodeNumber },
                data: { episodeNumber: ++temporary },
              });
              existing.delete(ep.episodeNumber);
            }
            for (const ep of moves) {
              const episodeNumber = positions.get(ep.tmdbId)!;
              await tx.episode.update({
                where: { tmdbId: ep.tmdbId!, seasonId: season.id },
                data: { episodeNumber },
              });
              existing.set(episodeNumber, { ...ep, episodeNumber });
            }
          }
        }
        const additions: Prisma.EpisodeCreateManyInput[] = [];
        let episodeCount = 0;
        for (const ep of seasonData.episodes) {
          if (sync) {
            const previous = existing.get(ep.episodeNumber);
            if (!previous) {
              additions.push({ seasonId: season.id, ...ep });
              continue;
            }
            if (previous.tmdbId !== null && previous.tmdbId !== ep.tmdbId)
              throw new Error('EPISODE_IDENTITY_CONFLICT');
            if (sync.appendOnly || isDeepStrictEqual(previous, ep)) {
              episodeCount++;
              continue;
            }
          }
          await tx.episode.upsert({
            where: {
              ...(sync ? { OR: [{ tmdbId: null }, { tmdbId: ep.tmdbId }] } : {}),
              seasonId_episodeNumber: {
                seasonId: season.id,
                episodeNumber: ep.episodeNumber,
              },
            },
            update: {
              tmdbId: ep.tmdbId,
              name: ep.name,
              overview: ep.overview,
              airDate: ep.airDate,
              runtime: ep.runtime,
            },
            create: {
              seasonId: season.id,
              episodeNumber: ep.episodeNumber,
              tmdbId: ep.tmdbId,
              name: ep.name,
              overview: ep.overview,
              airDate: ep.airDate,
              runtime: ep.runtime,
            },
          });
          episodeCount++;
        }

        if (additions.length)
          episodeCount += (await tx.episode.createMany({ data: additions })).count;
        return { seasonId: season.id, episodeCount };
      },
      { maxWait: 10000, timeout: 20000 },
    );
  }

  public async findMovies(filter: MovieFilterOptions) {
    const page = Math.max(1, filter.page ?? 1);
    const limit = Math.min(100, Math.max(1, filter.limit ?? 20));
    const skip = (page - 1) * limit;

    const where: Prisma.MovieWhereInput = {};

    if (filter.query && filter.query.trim()) {
      where.title = {
        contains: filter.query.trim(),
        mode: 'insensitive',
      };
    }

    if (filter.genreId !== undefined) {
      where.genres = {
        some: {
          tmdbId: filter.genreId,
        },
      };
    }

    if (filter.year !== undefined) {
      const startOfYear = new Date(Date.UTC(filter.year, 0, 1));
      const endOfYear = new Date(Date.UTC(filter.year, 11, 31, 23, 59, 59, 999));
      where.releaseDate = {
        gte: startOfYear,
        lte: endOfYear,
      };
    }

    if (filter.minRating !== undefined || filter.maxRating !== undefined) {
      where.voteAverage = {};
      if (filter.minRating !== undefined) {
        where.voteAverage.gte = filter.minRating;
      }
      if (filter.maxRating !== undefined) {
        where.voteAverage.lte = filter.maxRating;
      }
    }

    if (filter.language && filter.language.trim()) {
      where.originalLanguage = {
        equals: filter.language.trim(),
        mode: 'insensitive',
      };
    }

    const sortBy = filter.sortBy || 'popularity';
    const sortOrder = filter.sortOrder || 'desc';

    let primaryField: keyof Prisma.MovieOrderByWithRelationInput;
    switch (sortBy) {
      case 'rating':
        primaryField = 'voteAverage';
        break;
      case 'releaseDate':
        primaryField = 'releaseDate';
        break;
      case 'title':
        primaryField = 'title';
        break;
      case 'popularity':
      default:
        primaryField = 'popularity';
        break;
    }

    const orderBy: Prisma.MovieOrderByWithRelationInput[] = [
      primaryField === 'title'
        ? { title: sortOrder }
        : { [primaryField]: { sort: sortOrder, nulls: 'last' } },
      { id: 'asc' },
    ];

    const [items, totalResults] = await Promise.all([
      this.prisma.movie.findMany({
        where,
        orderBy,
        skip,
        take: limit,
        select: {
          id: true,
          tmdbId: true,
          title: true,
          originalTitle: true,
          overview: true,
          releaseDate: true,
          runtime: true,
          originalLanguage: true,
          popularity: true,
          voteAverage: true,
          voteCount: true,
          posterPath: true,
          backdropPath: true,
          genres: {
            select: {
              tmdbId: true,
              name: true,
            },
          },
        },
      }),
      this.prisma.movie.count({ where }),
    ]);

    return {
      items,
      totalResults,
      page,
      limit,
      totalPages: Math.ceil(totalResults / limit),
    };
  }

  public async findMovieById(id: string) {
    return this.prisma.movie.findUnique({
      where: { id },
      include: {
        genres: {
          select: {
            tmdbId: true,
            name: true,
          },
        },
        keywords: {
          select: {
            tmdbId: true,
            name: true,
          },
        },
        personCredits: {
          select: {
            id: true,
            person: {
              select: {
                id: true,
                tmdbId: true,
                name: true,
              },
            },
          },
        },
      },
    });
  }

  public async findTvShows(filter: TvShowFilterOptions) {
    const page = Math.max(1, filter.page ?? 1);
    const limit = Math.min(100, Math.max(1, filter.limit ?? 20));
    const skip = (page - 1) * limit;

    const where: Prisma.TvShowWhereInput = {};

    if (filter.query && filter.query.trim()) {
      where.name = {
        contains: filter.query.trim(),
        mode: 'insensitive',
      };
    }

    if (filter.genreId !== undefined) {
      where.genres = {
        some: {
          tmdbId: filter.genreId,
        },
      };
    }

    if (filter.firstAirDateYear !== undefined) {
      const startOfYear = new Date(Date.UTC(filter.firstAirDateYear, 0, 1));
      const endOfYear = new Date(Date.UTC(filter.firstAirDateYear, 11, 31, 23, 59, 59, 999));
      where.firstAirDate = {
        gte: startOfYear,
        lte: endOfYear,
      };
    }

    if (filter.minRating !== undefined || filter.maxRating !== undefined) {
      where.voteAverage = {};
      if (filter.minRating !== undefined) {
        where.voteAverage.gte = filter.minRating;
      }
      if (filter.maxRating !== undefined) {
        where.voteAverage.lte = filter.maxRating;
      }
    }

    if (filter.language && filter.language.trim()) {
      where.originalLanguage = {
        equals: filter.language.trim(),
        mode: 'insensitive',
      };
    }

    if (filter.status && filter.status.trim()) {
      where.status = {
        equals: filter.status.trim(),
        mode: 'insensitive',
      };
    }

    const sortBy = filter.sortBy || 'popularity';
    const sortOrder = filter.sortOrder || 'desc';

    let primaryField: keyof Prisma.TvShowOrderByWithRelationInput;
    switch (sortBy) {
      case 'rating':
        primaryField = 'voteAverage';
        break;
      case 'firstAirDate':
        primaryField = 'firstAirDate';
        break;
      case 'name':
        primaryField = 'name';
        break;
      case 'popularity':
      default:
        primaryField = 'popularity';
        break;
    }

    const orderBy: Prisma.TvShowOrderByWithRelationInput[] = [
      primaryField === 'name'
        ? { name: sortOrder }
        : { [primaryField]: { sort: sortOrder, nulls: 'last' } },
      { id: 'asc' },
    ];

    const [items, totalResults] = await Promise.all([
      this.prisma.tvShow.findMany({
        where,
        orderBy,
        skip,
        take: limit,
        select: {
          id: true,
          tmdbId: true,
          name: true,
          originalName: true,
          overview: true,
          firstAirDate: true,
          lastAirDate: true,
          originalLanguage: true,
          popularity: true,
          voteAverage: true,
          voteCount: true,
          posterPath: true,
          backdropPath: true,
          status: true,
          numberOfSeasons: true,
          numberOfEpisodes: true,
          genres: {
            select: {
              tmdbId: true,
              name: true,
            },
          },
        },
      }),
      this.prisma.tvShow.count({ where }),
    ]);

    return {
      items,
      totalResults,
      page,
      limit,
      totalPages: Math.ceil(totalResults / limit),
    };
  }

  public async findTvShowById(id: string) {
    return this.prisma.tvShow.findUnique({
      where: { id },
      include: {
        genres: {
          select: {
            tmdbId: true,
            name: true,
          },
        },
        keywords: {
          select: {
            tmdbId: true,
            name: true,
          },
        },
        personCredits: {
          select: {
            id: true,
            person: {
              select: {
                id: true,
                tmdbId: true,
                name: true,
              },
            },
          },
        },
        seasons: {
          orderBy: {
            seasonNumber: 'asc',
          },
          include: {
            episodes: {
              orderBy: {
                episodeNumber: 'asc',
              },
            },
          },
        },
      },
    });
  }

  public async findGenres() {
    return this.prisma.genre.findMany({
      orderBy: { name: 'asc' },
      select: {
        tmdbId: true,
        name: true,
      },
    });
  }
}
