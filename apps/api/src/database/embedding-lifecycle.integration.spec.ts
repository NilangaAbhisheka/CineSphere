import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import * as os from 'node:os';
import { Client } from 'pg';
import {
  EmbeddingInput,
  EmbeddingOutput,
  EMBEDDING_MODEL_NAME,
  EMBEDDING_MODEL_VERSION,
} from '@cinesphere/shared';
import { PipelineTriggerType } from '@prisma/client';
import { PipelineTrackingService } from '../observability/pipeline-tracking.service.js';
import { EmbeddingBatchService } from '../embeddings/embedding-batch.service.js';
import {
  reconcileEmbeddings,
  ExpectedEmbedding,
  StoredEmbedding,
} from '../scripts/embedding-reconciliation.js';
import { PrismaService } from './prisma.service.js';
import {
  VectorEmbeddingRepository,
  DisposableEmbeddingTarget,
} from './vector-embedding.repository.js';

const targetPath = process.env.CINESPHERE_M1D_TARGET_FILE;
const rawUrl = process.env.CINESPHERE_EMBEDDING_REHEARSAL_DATABASE_URL;
let sql: Client;
let prisma: PrismaService;
let repository: VectorEmbeddingRepository;
let target: DisposableEmbeddingTarget;
let capability: Awaited<ReturnType<VectorEmbeddingRepository['verifyDisposable']>>;
const media: Array<{ id: string; table: 'movies' | 'tv_shows' }> = [];
const genres: number[] = [];
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cinesphere-lifecycle-test-'));

