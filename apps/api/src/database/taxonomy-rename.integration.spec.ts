import { randomInt } from 'node:crypto';
import { Client } from 'pg';

const databaseUrl = process.env.CINESPHERE_TAXONOMY_TEST_DATABASE_URL;
const expectedName = process.env.CINESPHERE_TAXONOMY_TEST_DATABASE_NAME;
const expectedOid = process.env.CINESPHERE_TAXONOMY_TEST_DATABASE_OID;
const expectedSystem = process.env.CINESPHERE_TAXONOMY_TEST_DATABASE_SYSTEM;
const developmentSystem = '7704763478273589286';

interface DatabaseIdentity {
  name: string;
  oid: string;
  system: string;
  version: string;
  address: string;
  port: number;
  role: string;
  pid: number;
}

async function connect(): Promise<{ client: Client; identity: DatabaseIdentity }> {
  const ciDatabase =
    process.env.GITHUB_ACTIONS === 'true' &&
    expectedName === 'cinesphere_test' &&
    expectedSystem !== developmentSystem;
  if (
    !databaseUrl ||
    !expectedName ||
    (!ciDatabase && !/^cinesphere_test_m1d_[a-f0-9]{32}$/.test(expectedName)) ||
    !expectedOid ||
    !/^[1-9]\d*$/.test(expectedOid) ||
    (!ciDatabase && expectedOid === '16384') ||
    !expectedSystem ||
    !/^[1-9]\d*$/.test(expectedSystem)
  ) {
    throw new Error('Explicit disposable taxonomy integration database identity is required');
  }
  const endpoint = new URL(databaseUrl);
  if (
    !['postgres:', 'postgresql:'].includes(endpoint.protocol) ||
    endpoint.pathname !== `/${expectedName}` ||
    !endpoint.hostname ||
    !endpoint.username
  ) {
    throw new Error('Taxonomy integration database URL does not match the disposable target');
  }
  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 3000 });
  try {
    await client.connect();
    const { rows } = await client.query<DatabaseIdentity>(`
      SELECT current_database() AS name, oid::text, system_identifier::text AS system,
        current_setting('server_version_num') AS version, host(inet_server_addr()) AS address,
        inet_server_port() AS port, current_user AS role, pg_backend_pid() AS pid
      FROM pg_catalog.pg_database CROSS JOIN pg_catalog.pg_control_system()
      WHERE datname = current_database()
    `);
    const [identity] = rows;
    expect(identity).toMatchObject({
      name: expectedName,
      oid: expectedOid,
      system: expectedSystem,
      version: expect.stringMatching(/^16\d{4}$/),
      role: decodeURIComponent(endpoint.username),
      address: expect.any(String),
      port: expect.any(Number),
    });
    return { client, identity };
  } catch (error) {
    await client.end();
    throw error;
  }
}

const taxonomies = {
  genres: { movies: '_GenreToMovie', tv_shows: '_GenreToTvShow' },
  keywords: { movies: '_KeywordToMovie', tv_shows: '_KeywordToTvShow' },
} as const;

const mediaColumns = {
  movies: { title: 'title', foreignKey: 'movie_id' },
  tv_shows: { title: 'name', foreignKey: 'tv_show_id' },
} as const;

type Taxonomy = keyof typeof taxonomies;
type MediaTable = keyof typeof mediaColumns;
type Media = { table: MediaTable; id: string };

const normalizedFixtureVector = `[1,${new Array<number>(767).fill(0).join(',')}]`;

async function addTaxonomy(client: Client, table: Taxonomy): Promise<number> {
  const id = randomInt(1_500_000_000, 2_000_000_000);
  await client.query(`INSERT INTO "${table}" ("tmdbId", name) VALUES ($1, $2)`, [id, 'Original']);
  return id;
}

