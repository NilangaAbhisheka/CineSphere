import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CatalogueProvenance } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import { PipelineTrackingService } from '../observability/pipeline-tracking.service.js';
import {
  assertDisposableExecution,
  ProvenanceBackfillService,
  readJournal,
  saveJournal,
} from './provenance-backfill.service.js';

const target = process.env.CINESPHERE_E2E_DATABASE_URL;
if (!target || new URL(target).pathname.slice(1) !== 'cinesphere_test_m1c_20261130') {
  throw new Error(
    'M1-C integration tests require the dedicated cinesphere_test_m1c_20261130 database.',
  );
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
    expect(identity.databaseName).toBe('cinesphere_test_m1c_20261130');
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
      assertDisposableExecution(
        { ...identity, databaseName: 'cinesphere_test_m1c_20261130' },
        'cinesphere_test_m1c_20261130',
        false,
      ),
    ).toThrow(/refused/);
  });

  it('refuses a second operator using the same journal', async () => {
    const plan = await service.plan();
    const file = path.join(dir, 'locked.json');
    fs.writeFileSync(`${file}.lock`, 'operator active');
    try {
      await expect(
        service.execute(plan, file, plan.digest, 'cinesphere_test_m1c_20261130', true),
      ).rejects.toThrow();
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
      service.execute(
        plan,
        path.join(dir, 'wrong.json'),
        'wrong',
        'cinesphere_test_m1c_20261130',
        true,
      ),
    ).rejects.toThrow(/digest/);
    expect((await prisma.movie.findUniqueOrThrow({ where: { id: movie.id } })).provenance).toBe(
      'UNKNOWN',
    );
    const journalPath = path.join(dir, 'run.json');
    const journal = await service.execute(
      plan,
      journalPath,
      plan.digest,
      'cinesphere_test_m1c_20261130',
      true,
    );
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
    const resumed = await service.execute(
      plan,
      journalPath,
      plan.digest,
      'cinesphere_test_m1c_20261130',
      true,
    );
    expect(resumed.promotedIds).toHaveLength(2);
    expect(resumed.chunks[0].status).toBe('completed');
    const recovered = await service.recover(
      plan,
      journalPath,
      'cinesphere_test_m1c_20261130',
      true,
    );
    expect(recovered.recoveredIds).toHaveLength(2);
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
      service.execute(
        plan,
        path.join(dir, 'stale.json'),
        plan.digest,
        'cinesphere_test_m1c_20261130',
        true,
      ),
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
        service.execute(
          plan,
          path.join(dir, 'failure.json'),
          plan.digest,
          'cinesphere_test_m1c_20261130',
          true,
        ),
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
    const recovered = await service.recover(
      plan,
      path.join(dir, 'failure.json'),
      'cinesphere_test_m1c_20261130',
      true,
    );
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
    await service.execute(plan, journalPath, plan.digest, 'cinesphere_test_m1c_20261130', true);
    await prisma.movie.update({
      where: { id: movie.id },
      data: { overview: 'Later legitimate edit' },
    });
    await expect(
      service.recover(plan, journalPath, 'cinesphere_test_m1c_20261130', true),
    ).rejects.toThrow(/row changed/);
    expect((await prisma.movie.findUniqueOrThrow({ where: { id: movie.id } })).provenance).toBe(
      'TMDB',
    );
  });

  it('journals and selectively recovers more than one bounded chunk', async () => {
    const fixture = JSON.parse(
      fs.readFileSync(path.resolve('ml/benchmark/fixtures/seeding_checkpoint.json'), 'utf8'),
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
    const journal = await service.execute(
      plan,
      journalPath,
      plan.digest,
      'cinesphere_test_m1c_20261130',
      true,
    );
    expect(journal.chunks.length).toBeGreaterThan(1);
    expect(journal.chunks.every((chunk) => chunk.status === 'completed')).toBe(true);
    expect(journal.reconciliationStatus).toBe('verified');
    const recovered = await service.recover(
      plan,
      journalPath,
      'cinesphere_test_m1c_20261130',
      true,
    );
    expect(recovered.recoveredIds).toHaveLength(plan.candidates.length);
    expect(
      await prisma.movie.count({
        where: { tmdbId: { in: multiChunkIds }, provenance: CatalogueProvenance.UNKNOWN },
      }),
    ).toBe(51);
  });
});
