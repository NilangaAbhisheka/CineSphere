import { type MediaEmbedding, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import {
  EmbeddingInput,
  RecommendationFeedbackType,
  EmbeddingOutput,
  EMBEDDING_MODEL_NAME,
  EMBEDDING_MODEL_VERSION,
  EMBEDDING_DIMENSIONS,
} from '@cinesphere/shared';
import { contentHash, hasUsableMetadata } from '../embeddings/canonical-text.js';
import {
  dailyBinding,
  dailyWindow,
  requireLocalCatalogue,
  DailyTarget,
  DailyWindow,
} from '../embeddings/daily-generation.js';
import { PIPELINE_NAMES } from '../observability/observability.constants.js';
import { PrismaService } from './prisma.service.js';
import { latestFeedback, mediaKey } from './recommendation-feedback.js';
import {
  consumeDevelopmentGenerationPermit,
  DevelopmentGenerationPermit,
} from '../embeddings/development-generation.js';

export interface DisposableEmbeddingTarget {
  databaseName: string;
  databaseOid: number;
  systemIdentifier: string;
  serverAddress: string;
  port: number;
}
export interface EmbeddingCapability {
  readonly target: Readonly<DisposableEmbeddingTarget>;
  readonly kind: 'DISPOSABLE' | 'DEVELOPMENT' | 'DAILY';
  readonly window?: DailyWindow;
}
export interface EmbeddingLease {
  owner: string;
  token: bigint;
}
export type EligibilityCategory =
  'INELIGIBLE_PROVENANCE' | 'INSUFFICIENT_METADATA' | 'CURRENT' | 'STALE' | 'MISSING';
export interface EmbeddingCandidate {
  input: EmbeddingInput;
  category: EligibilityCategory;
}
type Tx = Prisma.TransactionClient;
export interface PreferenceRecord {
  feedback?: RecommendationFeedbackType;
  mediaType: SimilarityTitle['mediaType'];
  mediaId: string;
  rating: number | null;
  embedding: number[];
}
export interface SimilarityTitle {
  mediaType: EmbeddingInput['mediaType'];
  mediaId: string;
  embeddingId: string;
  metadataRevision: number;
  contentHash: string;
}
export interface CurrentMedia {
  title: SimilarityTitle;
  displayTitle: string;
  posterPath: string | null;
  genres: string[];
  keywords: string[];
  voteAverage: number | null;
  voteCount: number | null;
  popularity: number | null;
  released: Date | null;
}
const taxonomy = {
  genres: { select: { name: true } },
  keywords: { select: { name: true } },
} as const;
const inputRelations = {
  ...taxonomy,
  personCredits: { select: { person: { select: { name: true, tmdbId: true } } } },
} as const;
type InputRow =
  | Prisma.MovieGetPayload<{ include: typeof inputRelations }>
  | Prisma.TvShowGetPayload<{ include: typeof inputRelations }>;

export interface InferenceAttempt {
  runId: string;
  startedAtMs: number;
  finishedAtMs: number;
}

export function validateAttemptOutput(
  input: EmbeddingInput,
  output: EmbeddingOutput,
  attempt: InferenceAttempt,
): void {
  if (
    output.runId !== attempt.runId ||
    output.mediaId !== input.mediaId ||
    output.mediaType !== input.mediaType ||
    output.metadataRevision !== input.metadataRevision ||
    output.contentHash !== contentHash(input) ||
    output.modelName !== EMBEDDING_MODEL_NAME ||
    output.modelVersion !== EMBEDDING_MODEL_VERSION ||
    output.dimension !== EMBEDDING_DIMENSIONS
  )
    throw new Error('OUTPUT_IDENTITY_MISMATCH');
  const generated = Date.parse(output.generatedAt);
  // Both processes use the same machine clock, and the wire format is canonical UTC milliseconds.
  if (
    !Number.isSafeInteger(attempt.startedAtMs) ||
    !Number.isSafeInteger(attempt.finishedAtMs) ||
    !Number.isFinite(generated) ||
    new Date(generated).toISOString() !== output.generatedAt ||
    generated < attempt.startedAtMs ||
    generated > attempt.finishedAtMs
  )
    throw new Error('INVALID_ATTEMPT_TIMESTAMP');
  if (output.status === 'COMPLETED') validateGeneratedEmbedding(input, output);
  else if (
    output.status !== 'FAILED' ||
    output.embedding !== null ||
    typeof output.error !== 'string' ||
    !/^[A-Z_]{1,80}$/.test(output.error)
  )
    throw new Error('INVALID_EMBEDDING_OUTPUT');
}

export function validateGeneratedEmbedding(input: EmbeddingInput, output: EmbeddingOutput): void {
  if (
    input.provenance !== 'TMDB' ||
    !hasUsableMetadata(input) ||
    output.status !== 'COMPLETED' ||
    output.error !== null ||
    output.mediaId !== input.mediaId ||
    output.mediaType !== input.mediaType ||
    output.metadataRevision !== input.metadataRevision ||
    output.contentHash !== contentHash(input) ||
    output.modelName !== EMBEDDING_MODEL_NAME ||
    output.modelVersion !== EMBEDDING_MODEL_VERSION ||
    output.dimension !== EMBEDDING_DIMENSIONS ||
    !Number.isFinite(Date.parse(output.generatedAt)) ||
    !Array.isArray(output.embedding) ||
    output.embedding.length !== EMBEDDING_DIMENSIONS ||
    output.embedding.some((v) => typeof v !== 'number' || !Number.isFinite(v))
  ) {
    throw new Error('INVALID_EMBEDDING_OUTPUT');
  }
  const norm = Math.sqrt(output.embedding.reduce((sum, v) => sum + v * v, 0));
  if (Math.abs(norm - 1) > 0.001) throw new Error('INVALID_EMBEDDING_NORM');
}

/** VectorRepository's embedding operations. No mutation is available without an
 * instance-bound capability for a verified disposable or explicitly authorized development target. */
export class VectorEmbeddingRepository {
  private readonly capabilities = new WeakSet<EmbeddingCapability>();
  private readonly development = new WeakMap<
    EmbeddingCapability,
    { role: string; check: () => void }
  >();
  constructor(private readonly prisma: PrismaService) {}

  async verifyDisposable(expected: DisposableEmbeddingTarget): Promise<EmbeddingCapability> {
    if (
      !/^cinesphere_test_m1d_[a-f0-9]{32}$/.test(expected.databaseName) ||
      expected.databaseOid === 16384 ||
      !Number.isInteger(expected.databaseOid) ||
      expected.databaseOid <= 0 ||
      !/^\d+$/.test(expected.systemIdentifier)
    ) {
      throw new Error('DISPOSABLE_TARGET_REQUIRED');
    }
    await this.identity(this.prisma, expected);
    const capability = Object.freeze({
      kind: 'DISPOSABLE' as const,
      target: Object.freeze({ ...expected }),
    });
    this.capabilities.add(capability);
    return capability;
  }

  async verifyDevelopment(permit: DevelopmentGenerationPermit): Promise<EmbeddingCapability> {
    const { request, check } = consumeDevelopmentGenerationPermit(permit);
    await this.identity(this.prisma, request.target, request.target.role);
    check();
    const capability = Object.freeze({ kind: 'DEVELOPMENT' as const, target: request.target });
    this.capabilities.add(capability);
    this.development.set(capability, { role: request.target.role, check });
    return capability;
  }

  /** Read-only configuration for an operator to approve locally. */
  async dailySettings(): Promise<{ since: string; binding: string }> {
    requireLocalCatalogue();
    const target = await this.readIdentity(this.prisma);
    if (target.databaseName !== 'cinesphere') throw new Error('DATABASE_IDENTITY_MISMATCH');
    const since = process.env.CATALOGUE_EMBEDDINGS_SINCE || new Date().toISOString();
    if (!Number.isFinite(Date.parse(since))) throw new Error('INVALID_ACTIVATION_TIME');
    return { since, binding: dailyBinding(target, since) };
  }

  async verifyDaily(syncRunId: string): Promise<EmbeddingCapability> {
    const sync = await this.prisma.pipelineRun.findFirstOrThrow({
      where: {
        pipelineName: PIPELINE_NAMES.CATALOGUE_SYNC,
        triggerType: 'SCHEDULED',
        status: { in: ['SUCCEEDED', 'PARTIAL_SUCCESS'] },
        metadata: { path: ['completionScope'], equals: 'daily' },
      },
      orderBy: { startedAt: 'desc' },
      select: { id: true, startedAt: true, completedAt: true },
    });
    if (sync.id !== syncRunId) throw new Error('DAILY_SYNC_MISMATCH');
    const actual = await this.readIdentity(this.prisma);
    const target = Object.freeze({
      databaseName: actual.databaseName,
      databaseOid: actual.databaseOid,
      systemIdentifier: actual.systemIdentifier,
      serverAddress: actual.serverAddress,
      port: actual.port,
      role: actual.role,
    });
    const window = dailyWindow(target, sync);
    const cap = Object.freeze({ kind: 'DAILY' as const, target, window });
    this.capabilities.add(cap);
    this.development.set(cap, {
      role: target.role,
      check: () => {
        dailyWindow(target, sync);
      },
    });
    return cap;
  }

  private async readIdentity(tx: Tx): Promise<DailyTarget> {
    const [actual] = await tx.$queryRaw<
      Array<DisposableEmbeddingTarget & { version: number; role: string }>
    >`
      SELECT current_database() AS "databaseName", (SELECT oid::int FROM pg_database WHERE datname=current_database()) AS "databaseOid",
      (SELECT system_identifier::text FROM pg_control_system()) AS "systemIdentifier", inet_server_addr()::text AS "serverAddress",
      inet_server_port() AS port, current_setting('server_version_num')::int AS version, current_user AS role`;
    if (!actual || actual.version < 160000) throw new Error('DATABASE_IDENTITY_MISMATCH');
    return actual;
  }

  private async identity(
    tx: Tx,
    expected: DisposableEmbeddingTarget,
    role?: string,
  ): Promise<void> {
    const actual = await this.readIdentity(tx);
    if (
      (role !== undefined && actual.role !== role) ||
      (['databaseName', 'databaseOid', 'systemIdentifier', 'serverAddress', 'port'] as const).some(
        (k) => actual[k] !== expected[k],
      )
    )
      throw new Error('DATABASE_IDENTITY_MISMATCH');
  }

  async assertCapability(cap: EmbeddingCapability): Promise<void> {
    await this.checkCapability(cap, false);
  }

  private async checkCapability(cap: EmbeddingCapability, cleanup: boolean): Promise<void> {
    if (!this.capabilities.has(cap)) throw new Error('DISPOSABLE_CAPABILITY_REQUIRED');
    const development = this.development.get(cap);
    if (!cleanup) development?.check();
    await this.identity(this.prisma, cap.target, development?.role);
    if (!cleanup) development?.check();
  }

  async acquire(
    cap: EmbeddingCapability,
    owner: string = randomUUID(),
    ttlSeconds = 120,
  ): Promise<EmbeddingLease> {
    await this.assertCapability(cap);
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 600)
      throw new Error('INVALID_LEASE_TTL');
    const rows = await this.prisma.$queryRaw<Array<{ token: bigint }>>`
      UPDATE job_leases SET status='ACQUIRED', owner_job_id=${owner}::uuid, fencing_token=fencing_token+1,
      heartbeat_at=clock_timestamp(), expires_at=clock_timestamp()+${ttlSeconds}*interval '1 second',updated_at=clock_timestamp()
      WHERE lease_name='embedding_generation' AND (status='AVAILABLE' OR (status='ACQUIRED' AND expires_at<clock_timestamp()))
      RETURNING fencing_token AS token`;
    if (rows.length !== 1) throw new Error('EMBEDDING_LEASE_BUSY');
    return { owner, token: rows[0].token };
  }

  async renew(cap: EmbeddingCapability, lease: EmbeddingLease): Promise<void> {
    await this.assertCapability(cap);
    const n = await this.prisma
      .$executeRaw`UPDATE job_leases SET heartbeat_at=clock_timestamp(),expires_at=clock_timestamp()+interval '120 seconds',updated_at=clock_timestamp()
      WHERE lease_name='embedding_generation' AND status='ACQUIRED' AND owner_job_id=${lease.owner}::uuid AND fencing_token=${lease.token} AND expires_at>=clock_timestamp()`;
    if (n !== 1) throw new Error('LEASE_NOT_HELD');
  }

  async release(cap: EmbeddingCapability, lease: EmbeddingLease): Promise<void> {
    // Expired generation approval still permits release of this exact fenced lease.
    await this.checkCapability(cap, true);
    // Old workers cannot release a successor's lease. Expired own leases can be released.
    await this.prisma
      .$executeRaw`UPDATE job_leases SET status='AVAILABLE',owner_job_id=NULL,expires_at=NULL,heartbeat_at=NULL,updated_at=clock_timestamp()
      WHERE lease_name='embedding_generation' AND status='ACQUIRED' AND owner_job_id=${lease.owner}::uuid AND fencing_token=${lease.token}`;
  }

  private async input(
    tx: Tx,
    mediaType: 'MOVIE' | 'TV',
    id: string,
  ): Promise<EmbeddingInput | null> {
    const include = inputRelations;
    const row =
      mediaType === 'MOVIE'
        ? await tx.movie.findUnique({ where: { id }, include })
        : await tx.tvShow.findUnique({ where: { id }, include });
    return row ? this.toInput(row) : null;
  }

  private toInput(row: InputRow): EmbeddingInput {
    // UTF-8 byte order avoids database/OS collation drift. Cast ties use TMDB identity.
    const compare = (a: string, b: string): number =>
      Buffer.compare(Buffer.from(a), Buffer.from(b));
    const date = 'releaseDate' in row ? row.releaseDate : row.firstAirDate;
    return {
      mediaId: row.id,
      mediaType: 'title' in row ? 'MOVIE' : 'TV',
      metadataRevision: row.metadataRevision,
      provenance: row.provenance,
      title: 'title' in row ? row.title : row.name,
      originalTitle: 'originalTitle' in row ? row.originalTitle : row.originalName,
      year: date?.getUTCFullYear() ?? null,
      overview: row.overview,
      tagline: row.tagline,
      genres: row.genres.map((g) => g.name).sort(compare),
      keywords: row.keywords.map((k) => k.name).sort(compare),
      cast: row.personCredits
        .map((c) => c.person)
        .sort((a, b) => compare(a.name, b.name) || a.tmdbId - b.tmdbId)
        .slice(0, 5)
        .map((p) => p.name),
    };
  }

  /** The caller holds a separate model_cutover lease. Generation permits never authorize cutover. */
  async executeModelCutover(
    cap: EmbeddingCapability,
    lease: EmbeddingLease,
    expected: { modelName: string; modelVersion: string },
  ): Promise<number> {
    if (cap.kind !== 'DISPOSABLE') throw new Error('CUTOVER_NOT_AUTHORIZED');
    await this.assertCapability(cap);
    const { owner, token } = lease;
    const { modelName, modelVersion } = expected;
    return this.prisma.$transaction(
      async (tx) => {
        await this.identity(tx, cap.target);
        // Preserve the SQL function's lease -> coordination lock order.
        await tx.$queryRaw`SELECT lease_name FROM public.job_leases WHERE lease_name='model_cutover' FOR UPDATE`;
        const checkFence = async (): Promise<void> => {
          const held = await tx.$queryRaw<Array<{ ok: boolean }>>`
            SELECT true AS ok FROM public.job_leases WHERE lease_name='model_cutover'
              AND status='ACQUIRED' AND owner_job_id=${owner}::uuid AND fencing_token=${token}
              AND expires_at >= clock_timestamp()`;
          if (!held[0]?.ok) throw new Error('LEASE_NOT_HELD');
        };
        await checkFence();
        const pending = await tx.$queryRaw<Array<{ id: number }>>`
          SELECT id FROM public.embedding_coordination WHERE id=1 AND cutover_in_progress
            AND pending_model_name=${modelName} AND pending_model_version=${modelVersion}
            AND pending_dimensions=${EMBEDDING_DIMENSIONS} FOR UPDATE`;
        if (pending.length !== 1) throw new Error('MODEL_COORDINATION_MISMATCH');
        const [{ result }] = await tx.$queryRaw<
          Array<{
            result: {
              success: boolean;
              model_name: string;
              model_version: string;
              promoted_count: number;
              active_count: number;
            };
          }>
        >`SELECT public.execute_model_cutover(${owner}::uuid, ${token}::bigint) AS result`;
        if (
          result.success !== true ||
          result.model_name !== modelName ||
          result.model_version !== modelVersion ||
          result.promoted_count !== result.active_count
        )
          throw new Error('CUTOVER_RESULT_MISMATCH');

        // Check the actual SQL winners before commit. A revision alone cannot attest canonical text.
        const active = await tx.mediaEmbedding.findMany({
          where: { lifecycleStage: 'ACTIVE' },
          select: { movieId: true, tvShowId: true, contentHash: true, metadataRevision: true },
        });
        if (active.length !== result.active_count) throw new Error('CUTOVER_COUNT_MISMATCH');
        for (const type of ['MOVIE', 'TV'] as const) {
          const parents = new Map<string, (typeof active)[number]>();
          for (const v of active) {
            const id = type === 'MOVIE' ? v.movieId : v.tvShowId;
            if (id) parents.set(id, v);
          }
          const ids = [...parents.keys()];
          for (let i = 0; i < ids.length; i += 128) {
            const batch = ids.slice(i, i + 128);
            const args = { where: { id: { in: batch } }, include: inputRelations };
            const rows =
              type === 'MOVIE' ? await tx.movie.findMany(args) : await tx.tvShow.findMany(args);
            if (rows.length !== batch.length) throw new Error('CUTOVER_PARENT_MISSING');
            for (const row of rows) {
              const input = this.toInput(row);
              const v = parents.get(row.id);
              if (
                input.provenance !== 'TMDB' ||
                !hasUsableMetadata(input) ||
                v?.metadataRevision !== input.metadataRevision ||
                v.contentHash !== contentHash(input)
              )
                throw new Error('CUTOVER_INPUT_MISMATCH');
            }
          }
        }
        await checkFence();
        return active.length;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 30000 },
    );
  }

  /** Resolve ratings and feedback together. Release the snapshot before invoking Python. */
  public async preferenceSnapshot(userId: string): Promise<PreferenceRecord[]> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        const entries = await tx.userLibraryEntry.findMany({
          where: { userId },
          select: { movieId: true, tvShowId: true, personalRating: true },
        });
        const feedback = await latestFeedback(tx, userId);
        const inputs = new Map(entries.map((e) => [mediaKey(e), e]));
        for (const [key, item] of feedback) {
          if (!inputs.has(key))
            inputs.set(key, {
              movieId: item.movieId,
              tvShowId: item.tvShowId,
              personalRating: null,
            });
        }
        if (!inputs.size) return [];
        const media = [...inputs.values()];
        const titles = await this.similarityTitles(tx, {
          movies: media.flatMap((e) => (e.movieId ? [e.movieId] : [])),
          shows: media.flatMap((e) => (e.tvShowId ? [e.tvShowId] : [])),
        });
        if (!titles.length) return [];
        const vectors = await tx.$queryRaw<{ id: string; value: string | null }[]>`
        SELECT id, embedding::text AS value FROM media_embeddings
        WHERE id = ANY(${titles.map((t) => t.embeddingId)}::uuid[])`;
        const byId = new Map(vectors.map((v) => [v.id, v.value]));
        return titles.map(({ mediaType, mediaId, embeddingId }) => {
          const value = byId.get(embeddingId);
          const key = mediaType + ':' + mediaId;
          const entry = inputs.get(key);
          if (!value || !entry) throw new Error('INVALID_PREFERENCE_SNAPSHOT');
          return {
            mediaType,
            mediaId,
            rating: entry.personalRating?.toNumber() ?? null,
            feedback: feedback.get(key)?.feedbackType,
            embedding: JSON.parse(value) as number[],
          };
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30000 },
    );
  }

  /** Recheck canonical inputs in the caller's snapshot without transferring vectors to Node. */
  public async similarityTitles(
    tx: Tx,
    library?: { movies: string[]; shows: string[] },
  ): Promise<SimilarityTitle[]> {
    return (await this.currentMedia(tx, library)).map((row) => row.title);
  }

  /** Model and lifecycle checks only. Callers must still validate canonical metadata. */
  public async activeVectors(
    tx: Tx,
    library?: { movies: string[]; shows: string[] },
  ): Promise<
    Pick<MediaEmbedding, 'id' | 'movieId' | 'tvShowId' | 'metadataRevision' | 'contentHash'>[]
  > {
    const model = await tx.embeddingCoordination.findUnique({ where: { id: 1 } });
    if (
      !model ||
      model.cutoverInProgress ||
      model.activeModelName !== EMBEDDING_MODEL_NAME ||
      model.activeModelVersion !== EMBEDDING_MODEL_VERSION ||
      model.activeDimensions !== EMBEDDING_DIMENSIONS
    ) {
      throw new Error('SIMILARITY_MODEL_UNAVAILABLE');
    }
    const active = await tx.mediaEmbedding.findMany({
      where: {
        ...(library && {
          OR: [{ movieId: { in: library.movies } }, { tvShowId: { in: library.shows } }],
        }),
        lifecycleStage: 'ACTIVE',
        status: 'COMPLETED',
        embeddingStale: false,
        modelName: EMBEDDING_MODEL_NAME,
        modelVersion: EMBEDDING_MODEL_VERSION,
        dimensions: EMBEDDING_DIMENSIONS,
      },
      select: {
        id: true,
        movieId: true,
        tvShowId: true,
        metadataRevision: true,
        contentHash: true,
      },
      orderBy: { id: 'asc' },
    });
    const seen = new Set<string>();
    for (const vector of active) {
      const key = vector.movieId ? 'MOVIE:' + vector.movieId : 'TV:' + vector.tvShowId;
      if (seen.has(key)) throw new Error('DUPLICATE_ACTIVE_EMBEDDING');
      seen.add(key);
    }
    return active;
  }

  public async currentMedia(
    tx: Tx,
    library?: { movies: string[]; shows: string[] },
  ): Promise<CurrentMedia[]> {
    const active = await this.activeVectors(tx, library);
    const valid = new Map<string, CurrentMedia>();
    for (const mediaType of ['MOVIE', 'TV'] as const) {
      const byParent = new Map<string, (typeof active)[number]>();
      for (const vector of active) {
        const id = mediaType === 'MOVIE' ? vector.movieId : vector.tvShowId;
        if (!id) continue;
        byParent.set(id, vector);
      }
      const ids = [...byParent.keys()];
      const parent = mediaType === 'MOVIE' ? Prisma.sql`c."movieId"` : Prisma.sql`c."tvShowId"`;
      for (let i = 0; i < ids.length; i += 512) {
        const batch = ids.slice(i, i + 512);
        // Mirror toInput's UTF-8 ordering before transferring crowded casts to Node.
        const cast = await tx.$queryRaw<{ id: string; name: string; tmdbId: number }[]>`
          SELECT id, name, "tmdbId" FROM (
            SELECT ${parent} AS id, p.name, p."tmdbId",
              row_number() OVER (PARTITION BY ${parent}
                ORDER BY convert_to(p.name, 'UTF8'), p."tmdbId") AS position
            FROM person_credits c JOIN persons p ON p.id = c."personId"
            WHERE ${parent} = ANY(${batch}::uuid[])
          ) ranked WHERE position <= 5`;
        const credits = new Map<string, InputRow['personCredits']>();
        for (const person of cast) {
          const list = credits.get(person.id) ?? [];
          list.push({ person });
          credits.set(person.id, list);
        }
        const args = { where: { id: { in: batch } }, include: taxonomy };
        const rows =
          mediaType === 'MOVIE' ? await tx.movie.findMany(args) : await tx.tvShow.findMany(args);
        for (const row of rows) {
          const vector = byParent.get(row.id);
          if (
            !vector ||
            row.provenance !== 'TMDB' ||
            row.metadataRevision !== vector.metadataRevision
          )
            continue;
          const input = this.toInput({ ...row, personCredits: credits.get(row.id) ?? [] });
          if (!hasUsableMetadata(input) || contentHash(input) !== vector.contentHash) continue;
          valid.set(vector.id, {
            displayTitle: input.title,
            posterPath: row.posterPath,
            genres: input.genres,
            keywords: input.keywords,
            voteAverage: row.voteAverage,
            voteCount: row.voteCount,
            popularity: row.popularity,
            released: 'releaseDate' in row ? row.releaseDate : row.firstAirDate,
            title: {
              mediaType,
              mediaId: row.id,
              embeddingId: vector.id,
              metadataRevision: row.metadataRevision,
              contentHash: vector.contentHash,
            },
          });
        }
      }
    }
    return active.flatMap((vector) => valid.get(vector.id) ?? []);
  }

  private async category(tx: Tx, input: EmbeddingInput): Promise<EligibilityCategory> {
    if (input.provenance !== 'TMDB') return 'INELIGIBLE_PROVENANCE';
    if (!hasUsableMetadata(input)) return 'INSUFFICIENT_METADATA';
    const rows = await tx.$queryRaw<Array<{ current: boolean }>>`
      SELECT (model_name=${EMBEDDING_MODEL_NAME} AND model_version=${EMBEDDING_MODEL_VERSION} AND dimensions=768
        AND status='COMPLETED' AND NOT embedding_stale AND metadata_revision=${input.metadataRevision}
        AND content_hash=${contentHash(input)} AND embedding IS NOT NULL AND vector_dims(embedding)=768
        AND -(embedding <#> embedding) BETWEEN 0.998001 AND 1.002001) AS current
      FROM media_embeddings WHERE lifecycle_stage='ACTIVE' AND
      ((${input.mediaType}='MOVIE' AND movie_id=${input.mediaId}::uuid) OR (${input.mediaType}='TV' AND tv_show_id=${input.mediaId}::uuid))`;
    if (rows.length > 1) throw new Error('DUPLICATE_ACTIVE_EMBEDDING');
    return rows[0]?.current ? 'CURRENT' : rows.length ? 'STALE' : 'MISSING';
  }

  async page(
    mediaType: 'MOVIE' | 'TV',
    after: string | null,
    take = 32,
    window?: DailyWindow,
  ): Promise<EmbeddingCandidate[]> {
    if (!Number.isInteger(take) || take < 1 || take > 32) throw new Error('INVALID_BATCH_SIZE');
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        const args = {
          where: {
            ...(after ? { id: { gt: after } } : {}),
            ...(window
              ? {
                  provenance: 'TMDB' as const,
                  updatedAt: { gte: new Date(window.since), lt: new Date(window.through + 1) },
                }
              : {}),
          },
          orderBy: { id: 'asc' as const },
          take,
          select: { id: true },
        };
        const ids =
          mediaType === 'MOVIE' ? await tx.movie.findMany(args) : await tx.tvShow.findMany(args);
        const results: EmbeddingCandidate[] = [];
        for (const { id } of ids) {
          const input = await this.input(tx, mediaType, id);
          if (!input) throw new Error('SNAPSHOT_ROW_MISSING');
          results.push({ input, category: await this.category(tx, input) });
        }
        return results;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30000 },
    );
  }

  async withCoordination<T>(
    cap: EmbeddingCapability,
    lease: EmbeddingLease,
    action: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    await this.assertCapability(cap);
    return this.prisma.$transaction(
      async (tx) => {
        // Option A: lock then check expiry on the locked row, not the statement snapshot.
        await tx.$queryRaw`SELECT lease_name FROM job_leases WHERE lease_name='embedding_generation' FOR UPDATE`;
        const owned = await tx.$queryRaw<
          Array<{ ok: boolean }>
        >`SELECT true AS ok FROM job_leases WHERE lease_name='embedding_generation'
        AND owner_job_id=${lease.owner}::uuid AND fencing_token=${lease.token} AND status='ACQUIRED' AND expires_at>=clock_timestamp()`;
        if (owned.length !== 1) throw new Error('LEASE_NOT_HELD');
        const coords = await tx.$queryRaw<
          Array<{ ok: boolean }>
        >`SELECT (active_model_name=${EMBEDDING_MODEL_NAME} AND active_model_version=${EMBEDDING_MODEL_VERSION}
        AND active_dimensions=768 AND NOT cutover_in_progress AND pending_model_name IS NULL AND pending_model_version IS NULL AND pending_dimensions IS NULL) AS ok FROM embedding_coordination WHERE id=1 FOR SHARE`;
        if (coords.length !== 1 || !coords[0].ok) throw new Error('MODEL_COORDINATION_MISMATCH');
        this.development.get(cap)?.check();
        const result = await action(tx);
        // L2 or a media lock can outlast our TTL. Abort the transaction before commit.
        const alive = await tx.$queryRaw<
          Array<{ ok: boolean }>
        >`SELECT expires_at >= clock_timestamp() AS ok FROM job_leases WHERE lease_name='embedding_generation'`;
        if (!alive[0]?.ok) throw new Error('LEASE_NOT_HELD');
        this.development.get(cap)?.check();
        return result;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 30000 },
    );
  }

  async persist(
    cap: EmbeddingCapability,
    lease: EmbeddingLease,
    input: EmbeddingInput,
    output: EmbeddingOutput,
    attempt: InferenceAttempt,
  ): Promise<'GENERATED' | 'CURRENT' | 'CONFLICT'> {
    if (lease.owner !== attempt.runId || output.status !== 'COMPLETED')
      throw new Error('INVALID_EMBEDDING_OUTPUT');
    validateAttemptOutput(input, output, attempt);
    return this.withCoordination(cap, lease, async (tx) => {
      const running = await tx.$queryRaw<
        Array<{ id: string }>
      >`SELECT id FROM pipeline_runs WHERE id=${attempt.runId}::uuid AND pipeline_name='ml_embedding_generation' AND status='RUNNING'
        AND (${cap.window?.syncRunId ?? null}::text IS NULL OR
             (trigger_type='SCHEDULED' AND metadata->>'catalogueRunId'=${cap.window?.syncRunId ?? null}::text))
        FOR SHARE`;
      if (running.length !== 1) throw new Error('GENERATION_RUN_NOT_RUNNING');
      if (input.mediaType === 'MOVIE')
        await tx.$queryRaw`SELECT id FROM movies WHERE id=${input.mediaId}::uuid FOR NO KEY UPDATE`;
      else
        await tx.$queryRaw`SELECT id FROM tv_shows WHERE id=${input.mediaId}::uuid FOR NO KEY UPDATE`;
      const current = await this.input(tx, input.mediaType, input.mediaId);
      if (cap.window) {
        const lookup = { where: { id: input.mediaId }, select: { updatedAt: true } };
        const row =
          input.mediaType === 'MOVIE'
            ? await tx.movie.findUnique(lookup)
            : await tx.tvShow.findUnique(lookup);
        if (
          !row ||
          row.updatedAt.getTime() < cap.window.since ||
          row.updatedAt.getTime() > cap.window.through
        )
          return 'CONFLICT';
      }
      if (
        !current ||
        current.provenance !== 'TMDB' ||
        !hasUsableMetadata(current) ||
        current.metadataRevision !== input.metadataRevision ||
        contentHash(current) !== output.contentHash
      )
        return 'CONFLICT';
      if ((await this.category(tx, current)) === 'CURRENT') return 'CURRENT';
      const literal = '[' + output.embedding!.join(',') + ']';
      // Preserve superseded rows. Staging and promotion are one atomic, fenced transaction.
      await tx.$executeRaw`UPDATE media_embeddings SET lifecycle_stage='HISTORICAL',archived_at=clock_timestamp(),updated_at=clock_timestamp()
        WHERE (lifecycle_stage='ACTIVE' OR (lifecycle_stage='STAGED' AND model_name=${EMBEDDING_MODEL_NAME} AND model_version=${EMBEDDING_MODEL_VERSION})) AND
        ((${input.mediaType}='MOVIE' AND movie_id=${input.mediaId}::uuid) OR (${input.mediaType}='TV' AND tv_show_id=${input.mediaId}::uuid))`;
      const id = randomUUID();
      const inserted =
        await tx.$executeRaw`INSERT INTO media_embeddings(id,movie_id,tv_show_id,embedding,model_name,model_version,dimensions,content_hash,metadata_revision,lifecycle_stage,status,generated_at,generation_run_id)
        VALUES (${id}::uuid,${input.mediaType === 'MOVIE' ? input.mediaId : null}::uuid,${input.mediaType === 'TV' ? input.mediaId : null}::uuid,${literal}::vector,
        ${EMBEDDING_MODEL_NAME},${EMBEDDING_MODEL_VERSION},768,${output.contentHash},${input.metadataRevision},'STAGED','COMPLETED',${new Date(output.generatedAt)},${attempt.runId}::uuid)`;
      if (inserted !== 1) throw new Error('INSERT_COUNT_MISMATCH');
      const promoted =
        await tx.$executeRaw`UPDATE media_embeddings SET lifecycle_stage='ACTIVE',promoted_at=clock_timestamp(),updated_at=clock_timestamp()
        WHERE id=${id}::uuid AND lifecycle_stage='STAGED' AND status='COMPLETED' AND NOT embedding_stale`;
      if (promoted !== 1 || (await this.category(tx, current)) !== 'CURRENT')
        throw new Error('PROMOTION_POSTCONDITION_FAILED');
      return 'GENERATED';
    });
  }
}
