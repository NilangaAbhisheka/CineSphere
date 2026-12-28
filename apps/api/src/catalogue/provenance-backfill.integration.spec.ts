import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CatalogueProvenance, Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import { PipelineTrackingService } from '../observability/pipeline-tracking.service.js';
import { resolveDefaultFixturesDir } from './provenance-audit.evidence.js';
import {
  assertDisposableExecution,
  ProvenanceBackfillService,
  readJournal,
  saveJournal,
} from './provenance-backfill.service.js';

const target = process.env.CINESPHERE_E2E_DATABASE_URL ?? process.env.DATABASE_URL;
const targetName = target ? new URL(target).pathname.slice(1) : '';
if (
  !/^(?:cinesphere[_-](?:test|e2e)|(?:test|e2e)[_-]cinesphere)(?:[_-][a-z0-9]+)*$/i.test(targetName)
) {
  throw new Error('M1-C integration tests require an explicitly named disposable test database.');
}

describe('guarded provenance backfill on disposable PostgreSQL', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm1c-backfill-'));
  let prisma: PrismaService;
  let service: ProvenanceBackfillService;
  const multiChunkIds: number[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    const identity = await prisma.checkConnection();
    expect(identity.databaseName).toBe(targetName);
    expect(identity.systemIdentifier).toBeTruthy();
    service = new ProvenanceBackfillService(prisma, new PipelineTrackingService(prisma));
  });

  afterAll(async () => {
    await prisma.movie.deleteMany({ where: { tmdbId: { in: [11, 12, ...multiChunkIds] } } });
    await prisma.tvShow.deleteMany({ where: { tmdbId: { in: [47, 9_000_002] } } });
    await prisma.$disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('refuses the development database and missing enablement', () => {
    const identity = {
      databaseName: 'cinesphere',
      port: 5432,
      systemIdentifier: 'x',
      databaseOid: 1,
    };
    expect(() => assertDisposableExecution(identity, 'cinesphere', true)).toThrow(/refused/);
    expect(() =>
      assertDisposableExecution({ ...identity, databaseName: targetName }, targetName, false),
    ).toThrow(/refused/);
  });

  it('binds a complete read-only snapshot and leaves catalogue and migrations unchanged', async () => {
    const capture = async (): Promise<unknown> => ({
      movies: await prisma.movie.findMany({ orderBy: { id: 'asc' } }),
      tv: await prisma.tvShow.findMany({ orderBy: { id: 'asc' } }),
      migrations: await prisma.$queryRaw`SELECT * FROM _prisma_migrations ORDER BY migration_name`,
    });
    const before = await capture();
    const plan = await service.plan();
    expect(plan.snapshot).toMatchObject({ readOnly: 'on', isolation: 'repeatable read' });
    expect(plan.database.databaseName).toBe(targetName);
    expect(plan.snapshot.migrations).toContain('20261130160000_m1c_atomic_recovery');
    expect(plan.ledger.filter((r) => r.id !== null)).toHaveLength(
      (await prisma.movie.count()) + (await prisma.tvShow.count()),
    );
    expect(plan.ledger.filter((r) => r.completedEvidence)).toHaveLength(
      plan.totals.completedEvidence,
    );
    expect(plan.ledger.filter((r) => r.id === null && r.completedEvidence)).toHaveLength(
      plan.totals.absentCompleted,
    );
    await service.verify(plan);
    expect(await capture()).toEqual(before);
  });

  it('PostgreSQL rejects a write injected into the actual planner transaction', async () => {
    const wrapped = new Proxy(prisma, {
      get(target, property) {
        if (property === '$transaction')
          return async (
            action: (tx: Prisma.TransactionClient) => Promise<unknown>,
            options: { isolationLevel: Prisma.TransactionIsolationLevel; timeout: number },
          ) =>
            target.$transaction(async (tx) => {
              // Intercept the planner read after SET TRANSACTION READ ONLY and its independent state query.
              const instrumented = new Proxy(tx, {
                get(client, key) {
                  if (key === 'movie')
                    return {
                      findMany: async () => {
                        await client.$executeRaw`UPDATE movies SET provenance=provenance WHERE false`;
                        throw new Error('Unexpected writable planner transaction');
                      },
                    };
                  return Reflect.get(client, key);
                },
              });
              return action(instrumented);
            }, options);
        return Reflect.get(target, property);
      },
    });
    await expect(
      new ProvenanceBackfillService(wrapped, new PipelineTrackingService(prisma)).plan(),
    ).rejects.toThrow(/read-only transaction/);
  });

  it('refuses a second operator using the same journal', async () => {
    const plan = await service.plan();
    const file = path.join(dir, 'locked.json');
    fs.writeFileSync(`${file}.lock`, 'operator active');
    try {
      await expect(service.execute(plan, file, plan.digest, targetName, true)).rejects.toThrow();
      expect(fs.existsSync(file)).toBe(false);
    } finally {
      fs.unlinkSync(`${file}.lock`);
    }
  });

  it('plans from completed evidence, executes conditionally, resumes, and selectively recovers', async () => {
    const syncedAt = new Date('2026-11-30T00:00:00Z');
    const movie = await prisma.movie.create({
      data: { tmdbId: 11, title: 'Test movie', overview: 'Overview', syncedAt },
    });
    const tv = await prisma.tvShow.create({
      data: { tmdbId: 47, name: 'Test TV', overview: 'Overview', syncedAt },
    });
    await prisma.tvShow.create({
      data: { tmdbId: 9_000_002, name: 'Fixture', overview: 'Fixture', syncedAt },
    });
    const plan = await service.plan();
    expect(plan.candidates.map((c) => [c.mediaType, c.tmdbId])).toEqual([
      ['MOVIE', 11],
      ['TV', 47],
    ]);
    expect(plan.exclusions.conflicting_or_incomplete).toBeGreaterThan(0);
    await service.verify(plan);
    await expect(
      service.execute(plan, path.join(dir, 'wrong.json'), 'wrong', targetName, true),
    ).rejects.toThrow(/digest/);
    expect((await prisma.movie.findUniqueOrThrow({ where: { id: movie.id } })).provenance).toBe(
      'UNKNOWN',
    );
    const journalPath = path.join(dir, 'run.json');
    const journal = await service.execute(plan, journalPath, plan.digest, targetName, true);
    expect(journal.status).toBe('completed');
    expect(journal.promotedIds).toHaveLength(2);
    expect((await prisma.movie.findUniqueOrThrow({ where: { id: movie.id } })).provenance).toBe(
      'TMDB',
    );
    expect((await prisma.tvShow.findUniqueOrThrow({ where: { id: tv.id } })).provenance).toBe(
      'TMDB',
    );
    const interrupted = readJournal(journalPath);
    interrupted.status = 'running';
    interrupted.chunks[0].status = 'started';
    interrupted.promotedIds = [];
    saveJournal(journalPath, interrupted);
    const resumed = await service.execute(plan, journalPath, plan.digest, targetName, true);
    expect(resumed.promotedIds).toHaveLength(2);
    expect(resumed.chunks[0].status).toBe('completed');
    const rename = fs.renameSync;
    let injected = false;
    const publish = jest.spyOn(fs, 'renameSync').mockImplementation((source, destination) => {
      const pending = JSON.parse(fs.readFileSync(source, 'utf8')) as { recoveredIds: string[] };
      if (!injected && pending.recoveredIds.length === 1) {
        injected = true;
        throw new Error('Injected interruption after recovery commit');
      }
      rename(source, destination);
    });
    try {
      await expect(service.recover(plan, journalPath, targetName, true)).rejects.toThrow(
        'Injected interruption after recovery commit',
      );
    } finally {
      publish.mockRestore();
    }
    expect(readJournal(journalPath).recoveredIds).toHaveLength(0);
    const committedRecovery = await prisma.provenanceBackfillChunk.findUniqueOrThrow({
      where: { runId_chunkId: { runId: journal.runId, chunkId: 0 } },
    });
    expect(committedRecovery.recoveredIds).toHaveLength(1);
    const restarted = new ProvenanceBackfillService(prisma, new PipelineTrackingService(prisma));
    const recovered = await restarted.recover(plan, journalPath, targetName, true);
    expect(recovered.recoveredIds).toHaveLength(2);
    const recoveredMovie = await prisma.movie.findUniqueOrThrow({ where: { id: movie.id } });
    const missingLocalMarkers = readJournal(journalPath);
    missingLocalMarkers.recoveredIds = [];
    saveJournal(journalPath, missingLocalMarkers);
    const recoveryRetry = await service.recover(plan, journalPath, targetName, true);
    expect(recoveryRetry.recoveredIds.sort()).toEqual([movie.id, tv.id].sort());
    expect(
      (await prisma.movie.findUniqueOrThrow({ where: { id: movie.id } })).metadataRevision,
    ).toBe(recoveredMovie.metadataRevision);
    const receipt = await prisma.provenanceBackfillChunk.findUniqueOrThrow({
      where: { runId_chunkId: { runId: journal.runId, chunkId: 0 } },
    });
    expect(receipt.recoveredIds.sort()).toEqual([movie.id, tv.id].sort());
    expect((await prisma.movie.findUniqueOrThrow({ where: { id: movie.id } })).provenance).toBe(
      'UNKNOWN',
    );
    expect((await prisma.tvShow.findUniqueOrThrow({ where: { id: tv.id } })).provenance).toBe(
      'UNKNOWN',
    );
  });

  it('rejects a stale plan after a concurrent catalogue update', async () => {
    const movie = await prisma.movie.findUniqueOrThrow({ where: { tmdbId: 11 } });
    const plan = await service.plan();
    await prisma.movie.update({
      where: { id: movie.id },
      data: { overview: 'Changed by ingestion' },
    });
    await expect(service.verify(plan)).rejects.toThrow(/stale/);
    await expect(
      service.execute(plan, path.join(dir, 'stale.json'), plan.digest, targetName, true),
    ).rejects.toThrow(/stale/);
    expect((await prisma.movie.findUniqueOrThrow({ where: { id: movie.id } })).provenance).toBe(
      CatalogueProvenance.UNKNOWN,
    );
  });

  it('rolls back a whole chunk when ingestion changes a candidate after validation', async () => {
    const movie = await prisma.movie.findUniqueOrThrow({ where: { tmdbId: 11 } });
    const tv = await prisma.tvShow.findUniqueOrThrow({ where: { tmdbId: 47 } });
    const plan = await service.plan();
    const originalVerify = service.verify.bind(service);
    const verify = jest.spyOn(service, 'verify').mockImplementationOnce(async (p, f) => {
      await originalVerify(p, f);
      await prisma.tvShow.update({
        where: { id: tv.id },
        data: { overview: 'Concurrent ingestion update' },
      });
    });
    try {
      await expect(
        service.execute(plan, path.join(dir, 'failure.json'), plan.digest, targetName, true),
      ).rejects.toThrow(/Candidate changed/);
    } finally {
      verify.mockRestore();
    }
    expect((await prisma.movie.findUniqueOrThrow({ where: { id: movie.id } })).provenance).toBe(
      'UNKNOWN',
    );
    expect((await prisma.tvShow.findUniqueOrThrow({ where: { id: tv.id } })).provenance).toBe(
      'UNKNOWN',
    );
    await prisma.tvShow.update({ where: { id: tv.id }, data: { provenance: 'TMDB' } });
    const recovered = await service.recover(plan, path.join(dir, 'failure.json'), targetName, true);
    expect(recovered.recoveredIds).toHaveLength(0);
    expect((await prisma.tvShow.findUniqueOrThrow({ where: { id: tv.id } })).provenance).toBe(
      'TMDB',
    );
  });

  it('refuses recovery after a later catalogue change', async () => {
    const movie = await prisma.movie.create({
      data: {
        tmdbId: 12,
        title: 'Recovery conflict',
        overview: 'Overview',
        syncedAt: new Date('2026-11-30T00:00:00Z'),
      },
    });
    const plan = await service.plan();
    const journalPath = path.join(dir, 'recovery-conflict.json');
    await service.execute(plan, journalPath, plan.digest, targetName, true);
    await prisma.movie.update({
      where: { id: movie.id },
      data: { overview: 'Later legitimate edit' },
    });
    await expect(service.recover(plan, journalPath, targetName, true)).rejects.toThrow(
      /row changed/,
    );
    expect((await prisma.movie.findUniqueOrThrow({ where: { id: movie.id } })).provenance).toBe(
      'TMDB',
    );
  });

  it('resumes interrupted multi-chunk recovery concurrently without duplicate compensation', async () => {
    const fixture = JSON.parse(
      fs.readFileSync(path.join(resolveDefaultFixturesDir(), 'seeding_checkpoint.json'), 'utf8'),
    ) as { completed_movie_ids: number[] };
    multiChunkIds.push(
      ...fixture.completed_movie_ids.filter((id) => id !== 11 && id !== 12).slice(0, 51),
    );
    await prisma.movie.createMany({
      data: multiChunkIds.map((tmdbId) => ({
        tmdbId,
        title: `Test ${tmdbId}`,
        overview: 'Overview',
        syncedAt: new Date('2026-11-30T00:00:00Z'),
      })),
    });
    const plan = await service.plan();
    const journalPath = path.join(dir, 'multi-chunk.json');
    const journal = await service.execute(plan, journalPath, plan.digest, targetName, true);
    expect(journal.chunks.length).toBeGreaterThan(1);
    expect(journal.chunks.every((chunk) => chunk.status === 'completed')).toBe(true);
    expect(journal.reconciliationStatus).toBe('verified');
    const rename = fs.renameSync;
    const publish = jest.spyOn(fs, 'renameSync').mockImplementation((source, destination) => {
      const pending = JSON.parse(fs.readFileSync(source, 'utf8')) as { recoveredIds: string[] };
      if (pending.recoveredIds.length === 2) {
        throw new Error('Interrupted across chunk boundary');
      }
      rename(source, destination);
    });
    try {
      await expect(service.recover(plan, journalPath, targetName, true)).rejects.toThrow(
        'Interrupted across chunk boundary',
      );
    } finally {
      publish.mockRestore();
    }
    const partial = await prisma.provenanceBackfillChunk.findMany({
      where: { runId: journal.runId },
    });
    expect(partial.flatMap((receipt) => receipt.recoveredIds)).toHaveLength(2);
    expect(partial.filter((receipt) => receipt.recoveredIds.length > 0)).toHaveLength(2);
    const competingJournal = path.join(dir, 'competing-recovery.json');
    fs.copyFileSync(journalPath, competingJournal);
    const first = new ProvenanceBackfillService(prisma, new PipelineTrackingService(prisma));
    const second = new ProvenanceBackfillService(prisma, new PipelineTrackingService(prisma));
    const [recovered, competing] = await Promise.all([
      first.recover(plan, journalPath, targetName, true),
      second.recover(plan, competingJournal, targetName, true),
    ]);
    expect(recovered.recoveredIds).toHaveLength(plan.candidates.length);
    expect([...competing.recoveredIds].sort()).toEqual([...recovered.recoveredIds].sort());
    const finalReceipts = await prisma.provenanceBackfillChunk.findMany({
      where: { runId: journal.runId },
    });
    const markers = finalReceipts.flatMap((receipt) => receipt.recoveredIds);
    expect(markers.length).toBe(plan.candidates.length);
    expect(new Set(markers).size).toBe(plan.candidates.length);
    expect([...markers].sort()).toEqual(plan.candidates.map((candidate) => candidate.id).sort());
    expect(
      await prisma.movie.count({ where: { tmdbId: { in: multiChunkIds }, metadataRevision: 2 } }),
    ).toBe(51);
    expect(
      await prisma.movie.count({
        where: { tmdbId: { in: multiChunkIds }, provenance: CatalogueProvenance.UNKNOWN },
      }),
    ).toBe(51);
  });
});
