import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from './prisma.service.js';
import { latestFeedback, mediaKey, feedbackRating, suppressed } from './recommendation-feedback.js';
import {
  EMBEDDING_DIMENSIONS,
  VectorExtensionStatus,
  VectorValidationResult,
} from '@cinesphere/shared';
import { Prisma } from '@prisma/client';
import { isUUID } from 'class-validator';
import { isDeepStrictEqual } from 'node:util';
import {
  CurrentMedia,
  SimilarityTitle,
  VectorEmbeddingRepository,
} from './vector-embedding.repository.js';

export type MediaRef = Pick<SimilarityTitle, 'mediaType' | 'mediaId'>;

export interface ClusteringItem extends SimilarityTitle {
  title: string;
  genres: string[];
  keywords: string[];
  embedding: number[];
}

interface ScoringSnapshot {
  vectors: Map<string, number[]>;
  rated: { item: CurrentMedia; rating: number }[];
  pool: { item: CurrentMedia; cosine: number; recentSimilarity: number | null }[];
}

export interface PreferenceCandidate {
  title: SimilarityTitle;
  cosineSimilarity: number;
}

export const MAX_CANDIDATES = 500;

export interface SimilarityRefresh {
  eligibleCount: number;
  recomputed: number;
  reranked: number;
  replaced: number;
  removedEdges: number;
}

export interface SimilarityBatch {
  eligibleCount: number;
  nextAfter: string | null;
  results: {
    source: SimilarityTitle;
    neighbours: { target: SimilarityTitle; rank: number; cosineSimilarity: number }[];
  }[];
}

interface ExtensionRow {
  name: string;
  installed_version: string | null;
  comment: string | null;
}

interface DistanceRow {
  distance: number;
}

@Injectable()
export class VectorRepository {
  private readonly logger = new Logger(VectorRepository.name);

  readonly embeddings: VectorEmbeddingRepository;

  constructor(private readonly prisma: PrismaService) {
    this.embeddings = new VectorEmbeddingRepository(prisma);
  }

