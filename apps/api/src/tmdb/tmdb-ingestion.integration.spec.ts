import { CatalogueRepository } from './catalogue.repository.js';
import { CatalogueSyncRepository, SyncLease } from './catalogue-sync.repository.js';
import { PrismaService } from '../database/prisma.service.js';
import { MappedMovieData, MappedSeasonData, MappedTvShowData, TmdbMapper } from './tmdb.mapper.js';

describe('TMDB Ingestion Integration Tests', () => {
  let prisma: PrismaService;
  let catalogueRepo: CatalogueRepository;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    catalogueRepo = new CatalogueRepository(prisma);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  let counter = 800_000_000 + Math.floor(Math.random() * 50_000_000);
  function nextTmdbId(): number {
    return ++counter;
  }

  describe('incremental catalogue sync', () => {
    let lease: SyncLease;
    let leases: CatalogueSyncRepository;
    beforeAll(async () => {
      const [target] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
      expect(target.db).toBe('cinesphere_test');
      leases = new CatalogueSyncRepository(prisma);
      const acquired = await leases.acquire();
      if (!acquired) throw new Error('Test lease unavailable');
      lease = acquired;
    });
    afterAll(async () => {
      if (lease) await leases.release(lease);
    });
    it('saves a large aggregate cast, retaining identities across renames and removals', async () => {
      const id = nextTmdbId();
      const cast = Array.from({ length: 2000 }, (_, i) => ({
        id: nextTmdbId(),
        name: `Actor ${i}`,
      }));
      const show = () =>
        TmdbMapper.mapTvShow({
          id,
          name: 'Long series',
          overview: 'Fixture',
          aggregate_credits: { id, cast },
        });
      const saved = await catalogueRepo.syncHeader(show(), lease);
      const where = { tvShowId: saved.id };
      expect(await prisma.personCredit.count({ where })).toBe(2000);
      const first = await prisma.person.findUniqueOrThrow({ where: { tmdbId: cast[0].id } });
      const removed = cast.pop()!;
      cast[0].name = 'Updated name';
      expect((await catalogueRepo.syncHeader(show(), lease)).outcome).toBe('updated');
      expect(await prisma.personCredit.count({ where })).toBe(1999);
      expect(await prisma.person.findUnique({ where: { id: first.id } })).toMatchObject({
        name: 'Updated name',
      });
      expect(
        await prisma.personCredit.count({ where: { ...where, person: { tmdbId: removed.id } } }),
      ).toBe(0);
      expect((await catalogueRepo.syncHeader(show(), lease)).outcome).toBe('unchanged');
    });
    it.each(['movie', 'tv'] as const)(
      'serializes overlapping %s inserts and invalidates only semantic changes',
      async (media) => {
        const id = nextTmdbId();
        const genres = [
          { id: nextTmdbId(), name: 'A' },
          { id: nextTmdbId(), name: 'B' },
        ];
        const actor = { id: nextTmdbId(), name: 'Test actor' };
        const base = {
          id,
          genres,
          overview: 'Initial',
          popularity: 5,
          credits: { id, cast: [actor] },
        };
        const data =
          media === 'movie'
            ? TmdbMapper.mapMovie({ ...base, title: 'Film', release_date: '2020-01-01' })
            : TmdbMapper.mapTvShow({ ...base, name: 'Show', first_air_date: '2020-01-01' });
        const [a, b] = await Promise.all([
          catalogueRepo.syncHeader(data, lease),
          catalogueRepo.syncHeader(data, lease),
        ]);
        const where = { id: a.id };
        const read = async () =>
          media === 'movie'
            ? prisma.movie.findUniqueOrThrow({ where })
            : prisma.tvShow.findUniqueOrThrow({ where });
        const stale = async (): Promise<boolean> =>
          (
            await prisma.mediaEmbedding.findFirstOrThrow({
              where: media === 'movie' ? { movieId: a.id } : { tvShowId: a.id },
              select: { embeddingStale: true },
            })
          ).embeddingStale;
        try {
          expect(a.id).toBe(b.id);
          expect([a.outcome, b.outcome].sort()).toEqual(['inserted', 'unchanged']);
          const initial = await read();
          expect(initial.provenance).toBe('TMDB');
          const vector = JSON.stringify([1, ...Array(767).fill(0)]);
          await prisma.$executeRaw`INSERT INTO media_embeddings
          (movie_id,tv_show_id,embedding,model_name,model_version,dimensions,content_hash,metadata_revision,lifecycle_stage,status,generated_at)
          VALUES (${media === 'movie' ? a.id : null}::uuid, ${media === 'tv' ? a.id : null}::uuid,
            ${vector}::vector,'sentence-transformers/all-mpnet-base-v2','9a3225965996d404b775526de6dbfe85d3368642',
            768,repeat('a',64),${initial.metadataRevision},'ACTIVE','COMPLETED',clock_timestamp())`;
          const reordered = { ...data, genres: [...data.genres].reverse() };
          expect((await catalogueRepo.syncHeader(reordered, lease)).outcome).toBe('unchanged');
          expect(await read()).toEqual(initial);
          const refresh = { ...data, popularity: 8 };
          expect((await catalogueRepo.syncHeader(refresh, lease)).outcome).toBe('updated');
          expect(await read()).toMatchObject({
            popularity: 8,
            metadataRevision: initial.metadataRevision,
          });
          expect(await stale()).toBe(false);
          const changed =
            media === 'movie' ? { ...refresh, overview: 'Revised' } : { ...refresh, genres: [] };
          expect((await catalogueRepo.syncHeader(changed, lease)).outcome).toBe('updated');
          expect((await read()).metadataRevision).toBeGreaterThan(initial.metadataRevision);
          expect(await stale()).toBe(true);
          expect((await catalogueRepo.syncHeader(changed, lease)).outcome).toBe('unchanged');
        } finally {
          if (media === 'movie') await prisma.movie.delete({ where });
          else await prisma.tvShow.delete({ where });
          await prisma.person.delete({ where: { tmdbId: actor.id } });
          await prisma.genre.deleteMany({ where: { tmdbId: { in: genres.map((g) => g.id) } } });
        }
      },
    );

    it.each(['UNKNOWN', 'SYNTHETIC'] as const)(
      'protects %s rows and skips relationship writes',
      async (provenance) => {
        const tmdbId = nextTmdbId();
        const movie = await prisma.movie.create({
          data: { tmdbId, title: 'Original', provenance },
        });
        const show = await prisma.tvShow.create({ data: { tmdbId, name: 'Original', provenance } });
        const genres = [{ id: nextTmdbId(), name: 'Should not persist' }];
        try {
          for (const payload of [
            TmdbMapper.mapMovie({ id: tmdbId, title: 'Other', genres }),
            TmdbMapper.mapTvShow({ id: tmdbId, name: 'Other', genres }),
          ]) {
            expect((await catalogueRepo.syncHeader(payload, lease)).outcome).toBe('protected');
          }
          expect(await prisma.movie.findUnique({ where: { tmdbId } })).toEqual(movie);
          expect(await prisma.tvShow.findUnique({ where: { tmdbId } })).toEqual(show);
          expect(await prisma.genre.findUnique({ where: { tmdbId: genres[0].id } })).toBeNull();
        } finally {
          await prisma.movie.delete({ where: { id: movie.id } });
          await prisma.tvShow.delete({ where: { id: show.id } });
        }
      },
    );
  });

  describe('Movie Ingestion & Idempotency', () => {
    it('persists a movie with genres, keywords, and cast credits', async () => {
      const tmdbId = nextTmdbId();
      const genreId = nextTmdbId();
      const kwId = nextTmdbId();
      const personId = nextTmdbId();

      const movieData: MappedMovieData = {
        tmdbId,
        title: `Ingestion Movie ${tmdbId}`,
        originalTitle: 'Original Title',
        overview: 'Overview test',
        releaseDate: new Date('2020-01-01'),
        runtime: 120,
        originalLanguage: 'en',
        popularity: 50.5,
        voteAverage: 8.0,
        voteCount: 1000,
        posterPath: '/path.jpg',
        backdropPath: '/back.jpg',
        adult: false,
        genres: [{ tmdbId: genreId, name: 'Sci-Fi' }],
        keywords: [{ tmdbId: kwId, name: 'time travel' }],
        cast: [{ tmdbId: personId, name: 'John Doe' }],
      };

      const result = await catalogueRepo.saveMovie(movieData);
      expect(result.id).toBeDefined();

      const saved = await prisma.movie.findUnique({
        where: { id: result.id },
        include: {
          genres: true,
          keywords: true,
          personCredits: { include: { person: true } },
        },
      });

      expect(saved?.tmdbId).toBe(tmdbId);
      expect(saved?.genres).toHaveLength(1);
      expect(saved?.genres[0].tmdbId).toBe(genreId);
      expect(saved?.keywords).toHaveLength(1);
      expect(saved?.keywords[0].tmdbId).toBe(kwId);
      expect(saved?.personCredits).toHaveLength(1);
      expect(saved?.personCredits[0].person.tmdbId).toBe(personId);
      expect(saved?.personCredits[0].movieId).toBe(result.id);
      expect(saved?.personCredits[0].tvShowId).toBeNull();
    });

    it('is fully idempotent and updates metadata on repeated ingestion', async () => {
      const tmdbId = nextTmdbId();
      const genre1 = nextTmdbId();
      const genre2 = nextTmdbId();
      const actor1 = nextTmdbId();
      const actor2 = nextTmdbId();

      const initialData: MappedMovieData = {
        tmdbId,
        title: 'Initial Title',
        originalTitle: null,
        overview: 'Initial overview',
        releaseDate: null,
        runtime: null,
        originalLanguage: 'en',
        popularity: 10.0,
        voteAverage: null,
        voteCount: null,
        posterPath: null,
        backdropPath: null,
        adult: false,
        genres: [{ tmdbId: genre1, name: 'Action' }],
        keywords: [],
        cast: [{ tmdbId: actor1, name: 'Actor One' }],
      };

      const firstResult = await catalogueRepo.saveMovie(initialData);

      const updatedData: MappedMovieData = {
        tmdbId,
        title: 'Updated Title',
        originalTitle: 'Updated Original',
        overview: 'Updated overview',
        releaseDate: new Date('2021-05-05'),
        runtime: 110,
        originalLanguage: 'fr',
        popularity: 25.0,
        voteAverage: 7.5,
        voteCount: 500,
        posterPath: '/new_poster.jpg',
        backdropPath: '/new_back.jpg',
        adult: false,
        genres: [
          { tmdbId: genre1, name: 'Action' },
          { tmdbId: genre2, name: 'Comedy' },
        ],
        keywords: [{ tmdbId: nextTmdbId(), name: 'sequel' }],
        cast: [{ tmdbId: actor2, name: 'Actor Two' }], // Replaced actor1 with actor2
      };

      const secondResult = await catalogueRepo.saveMovie(updatedData);

      // Verify UUID remains identical
      expect(secondResult.id).toBe(firstResult.id);

      const updated = await prisma.movie.findUnique({
        where: { id: firstResult.id },
        include: {
          genres: true,
          keywords: true,
          personCredits: { include: { person: true } },
        },
      });

      expect(updated?.title).toBe('Updated Title');
      expect(updated?.genres).toHaveLength(2);
      expect(updated?.keywords).toHaveLength(1);
      expect(updated?.personCredits).toHaveLength(1);
      expect(updated?.personCredits[0].person.tmdbId).toBe(actor2);
    });
  });

  describe('TV Show, Season, and Episode Ingestion', () => {
    it('persists a TV show header, seasons, and episodes idempotently', async () => {
      const showTmdbId = nextTmdbId();
      const seasonTmdbId = nextTmdbId();
      const ep1TmdbId = nextTmdbId();
      const ep2TmdbId = nextTmdbId();
      const genreId = nextTmdbId();
      const castId = nextTmdbId();

      const tvData: MappedTvShowData = {
        tmdbId: showTmdbId,
        name: `Ingestion TV Show ${showTmdbId}`,
        originalName: 'Original TV Show',
        overview: 'TV Overview',
        firstAirDate: new Date('2015-01-01'),
        lastAirDate: new Date('2020-01-01'),
        originalLanguage: 'en',
        popularity: 88.0,
        voteAverage: 8.5,
        voteCount: 4000,
        posterPath: '/tv_poster.jpg',
        backdropPath: '/tv_back.jpg',
        status: 'Ended',
        numberOfSeasons: 1,
        numberOfEpisodes: 2,
        genres: [{ tmdbId: genreId, name: 'Mystery' }],
        keywords: [],
        cast: [{ tmdbId: castId, name: 'TV Star' }],
        seasons: [{ seasonNumber: 1, tmdbId: seasonTmdbId }],
      };

      const showResult = await catalogueRepo.saveTvShowHeader(tvData);
      expect(showResult.id).toBeDefined();

      const seasonData: MappedSeasonData = {
        tmdbId: seasonTmdbId,
        seasonNumber: 1,
        name: 'Season 1',
        overview: 'Season overview',
        posterPath: '/season_poster.jpg',
        airDate: new Date('2015-01-01'),
        episodes: [
          {
            tmdbId: ep1TmdbId,
            episodeNumber: 1,
            name: 'Pilot',
            overview: 'Pilot episode',
            airDate: new Date('2015-01-01'),
            runtime: 55,
          },
          {
            tmdbId: ep2TmdbId,
            episodeNumber: 2,
            name: 'Episode 2',
            overview: 'Second episode',
            airDate: new Date('2015-01-08'),
            runtime: 50,
          },
        ],
      };

      const seasonResult = await catalogueRepo.saveSeasonAndEpisodes(showResult.id, seasonData);
      expect(seasonResult.seasonId).toBeDefined();
      expect(seasonResult.episodeCount).toBe(2);

      const savedShow = await prisma.tvShow.findUnique({
        where: { id: showResult.id },
        include: {
          genres: true,
          personCredits: { include: { person: true } },
          seasons: {
            include: { episodes: true },
          },
        },
      });

      expect(savedShow?.name).toBe(`Ingestion TV Show ${showTmdbId}`);
      expect(savedShow?.genres).toHaveLength(1);
      expect(savedShow?.personCredits).toHaveLength(1);
      expect(savedShow?.personCredits[0].tvShowId).toBe(showResult.id);
      expect(savedShow?.personCredits[0].movieId).toBeNull();
      expect(savedShow?.seasons).toHaveLength(1);
      expect(savedShow?.seasons[0].seasonNumber).toBe(1);
      expect(savedShow?.seasons[0].episodes).toHaveLength(2);

      // Re-run ingestion to ensure idempotency
      const rerunShowResult = await catalogueRepo.saveTvShowHeader(tvData);
      const rerunSeasonResult = await catalogueRepo.saveSeasonAndEpisodes(
        rerunShowResult.id,
        seasonData,
      );

      expect(rerunShowResult.id).toBe(showResult.id);
      expect(rerunSeasonResult.seasonId).toBe(seasonResult.seasonId);

      const episodesCount = await prisma.episode.count({
        where: { seasonId: seasonResult.seasonId },
      });
      expect(episodesCount).toBe(2);
    });

    it('persists specials (season 0) with nullable TMDB IDs safely', async () => {
      const showTmdbId = nextTmdbId();

      const tvData: MappedTvShowData = {
        tmdbId: showTmdbId,
        name: `Specials Show ${showTmdbId}`,
        originalName: null,
        overview: null,
        firstAirDate: null,
        lastAirDate: null,
        originalLanguage: null,
        popularity: null,
        voteAverage: null,
        voteCount: null,
        posterPath: null,
        backdropPath: null,
        status: null,
        numberOfSeasons: 1,
        numberOfEpisodes: 1,
        genres: [],
        keywords: [],
        cast: [],
        seasons: [{ seasonNumber: 0, tmdbId: null }],
      };

      const showResult = await catalogueRepo.saveTvShowHeader(tvData);

      const season0Data: MappedSeasonData = {
        tmdbId: null, // absent TMDB season ID
        seasonNumber: 0,
        name: 'Specials',
        overview: null,
        posterPath: null,
        airDate: null,
        episodes: [
          {
            tmdbId: null, // absent TMDB episode ID
            episodeNumber: 1,
            name: 'Special Featurette',
            overview: null,
            airDate: null,
            runtime: null,
          },
        ],
      };

      const seasonResult = await catalogueRepo.saveSeasonAndEpisodes(showResult.id, season0Data);
      expect(seasonResult.seasonId).toBeDefined();

      const savedSeason = await prisma.season.findUnique({
        where: { id: seasonResult.seasonId },
        include: { episodes: true },
      });

      expect(savedSeason?.seasonNumber).toBe(0);
      expect(savedSeason?.tmdbId).toBeNull();
      expect(savedSeason?.episodes[0].episodeNumber).toBe(1);
      expect(savedSeason?.episodes[0].tmdbId).toBeNull();
    });

    it('correctly handles concurrent ingestion without duplicate key errors', async () => {
      const movieTmdbId = nextTmdbId();
      const genreTmdbId = nextTmdbId();
      const actorTmdbId = nextTmdbId();

      const movieData: MappedMovieData = {
        tmdbId: movieTmdbId,
        title: `Concurrent Movie ${movieTmdbId}`,
        originalTitle: null,
        overview: 'Concurrency test',
        releaseDate: new Date('2022-01-01'),
        runtime: 100,
        originalLanguage: 'en',
        popularity: 10,
        voteAverage: 7,
        voteCount: 100,
        posterPath: null,
        backdropPath: null,
        adult: false,
        genres: [{ tmdbId: genreTmdbId, name: 'Sci-Fi' }],
        keywords: [],
        cast: [{ tmdbId: actorTmdbId, name: 'Concurrent Actor' }],
      };

      // Run two simultaneous saves of the exact same movie
      const [res1, res2] = await Promise.all([
        catalogueRepo.saveMovie(movieData),
        catalogueRepo.saveMovie(movieData),
      ]);

      expect(res1.id).toBe(res2.id);

      const count = await prisma.movie.count({ where: { tmdbId: movieTmdbId } });
      expect(count).toBe(1);

      const creditCount = await prisma.personCredit.count({ where: { movieId: res1.id } });
      expect(creditCount).toBe(1);
    });
  });
});
