import { Client } from 'pg';
import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL_NAME,
  EMBEDDING_MODEL_VERSION,
} from '@cinesphere/shared';
import { contentHash } from '../../../api/src/embeddings/canonical-text';
import { getE2eDatabaseUrl } from '../config/database-config';

export const anchor = { tmdbId: 9000101, title: '[E2E] Orbit Pilot', x: 1, y: 0 };
export const candidate = { tmdbId: 9000102, title: '[E2E] Lunar Mission', x: 0.8, y: 0.6 };

// Model the eligible TMDB branch on a disposable test DB only. The original
// synthetic catalogue rows stay ineligible. No TMDB calls or model downloads.
export async function seedRecommendationMovies(
  movies: readonly (typeof anchor)[] = [anchor, candidate],
): Promise<void> {
  const connectionString = getE2eDatabaseUrl();
  const client = new Client({ connectionString });
  await client.connect();
  try {
    const db = await client.query('SELECT current_database() AS name');
    if (db.rows[0].name !== new URL(connectionString).pathname.slice(1))
      throw new Error('Unexpected E2E database');
    await client.query('BEGIN');
    for (const { tmdbId, title, x, y } of movies) {
      const overview = title + ' explores space.';
      await client.query(
        `INSERT INTO movies ("tmdbId",title,overview,provenance) VALUES ($1,$2,$3,'TMDB') ON CONFLICT ("tmdbId") DO NOTHING`,
        [tmdbId, title, overview],
      );
      const result = await client.query<{ id: string }>(
        `SELECT id FROM movies WHERE "tmdbId"=$1 AND title=$2 AND overview=$3 AND provenance='TMDB'`,
        [tmdbId, title, overview],
      );
      if (result.rowCount !== 1) throw new Error('Conflicting recommendation fixture');
      const mediaId = result.rows[0].id;
      const hash = contentHash({
        mediaType: 'MOVIE',
        mediaId,
        metadataRevision: 0,
        title,
        overview,
        provenance: 'TMDB',
        genres: [],
        keywords: [],
        cast: [],
        originalTitle: null,
        tagline: null,
        year: null,
      });
      const vector = JSON.stringify([x, y, ...Array(EMBEDDING_DIMENSIONS - 2).fill(0)]);
      await client.query(
        `INSERT INTO media_embeddings
 (movie_id,embedding,model_name,model_version,dimensions,content_hash,
 metadata_revision,lifecycle_stage,status,embedding_stale,generated_at)
 SELECT $1::uuid,$2::vector,$3,$4,$5,$6,0,'ACTIVE','COMPLETED',false,clock_timestamp()
 WHERE NOT EXISTS (SELECT 1 FROM media_embeddings WHERE movie_id=$1::uuid)`,
        [
          mediaId,
          vector,
          EMBEDDING_MODEL_NAME,
          EMBEDDING_MODEL_VERSION,
          EMBEDDING_DIMENSIONS,
          hash,
        ],
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}