  /** A preference centroid is not a catalogue title. Rank the full eligible set exactly. */
  public async preferenceCandidates(
    userId: string,
    positive: number[],
    take: number,
  ): Promise<PreferenceCandidate[]> {
    if (!isUUID(userId) || !Number.isInteger(take) || take < 1 || take > MAX_CANDIDATES)
      throw new RangeError('INVALID_CANDIDATE_REQUEST');
    const profile = this.serializeVector(positive, EMBEDDING_DIMENSIONS);
    if (!profile.valid || !profile.serialized) throw new Error('INVALID_POSITIVE_PROFILE');

    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        const active = await this.embeddings.activeVectors(tx);
        if (!active.length) return [];
        const feedback = await latestFeedback(tx, userId);
        const byId = new Map(
          active
            .filter((v) => !suppressed(feedback.get(mediaKey(v))?.feedbackType))
            .map((vector) => [vector.id, vector]),
        );
        // Rank exactly before loading cast and taxonomy. Filtering this ordered
        // superset in the same snapshot preserves ties and fills eligibility gaps.
        const rows = await tx.$queryRaw<{ id: string; distance: number }[]>`
          WITH pool AS MATERIALIZED (
            SELECT e.id, e.movie_id, e.tv_show_id, e.embedding
            FROM media_embeddings e
            WHERE e.id = ANY(${[...byId.keys()]}::uuid[])
              AND NOT EXISTS (
                SELECT 1 FROM user_library_entries l
                WHERE l.user_id = ${userId}::uuid
                  AND (l.movie_id = e.movie_id OR l.tv_show_id = e.tv_show_id)
              )
          )
          SELECT id, embedding <=> ${profile.serialized}::vector AS distance FROM pool
          ORDER BY distance, movie_id NULLS LAST, tv_show_id`;
        const results: PreferenceCandidate[] = [];
        for (let offset = 0; offset < rows.length; offset += take) {
          const page = rows.slice(offset, offset + take);
          const movies: string[] = [];
          const shows: string[] = [];
          for (const { id } of page) {
            const vector = byId.get(id);
            if (vector?.movieId) movies.push(vector.movieId);
            else if (vector?.tvShowId) shows.push(vector.tvShowId);
            else throw new Error('INVALID_CANDIDATE_RESULT');
          }
          const titles = await this.embeddings.similarityTitles(tx, { movies, shows });
          const valid = new Map(titles.map((title) => [title.embeddingId, title]));
          for (const { id, distance } of page) {
            const title = valid.get(id);
            if (!title) continue;
            if (!Number.isFinite(distance)) throw new Error('INVALID_CANDIDATE_RESULT');
            results.push({ title, cosineSimilarity: this.distanceToSimilarity(distance) });
            if (results.length === take) return results;
          }
        }
        return results;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30000 },
    );
  }

  /** Resolve scoring inputs together. Never score an old candidate against a replacement vector. */
  public async scoringSnapshot(
    userId: string,
    candidates: PreferenceCandidate[],
    since: Date,
    now: Date,
    recommended: readonly MediaRef[],
    includeVectors = false,
  ): Promise<ScoringSnapshot> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        const entries = await tx.userLibraryEntry.findMany({
          where: { userId },
          select: {
            movieId: true,
            tvShowId: true,
            personalRating: true,
            viewingEvents: {
              where: { watchedAt: { gte: since, lte: now } },
              take: 1,
              select: { id: true },
            },
          },
        });
        const key = (r: MediaRef): string => r.mediaType + ':' + r.mediaId;
        const library = new Map(
          entries.map((e) => [e.movieId ? 'MOVIE:' + e.movieId : 'TV:' + e.tvShowId, e]),
        );
        const feedback = await latestFeedback(tx, userId);
        const signals = [...feedback.values()].filter(
          (e) => feedbackRating(e.feedbackType) !== null,
        );
        const suggested = new Set(recommended.map(key));
        const requested = [...candidates.map((c) => c.title), ...recommended];
        const current = await this.embeddings.currentMedia(tx, {
          movies: [
            ...[...entries, ...signals].flatMap((e) => (e.movieId ? [e.movieId] : [])),
            ...requested.filter((t) => t.mediaType === 'MOVIE').map((t) => t.mediaId),
          ],
          shows: [
            ...[...entries, ...signals].flatMap((e) => (e.tvShowId ? [e.tvShowId] : [])),
            ...requested.filter((t) => t.mediaType === 'TV').map((t) => t.mediaId),
          ],
        });
        const byId = new Map(current.map((item) => [item.title.embeddingId, item]));
        const rated: ScoringSnapshot['rated'] = [];
        const recent: string[] = [];
        for (const item of current) {
          const ref = key(item.title);
          const entry = library.get(ref);
          const rating =
            entry?.personalRating?.toNumber() ?? feedbackRating(feedback.get(ref)?.feedbackType);
          if (rating !== null) rated.push({ item, rating });
          if (entry?.viewingEvents.length || suggested.has(ref))
            recent.push(item.title.embeddingId);
        }
        const similarities = new Map<string, number>();
        if (recent.length) {
          const rows = await tx.$queryRaw<{ id: string; distance: number }[]>`
          SELECT c.id, min(c.embedding <=> h.embedding) AS distance
          FROM media_embeddings c CROSS JOIN media_embeddings h
          WHERE c.id = ANY(${candidates.map((c) => c.title.embeddingId)}::uuid[])
            AND h.id = ANY(${recent}::uuid[]) GROUP BY c.id`;
          for (const row of rows) {
            if (!Number.isFinite(row.distance)) throw new Error('INVALID_RECENT_DISTANCE');
            similarities.set(row.id, this.distanceToSimilarity(row.distance));
          }
        }
        const pool = candidates.map(({ title, cosineSimilarity }) => {
          const item = byId.get(title.embeddingId);
          if (
            !item ||
            key(item.title) !== key(title) ||
            item.title.contentHash !== title.contentHash ||
            item.title.metadataRevision !== title.metadataRevision ||
            library.has(key(title)) ||
            suppressed(feedback.get(key(title))?.feedbackType) ||
            (recent.length && !similarities.has(title.embeddingId))
          )
            throw new Error('STALE_CANDIDATE_POOL');
          return {
            item,
            cosine: cosineSimilarity,
            recentSimilarity: suggested.has(key(title))
              ? 1
              : (similarities.get(title.embeddingId) ?? null),
          };
        });
        const vectors = new Map<string, number[]>();
        if (includeVectors) {
          const ids = pool.map(({ item }) => item.title.embeddingId);
          const rows = await tx.$queryRaw<{ id: string; value: string }[]>`
            SELECT id, embedding::text AS value FROM media_embeddings
            WHERE id = ANY(${ids}::uuid[])`;
          for (const row of rows) {
            const vector = this.deserializeVector(row.value);
            if (vector?.length !== EMBEDDING_DIMENSIONS)
              throw new Error('INVALID_CANDIDATE_VECTOR');
            vectors.set(row.id, vector);
          }
          if (vectors.size !== ids.length) throw new Error('STALE_CANDIDATE_POOL');
        }
        return { rated, pool, vectors };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30000 },
    );
  }

  /** Validate identity and materialize the entire input before starting offline fits. */
  public async clusteringSnapshot(
    oid: string,
    system: string,
    database: 'cinesphere' | 'cinesphere_test' = 'cinesphere',
  ): Promise<ClusteringItem[]> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        const [identity] = await tx.$queryRaw<{ ok: boolean }[]>`
        SELECT current_database() = ${database} AND current_user = 'cinesphere_user'
          AND session_user = current_user AND NOT pg_is_in_recovery()
          AND current_setting('transaction_read_only') = 'on'
          AND (SELECT oid::text FROM pg_catalog.pg_database WHERE datname=current_database()) = ${oid}
          AND (SELECT system_identifier::text FROM pg_catalog.pg_control_system()) = ${system} AS ok`;
        if (identity?.ok !== true) throw new Error('CLUSTER_TARGET_MISMATCH');
        return this.clusterItems(tx);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 60000 },
    );
  }

  private async clusterItems(tx: Prisma.TransactionClient): Promise<ClusteringItem[]> {
    const media = await this.embeddings.currentMedia(tx);
    if (media.length < 30 || media.length > 10000) throw new Error('CLUSTER_GRID_SIZE');
    const items: ClusteringItem[] = [];
    for (let i = 0; i < media.length; i += 512) {
      const page = media.slice(i, i + 512);
      const rows = await tx.$queryRaw<{ id: string; value: string }[]>`
          SELECT id, embedding::text AS value FROM media_embeddings
          WHERE id = ANY(${page.map((m) => m.title.embeddingId)}::uuid[])`;
      const vectors = new Map(rows.map((row) => [row.id, this.deserializeVector(row.value)]));
      for (const { title, displayTitle, genres, keywords } of page) {
        const embedding = vectors.get(title.embeddingId);
        if (embedding?.length !== EMBEDDING_DIMENSIONS) throw new Error('INVALID_CLUSTER_VECTOR');
        items.push({ ...title, title: displayTitle, genres, keywords, embedding });
      }
    }
    return items;
  }

  public async withCurrentClusterInput<T>(
    items: ClusteringItem[],
    publish: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        // Only fence publication. Never hold locks across the Python fit.
        await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
        await tx.$executeRaw`LOCK TABLE movies, tv_shows, embedding_coordination, media_embeddings IN SHARE MODE`;
        if (!isDeepStrictEqual(await this.clusterItems(tx), items))
          throw new Error('STALE_CLUSTER_INPUT');
        return publish(tx);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 60000 },
    );
  }

  /** Exact cross-media neighbours. Each batch describes one read-only snapshot. */
  public async computeSimilarityBatch(
    after: string | null = null,
    take = 32,
    topN = 20,
  ): Promise<SimilarityBatch> {
    if (
      !Number.isInteger(take) ||
      take < 1 ||
      take > 128 ||
      !Number.isInteger(topN) ||
      topN < 1 ||
      topN > 100 ||
      (after !== null && !isUUID(after))
    )
      throw new RangeError('INVALID_SIMILARITY_BATCH');

    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        const titles = await this.embeddings.similarityTitles(tx);
        const start =
          after === null ? 0 : titles.findIndex((t) => t.embeddingId > after.toLowerCase());
        const sources = start < 0 ? [] : titles.slice(start, start + take);
        if (!sources.length) return { eligibleCount: titles.length, nextAfter: null, results: [] };
        const results = await this.rankSources(tx, titles, sources, topN);
        const nextAfter =
          start + sources.length < titles.length ? sources[sources.length - 1].embeddingId : null;
        return { eligibleCount: titles.length, nextAfter, results };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30000 },
    );
  }

  /** Publish one consistent snapshot. Only refresh writers exclude each other. */
  public async refreshSimilarities(
    beforeCommit?: (summary: SimilarityRefresh, tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<SimilarityRefresh> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`LOCK TABLE media_similarities IN SHARE ROW EXCLUSIVE MODE NOWAIT`;
        const titles = await this.embeddings.similarityTitles(tx);
        const ids = titles.map((t) => t.embeddingId);
        const removedEdges = await tx.$executeRaw`DELETE FROM media_similarities
        WHERE NOT (source_id = ANY(${ids}::uuid[])) OR NOT (target_id = ANY(${ids}::uuid[]))`;
        const previous = await tx.$queryRaw<
          { source: string; target: string; rank: number; score: number }[]
        >`
        SELECT source_id AS source,target_id AS target,rank,cosine_similarity AS score
        FROM media_similarities ORDER BY source_id,rank`;
        const cache = new Map<string, typeof previous>();
        for (const edge of previous) {
          const group = cache.get(edge.source) ?? [];
          group.push(edge);
          cache.set(edge.source, group);
        }

        // Missing targets require a full refill. For intact lists only new embeddings
        // can outrank a surviving neighbour, including on the reverse side of an edge.
        const limit = Math.min(20, Math.max(0, titles.length - 1));
        const additions = ids.filter((id) => !cache.has(id));
        const refill: SimilarityTitle[] = [];
        const revisit: SimilarityTitle[] = [];
        for (const title of titles) {
          const rows = cache.get(title.embeddingId) ?? [];
          if (rows.length !== limit || rows.some((r, i) => r.rank !== i + 1)) refill.push(title);
          else if (limit && additions.length) revisit.push(title);
        }
        let replaced = 0;
        for (const group of [refill, revisit]) {
          for (let i = 0; i < group.length; i += 128) {
            const results = await this.rankSources(
              tx,
              titles,
              group.slice(i, i + 128),
              20,
              group === revisit ? additions : undefined,
            );
            const changed = results.filter(({ source, neighbours }) => {
              if (neighbours.length !== limit) throw new Error('INCOMPLETE_SIMILARITY_RESULT');
              const old = cache.get(source.embeddingId) ?? [];
              return (
                old.length !== limit ||
                neighbours.some(
                  (n, index) =>
                    old[index].target !== n.target.embeddingId ||
                    old[index].rank !== n.rank ||
                    old[index].score !== n.cosineSimilarity,
                )
              );
            });
            if (!changed.length) continue;
            await tx.$executeRaw`DELETE FROM media_similarities WHERE source_id=ANY(${changed.map((r) => r.source.embeddingId)}::uuid[])`;
            const values = changed.flatMap(({ source, neighbours }) =>
              neighbours.map(
                (n) =>
                  Prisma.sql`(${source.embeddingId}::uuid,${n.target.embeddingId}::uuid,${n.rank},${n.cosineSimilarity})`,
              ),
            );
            if (values.length)
              await tx.$executeRaw`INSERT INTO media_similarities(source_id,target_id,rank,cosine_similarity) VALUES ${Prisma.join(values)}`;
            replaced += changed.length;
          }
        }
        const summary = {
          eligibleCount: titles.length,
          recomputed: refill.length,
          reranked: revisit.length,
          replaced,
          removedEdges,
        };
        await beforeCommit?.(summary, tx);
        return summary;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 120000 },
    );
  }

  private async rankSources(
    tx: Prisma.TransactionClient,
    titles: SimilarityTitle[],
    sources: SimilarityTitle[],
    topN: number,
    additions?: string[],
  ): Promise<SimilarityBatch['results']> {
    const cached = additions
      ? Prisma.sql`, ARRAY(SELECT target_id FROM media_similarities WHERE source_id=p.id) AS cached`
      : Prisma.empty;
    const filter = additions
      ? Prisma.sql`AND (t.id=ANY(s.cached) OR t.id=ANY(${additions}::uuid[]))`
      : Prisma.empty;
    const byId = new Map(titles.map((t) => [t.embeddingId, t]));
    // Materialize the eligible pool so an approximate index cannot change exact ranks.
    const pairs = await tx.$queryRaw<{ sourceId: string; targetId: string; distance: number }[]>`
        WITH pool AS MATERIALIZED (
          SELECT id, embedding, movie_id, tv_show_id FROM media_embeddings
          WHERE id = ANY(${[...byId.keys()]}::uuid[])
        ), sources AS MATERIALIZED (
          SELECT p.* ${cached} FROM pool p WHERE p.id = ANY(${sources.map((t) => t.embeddingId)}::uuid[])
        )
        SELECT s.id AS "sourceId", n.id AS "targetId", n.distance
        FROM sources s CROSS JOIN LATERAL (
          SELECT t.id, t.embedding <=> s.embedding AS distance, t.movie_id, t.tv_show_id
          FROM pool t WHERE t.id <> s.id ${filter}
          ORDER BY distance, t.movie_id NULLS LAST, t.tv_show_id
          LIMIT ${topN}
        ) n
        ORDER BY s.id, n.distance, n.movie_id NULLS LAST, n.tv_show_id`;
    const results: SimilarityBatch['results'] = sources.map((source) => ({
      source,
      neighbours: [],
    }));
    const groups = new Map(results.map((group) => [group.source.embeddingId, group]));
    for (const pair of pairs) {
      const group = groups.get(pair.sourceId);
      const target = byId.get(pair.targetId);
      if (!group || !target || !Number.isFinite(pair.distance))
        throw new Error('INVALID_SIMILARITY_RESULT');
      group.neighbours.push({
        target,
        rank: group.neighbours.length + 1,
        cosineSimilarity: this.distanceToSimilarity(pair.distance),
      });
    }
    return results;
  }

  /**
   * Serialize a number array into pgvector literal format: '[0.1, 0.2, 0.3]'.
   * Validates array non-emptiness, element finiteness, and prevents NaN or Infinity injection.
   */
  serializeVector(vector: number[], expectedDimension?: number): VectorValidationResult {
    if (!Array.isArray(vector) || vector.length === 0) {
      return { valid: false, error: 'Vector must be a non-empty array of numbers' };
    }

    if (expectedDimension !== undefined && vector.length !== expectedDimension) {
      return {
        valid: false,
        error: `Vector dimension mismatch: expected ${expectedDimension}, got ${vector.length}`,
      };
    }

    let isZeroVector = true;
    for (let i = 0; i < vector.length; i++) {
      const val = vector[i];
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        return {
          valid: false,
          error: `Vector contains invalid element at index ${i}: ${val}`,
        };
      }
      if (val !== 0) {
        isZeroVector = false;
      }
    }

    if (isZeroVector) {
      return {
        valid: false,
        error: 'Vector cannot be an all-zero vector (cosine similarity is undefined)',
      };
    }

    // Format safely as JSON-like array string: '[v1, v2, ...]'
    return {
      valid: true,
      serialized: `[${vector.join(',')}]`,
    };
  }

  /**
   * Deserialize a pgvector string representation ('[0.1,0.2,...]') into a number array.
   */
  deserializeVector(vectorStr: string | null | undefined): number[] | null {
    if (!vectorStr || typeof vectorStr !== 'string') {
      return null;
    }

    const trimmed = vectorStr.trim();
    if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
      return null;
    }

    const inner = trimmed.slice(1, -1).trim();
    if (inner.length === 0) {
      return [];
    }

    const elements = inner.split(',').map((s) => Number(s.trim()));
    if (elements.some((num) => !Number.isFinite(num))) {
      return null;
    }

    return elements;
  }

  /**
   * Convert pgvector cosine distance (0 to 2) to cosine similarity (-1 to 1).
   * Cosine distance <=> is defined as 1 - cosine_similarity.
   * Therefore, cosine_similarity = 1 - cosine_distance.
   * Clamp result safely within [-1, 1] to avoid float precision drift.
   */
  distanceToSimilarity(cosineDistance: number): number {
    if (isNaN(cosineDistance) || !Number.isFinite(cosineDistance)) {
      return 0;
    }
    const similarity = 1 - cosineDistance;
    return Math.max(-1, Math.min(1, similarity));
  }

  /**
   * Check if the PostgreSQL pgvector extension is installed and get version metadata.
   */
  async isPgvectorInstalled(): Promise<VectorExtensionStatus> {
    try {
      const rows = await this.prisma.$queryRaw<ExtensionRow[]>`
        SELECT name, installed_version, comment
        FROM pg_available_extensions
        WHERE name = 'vector'
        LIMIT 1;
      `;

      if (rows && rows.length > 0 && rows[0].installed_version) {
        return {
          installed: true,
          version: rows[0].installed_version,
          comment: rows[0].comment,
        };
      }

      return {
        installed: false,
        version: null,
        comment: null,
      };
    } catch (error) {
      this.logger.warn('Failed to query pg_extension status', error);
      return {
        installed: false,
        version: null,
        comment: error instanceof Error ? error.message : 'Database query failed',
      };
    }
  }

  /**
   * Test a parameterized vector calculation to verify that pgvector operators (<=>) work.
   * Compares collinear vectors [1, 2, 3] and [2, 4, 6], where cosine distance is 0 and similarity is 1.0.
   */
  async testVectorCosineSimilarity(): Promise<{
    sampleCosineDistance: number;
    sampleCosineSimilarity: number;
    success: boolean;
  }> {
    try {
      const rows = await this.prisma.$queryRaw<DistanceRow[]>`
        SELECT ('[1, 2, 3]'::vector <=> '[2, 4, 6]'::vector)::float AS distance;
      `;

      if (rows && rows.length > 0) {
        const distance = Number(rows[0].distance);
        return {
          sampleCosineDistance: distance,
          sampleCosineSimilarity: this.distanceToSimilarity(distance),
          success: true,
        };
      }

      return {
        sampleCosineDistance: -1,
        sampleCosineSimilarity: -1,
        success: false,
      };
    } catch (error) {
      this.logger.error('Failed to run test vector operation in PostgreSQL', error);
      return {
        sampleCosineDistance: -1,
        sampleCosineSimilarity: -1,
        success: false,
      };
    }
  }
}