async function addMedia(client: Client, table: MediaTable): Promise<Media> {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO "${table}" ("tmdbId", "${mediaColumns[table].title}", overview, provenance, "updatedAt")
      VALUES ($1, $2, $3, 'TMDB', clock_timestamp()) RETURNING id`,
    [randomInt(1_500_000_000, 2_000_000_000), 'Fixture title', 'Fixture overview'],
  );
  return { table, id: rows[0].id };
}

async function link(
  client: Client,
  table: Taxonomy,
  taxonomyId: number,
  media: Media,
): Promise<void> {
  await client.query(`INSERT INTO "${taxonomies[table][media.table]}" ("A", "B") VALUES ($1, $2)`, [
    taxonomyId,
    media.id,
  ]);
}

async function addEmbeddings(client: Client, media: Media): Promise<void> {
  await client.query(
    `INSERT INTO media_embeddings (
       "${mediaColumns[media.table].foreignKey}", embedding, model_name, model_version,
       dimensions, content_hash, metadata_revision, lifecycle_stage, status, generated_at
     ) SELECT media.id, $1::vector, 'sentence-transformers/all-mpnet-base-v2',
       '9a3225965996d404b775526de6dbfe85d3368642', 768, repeat('a', 64),
       media.metadata_revision, stages.stage, 'COMPLETED', clock_timestamp()
     FROM "${media.table}" media
     CROSS JOIN (VALUES ('ACTIVE'), ('STAGED'), ('HISTORICAL')) AS stages(stage)
     WHERE media.id = $2`,
    [normalizedFixtureVector, media.id],
  );
}

async function rename(client: Client, table: Taxonomy, ids: number[]): Promise<void> {
  await client.query(
    `UPDATE "${table}" SET name = name || $1 WHERE "tmdbId" = ANY($2::integer[])`,
    [' renamed', ids],
  );
}

async function snapshot(client: Client, media: Media) {
  const { rows: parents } = await client.query<{
    revision: number;
    updatedAt: string;
    data: unknown;
  }>(
    `SELECT metadata_revision AS revision, "updatedAt"::text AS "updatedAt",
      to_jsonb(parent) - 'metadata_revision' - 'updatedAt' AS data
     FROM "${media.table}" parent WHERE id = $1`,
    [media.id],
  );
  const { rows: embeddings } = await client.query<{
    stage: string;
    stale: boolean;
    updatedAt: string;
    data: unknown;
  }>(
    `SELECT lifecycle_stage AS stage, embedding_stale AS stale, updated_at::text AS "updatedAt",
      to_jsonb(embedding_row) - 'embedding_stale' - 'updated_at' AS data
     FROM media_embeddings embedding_row
     WHERE "${mediaColumns[media.table].foreignKey}" = $1 ORDER BY id`,
    [media.id],
  );
  return { parent: parents[0], embeddings };
}

type Snapshot = Awaited<ReturnType<typeof snapshot>>;

function expectInvalidated(before: Snapshot, after: Snapshot, increment: number): void {
  expect(after.parent.revision).toBe(before.parent.revision + increment);
  expect(after.parent.updatedAt).not.toBe(before.parent.updatedAt);
  expect(after.parent.data).toEqual(before.parent.data);
  expect(before.embeddings.map(({ stage }) => stage).sort()).toEqual([
    'ACTIVE',
    'HISTORICAL',
    'STAGED',
  ]);
  expect(after.embeddings).toEqual(
    before.embeddings.map((embedding, index) => {
      expect(embedding.stale).toBe(false);
      if (embedding.stage === 'HISTORICAL') return embedding;
      expect(after.embeddings[index].updatedAt).not.toBe(embedding.updatedAt);
      return { ...embedding, stale: true, updatedAt: after.embeddings[index].updatedAt };
    }),
  );
}

async function transaction(test: (client: Client) => Promise<void>): Promise<void> {
  const { client } = await connect();
  try {
    await client.query('BEGIN; SET LOCAL statement_timeout = 3000');
    await test(client);
  } finally {
    try {
      await client.query('ROLLBACK');
    } finally {
      await client.end();
    }
  }
}

describe.each<Taxonomy>(['genres', 'keywords'])('%s rename integrity', (table) => {
  it.each<MediaTable>(['movies', 'tv_shows'])(
    'invalidates embeddings linked to %s',
    async (mediaTable) => {
      await transaction(async (client) => {
        const taxonomyId = await addTaxonomy(client, table);
        const media = await addMedia(client, mediaTable);
        await link(client, table, taxonomyId, media);
        await addEmbeddings(client, media);
        const before = await snapshot(client, media);

        await rename(client, table, [taxonomyId]);

        expectInvalidated(before, await snapshot(client, media), 1);
      });
    },
  );

  it('increments all and only linked parents once per distinct rename in a statement', async () => {
    await transaction(async (client) => {
      const first = await addTaxonomy(client, table);
      const second = await addTaxonomy(client, table);
      const movie = await addMedia(client, 'movies');
      const tv = await addMedia(client, 'tv_shows');
      const unrelated = await addMedia(client, 'movies');
      await link(client, table, first, movie);
      await link(client, table, first, tv);
      await link(client, table, second, movie);
      await addEmbeddings(client, movie);
      await addEmbeddings(client, tv);
      await addEmbeddings(client, unrelated);
      const movieBefore = await snapshot(client, movie);
      const tvBefore = await snapshot(client, tv);
      const unrelatedBefore = await snapshot(client, unrelated);

      await rename(client, table, [first, second]);

      expectInvalidated(movieBefore, await snapshot(client, movie), 2);
      expectInvalidated(tvBefore, await snapshot(client, tv), 1);
      expect(await snapshot(client, unrelated)).toEqual(unrelatedBefore);
    });
  });

  it('preserves media on a same-value write, identity-only write, or unreferenced rename', async () => {
    await transaction(async (client) => {
      const linkedId = await addTaxonomy(client, table);
      const unusedId = await addTaxonomy(client, table);
      const media = await addMedia(client, 'tv_shows');
      await link(client, table, linkedId, media);
      await addEmbeddings(client, media);
      const before = await snapshot(client, media);

      await client.query(`UPDATE "${table}" SET name = name WHERE "tmdbId" = $1`, [linkedId]);
      expect(await snapshot(client, media)).toEqual(before);
      // A referenced primary key change is a cascading junction update in its own right.
      await client.query(`UPDATE "${table}" SET "tmdbId" = "tmdbId" WHERE "tmdbId" = $1`, [
        linkedId,
      ]);
      expect(await snapshot(client, media)).toEqual(before);
      const newId = randomInt(1_500_000_000, 2_000_000_000);
      const updated = await client.query(
        `UPDATE "${table}" SET "tmdbId" = $2 WHERE "tmdbId" = $1`,
        [unusedId, newId],
      );
      expect(updated.rowCount).toBe(1);
      expect(await snapshot(client, media)).toEqual(before);

      await rename(client, table, [newId]);
      expect(await snapshot(client, media)).toEqual(before);
    });
  });

  it('rolls back taxonomy, revision and embedding changes together', async () => {
    await transaction(async (client) => {
      const taxonomyId = await addTaxonomy(client, table);
      const media = await addMedia(client, 'movies');
      await link(client, table, taxonomyId, media);
      await addEmbeddings(client, media);
      const before = await snapshot(client, media);

      await client.query('SAVEPOINT before_rename');
      await rename(client, table, [taxonomyId]);
      expectInvalidated(before, await snapshot(client, media), 1);
      await client.query('ROLLBACK TO SAVEPOINT before_rename');

      const { rows } = await client.query<{ name: string }>(
        `SELECT name FROM "${table}" WHERE "tmdbId" = $1`,
        [taxonomyId],
      );
      expect(rows).toEqual([{ name: 'Original' }]);
      expect(await snapshot(client, media)).toEqual(before);
    });
  });

  it('requires the existing coordination singleton', async () => {
    await transaction(async (client) => {
      const taxonomyId = await addTaxonomy(client, table);
      const media = await addMedia(client, 'movies');
      await link(client, table, taxonomyId, media);
      await client.query('DELETE FROM embedding_coordination WHERE id = 1');

      await expect(rename(client, table, [taxonomyId])).rejects.toThrow('COORDINATION_LOCK_FAILED');
    });
  });

  it.each([false, true])(
    'preserves the primary-key cascade when the name also changes: %s',
    async (changeName) => {
      await transaction(async (client) => {
        const originalId = await addTaxonomy(client, table);
        const nextId = randomInt(1_500_000_000, 2_000_000_000);
        const media = await addMedia(client, 'movies');
        await link(client, table, originalId, media);
        await addEmbeddings(client, media);
        const before = await snapshot(client, media);

        if (changeName) {
          await client.query(`UPDATE "${table}" SET "tmdbId" = $2, name = $3 WHERE "tmdbId" = $1`, [
            originalId,
            nextId,
            'Renamed',
          ]);
        } else {
          await client.query(`UPDATE "${table}" SET "tmdbId" = $2 WHERE "tmdbId" = $1`, [
            originalId,
            nextId,
          ]);
        }

        const { rows } = await client.query<{ A: number }>(
          `SELECT "A" FROM "${taxonomies[table][media.table]}" WHERE "B" = $1`,
          [media.id],
        );
        expect(rows).toEqual([{ A: nextId }]);
        expectInvalidated(before, await snapshot(client, media), changeName ? 2 : 1);
      });
    },
  );

  it.each(['REPEATABLE READ', 'SERIALIZABLE'] as const)(
    'rejects a rename at %s without changing the taxonomy or media',
    async (isolation) => {
      await transaction(async (client) => {
        await client.query(`SET TRANSACTION ISOLATION LEVEL ${isolation}`);
        const taxonomyId = await addTaxonomy(client, table);
        const media = await addMedia(client, 'tv_shows');
        await link(client, table, taxonomyId, media);
        await addEmbeddings(client, media);
        const before = await snapshot(client, media);

        await client.query('SAVEPOINT before_rename');
        await expect(rename(client, table, [taxonomyId])).rejects.toThrow(
          'TAXONOMY_RENAME_REQUIRES_READ_COMMITTED',
        );
        await client.query('ROLLBACK TO SAVEPOINT before_rename');

        const { rows } = await client.query<{ name: string }>(
          `SELECT name FROM "${table}" WHERE "tmdbId" = $1`,
          [taxonomyId],
        );
        expect(rows).toEqual([{ name: 'Original' }]);
        expect(await snapshot(client, media)).toEqual(before);
      });
    },
  );

  it('allows a rename at PostgreSQL READ UNCOMMITTED isolation', async () => {
    await transaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED');
      const taxonomyId = await addTaxonomy(client, table);
      const media = await addMedia(client, 'tv_shows');
      await link(client, table, taxonomyId, media);
      await addEmbeddings(client, media);
      const before = await snapshot(client, media);

      await rename(client, table, [taxonomyId]);

      expectInvalidated(before, await snapshot(client, media), 1);
    });
  });
});

it.each<MediaTable>(['movies', 'tv_shows'])(
  'preserves scalar and junction revision triggers for %s',
  async (table) => {
    await transaction(async (client) => {
      const genre = await addTaxonomy(client, 'genres');
      const keyword = await addTaxonomy(client, 'keywords');
      const media = await addMedia(client, table);
      await link(client, 'genres', genre, media);
      await link(client, 'keywords', keyword, media);
      await addEmbeddings(client, media);
      const before = await snapshot(client, media);

      await client.query('SAVEPOINT before_rename');
      await rename(client, 'genres', [genre]);
      const renamed = await snapshot(client, media);
      expectInvalidated(before, renamed, 1);
      await client.query(`UPDATE "${table}" SET overview = $1 WHERE id = $2`, [
        'Changed overview',
        media.id,
      ]);
      const changedAfterRename = await snapshot(client, media);
      expect(changedAfterRename.parent.revision).toBe(renamed.parent.revision + 1);
      expect(changedAfterRename.embeddings).toEqual(renamed.embeddings);
      await client.query('ROLLBACK TO SAVEPOINT before_rename');

      await client.query('SAVEPOINT before_scalar');
      await client.query(`UPDATE "${table}" SET overview = $1 WHERE id = $2`, [
        'Changed overview',
        media.id,
      ]);
      const scalar = await snapshot(client, media);
      expect(scalar.parent.data).toEqual({
        ...(before.parent.data as object),
        overview: 'Changed overview',
      });
      expectInvalidated(
        before,
        { ...scalar, parent: { ...scalar.parent, data: before.parent.data } },
        1,
      );
      await client.query('ROLLBACK TO SAVEPOINT before_scalar');

      const removed = await client.query(
        `DELETE FROM "${taxonomies.keywords[table]}" WHERE "A" = $1 AND "B" = $2`,
        [keyword, media.id],
      );
      expect(removed.rowCount).toBe(1);
      expectInvalidated(before, await snapshot(client, media), 1);
    });
  },
);

type Session = Awaited<ReturnType<typeof connect>>;

async function waitForBlock(observer: Session, waiting: Session, blocker: Session): Promise<void> {
  const deadline = Date.now() + 2000;
  do {
    const { rows } = await observer.client.query<{ blocked: boolean }>(
      'SELECT $2::integer = ANY(pg_blocking_pids($1::integer)) AS blocked',
      [waiting.identity.pid, blocker.identity.pid],
    );
    if (rows[0].blocked) return;
  } while (Date.now() < deadline);
  throw new Error('PostgreSQL did not observe the expected blocking relationship');
}

type ConcurrentFixtures = {
  movie: Media;
  tv: Media;
  genre: number;
  secondGenre: number;
  keyword: number;
  moveDestinations: Record<MediaTable, Media>;
};

async function concurrency(
  test: (
    observer: Session,
    first: Session,
    second: Session,
    fixtures: ConcurrentFixtures,
  ) => Promise<void>,
): Promise<void> {
  const sessions: Session[] = [];
  let fixtures: ConcurrentFixtures | undefined;
  try {
    for (let index = 0; index < 3; index++) {
      const session = await connect();
      sessions.push(session);
      const { address, port } = sessions[0].identity;
      expect(session.identity).toMatchObject({ address, port });
      await session.client.query('SET statement_timeout = 4000');
    }
    const [observer, first, second] = sessions;
    const { client } = observer;
    await client.query('BEGIN');
    const movie = await addMedia(client, 'movies');
    const tv = await addMedia(client, 'tv_shows');
    const moveDestinations = {
      movies: await addMedia(client, 'movies'),
      tv_shows: await addMedia(client, 'tv_shows'),
    };
    const genre = await addTaxonomy(client, 'genres');
    const secondGenre = await addTaxonomy(client, 'genres');
    const keyword = await addTaxonomy(client, 'keywords');
    await link(client, 'genres', genre, movie);
    await link(client, 'genres', genre, tv);
    await link(client, 'genres', secondGenre, movie);
    await link(client, 'genres', secondGenre, tv);
    await addEmbeddings(client, movie);
    await addEmbeddings(client, tv);
    // Commit fixtures so the worker transactions can see them, then delete them in finally.
    await client.query('COMMIT');
    fixtures = { movie, tv, genre, secondGenre, keyword, moveDestinations };
    await first.client.query('BEGIN');
    await second.client.query('BEGIN');
    await test(observer, first, second, fixtures);
  } finally {
    try {
      await Promise.all(sessions.map(({ client }) => client.query('ROLLBACK')));
      if (fixtures) {
        const { client } = sessions[0];
        await client.query('BEGIN');
        await client.query('DELETE FROM movies WHERE id = ANY($1::uuid[])', [
          [fixtures.movie.id, fixtures.moveDestinations.movies.id],
        ]);
        await client.query('DELETE FROM tv_shows WHERE id = ANY($1::uuid[])', [
          [fixtures.tv.id, fixtures.moveDestinations.tv_shows.id],
        ]);
        await client.query('DELETE FROM genres WHERE "tmdbId" = ANY($1::integer[])', [
          [fixtures.genre, fixtures.secondGenre],
        ]);
        await client.query('DELETE FROM keywords WHERE "tmdbId" = $1', [fixtures.keyword]);
        await client.query('COMMIT');
      }
    } finally {
      await Promise.all(sessions.map(({ client }) => client.end()));
    }
  }
}

describe('taxonomy rename concurrency', () => {
  it('waits for the coordination lock before taking a taxonomy row lock', async () => {
    await concurrency(async (observer, holder, renamer, { genre, movie }) => {
      await holder.client.query('SELECT id FROM embedding_coordination WHERE id = 1 FOR UPDATE');
      const before = await snapshot(observer.client, movie);
      const pending = rename(renamer.client, 'genres', [genre]);
      // Keep the original promise available for assertions and handle an early statement error.
      void pending.catch(() => undefined);

      await waitForBlock(observer, renamer, holder);
      await observer.client.query('BEGIN');
      await observer.client.query(
        'SELECT "tmdbId" FROM genres WHERE "tmdbId" = $1 FOR UPDATE NOWAIT',
        [genre],
      );
      await observer.client.query('ROLLBACK');
      expect(await snapshot(observer.client, movie)).toEqual(before);
      await holder.client.query('ROLLBACK');
      await pending;
      expectInvalidated(before, await snapshot(renamer.client, movie), 1);
    });
  });

  it('waits for a locked parent and invalidates its embedding atomically', async () => {
    await concurrency(async (observer, holder, renamer, { genre, movie, tv }) => {
      await holder.client.query('SELECT id FROM movies WHERE id = $1 FOR NO KEY UPDATE', [
        movie.id,
      ]);
      const movieBefore = await snapshot(observer.client, movie);
      const tvBefore = await snapshot(observer.client, tv);
      const pending = rename(renamer.client, 'genres', [genre]);
      void pending.catch(() => undefined);

      await waitForBlock(observer, renamer, holder);
      expect(await snapshot(observer.client, movie)).toEqual(movieBefore);
      expect(await snapshot(observer.client, tv)).toEqual(tvBefore);
      await holder.client.query('ROLLBACK');
      await pending;
      await renamer.client.query('COMMIT');
      expectInvalidated(movieBefore, await snapshot(observer.client, movie), 1);
      expectInvalidated(tvBefore, await snapshot(observer.client, tv), 1);
    });
  });

  it.each([true, false])(
    'preserves both increments for concurrent renames (same taxonomy row: %s)',
    async (sameRow) => {
      await concurrency(async (observer, first, second, { genre, secondGenre, movie, tv }) => {
        const movieBefore = await snapshot(observer.client, movie);
        const tvBefore = await snapshot(observer.client, tv);
        await rename(first.client, 'genres', [genre]);
        const pending = rename(second.client, 'genres', [sameRow ? genre : secondGenre]);
        void pending.catch(() => undefined);

        await waitForBlock(observer, second, first);
        await first.client.query('COMMIT');
        await pending;
        await second.client.query('COMMIT');

        expectInvalidated(movieBefore, await snapshot(observer.client, movie), 2);
        expectInvalidated(tvBefore, await snapshot(observer.client, tv), 2);
      });
    },
  );

  it('includes a concurrently inserted junction before invalidating the parent', async () => {
    await concurrency(async (observer, writer, renamer, { keyword, movie }) => {
      await link(writer.client, 'keywords', keyword, movie);
      await writer.client.query('DELETE FROM media_embeddings WHERE movie_id = $1', [movie.id]);
      await addEmbeddings(writer.client, movie);
      const linked = await snapshot(writer.client, movie);
      const pending = rename(renamer.client, 'keywords', [keyword]);
      void pending.catch(() => undefined);

      await waitForBlock(observer, renamer, writer);
      await writer.client.query('COMMIT');
      await pending;
      await renamer.client.query('COMMIT');

      expectInvalidated(linked, await snapshot(observer.client, movie), 1);
    });
  });

  it.each<{ taxonomy: Taxonomy; mediaTable: MediaTable }>([
    { taxonomy: 'genres', mediaTable: 'movies' },
    { taxonomy: 'genres', mediaTable: 'tv_shows' },
    { taxonomy: 'keywords', mediaTable: 'movies' },
    { taxonomy: 'keywords', mediaTable: 'tv_shows' },
  ])(
    'includes a concurrently moved $taxonomy junction for $mediaTable',
    async ({ taxonomy, mediaTable }) => {
      await concurrency(async (observer, mover, renamer, fixtures) => {
        const source = mediaTable === 'movies' ? fixtures.movie : fixtures.tv;
        const destination = fixtures.moveDestinations[mediaTable];
        const taxonomyId = taxonomy === 'genres' ? fixtures.genre : fixtures.keyword;
        if (taxonomy === 'keywords') {
          await link(observer.client, taxonomy, taxonomyId, source);
        }
        const moved = await mover.client.query(
          `UPDATE "${taxonomies[taxonomy][mediaTable]}" SET "B" = $2 WHERE "A" = $1 AND "B" = $3`,
          [taxonomyId, destination.id, source.id],
        );
        expect(moved.rowCount).toBe(1);
        await addEmbeddings(mover.client, destination);
        const before = await snapshot(mover.client, destination);
        const pending = rename(renamer.client, taxonomy, [taxonomyId]);
        void pending.catch(() => undefined);

        await waitForBlock(observer, renamer, mover);
        await mover.client.query('COMMIT');
        await pending;
        await renamer.client.query('COMMIT');

        const { rows } = await observer.client.query<{ B: string }>(
          `SELECT "B" FROM "${taxonomies[taxonomy][mediaTable]}" WHERE "A" = $1`,
          [taxonomyId],
        );
        expect(rows).toEqual([{ B: destination.id }]);
        expectInvalidated(before, await snapshot(observer.client, destination), 1);
      });
    },
  );

  it('rolls back a deadlock victim and lets its full transaction retry', async () => {
    await concurrency(async (observer, first, second, { genre, secondGenre, movie, tv }) => {
      const movieBefore = await snapshot(observer.client, movie);
      const tvBefore = await snapshot(observer.client, tv);
      await rename(first.client, 'genres', [genre]);
      const secondRename = rename(second.client, 'genres', [secondGenre]);
      void secondRename.catch(() => undefined);
      await waitForBlock(observer, second, first);

      // The first transaction holds the shared parents. The second holds the taxonomy row.
      // Requesting that row from the first transaction closes the lock cycle.
      const [firstResult, secondResult] = await Promise.allSettled([
        rename(first.client, 'genres', [secondGenre]),
        secondRename,
      ]);
      const firstAborted = firstResult.status === 'rejected';
      const victim = firstAborted ? first : second;
      const survivor = firstAborted ? second : first;
      expect(firstAborted ? secondResult : firstResult).toMatchObject({ status: 'fulfilled' });
      expect(firstAborted ? firstResult : secondResult).toMatchObject({
        status: 'rejected',
        reason: { code: '40P01' },
      });
      await victim.client.query('ROLLBACK');
      await survivor.client.query('COMMIT');

      const committedIncrements = firstAborted ? 1 : 2;
      expectInvalidated(movieBefore, await snapshot(observer.client, movie), committedIncrements);
      expectInvalidated(tvBefore, await snapshot(observer.client, tv), committedIncrements);

      await victim.client.query('BEGIN');
      if (firstAborted) await rename(victim.client, 'genres', [genre]);
      await rename(victim.client, 'genres', [secondGenre]);
      await victim.client.query('COMMIT');

      expectInvalidated(movieBefore, await snapshot(observer.client, movie), 3);
      expectInvalidated(tvBefore, await snapshot(observer.client, tv), 3);
      const { rows } = await observer.client.query<{ id: number; name: string }>(
        'SELECT "tmdbId" AS id, name FROM genres WHERE "tmdbId" = ANY($1::integer[])',
        [[genre, secondGenre]],
      );
      expect(rows).toHaveLength(2);
      expect(rows).toEqual(
        expect.arrayContaining([
          { id: genre, name: 'Original renamed' },
          { id: secondGenre, name: 'Original renamed renamed' },
        ]),
      );
    });
  }, 10000);
});