// Independent fixture serializer: values are deliberately simple, with fixed known labels.
function fixtureHash(input: EmbeddingInput): string {
  const text =
    `[TITLE] ${input.title}` +
    (input.genres.length ? ` [GENRES] ${input.genres.join(', ')}` : '') +
    ` [OVERVIEW] ${input.overview}`;
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

async function seed(
  type: 'MOVIE' | 'TV' = 'MOVIE',
  provenance = 'TMDB',
  overview = 'A synthetic fixture plot.',
): Promise<EmbeddingInput> {
  const table = type === 'MOVIE' ? 'movies' : 'tv_shows';
  const titleColumn = type === 'MOVIE' ? 'title' : 'name';
  const id = randomUUID();
  await sql.query(
    `INSERT INTO "${table}" (id,"tmdbId","${titleColumn}",overview,provenance,"updatedAt") VALUES ($1,$2,$3,$4,$5,clock_timestamp())`,
    [
      id,
      1_000_000_000 + media.length + Math.floor(Math.random() * 500_000_000),
      'Synthetic fixture',
      overview,
      provenance,
    ],
  );
  media.push({ id, table });
  const [{ input }] = await repository.page(type, null, 32);
  // Select the exact seeded row, since some cases intentionally retain multiple fixtures.
  const page = await repository.page(type, null, 32);
  return page.find((row) => row.input.mediaId === id)?.input ?? input;
}

async function worker(): Promise<{
  lease: Awaited<ReturnType<VectorEmbeddingRepository['acquire']>>;
  runId: string;
}> {
  const runId = await new PipelineTrackingService(prisma).startRun({
    pipelineName: 'ml_embedding_generation',
    triggerType: PipelineTriggerType.MANUAL,
  });
  if (!runId) throw new Error('TEST_RUN_START_FAILED');
  const lease = await repository.acquire(capability, runId);
  return { lease, runId };
}

function result(input: EmbeddingInput, runId: string): EmbeddingOutput {
  return {
    mediaId: input.mediaId,
    mediaType: input.mediaType,
    metadataRevision: input.metadataRevision,
    contentHash: fixtureHash(input),
    modelName: EMBEDDING_MODEL_NAME,
    modelVersion: EMBEDDING_MODEL_VERSION,
    dimension: 768,
    generatedAt: new Date().toISOString(),
    runId,
    status: 'COMPLETED',
    error: null,
    embedding: [1, ...new Array<number>(767).fill(0)],
  };
}

async function persist(
  input: EmbeddingInput,
  w: Awaited<ReturnType<typeof worker>>,
): Promise<string> {
  const startedAtMs = Date.now();
  const output = result(input, w.runId);
  return repository.persist(capability, w.lease, input, output, {
    runId: w.runId,
    startedAtMs,
    finishedAtMs: Date.now(),
  });
}

async function rows(): Promise<Array<Record<string, unknown>>> {
  return (
    await sql.query(
      'SELECT id,movie_id,tv_show_id,embedding::text,model_name,model_version,dimensions,content_hash,metadata_revision,lifecycle_stage,embedding_stale,status,generation_run_id FROM media_embeddings ORDER BY id',
    )
  ).rows;
}

function script(mode = 'valid', barrier?: string): string {
  const filename = path.join(scratch, randomUUID() + '.cjs');
  fs.writeFileSync(
    filename,
    `const fs=require('fs'),crypto=require('crypto');
const args=process.argv.slice(2),get=k=>args[args.indexOf(k)+1];
const items=fs.readFileSync(get('--input'),'utf8').trim().split('\\n').filter(Boolean).map(JSON.parse);
const mode=${JSON.stringify(mode)};
if(mode==='wait'){fs.writeFileSync(${JSON.stringify(barrier ?? '')},String(process.pid));setInterval(()=>{},1000);}
else { let output=items.map(x=>({mediaId:x.mediaId,mediaType:x.mediaType,metadataRevision:x.metadataRevision,contentHash:crypto.createHash('sha256').update('[TITLE] '+x.title+(x.genres.length?' [GENRES] '+x.genres.join(', '):'')+' [OVERVIEW] '+x.overview).digest('hex'),modelName:${JSON.stringify(EMBEDDING_MODEL_NAME)},modelVersion:${JSON.stringify(EMBEDDING_MODEL_VERSION)},dimension:768,generatedAt:mode==='old'?'2000-01-01T00:00:00.000Z':new Date().toISOString(),runId:get('--run-id'),status:mode==='failed'?'FAILED':'COMPLETED',error:mode==='failed'?'MODEL_FAILURE':null,embedding:mode==='failed'?null:[1,...Array(767).fill(0)]}));
if(mode==='duplicate')output=[output[0],output[0]]; if(mode==='wrong-run')output[0].runId=crypto.randomUUID(); if(mode==='unexpected')output[0].mediaId=crypto.randomUUID(); if(mode==='missing')output=[];
fs.writeFileSync(get('--output'),output.map(x=>JSON.stringify(x)+'\\n').join(''),{flag:'wx'});}
`,
  );
  return filename;
}

function options(mode = 'valid', barrier?: string) {
  return {
    target,
    python: process.execPath,
    script: script(mode, barrier),
    reportPath: path.join(scratch, randomUUID() + '.jsonl'),
    batchSize: 2,
  };
}

async function until(check: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error('OBSERVABLE_BARRIER_TIMEOUT');
}

beforeAll(async () => {
  if (!targetPath || !rawUrl) throw new Error('EXPLICIT_DISPOSABLE_LIFECYCLE_TARGET_REQUIRED');
  target = JSON.parse(fs.readFileSync(targetPath, 'utf8')) as DisposableEmbeddingTarget;
  const url = new URL(rawUrl);
  expect(target.databaseName).toMatch(/^cinesphere_test_m1d_[a-f0-9]{32}$/);
  expect(target.databaseOid).not.toBe(16384);
  expect(url.pathname).toBe('/' + target.databaseName);
  sql = new Client({ connectionString: rawUrl });
  await sql.connect();
  const {
    rows: [actual],
  } = await sql.query(`SELECT current_database() AS "databaseName",
    (SELECT oid::int FROM pg_database WHERE datname=current_database()) AS "databaseOid",
    (SELECT system_identifier::text FROM pg_control_system()) AS "systemIdentifier",
    inet_server_addr()::text AS "serverAddress",inet_server_port() AS port,
    current_user AS role,current_setting('server_version_num') AS version`);
  expect(actual).toMatchObject(target);
  expect(actual.role).toBe(decodeURIComponent(url.username));
  expect(actual.version).toMatch(/^16\d{4}$/);
  process.env.DATABASE_URL = rawUrl;
  process.env.CINESPHERE_E2E_DATABASE_URL = rawUrl;
  prisma = new PrismaService();
  await prisma.$connect();
  repository = new VectorEmbeddingRepository(prisma);
  capability = await repository.verifyDisposable(target);
  expect(
    (
      await sql.query(
        'SELECT (SELECT count(*)::int FROM movies)+(SELECT count(*)::int FROM tv_shows) AS n',
      )
    ).rows[0].n,
  ).toBe(0);
});

beforeEach(async () => {
  for (const row of media.splice(0))
    await sql.query(`DELETE FROM "${row.table}" WHERE id=$1`, [row.id]);
  for (const id of genres.splice(0)) await sql.query('DELETE FROM genres WHERE "tmdbId"=$1', [id]);
  await sql.query(
    `UPDATE job_leases SET status='AVAILABLE',owner_job_id=NULL,heartbeat_at=NULL,expires_at=NULL WHERE lease_name='embedding_generation'`,
  );
  await sql.query(
    `UPDATE embedding_coordination SET active_model_name=$1,active_model_version=$2,active_dimensions=768,pending_model_name=NULL,pending_model_version=NULL,pending_dimensions=NULL,cutover_in_progress=false WHERE id=1`,
    [EMBEDDING_MODEL_NAME, EMBEDDING_MODEL_VERSION],
  );
});

afterAll(async () => {
  for (const row of media) await sql?.query(`DELETE FROM "${row.table}" WHERE id=$1`, [row.id]);
  for (const id of genres) await sql?.query('DELETE FROM genres WHERE "tmdbId"=$1', [id]);
  await prisma?.$disconnect();
  await sql?.end();
});

describe('repository model cutover', () => {
  const expected = { modelName: EMBEDDING_MODEL_NAME, modelVersion: EMBEDDING_MODEL_VERSION };

  it('rejects development generation authority and fabricated disposable capabilities', async () => {
    const lease = { owner: randomUUID(), token: 1n };
    await expect(
      repository.executeModelCutover({ target, kind: 'DEVELOPMENT' }, lease, expected),
    ).rejects.toThrow('CUTOVER_NOT_AUTHORIZED');
    await expect(
      repository.executeModelCutover({ ...capability }, lease, expected),
    ).rejects.toThrow('DISPOSABLE_CAPABILITY_REQUIRED');
  });

  it('fences cutover, rolls back invalid canonical text and verifies both media types', async () => {
    const movie = await seed();
    const tv = await seed('TV');
    await seed('MOVIE', 'UNKNOWN');
    const owner = randomUUID();
    const acquired = await sql.query(
      `UPDATE job_leases SET status='ACQUIRED',owner_job_id=$1,fencing_token=fencing_token+1,
        heartbeat_at=clock_timestamp(),expires_at=clock_timestamp()+interval '2 minutes'
        WHERE lease_name='model_cutover' AND status='AVAILABLE' RETURNING fencing_token`,
      [owner],
    );
    const lease = { owner, token: BigInt(acquired.rows[0].fencing_token) };
    const cutover = () => repository.executeModelCutover(capability, lease, expected);
    try {
      await sql.query(
        `UPDATE embedding_coordination SET pending_model_name=$1,pending_model_version=$2,
          pending_dimensions=768,cutover_in_progress=true WHERE id=1`,
        [expected.modelName, expected.modelVersion],
      );
      await expect(
        repository.executeModelCutover(capability, { owner, token: lease.token + 1n }, expected),
      ).rejects.toThrow('LEASE_NOT_HELD');
      await expect(
        repository.executeModelCutover(capability, lease, { ...expected, modelVersion: 'wrong' }),
      ).rejects.toThrow('MODEL_COORDINATION_MISMATCH');
      await expect(cutover()).rejects.toThrow('INSUFFICIENT_COVERAGE');
      for (const input of [movie, tv]) {
        await sql.query(
          `INSERT INTO media_embeddings(movie_id,tv_show_id,embedding,model_name,model_version,
            dimensions,content_hash,metadata_revision,lifecycle_stage,status,generated_at)
           VALUES ($1,$2,$3::vector,$4,$5,768,$6,$7,'STAGED','COMPLETED',clock_timestamp())`,
          [
            input === movie ? movie.mediaId : null,
            input === tv ? tv.mediaId : null,
            JSON.stringify(result(input, owner).embedding),
            expected.modelName,
            expected.modelVersion,
            input === movie ? fixtureHash(input) : '0'.repeat(64),
            input.metadataRevision,
          ],
        );
      }
      await expect(cutover()).rejects.toThrow('CUTOVER_INPUT_MISMATCH');
      expect((await rows()).map((r) => r.lifecycle_stage)).toEqual(['STAGED', 'STAGED']);
      expect(
        (await prisma.embeddingCoordination.findUniqueOrThrow({ where: { id: 1 } }))
          .cutoverInProgress,
      ).toBe(true);
      await sql.query('UPDATE media_embeddings SET content_hash=$1 WHERE tv_show_id=$2', [
        fixtureHash(tv),
        tv.mediaId,
      ]);
      await expect(cutover()).resolves.toBe(2);
      expect((await rows()).map((r) => r.lifecycle_stage)).toEqual(['ACTIVE', 'ACTIVE']);
      await expect(cutover()).rejects.toThrow('MODEL_COORDINATION_MISMATCH');
    } finally {
      await sql.query(
        `UPDATE job_leases SET status='AVAILABLE',owner_job_id=NULL,heartbeat_at=NULL,expires_at=NULL
          WHERE lease_name='model_cutover' AND owner_job_id=$1 AND fencing_token=$2`,
        [owner, lease.token],
      );
    }
  });
});

describe('empty lifecycle coordination', () => {
  it('succeeds repeatedly without invoking inference and records zero counters', async () => {
    const service = new EmbeddingBatchService(prisma);
    for (let i = 0; i < 2; i++) {
      const summary = await service.run({ ...options(), python: 'nonexistent-executable' });
      expect(summary).toMatchObject({ discovered: 0, generated: 0, missing: 0, stale: 0 });
      const run = await prisma.pipelineRun.findUniqueOrThrow({ where: { id: summary.runId } });
      expect(run.status).toBe('SUCCEEDED');
      expect(run.recordsRead).toBe(0);
      expect(run.recordsInserted).toBe(0);
    }
  });
  it.each(['UNKNOWN', 'SYNTHETIC'])(
    'excludes %s provenance without inference',
    async (provenance) => {
      await seed('MOVIE', provenance);
      expect(
        await new EmbeddingBatchService(prisma).run({
          ...options(),
          python: 'nonexistent-executable',
        }),
      ).toMatchObject({ discovered: 1, ineligible: 1, generated: 0 });
      expect(await rows()).toHaveLength(0);
    },
  );
  it('excludes unusable metadata without inference', async () => {
    await seed('TV', 'TMDB', '   ');
    expect(
      await new EmbeddingBatchService(prisma).run({
        ...options(),
        python: 'nonexistent-executable',
      }),
    ).toMatchObject({ insufficient: 1, generated: 0 });
  });
  it('refuses a competing lease even when no candidates exist', async () => {
    const w = await worker();
    await expect(new EmbeddingBatchService(prisma).run(options())).rejects.toThrow(
      'EMBEDDING_LEASE_BUSY',
    );
    const held = (
      await sql.query("SELECT owner_job_id FROM job_leases WHERE lease_name='embedding_generation'")
    ).rows[0];
    expect(held.owner_job_id).toBe(w.runId);
  });
  it.each(['model', 'cutover', 'pending'])(
    'refuses empty execution during %s conflict and recovers after correction',
    async (conflict) => {
      if (conflict === 'model')
        await sql.query(
          "UPDATE embedding_coordination SET active_model_version='wrong' WHERE id=1",
        );
      if (conflict === 'cutover')
        await sql.query('UPDATE embedding_coordination SET cutover_in_progress=true WHERE id=1');
      if (conflict === 'pending')
        await sql.query(
          "UPDATE embedding_coordination SET pending_model_name='pending' WHERE id=1",
        );
      await expect(new EmbeddingBatchService(prisma).run(options())).rejects.toThrow(
        'MODEL_COORDINATION_MISMATCH',
      );
      await sql.query(
        'UPDATE embedding_coordination SET active_model_version=$1,cutover_in_progress=false,pending_model_name=NULL WHERE id=1',
        [EMBEDDING_MODEL_VERSION],
      );
      expect(await new EmbeddingBatchService(prisma).run(options())).toMatchObject({
        generated: 0,
      });
    },
  );
});

describe('atomic persistence and currentness', () => {
  it.each(['MOVIE', 'TV'] as const)(
    'persists and idempotently promotes %s with durable attribution',
    async (type) => {
      const input = await seed(type),
        w = await worker();
      expect(await persist(input, w)).toBe('GENERATED');
      const before = await rows();
      expect(before).toHaveLength(1);
      expect(before[0]).toMatchObject({
        lifecycle_stage: 'ACTIVE',
        status: 'COMPLETED',
        embedding_stale: false,
        dimensions: 768,
        metadata_revision: input.metadataRevision,
        content_hash: fixtureHash(input),
        generation_run_id: w.runId,
      });
      expect(await persist(input, w)).toBe('CURRENT');
      expect(await rows()).toEqual(before);
      await expect(
        sql.query('DELETE FROM pipeline_runs WHERE id=$1', [w.runId]),
      ).rejects.toMatchObject({ code: '23503' });
      await repository.release(capability, w.lease);
      const summary = await new EmbeddingBatchService(prisma).run({
        ...options(),
        python: 'nonexistent-executable',
      });
      expect(summary).toMatchObject({ current: 1, generated: 0 });
    },
  );
  it('retains old vector payloads after taxonomy invalidation and replaces only the affected media', async () => {
    const input = await seed(),
      other = await seed('TV');
    const genre = 1_900_000_001;
    genres.push(genre);
    await sql.query('INSERT INTO genres ("tmdbId",name) VALUES ($1,$2)', [genre, 'Adventure']);
    await sql.query('INSERT INTO "_GenreToMovie" ("A","B") VALUES ($1,$2)', [genre, input.mediaId]);
    const current = (await repository.page('MOVIE', null))[0].input;
    const w = await worker();
    await persist(current, w);
    await persist(other, w);
    const before = await rows();
    await sql.query('UPDATE genres SET name=$2 WHERE "tmdbId"=$1', [genre, 'Mystery']);
    const stale = await rows();
    expect(stale.find((x) => x.movie_id === input.mediaId)).toMatchObject({
      embedding_stale: true,
      embedding: before.find((x) => x.movie_id === input.mediaId)!.embedding,
    });
    expect(stale.find((x) => x.tv_show_id === other.mediaId)).toEqual(
      before.find((x) => x.tv_show_id === other.mediaId),
    );
    expect(await persist(current, w)).toBe('CONFLICT');
    const updated = (await repository.page('MOVIE', null))[0].input;
    expect(await persist(updated, w)).toBe('GENERATED');
    const final = await rows();
    expect(final).toHaveLength(3);
    expect(
      final.find((x) => x.id === before.find((y) => y.movie_id === input.mediaId)!.id),
    ).toMatchObject({
      lifecycle_stage: 'HISTORICAL',
      embedding: before.find((y) => y.movie_id === input.mediaId)!.embedding,
    });
  });
  it('refuses source metadata changed after inference', async () => {
    const input = await seed(),
      w = await worker();
    await sql.query('UPDATE movies SET overview=$2 WHERE id=$1', [input.mediaId, 'Changed source']);
    expect(await persist(input, w)).toBe('CONFLICT');
    expect(await rows()).toHaveLength(0);
  });
  it.each(['STAGED', 'ACTIVE'])(
    'rolls back an injected %s failure and permits full retry',
    async (stage) => {
      const input = await seed(),
        w = await worker();
      await sql.query(
        `CREATE FUNCTION test_embedding_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.lifecycle_stage='${stage}' THEN RAISE EXCEPTION 'INJECTED_TRANSACTION_FAILURE'; END IF; RETURN NEW; END $$`,
      );
      await sql.query(
        'CREATE TRIGGER test_embedding_failure BEFORE INSERT OR UPDATE ON media_embeddings FOR EACH ROW EXECUTE FUNCTION test_embedding_failure()',
      );
      try {
        await expect(persist(input, w)).rejects.toThrow('INJECTED_TRANSACTION_FAILURE');
        expect(await rows()).toHaveLength(0);
      } finally {
        await sql.query('DROP TRIGGER test_embedding_failure ON media_embeddings');
        await sql.query('DROP FUNCTION test_embedding_failure()');
      }
      expect(await persist(input, w)).toBe('GENERATED');
    },
  );
});

describe('lease fencing and restart', () => {
  it('fences an expired owner after takeover, including renew, release and persist', async () => {
    const input = await seed(),
      old = await worker();
    await sql.query(
      "UPDATE job_leases SET expires_at=clock_timestamp()-interval '1 second' WHERE lease_name='embedding_generation'",
    );
    const next = await worker();
    expect(next.lease.token > old.lease.token).toBe(true);
    await expect(persist(input, old)).rejects.toThrow('LEASE_NOT_HELD');
    await expect(repository.renew(capability, old.lease)).rejects.toThrow('LEASE_NOT_HELD');
    await repository.release(capability, old.lease);
    expect(
      (
        await sql.query(
          "SELECT owner_job_id FROM job_leases WHERE lease_name='embedding_generation'",
        )
      ).rows[0].owner_job_id,
    ).toBe(next.runId);
    expect(await persist(input, next)).toBe('GENERATED');
  });
  it('serializes overlapping persistence calls and leaves one active row', async () => {
    const input = await seed(),
      w = await worker();
    expect((await Promise.all([persist(input, w), persist(input, w)])).sort()).toEqual([
      'CURRENT',
      'GENERATED',
    ]);
    expect(await rows()).toHaveLength(1);
  });
  it('reconciles committed vectors after a worker disappears before journal completion', async () => {
    const input = await seed(),
      w = await worker();
    await persist(input, w);
    await sql.query(
      "UPDATE job_leases SET expires_at=clock_timestamp()-interval '1 second' WHERE lease_name='embedding_generation'",
    );
    const summary = await new EmbeddingBatchService(prisma).run({
      ...options(),
      python: 'nonexistent-executable',
    });
    expect(summary).toMatchObject({ current: 1, generated: 0 });
    expect(await rows()).toHaveLength(1);
    const original = await prisma.pipelineRun.findUniqueOrThrow({ where: { id: w.runId } });
    expect(original.status).not.toBe('SUCCEEDED');
    const repeat = await new EmbeddingBatchService(prisma).run(options());
    expect(repeat.current).toBe(1);
  });
  it('aborts an active inference process and succeeds after restart', async () => {
    await seed();
    const barrier = path.join(scratch, randomUUID() + '.ready'),
      controller = new AbortController();
    const pending = new EmbeddingBatchService(prisma).run({
      ...options('wait', barrier),
      signal: controller.signal,
    });
    void pending.catch(() => undefined);
    await until(async () => fs.existsSync(barrier));
    controller.abort();
    await expect(pending).rejects.toThrow('EMBEDDING_CANCELLED');
    expect(await rows()).toHaveLength(0);
    const summary = await new EmbeddingBatchService(prisma).run(options());
    expect(summary.generated).toBe(1);
    expect(await rows()).toHaveLength(1);
  });
});

describe('full transport before persistence', () => {
  it.each(['old', 'duplicate', 'wrong-run', 'missing'])(
    'rejects %s output without partial writes',
    async (mode) => {
      await seed();
      await seed('TV');
      await expect(new EmbeddingBatchService(prisma).run(options(mode))).rejects.toThrow();
      expect(await rows()).toHaveLength(0);
    },
  );
  it('records an all-failed inference as failed and permits retry', async () => {
    await seed();
    await expect(new EmbeddingBatchService(prisma).run(options('failed'))).rejects.toThrow(
      'ALL_GENERATION_ATTEMPTS_FAILED',
    );
    expect(await rows()).toHaveLength(0);
    expect((await new EmbeddingBatchService(prisma).run(options())).generated).toBe(1);
  });
});

describe('observed PostgreSQL concurrency barriers', () => {
  async function connection(): Promise<Client> {
    const client = new Client({ connectionString: rawUrl });
    await client.connect();
    await client.query('SET statement_timeout=10000');
    return client;
  }

  async function installBarrier(stage: 'STAGED' | 'ACTIVE'): Promise<number> {
    const key = 190091;
    await sql.query('SELECT pg_advisory_lock($1)', [key]);
    await sql.query(
      `CREATE FUNCTION test_embedding_barrier() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.lifecycle_stage='${stage}' THEN PERFORM pg_advisory_xact_lock(${key}); END IF; RETURN NEW; END $$`,
    );
    await sql.query(
      'CREATE TRIGGER test_embedding_barrier BEFORE INSERT OR UPDATE ON media_embeddings FOR EACH ROW EXECUTE FUNCTION test_embedding_barrier()',
    );
    return key;
  }

  async function blockedWriter(): Promise<number> {
    let pid = 0;
    await until(async () => {
      const { rows: waiting } = await sql.query(
        `SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND pg_backend_pid()=ANY(pg_blocking_pids(pid)) AND wait_event='advisory'`,
      );
      pid = waiting[0]?.pid ?? 0;
      return pid > 0;
    });
    return pid;
  }

  async function removeBarrier(key: number): Promise<void> {
    await sql.query('SELECT pg_advisory_unlock($1)', [key]);
    await sql.query('DROP TRIGGER IF EXISTS test_embedding_barrier ON media_embeddings');
    await sql.query('DROP FUNCTION IF EXISTS test_embedding_barrier()');
  }

  it.each(['STAGED', 'ACTIVE'] as const)(
    'survives backend interruption during %s and retries atomically',
    async (stage) => {
      const input = await seed(),
        w = await worker(),
        key = await installBarrier(stage);
      try {
        const pending = persist(input, w);
        void pending.catch(() => undefined);
        const pid = await blockedWriter();
        expect(await rows()).toHaveLength(0);
        await sql.query('SELECT pg_terminate_backend($1)', [pid]);
        await expect(pending).rejects.toThrow();
        expect(await rows()).toHaveLength(0);
      } finally {
        await removeBarrier(key);
      }
      expect(await persist(input, w)).toBe('GENERATED');
    },
  );

  it('rolls back promotion if the lease expires while waiting inside the transaction', async () => {
    const input = await seed(),
      w = await worker();
    await sql.query(
      "UPDATE job_leases SET expires_at=clock_timestamp()+interval '1 second' WHERE lease_name='embedding_generation'",
    );
    const key = await installBarrier('ACTIVE');
    try {
      const pending = persist(input, w);
      void pending.catch(() => undefined);
      await blockedWriter();
      await until(
        async () =>
          (
            await sql.query(
              "SELECT expires_at<clock_timestamp() AS expired FROM job_leases WHERE lease_name='embedding_generation'",
            )
          ).rows[0].expired,
      );
      await sql.query('SELECT pg_advisory_unlock($1)', [key]);
      await expect(pending).rejects.toThrow('LEASE_NOT_HELD');
      expect(await rows()).toHaveLength(0);
    } finally {
      await removeBarrier(key);
    }
    const successor = await worker();
    expect(await persist(input, successor)).toBe('GENERATED');
  });

  it.each(['taxonomy', 'scalar'])(
    'rejects an output when a concurrent %s writer wins the parent lock',
    async (change) => {
      let input = await seed();
      const w = await worker();
      const genre = 1_900_000_002;
      genres.push(genre);
      await sql.query('INSERT INTO genres ("tmdbId",name) VALUES ($1,$2)', [genre, 'Adventure']);
      await sql.query('INSERT INTO "_GenreToMovie" ("A","B") VALUES ($1,$2)', [
        genre,
        input.mediaId,
      ]);
      input = (await repository.page('MOVIE', null))[0].input;
      const writer = await connection();
      try {
        await writer.query('BEGIN');
        if (change === 'taxonomy')
          await writer.query('UPDATE genres SET name=$2 WHERE "tmdbId"=$1', [genre, 'Mystery']);
        else
          await writer.query('UPDATE movies SET overview=$2 WHERE id=$1', [
            input.mediaId,
            'Changed concurrently',
          ]);
        const writerPid = (await writer.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        const pending = persist(input, w);
        void pending.catch(() => undefined);
        await until(
          async () =>
            (
              await sql.query(
                'SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))) AS blocked',
                [writerPid],
              )
            ).rows[0].blocked,
        );
        await writer.query('COMMIT');
        expect(await pending).toBe('CONFLICT');
        expect(await rows()).toHaveLength(0);
      } finally {
        await writer.query('ROLLBACK');
        await writer.end();
      }
    },
  );

  it('invalidates a just-committed vector when a concurrent rename waits behind generation', async () => {
    let input = await seed();
    const genre = 1_900_000_003;
    genres.push(genre);
    await sql.query('INSERT INTO genres ("tmdbId",name) VALUES ($1,$2)', [genre, 'Adventure']);
    await sql.query('INSERT INTO "_GenreToMovie" ("A","B") VALUES ($1,$2)', [genre, input.mediaId]);
    input = (await repository.page('MOVIE', null))[0].input;
    const w = await worker(),
      key = await installBarrier('ACTIVE'),
      renamer = await connection();
    try {
      const pending = persist(input, w);
      void pending.catch(() => undefined);
      const writerPid = await blockedWriter();
      const rename = renamer.query('UPDATE genres SET name=$2 WHERE "tmdbId"=$1', [
        genre,
        'Mystery',
      ]);
      void rename.catch(() => undefined);
      await until(
        async () =>
          (
            await sql.query(
              'SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))) AS blocked',
              [writerPid],
            )
          ).rows[0].blocked,
      );
      await sql.query('SELECT pg_advisory_unlock($1)', [key]);
      expect(await pending).toBe('GENERATED');
      await rename;
      const stored = await rows();
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({ embedding_stale: true, lifecycle_stage: 'ACTIVE' });
      expect(JSON.parse(String(stored[0].embedding))).toEqual([
        1,
        ...new Array<number>(767).fill(0),
      ]);
    } finally {
      await removeBarrier(key);
      await renamer.end();
    }
  });

  it('rechecks coordination after an empty discovery before declaring success', async () => {
    const original = VectorEmbeddingRepository.prototype.page;
    const spy = jest
      .spyOn(VectorEmbeddingRepository.prototype, 'page')
      .mockImplementation(async function (
        this: VectorEmbeddingRepository,
        ...args: Parameters<typeof original>
      ) {
        const page = await original.apply(this, args);
        if (args[0] === 'TV')
          await sql.query('UPDATE embedding_coordination SET cutover_in_progress=true WHERE id=1');
        return page;
      });
    try {
      await expect(new EmbeddingBatchService(prisma).run(options())).rejects.toThrow(
        'MODEL_COORDINATION_MISMATCH',
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('marks an abandoned run timed out once and prevents that run from persisting', async () => {
    const input = await seed(),
      w = await worker();
    await sql.query(
      "UPDATE pipeline_runs SET started_at=clock_timestamp()-interval '2 days',heartbeat_at=clock_timestamp()-interval '2 days' WHERE id=$1",
      [w.runId],
    );
    const tracking = new PipelineTrackingService(prisma);
    expect(
      await tracking.reconcileStaleRuns({
        pipelineName: 'ml_embedding_generation',
        staleAfterMs: 86400000,
      }),
    ).toBe(1);
    expect(
      await tracking.reconcileStaleRuns({
        pipelineName: 'ml_embedding_generation',
        staleAfterMs: 86400000,
      }),
    ).toBe(0);
    await expect(persist(input, w)).rejects.toThrow('GENERATION_RUN_NOT_RUNNING');
    expect(await rows()).toHaveLength(0);
  });
});

it('independently reconciles stored vectors and detects deliberately corrupted database records', async () => {
  const input = await seed(),
    w = await worker();
  await persist(input, w);
  const expected: ExpectedEmbedding = {
    mediaId: input.mediaId,
    mediaType: input.mediaType,
    sourceRevision: input.metadataRevision,
    contentHash: fixtureHash(input),
    modelName: EMBEDDING_MODEL_NAME,
    modelVersion: EMBEDDING_MODEL_VERSION,
    runId: w.runId,
    vector: [1, ...new Array<number>(767).fill(0)],
    stale: false,
  };
  const inspect = async (): Promise<StoredEmbedding[]> => {
    const data = (
      await sql.query(`SELECT e.movie_id AS "mediaId",'MOVIE' AS "mediaType",m.provenance,
      e.metadata_revision AS "sourceRevision",e.content_hash AS "contentHash",e.model_name AS "modelName",
      e.model_version AS "modelVersion",e.generation_run_id AS "runId",e.dimensions,e.embedding::text AS vector,
      e.embedding_stale AS stale,e.lifecycle_stage AS lifecycle,e.status FROM media_embeddings e JOIN movies m ON m.id=e.movie_id`)
    ).rows;
    return data.map((row) => ({ ...row, vector: JSON.parse(row.vector) })) as StoredEmbedding[];
  };
  const good = reconcileEmbeddings([expected], await inspect());
  expect(good).toMatchObject({ expected: 1, actual: 1, matched: 1, passed: true });
  await sql.query(
    "UPDATE media_embeddings SET content_hash=repeat('b',64),model_version='wrong',embedding_stale=true WHERE movie_id=$1",
    [input.mediaId],
  );
  const bad = reconcileEmbeddings([expected], await inspect());
  expect(bad).toMatchObject({
    inputHashMismatches: 1,
    modelMismatches: 1,
    currentnessMismatches: 1,
    passed: false,
  });
  if (process.env.CINESPHERE_M1D_EVIDENCE_DIR)
    fs.writeFileSync(
      path.join(process.env.CINESPHERE_M1D_EVIDENCE_DIR, 'synthetic-reconciliation.json'),
      JSON.stringify({ good, deliberatelyCorrupted: bad }, null, 2),
    );
});

it('provides nullable durable generation attribution with a restrictive pipeline FK', async () => {
  const { rows } = await sql.query(`SELECT column_name, is_nullable FROM information_schema.columns
    WHERE table_schema='public' AND table_name='media_embeddings' AND column_name='generation_run_id'`);
  expect(rows).toEqual([{ column_name: 'generation_run_id', is_nullable: 'YES' }]);
  const { rows: constraints } = await sql.query(`SELECT pg_get_constraintdef(oid) AS definition
    FROM pg_constraint WHERE conrelid='media_embeddings'::regclass AND conname='media_embeddings_generation_run_fkey'`);
  expect(constraints).toEqual([
    {
      definition: 'FOREIGN KEY (generation_run_id) REFERENCES pipeline_runs(id) ON DELETE RESTRICT',
    },
  ]);
});

describe('bounded cohort execution', () => {
  it('enforces a total limit independently of Python batches and completes remaining cohorts without duplicates', async () => {
    for (let i = 0; i < 5; i++) await seed('MOVIE');
    for (let i = 0; i < 2; i++) await seed('TV');
    const counts: number[] = [];
    for (let i = 0; i < 4; i++) {
      const runOptions = { ...options(), batchSize: 4, maxCandidates: 2 };
      const summary = await new EmbeddingBatchService(prisma).run(runOptions);
      expect(summary.generated).toBeLessThanOrEqual(2);
      expect(summary.selected).toBe(summary.generated);
      expect(summary.maxCandidates).toBe(2);
      expect(summary.deferredAtSelection).toBe(
        Math.max(0, 7 - counts.reduce((a, b) => a + b, 0) - summary.selected),
      );
      expect(summary.catalogueCompletion).toBe('not_asserted');
      expect(summary.generated).toBeGreaterThan(0);
      counts.push(summary.generated);
      const stored = await rows();
      expect(stored).toHaveLength(counts.reduce((a, b) => a + b, 0));
      expect(new Set(stored.map((row) => row.movie_id ?? row.tv_show_id)).size).toBe(stored.length);
      const run = await prisma.pipelineRun.findUniqueOrThrow({ where: { id: summary.runId } });
      expect(run.status).toBe('SUCCEEDED');
      expect(run.recordsInserted).toBe(summary.generated);
      expect(run.metadata).toMatchObject({
        completionScope: 'cohort',
        selectedCount: summary.selected,
        deferredAtSelection: summary.deferredAtSelection,
      });
    }
    expect(counts).toEqual([2, 2, 2, 1]);
    const before = await rows();
    const repeatOptions = { ...options(), maxCandidates: 2, python: 'nonexistent-executable' };
    const repeat = await new EmbeddingBatchService(prisma).run(repeatOptions);
    expect(repeat.generated).toBe(0);
    expect(await rows()).toEqual(before);
  });

  it('rotates failed cohorts so later movie and TV candidates are not starved', async () => {
    for (let i = 0; i < 3; i++) await seed('MOVIE');
    for (let i = 0; i < 2; i++) await seed('TV');
    const attempted = new Set<string>();
    for (let i = 0; i < 3; i++) {
      const runOptions = { ...options('failed'), maxCandidates: 2 };
      await expect(new EmbeddingBatchService(prisma).run(runOptions)).rejects.toThrow(
        'ALL_GENERATION_ATTEMPTS_FAILED',
      );
      const events = fs
        .readFileSync(runOptions.reportPath, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const results = events.filter((event) => event.event === 'result');
      expect(results).toHaveLength(2);
      for (const event of results) attempted.add(String(event.mediaId));
      expect(await rows()).toHaveLength(0);
    }
    expect(attempted.size).toBe(5);
    for (let i = 0; i < 3; i++) {
      const retryOptions = { ...options(), maxCandidates: 2 };
      await new EmbeddingBatchService(prisma).run(retryOptions);
    }
    expect(await rows()).toHaveLength(5);
  });
});

it('orders durable selection by fencing token, ignores failed starts, and does not reset on an empty run', async () => {
  const tracking = new PipelineTrackingService(prisma);
  const start = async () => {
    const runId = await tracking.startRun({
      pipelineName: 'ml_embedding_generation',
      triggerType: PipelineTriggerType.MANUAL,
      metadata: {
        modelName: EMBEDDING_MODEL_NAME,
        modelRevision: EMBEDDING_MODEL_VERSION,
        dimensions: 768,
      },
    });
    expect(runId).not.toBeNull();
    const lease = await repository.acquire(capability, runId!);
    return { runId: runId!, lease };
  };
  const first = await start(),
    firstCursor = 'MOVIE:00000000-0000-4000-8000-000000000001';
  await repository.withCoordination(capability, first.lease, (tx) =>
    tracking.recordEmbeddingSelection(first.runId, first.lease.token, firstCursor, 1, 1, tx),
  );
  await repository.release(capability, first.lease);
  const second = await start(),
    secondCursor = 'TV:00000000-0000-4000-8000-000000000002';
  await repository.withCoordination(capability, second.lease, (tx) =>
    tracking.recordEmbeddingSelection(second.runId, second.lease.token, secondCursor, 1, 0, tx),
  );
  await sql.query(
    "UPDATE pipeline_runs SET started_at=clock_timestamp()+interval '1 day' WHERE id=$1",
    [first.runId],
  );
  await tracking.startRun({
    pipelineName: 'ml_embedding_generation',
    triggerType: PipelineTriggerType.MANUAL,
  });
  expect(
    await repository.withCoordination(capability, second.lease, (tx) =>
      tracking.readEmbeddingSelectionCursor(tx),
    ),
  ).toBe(secondCursor);
  await expect(
    repository.withCoordination(capability, first.lease, (tx) =>
      tracking.recordEmbeddingSelection(first.runId, first.lease.token, firstCursor, 1, 1, tx),
    ),
  ).rejects.toThrow('LEASE_NOT_HELD');
  await repository.release(capability, second.lease);
  const empty = await new EmbeddingBatchService(prisma).run({
    ...options(),
    python: 'nonexistent-executable',
  });
  expect(empty.selected).toBe(0);
  const third = await start();
  expect(
    await repository.withCoordination(capability, third.lease, (tx) =>
      tracking.readEmbeddingSelectionCursor(tx),
    ),
  ).toBe(secondCursor);
});

it('rejects an overlapping cohort, cancels the first worker, and resumes through remaining candidates', async () => {
  for (let i = 0; i < 3; i++) await seed();
  const barrier = path.join(scratch, randomUUID() + '.ready'),
    abort = new AbortController();
  const firstOptions = { ...options('wait', barrier), maxCandidates: 2, signal: abort.signal };
  const pending = new EmbeddingBatchService(prisma).run(firstOptions);
  void pending.catch(() => undefined);
  await until(async () => fs.existsSync(barrier));
  await expect(
    new EmbeddingBatchService(prisma).run({ ...options(), maxCandidates: 2 }),
  ).rejects.toThrow('EMBEDDING_LEASE_BUSY');
  abort.abort();
  await expect(pending).rejects.toThrow('EMBEDDING_CANCELLED');
  const started = JSON.parse(fs.readFileSync(firstOptions.reportPath, 'utf8').split('\n')[0]) as {
    runId: string;
  };
  expect(
    (await prisma.pipelineRun.findUniqueOrThrow({ where: { id: started.runId } })).status,
  ).toBe('FAILED');
  const a = await new EmbeddingBatchService(prisma).run({ ...options(), maxCandidates: 2 });
  const b = await new EmbeddingBatchService(prisma).run({ ...options(), maxCandidates: 2 });
  expect(a.generated + b.generated).toBe(3);
  expect(await rows()).toHaveLength(3);
});

it('rejects a result outside the selected cohort before any writes', async () => {
  for (let i = 0; i < 3; i++) await seed();
  await expect(
    new EmbeddingBatchService(prisma).run({ ...options('unexpected'), maxCandidates: 1 }),
  ).rejects.toThrow();
  expect(await rows()).toHaveLength(0);
});

it('recovers after the actual inference child is terminated during work', async () => {
  await seed();
  const barrier = path.join(scratch, randomUUID() + '.pid');
  const runOptions = { ...options('wait', barrier), maxCandidates: 1 };
  const pending = new EmbeddingBatchService(prisma).run(runOptions);
  void pending.catch(() => undefined);
  await until(async () => fs.existsSync(barrier));
  const childPid = Number(fs.readFileSync(barrier, 'utf8'));
  expect(Number.isInteger(childPid)).toBe(true);
  expect(childPid).toBeGreaterThan(0);
  expect(childPid).not.toBe(process.pid);
  process.kill(childPid);
  await expect(pending).rejects.toThrow('INFERENCE_FAILED');
  expect(await rows()).toHaveLength(0);
  const started = JSON.parse(fs.readFileSync(runOptions.reportPath, 'utf8').split('\n')[0]) as {
    runId: string;
  };
  expect(
    (await prisma.pipelineRun.findUniqueOrThrow({ where: { id: started.runId } })).status,
  ).toBe('FAILED');
  expect(
    (await new EmbeddingBatchService(prisma).run({ ...options(), maxCandidates: 1 })).generated,
  ).toBe(1);
  const before = await rows();
  expect(
    (await new EmbeddingBatchService(prisma).run({ ...options(), maxCandidates: 1 })).generated,
  ).toBe(0);
  expect(await rows()).toEqual(before);
});

it('persists a healthy peer in a default cohort containing an oversized candidate and skips it on retries', async () => {
  const invalid = await seed('MOVIE', 'TMDB', 'x'.repeat(1048576));
  const healthy = await seed('TV');
  const firstOptions = options();
  const first = await new EmbeddingBatchService(prisma).run(firstOptions);
  expect(first).toMatchObject({
    maxCandidates: 16,
    selected: 2,
    generated: 1,
    failed: 1,
    deferredAtSelection: 0,
    catalogueCompletion: 'not_asserted',
  });
  const stored = await rows();
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({
    movie_id: null,
    tv_show_id: healthy.mediaId,
    generation_run_id: first.runId,
    content_hash: fixtureHash(healthy),
    lifecycle_stage: 'ACTIVE',
  });
  expect(await prisma.pipelineRun.findUnique({ where: { id: first.runId } })).toMatchObject({
    status: 'PARTIAL_SUCCESS',
    recordsRead: 2,
    recordsInserted: 1,
    recordsRejected: 1,
  });
  const journal = fs
    .readFileSync(firstOptions.reportPath, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  expect(journal).toContainEqual(
    expect.objectContaining({
      event: 'result',
      mediaId: invalid.mediaId,
      mediaType: 'MOVIE',
      code: 'INPUT_TOO_LARGE',
      outcome: 'FAILED',
    }),
  );
  for (let retry = 0; retry < 2; retry++) {
    const retryOptions = { ...options(), python: 'must-not-start-for-invalid-only-cohort' };
    await expect(new EmbeddingBatchService(prisma).run(retryOptions)).rejects.toThrow(
      'INPUT_TOO_LARGE',
    );
    const events = fs
      .readFileSync(retryOptions.reportPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const started = events.find((event) => event.event === 'started');
    expect(
      await prisma.pipelineRun.findUnique({ where: { id: String(started?.runId) } }),
    ).toMatchObject({
      status: 'FAILED',
      recordsInserted: 0,
      recordsSkipped: 1,
      recordsRejected: 1,
    });
    expect(await rows()).toEqual(stored);
  }
});

it('durably rotates after oversized input preparation fails on PostgreSQL', async () => {
  await seed();
  await seed();
  const tracking = new PipelineTrackingService(prisma);
  const cursor = await prisma.$transaction((tx) => tracking.readEmbeddingSelectionCursor(tx));
  const inputs = (await repository.page('MOVIE', null)).map((row) => row.input);
  const chosen = inputs.find((x) => !cursor || `MOVIE:${x.mediaId}` > cursor) ?? inputs[0];
  await sql.query('UPDATE movies SET overview=$2 WHERE id=$1', [
    chosen.mediaId,
    'x'.repeat(1048576),
  ]);
  await expect(
    new EmbeddingBatchService(prisma).run({ ...options(), maxCandidates: 1 }),
  ).rejects.toThrow('INPUT_TOO_LARGE');
  expect(await rows()).toHaveLength(0);
  const next = await new EmbeddingBatchService(prisma).run({ ...options(), maxCandidates: 1 });
  expect(next.generated).toBe(1);
  expect((await rows())[0].movie_id).not.toBe(chosen.mediaId);
});
