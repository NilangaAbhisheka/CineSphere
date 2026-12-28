import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { execFileSync, spawnSync } from 'child_process';
import { Client } from 'pg';
import { PrismaService } from '../database/prisma.service.js';
import { PipelineTrackingService } from '../observability/pipeline-tracking.service.js';
import {
  BackfillPlan,
  ExecutionChecks,
  computeBackfillPlanDigest,
  ProvenanceBackfillService,
  readJournal,
} from './provenance-backfill.service.js';
import {
  BackfillAuthorization,
  BackupManifest,
  ExecutionTarget,
  artifactDigest,
  expectedCandidates,
  fileSha256,
} from './provenance-authorization.js';
import {
  ControlledExecutionOptions,
  ProvenanceExecutionService,
} from './provenance-execution.service.js';

const url = process.env.CINESPHERE_E2E_DATABASE_URL;
if (!url || !/^cinesphere_test_[a-z0-9_]+$/.test(new URL(url).pathname.slice(1)))
  throw new Error('Gate C tests require an explicit disposable E2E URL.');
const targetName = new URL(url).pathname.slice(1);

describe.each(['DISPOSABLE_REHEARSAL_ONLY', 'OWNER_APPROVED_DEVELOPMENT_ONCE'] as const)(
  'Gate C/E %s on disposable PostgreSQL',
  (policy) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm1c-gate-c-'));
    const restoredName = `cinesphere_test_gatec_restore_${randomUUID().replace(/-/g, '')}`;
    let restoredOid: number | undefined;
    let prisma: PrismaService,
      backfill: ProvenanceBackfillService,
      controlled: ProvenanceExecutionService,
      tracking: PipelineTrackingService;
    let plan: BackfillPlan,
      approval: BackfillAuthorization,
      backup: BackupManifest,
      options: ControlledExecutionOptions;
    let baseBackup: BackupManifest;
    let movieId: string, tvId: string, excludedId: string;
    let sourceTarget: ExecutionTarget, migrationDigest: string;
    const write = (file: string, value: unknown): void =>
      fs.writeFileSync(file, JSON.stringify(value, null, 2));
    const fingerprint = async (client: Client): Promise<{ digest: string; rows: number }> => {
      const tables = (
        await client.query(
          "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename",
        )
      ).rows as Array<{ tablename: string }>;
      const values = [];
      let rows = 0;
      for (const { tablename } of tables) {
        const quoted = '"' + tablename.replace(/"/g, '""') + '"';
        const result = await client.query(
          `SELECT count(*)::int AS count,coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text AS data FROM ${quoted} t`,
        );
        rows += result.rows[0].count as number;
        values.push({ table: tablename, ...result.rows[0] });
      }
      const schema = (
        await client.query(
          "SELECT table_name,column_name,data_type,udt_name,is_nullable,column_default FROM information_schema.columns WHERE table_schema='public' ORDER BY table_name,ordinal_position",
        )
      ).rows;
      return { digest: artifactDigest({ schema, values }), rows };
    };
    const oracle = async (): Promise<unknown> => ({
      movies: await prisma.movie.findMany({ orderBy: { id: 'asc' } }),
      tv: await prisma.tvShow.findMany({ orderBy: { id: 'asc' } }),
      receipts: await prisma.provenanceBackfillChunk.findMany({
        orderBy: [{ runId: 'asc' }, { chunkId: 'asc' }],
      }),
      library: await prisma.userLibraryEntry.findMany({ orderBy: { id: 'asc' } }),
      history: await prisma.viewingEvent.findMany({ orderBy: { id: 'asc' } }),
      episodes: await prisma.episodeProgress.findMany(),
      ratings: await prisma.seasonRating.findMany(),
    });
    beforeAll(async () => {
      prisma = new PrismaService();
      await prisma.$connect();
      tracking = new PipelineTrackingService(prisma);
      backfill = new ProvenanceBackfillService(prisma, tracking);
      controlled = new ProvenanceExecutionService(prisma, backfill);
      const actual = await prisma.$transaction((tx) => controlled.inspectTarget(tx));
      sourceTarget = actual.target;
      migrationDigest = artifactDigest(actual.migrations);
      expect(sourceTarget.databaseName).toBe(targetName);
      const sync = new Date('2026-11-30T00:00:00Z');
      movieId = (
        await prisma.movie.create({
          data: {
            tmdbId: 11,
            title: 'Gate C movie',
            overview: 'Synthetic test content',
            syncedAt: sync,
          },
        })
      ).id;
      tvId = (
        await prisma.tvShow.create({
          data: {
            tmdbId: 47,
            name: 'Gate C TV',
            overview: 'Synthetic test content',
            syncedAt: sync,
          },
        })
      ).id;
      excludedId = (
        await prisma.tvShow.create({
          data: { tmdbId: 9_000_002, name: 'Gate C excluded', overview: 'Fixture', syncedAt: sync },
        })
      ).id;
      // Verify Docker addresses the same database instance before invoking its native PG16 tools.
      const containerIdentity = execFileSync(
        'docker',
        [
          'exec',
          'cinesphere-postgres',
          'psql',
          '-U',
          sourceTarget.role,
          '-d',
          targetName,
          '-Atc',
          "SELECT system_identifier::text||':'||(SELECT oid FROM pg_database WHERE datname=current_database())::text FROM pg_control_system()",
        ],
        { encoding: 'utf8' },
      ).trim();
      expect(containerIdentity).toBe(
        `${sourceTarget.systemIdentifier}:${sourceTarget.databaseOid}`,
      );
      const createdAt = new Date().toISOString();
      const archivePath = path.join(dir, 'fixture.dump');
      const archive = execFileSync(
        'docker',
        [
          'exec',
          'cinesphere-postgres',
          'pg_dump',
          '-U',
          sourceTarget.role,
          '-d',
          targetName,
          '-Fc',
        ],
        { maxBuffer: 32 * 1024 * 1024 },
      );
      fs.writeFileSync(archivePath, archive);
      const adminUrl = new URL(url!);
      adminUrl.pathname = '/postgres';
      const admin = new Client({ connectionString: adminUrl.toString() });
      await admin.connect();
      try {
        await admin.query(`CREATE DATABASE "${restoredName}"`);
      } finally {
        await admin.end();
      }
      execFileSync(
        'docker',
        [
          'exec',
          '-i',
          'cinesphere-postgres',
          'pg_restore',
          '-U',
          sourceTarget.role,
          '-d',
          restoredName,
          '--exit-on-error',
        ],
        { input: archive, maxBuffer: 8 * 1024 * 1024 },
      );
      const restoreUrl = new URL(url!);
      restoreUrl.pathname = '/' + restoredName;
      const restored = new Client({
          connectionString: restoreUrl.toString(),
          options: '-c default_transaction_read_only=on',
        }),
        source = new Client({
          connectionString: url,
          options: '-c default_transaction_read_only=on',
        });
      await restored.connect();
      await source.connect();
      try {
        restoredOid = (
          await restored.query('SELECT oid::int FROM pg_database WHERE datname=current_database()')
        ).rows[0].oid as number;
        const sourceData = await fingerprint(source),
          restoredData = await fingerprint(restored);
        expect(restoredData).toEqual(sourceData);
        const archiveSha256 = await fileSha256(archivePath),
          restoreReportPath = path.join(dir, 'restore-report.json');
        write(restoreReportPath, {
          version: 1,
          archiveSha256,
          source: sourceTarget,
          restoredTarget: { ...sourceTarget, databaseName: restoredName, databaseOid: restoredOid },
          migrationDigest,
          verifiedAt: new Date().toISOString(),
          sourceFingerprint: sourceData.digest,
          restoredFingerprint: restoredData.digest,
          sourceRows: sourceData.rows,
          restoredRows: restoredData.rows,
          restoreExitCode: 0,
        });
        baseBackup = {
          version: 1,
          source: sourceTarget,
          migrationDigest,
          createdAt,
          tool: 'pg_dump',
          toolVersion: '16.15',
          format: 'custom',
          archivePath,
          archiveSha256,
          restoreReportPath,
          restoreReportSha256: await fileSha256(restoreReportPath),
        };
        console.info(
          JSON.stringify({
            gateCFixtureBackup: {
              source: sourceTarget.databaseName,
              sourceOid: sourceTarget.databaseOid,
              system: sourceTarget.systemIdentifier,
              restoredDatabase: restoredName,
              restoredOid,
              archiveSha256,
              fingerprint: sourceData.digest,
              rows: sourceData.rows,
            },
          }),
        );
      } finally {
        await restored.end();
        await source.end();
      }
    }, 120000);
    beforeEach(async () => {
      plan = await backfill.plan();
      backup = structuredClone(baseBackup);
      const id = randomUUID();
      options = {
        policy: 'DISPOSABLE_REHEARSAL_ONLY',
        execute: true,
        authorizationFile: path.join(dir, id + '.approval.json'),
        approvedAuthorizationDigest: '',
        backupManifestFile: path.join(dir, id + '.backup.json'),
        journalFile: path.join(dir, id + '.journal.json'),
      };
      approval = {
        version: 1,
        scope: 'M1C_UNKNOWN_TO_TMDB',
        previousAuthorizationDigest: null,
        policy: 'DISPOSABLE_REHEARSAL_ONLY',
        runId: id,
        planDigest: plan.digest,
        target: sourceTarget,
        migrationDigest,
        evidenceDigest: artifactDigest(plan.artifacts),
        candidates: expectedCandidates(plan),
        backupManifestDigest: artifactDigest(backup),
        journalPath: options.journalFile,
        approvedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3600000 - 1000).toISOString(),
      };
      Object.assign(options, {
        policy,
        ...(policy === 'OWNER_APPROVED_DEVELOPMENT_ONCE' ? { ownerApprovedRunId: id } : {}),
      });
      Object.assign(approval, { policy });
    });
    afterAll(async () => {
      if (prisma) {
        if (movieId) await prisma.movie.delete({ where: { id: movieId } });
        if (tvId) await prisma.tvShow.delete({ where: { id: tvId } });
        if (excludedId) await prisma.tvShow.delete({ where: { id: excludedId } });
        await prisma.$disconnect();
      }
      if (restoredOid) {
        const adminUrl = new URL(url!);
        adminUrl.pathname = '/postgres';
        const admin = new Client({ connectionString: adminUrl.toString() });
        await admin.connect();
        try {
          const row = (
            await admin.query('SELECT oid::int FROM pg_database WHERE datname=$1', [restoredName])
          ).rows[0];
          if (row?.oid !== restoredOid)
            throw new Error('Restore database identity changed; cleanup refused');
          await admin.query(`DROP DATABASE "${restoredName}"`);
        } finally {
          await admin.end();
        }
      }
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const publish = (): void => {
      write(options.authorizationFile, approval);
      write(options.backupManifestFile, backup);
      options.approvedAuthorizationDigest = artifactDigest(approval);
    };

    it.each([
      'missing approval',
      'version',
      'plan digest',
      'evidence digest',
      'system identifier',
      'database OID',
      'database name',
      'server',
      'role',
      'migration',
      'total count',
      'media counts',
      'expired',
      'backup digest',
      'backup source',
      'backup missing',
      'unverified restore',
      'no execution flag',
      'generic policy',
      'journal path',
      'tampered approval',
    ])('refuses %s with an independent no-write oracle', async (kind) => {
      if (kind === 'version') (approval as unknown as { version: number }).version = 99;
      if (kind === 'plan digest') approval.planDigest = 'a'.repeat(64);
      if (kind === 'evidence digest') approval.evidenceDigest = 'a'.repeat(64);
      if (kind === 'system identifier')
        approval.target = { ...sourceTarget, systemIdentifier: '1' };
      if (kind === 'database OID') approval.target = { ...sourceTarget, databaseOid: 1 };
      if (kind === 'database name')
        approval.target = { ...sourceTarget, databaseName: 'cinesphere' };
      if (kind === 'server') approval.target = { ...sourceTarget, serverAddress: '192.0.2.1' };
      if (kind === 'role') approval.target = { ...sourceTarget, role: 'wrong_role' };
      if (kind === 'migration') approval.migrationDigest = 'a'.repeat(64);
      if (kind === 'total count') approval.candidates.total++;
      if (kind === 'media counts') {
        approval.candidates.movies++;
        approval.candidates.tv--;
      }
      if (kind === 'expired') approval.expiresAt = new Date(Date.now() - 1000).toISOString();
      if (kind === 'backup digest') approval.backupManifestDigest = 'a'.repeat(64);
      if (kind === 'backup source') {
        backup.source = { ...sourceTarget, databaseOid: 1 };
        approval.backupManifestDigest = artifactDigest(backup);
      }
      if (kind === 'backup missing') {
        backup.archivePath = path.join(dir, 'missing.dump');
        approval.backupManifestDigest = artifactDigest(backup);
      }
      if (kind === 'unverified restore') {
        backup.restoreReportSha256 = 'a'.repeat(64);
        approval.backupManifestDigest = artifactDigest(backup);
      }
      if (kind === 'no execution flag') options.execute = false;
      if (kind === 'generic policy') options.policy = 'development';
      if (kind === 'journal path') options.journalFile = path.join(dir, 'other.json');
      publish();
      if (kind === 'missing approval') fs.unlinkSync(options.authorizationFile);
      if (kind === 'tampered approval') {
        approval.runId = randomUUID();
        write(options.authorizationFile, approval);
      }
      const before = await oracle();
      await expect(controlled.execute(plan, options)).rejects.toThrow();
      expect(await oracle()).toEqual(before);
      expect(fs.existsSync(options.journalFile)).toBe(false);
    });

    if (policy === 'OWNER_APPROVED_DEVELOPMENT_ONCE') {
      it.each(['execute', 'recover'] as const)(
        'direct %s refuses forged owner checks with independent SQL no-write proof',
        async (operation) => {
          publish();
          const before = await oracle();
          const checks: ExecutionChecks = {
            policy,
            approvedTarget: sourceTarget,
            runId: approval.runId,
            authorizationDigest: options.approvedAuthorizationDigest,
            backupManifestDigest: approval.backupManifestDigest,
            preflight: async () => {},
            transactionGuard: async () => {},
          };
          const attempt =
            operation === 'execute'
              ? backfill.execute(
                  plan,
                  options.journalFile,
                  plan.digest,
                  targetName,
                  true,
                  undefined,
                  checks,
                )
              : backfill.recover(plan, options.journalFile, targetName, true, checks);
          await expect(attempt).rejects.toThrow(/controlled authorization capability/);
          expect(await oracle()).toEqual(before);
          expect(fs.existsSync(options.journalFile)).toBe(false);
        },
      );

      it.each([
        'missing run confirmation',
        'wrong run confirmation',
        'policy substitution',
        'another run',
        'candidate substitution',
        'plan migration checksum substitution',
      ])('owner policy refuses %s without database or journal writes', async (kind) => {
        if (kind === 'missing run confirmation') delete options.ownerApprovedRunId;
        if (kind === 'wrong run confirmation') options.ownerApprovedRunId = randomUUID();
        if (kind === 'policy substitution') options.policy = 'DISPOSABLE_REHEARSAL_ONLY';
        if (kind === 'another run') approval.runId = randomUUID();
        if (kind === 'candidate substitution') approval.candidates.identityDigest = 'a'.repeat(64);
        if (kind === 'plan migration checksum substitution') {
          plan.snapshot.migrationChecksums[0].checksum = 'a'.repeat(64);
          plan.digest = computeBackfillPlanDigest(plan);
          approval.planDigest = plan.digest;
        }
        publish();
        const before = await oracle();
        await expect(controlled.execute(plan, options)).rejects.toThrow();
        expect(await oracle()).toEqual(before);
        expect(fs.existsSync(options.journalFile)).toBe(false);
      });
      it('CLI owner path requires explicit reviewed artifacts and updates only the bound disposable test target', async () => {
        publish();
        const result = spawnSync(
          process.execPath,
          [
            path.resolve(__dirname, '../../dist/scripts/run-provenance-backfill.js'),
            'execute',
            '--execute',
            '--target-policy',
            policy,
            '--owner-approved-run-id',
            approval.runId,
            '--plan',
            path.join(dir, 'owner-cli-plan.json'),
            '--authorization',
            options.authorizationFile,
            '--approved-authorization-digest',
            options.approvedAuthorizationDigest,
            '--backup-manifest',
            options.backupManifestFile,
            '--journal',
            options.journalFile,
          ],
          {
            encoding: 'utf8',
            env: {
              ...process.env,
              CINESPHERE_E2E_DATABASE_URL: undefined,
              CINESPHERE_ALLOW_PROVENANCE_BACKFILL_TEST: undefined,
              CINESPHERE_DEVELOPMENT_DATABASE_URL: url,
              DATABASE_URL: undefined,
            },
          },
        );
        // Plan file is deliberately absent: even otherwise complete intent must not write.
        expect(result.status).toBe(1);
        expect(
          await prisma.provenanceBackfillChunk.count({ where: { runId: approval.runId } }),
        ).toBe(0);
        write(path.join(dir, 'owner-cli-plan.json'), plan);
        const before = await oracle();
        const success = spawnSync(
          process.execPath,
          [
            path.resolve(__dirname, '../../dist/scripts/run-provenance-backfill.js'),
            'execute',
            '--execute',
            '--target-policy',
            policy,
            '--owner-approved-run-id',
            approval.runId,
            '--plan',
            path.join(dir, 'owner-cli-plan.json'),
            '--authorization',
            options.authorizationFile,
            '--approved-authorization-digest',
            options.approvedAuthorizationDigest,
            '--backup-manifest',
            options.backupManifestFile,
            '--journal',
            options.journalFile,
          ],
          {
            encoding: 'utf8',
            env: {
              ...process.env,
              CINESPHERE_E2E_DATABASE_URL: undefined,
              CINESPHERE_ALLOW_PROVENANCE_BACKFILL_TEST: undefined,
              CINESPHERE_DEVELOPMENT_DATABASE_URL: url,
              DATABASE_URL: undefined,
            },
          },
        );
        expect({ status: success.status, stderr: success.stderr }).toEqual({
          status: 0,
          stderr: '',
        });
        const actual = await prisma.movie.findUniqueOrThrow({ where: { id: movieId } });
        expect(actual.provenance).toBe('TMDB');
        expect(actual.metadataRevision).toBe(plan.candidates[0].metadataRevision + 1);
        const after = (await oracle()) as Record<string, unknown>;
        for (const key of ['library', 'history', 'episodes', 'ratings'])
          expect(after[key]).toEqual((before as Record<string, unknown>)[key]);
        await controlled.execute(plan, options, 'recover');
      });
    }

    it('refuses a changed row without publishing a journal or receipt', async () => {
      publish();
      await prisma.movie.update({ where: { id: movieId }, data: { title: 'Legitimate edit' } });
      const before = await oracle();
      await expect(controlled.execute(plan, options)).rejects.toThrow(/stale/);
      expect(await oracle()).toEqual(before);
      expect(fs.existsSync(options.journalFile)).toBe(false);
    });

    it('executes exact approved rows, resumes without duplication, and selectively recovers', async () => {
      expect(plan.candidates.map((c) => c.tmdbId)).toEqual([11, 47]);
      publish();
      const before = await oracle();
      const result = await controlled.execute(plan, options);
      expect(result.promotedIds.sort()).toEqual([movieId, tvId].sort());
      const telemetry = await prisma.pipelineRun.findUniqueOrThrow({
        where: { id: result.telemetryRunId! },
      });
      expect((telemetry.metadata as Record<string, unknown>).executionMode).toBe(
        policy === 'OWNER_APPROVED_DEVELOPMENT_ONCE' ? 'owner_approved_development' : 'test',
      );

      const movie = await prisma.movie.findUniqueOrThrow({ where: { id: movieId } });
      expect(movie.metadataRevision).toBe(plan.candidates[0].metadataRevision + 1);
      expect(movie.provenance).toBe('TMDB');
      expect(
        (await prisma.tvShow.findUniqueOrThrow({ where: { id: excludedId } })).provenance,
      ).toBe('UNKNOWN');
      const promoted = await oracle();
      const incompleteJournal = readJournal(options.journalFile);
      incompleteJournal.promotedIds = [];
      write(options.journalFile, incompleteJournal);
      await controlled.execute(plan, options);
      expect(await oracle()).toEqual(promoted);
      expect(readJournal(options.journalFile).promotedIds.sort()).toEqual([movieId, tvId].sort());
      const recovered = await controlled.execute(plan, options, 'recover');
      expect(recovered.recoveredIds.sort()).toEqual([movieId, tvId].sort());
      const restored = await prisma.movie.findUniqueOrThrow({ where: { id: movieId } });
      expect(restored.provenance).toBe('UNKNOWN');
      expect(restored.metadataRevision).toBe(plan.candidates[0].metadataRevision + 2);
      expect(restored.title).toBe(movie.title);
      expect(restored.overview).toBe(movie.overview);
      const after = (await oracle()) as Record<string, unknown>;
      for (const key of ['library', 'history', 'episodes', 'ratings'])
        expect(after[key]).toEqual((before as Record<string, unknown>)[key]);
      expect(readJournal(options.journalFile).status).toBe('recovered');
    });

    it.each(['checksum', 'pending', 'missing'])(
      'rejects actual PostgreSQL migration %s drift',
      async (kind) => {
        const before = await oracle();
        await expect(
          prisma.$transaction(async (tx) => {
            if (kind === 'checksum')
              await tx.$executeRaw`UPDATE _prisma_migrations SET checksum='bad' WHERE migration_name='20261130160000_m1c_atomic_recovery'`;
            if (kind === 'pending')
              await tx.$executeRaw`UPDATE _prisma_migrations SET finished_at=NULL WHERE migration_name='20261130160000_m1c_atomic_recovery'`;
            if (kind === 'missing')
              await tx.$executeRaw`DELETE FROM _prisma_migrations WHERE migration_name='20261130160000_m1c_atomic_recovery'`;
            await controlled.inspectTarget(tx);
          }),
        ).rejects.toThrow(/migration state/);
        expect(await oracle()).toEqual(before);
        await prisma.$transaction((tx) => controlled.inspectTarget(tx));
        expect(fs.existsSync(options.journalFile)).toBe(false);
      },
    );

    it('refuses approval reuse on another real disposable database', async () => {
      publish();
      const before = await oracle();
      const previous = process.env.CINESPHERE_E2E_DATABASE_URL;
      const otherUrl = new URL(url!);
      otherUrl.pathname = '/' + restoredName;
      process.env.CINESPHERE_E2E_DATABASE_URL = otherUrl.toString();
      const other = new PrismaService();
      process.env.CINESPHERE_E2E_DATABASE_URL = previous;
      try {
        const otherBefore = {
          movies: await other.movie.findMany(),
          receipts: await other.provenanceBackfillChunk.findMany(),
          library: await other.userLibraryEntry.findMany(),
        };
        const service = new ProvenanceExecutionService(
          other,
          new ProvenanceBackfillService(other, new PipelineTrackingService(other)),
        );
        await expect(service.execute(plan, options)).rejects.toThrow(/identity|target|disposable/i);
        expect({
          movies: await other.movie.findMany(),
          receipts: await other.provenanceBackfillChunk.findMany(),
          library: await other.userLibraryEntry.findMany(),
        }).toEqual(otherBefore);
        expect(await oracle()).toEqual(before);
        expect(fs.existsSync(options.journalFile)).toBe(false);
      } finally {
        await other.$disconnect();
      }
    });

    it('stops before promotion when telemetry fails', async () => {
      publish();
      const before = await oracle();
      const fail = jest.spyOn(tracking, 'startRun').mockResolvedValueOnce(null);
      try {
        await expect(controlled.execute(plan, options)).rejects.toThrow(/telemetry/);
      } finally {
        fail.mockRestore();
      }
      expect(await oracle()).toEqual(before);
      expect(readJournal(options.journalFile).promotedIds).toEqual([]);
    });

    it('rolls back the complete chunk if the actual PostgreSQL revision trigger misbehaves', async () => {
      publish();
      const before = await oracle();
      const inspect = controlled.inspectTarget.bind(controlled);
      const spy = jest.spyOn(controlled, 'inspectTarget').mockImplementation(async (tx) => {
        const state = await inspect(tx);
        const [mode] = await tx.$queryRaw<
          Array<{ ro: string }>
        >`SELECT current_setting('transaction_read_only') AS ro`;
        if (mode.ro === 'off')
          await tx.$executeRawUnsafe(
            'ALTER TABLE movies DISABLE TRIGGER trg_movie_scalar_revision',
          );
        return state;
      });
      try {
        await expect(controlled.execute(plan, options)).rejects.toThrow(/trigger result/);
      } finally {
        spy.mockRestore();
      }
      expect(await oracle()).toEqual(before);
      expect(readJournal(options.journalFile).promotedIds).toEqual([]);
      const [trigger] = await prisma.$queryRaw<
        Array<{ tgenabled: string }>
      >`SELECT tgenabled FROM pg_trigger WHERE tgrelid='movies'::regclass AND tgname='trg_movie_scalar_revision'`;
      expect(trigger.tgenabled).toBe('O');
    });

    it('recovers a commit-before-journal interruption and rejects replaced journals', async () => {
      publish();
      const realRename = fs.renameSync;
      let interrupted = false;
      const spy = jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        if (to === options.journalFile) {
          const state = JSON.parse(fs.readFileSync(from, 'utf8')) as { promotedIds: string[] };
          if (state.promotedIds.length === 2) interrupted = true;
          if (interrupted) throw new Error('simulated disk publication failure');
        }
        realRename(from, to);
      });
      try {
        await expect(controlled.execute(plan, options)).rejects.toThrow(/publication/);
      } finally {
        spy.mockRestore();
      }
      expect(await prisma.provenanceBackfillChunk.count({ where: { runId: approval.runId } })).toBe(
        1,
      );
      expect(readJournal(options.journalFile).promotedIds).toEqual([]);
      const saved = fs.readFileSync(options.journalFile, 'utf8');
      const altered = JSON.parse(saved) as { runId: string };
      altered.runId = randomUUID();
      write(options.journalFile, altered);
      const before = await oracle();
      const journalBefore = fs.readFileSync(options.journalFile, 'utf8');
      await expect(controlled.execute(plan, options)).rejects.toThrow(/Journal/);
      expect(await oracle()).toEqual(before);
      expect(fs.readFileSync(options.journalFile, 'utf8')).toBe(journalBefore);
      fs.writeFileSync(options.journalFile, saved);
      await controlled.execute(plan, options);
      expect(await oracle()).toEqual(before);
      await controlled.execute(plan, options, 'recover');
    });

    it('concurrent approvals with separate journals cannot duplicate a promotion', async () => {
      publish();
      const second = {
        ...options,
        authorizationFile: path.join(dir, 'second.approval.json'),
        journalFile: path.join(dir, 'second.journal.json'),
      };
      const secondApproval = { ...approval, runId: randomUUID(), journalPath: second.journalFile };
      write(second.authorizationFile, secondApproval);
      second.approvedAuthorizationDigest = artifactDigest(secondApproval);
      if (policy === 'OWNER_APPROVED_DEVELOPMENT_ONCE')
        Object.assign(second, { ownerApprovedRunId: secondApproval.runId });
      const results = await Promise.allSettled([
        controlled.execute(plan, options),
        controlled.execute(plan, second),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(
        (await prisma.movie.findUniqueOrThrow({ where: { id: movieId } })).metadataRevision,
      ).toBe(plan.candidates[0].metadataRevision + 1);
      expect(
        await prisma.provenanceBackfillChunk.count({
          where: { runId: { in: [approval.runId, secondApproval.runId] } },
        }),
      ).toBe(1);
      await controlled.execute(
        plan,
        results[0].status === 'fulfilled' ? options : second,
        'recover',
      );
    });

    it.each([
      { args: [] },
      { args: ['execute', '--execute'] },
      { args: ['execute', '--execute', '--target-policy', 'development'] },
    ])(
      'CLI refuses incomplete write request %j without implicit environment loading',
      async ({ args }) => {
        const before = await oracle();
        const result = spawnSync(
          process.execPath,
          [path.resolve(__dirname, '../../dist/scripts/run-provenance-backfill.js'), ...args],
          {
            encoding: 'utf8',
            env: {
              ...process.env,
              DATABASE_URL: undefined,
              CINESPHERE_E2E_DATABASE_URL: undefined,
              CINESPHERE_ALLOW_PROVENANCE_BACKFILL_TEST: 'true',
            },
          },
        );
        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(/PROVENANCE_BACKFILL_FAILED/);
        expect(await oracle()).toEqual(before);
        expect(fs.existsSync(options.journalFile)).toBe(false);
      },
    );

    it('does not report success when terminal telemetry publication fails', async () => {
      publish();
      const spy = jest.spyOn(tracking, 'completeRun').mockResolvedValueOnce(undefined);
      try {
        await expect(controlled.execute(plan, options)).rejects.toThrow(/telemetry reconciliation/);
      } finally {
        spy.mockRestore();
      }
      expect(readJournal(options.journalFile).status).toBe('failed');
      const before = await oracle();
      await controlled.execute(plan, options);
      expect(await oracle()).toEqual(before);
      await controlled.execute(plan, options, 'recover');
    });

    it('requires explicit renewal to resume and recover after approval expiry', async () => {
      publish();
      const terminal = jest.spyOn(tracking, 'completeRun').mockResolvedValueOnce(undefined);
      try {
        await expect(controlled.execute(plan, options)).rejects.toThrow(/telemetry reconciliation/);
      } finally {
        terminal.mockRestore();
      }
      const before = await oracle(),
        journalBefore = fs.readFileSync(options.journalFile, 'utf8');
      const later = Date.now() + 2 * 24 * 60 * 60 * 1000;
      const clock = jest.spyOn(Date, 'now').mockReturnValue(later);
      try {
        await expect(controlled.execute(plan, options)).rejects.toThrow(/expired/);
        expect(await oracle()).toEqual(before);
        expect(fs.readFileSync(options.journalFile, 'utf8')).toBe(journalBefore);
        approval = {
          ...approval,
          previousAuthorizationDigest: options.approvedAuthorizationDigest,
          approvedAt: new Date(later).toISOString(),
          expiresAt: new Date(later + 60000).toISOString(),
        };
        publish();
        await controlled.execute(plan, options);
        expect(await oracle()).toEqual(before);
        expect(readJournal(options.journalFile).authorizationDigest).toBe(
          options.approvedAuthorizationDigest,
        );
        await controlled.execute(plan, options, 'recover');
        expect(
          (await prisma.movie.findUniqueOrThrow({ where: { id: movieId } })).metadataRevision,
        ).toBe(plan.candidates[0].metadataRevision + 2);
      } finally {
        clock.mockRestore();
      }
    });
  },
);
