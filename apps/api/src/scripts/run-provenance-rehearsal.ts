import * as assert from 'assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { PrismaService } from '../database/prisma.service.js';
import { PipelineTrackingService } from '../observability/pipeline-tracking.service.js';
import { ProvenanceAuditService } from '../catalogue/provenance-audit.service.js';
import {
  BackfillPlan,
  ProvenanceBackfillService,
  readJournal,
} from '../catalogue/provenance-backfill.service.js';
import {
  ProvenanceExecutionService,
  ControlledExecutionOptions,
} from '../catalogue/provenance-execution.service.js';
import {
  BackfillAuthorization,
  BackupManifest,
  ExecutionTarget,
  RestoreReport,
  artifactDigest,
  expectedCandidates,
  fileSha256,
  validateBackup,
} from '../catalogue/provenance-authorization.js';
import { CatalogueRepository } from '../tmdb/catalogue.repository.js';
import {
  DatabaseSnapshot,
  assertCatalogueTransitions,
  assertOtherTables,
  capture,
  connect,
  identity,
  loadEvidence,
  native,
  snapshot,
  storeEvidence,
} from './provenance-rehearsal.js';

interface State {
  source: ExecutionTarget;
  target: ExecutionTarget;
  targetName: string;
  verifyName: string;
  toolVersion: string;
  sourceArchiveSha256: string;
}
const allowedTables = new Set([
  'movies',
  'tv_shows',
  'provenance_backfill_chunks',
  'pipeline_runs',
]);

async function main(): Promise<void> {
  const mode = process.argv[2],
    directory = path.resolve(process.argv[3] ?? '');
  const readiness = path.resolve(
    process.env.USERPROFILE ?? '',
    'Desktop',
    'CineSphere-M1C-Readiness-20261130-0914UTC',
  );
  assert.ok(
    directory.startsWith(readiness + path.sep) && fs.realpathSync(directory) === directory,
    'Existing private readiness subdirectory required',
  );
  const sourceUrl = process.env.GATE_D_SOURCE_URL;
  assert.ok(sourceUrl, 'Explicit GATE_D_SOURCE_URL required');
  assert.equal(new URL(sourceUrl).pathname, '/cinesphere', 'Unexpected source');
  const urlFor = (name: string): string => {
    assert.match(name, /^[a-z0-9_]+$/);
    const u = new URL(sourceUrl);
    u.pathname = '/' + name;
    return u.toString();
  };
  const put = (name: string, value: unknown): void => storeEvidence(directory, name, value);
  const createTarget = async (name: string, source: ExecutionTarget): Promise<void> => {
    assert.match(name, /^cinesphere_test_gate_d_[a-z0-9_]+$/);
    assert.ok(name.length <= 63);
    const admin = await connect(urlFor('postgres'), false);
    try {
      assert.equal((await identity(admin)).systemIdentifier, source.systemIdentifier);
      assert.equal(
        (await admin.query('SELECT oid FROM pg_database WHERE datname=$1', [name])).rowCount,
        0,
        'Target already exists',
      );
      await admin.query(`CREATE DATABASE "${name}"`);
      const client = await connect(urlFor(name));
      try {
        const target = await identity(client);
        assert.notEqual(target.databaseOid, source.databaseOid);
        put(name + '.created.json', target);
      } finally {
        await client.end();
      }
    } finally {
      await admin.end();
    }
  };
  const backup = async (
    name: string,
    label: string,
  ): Promise<{
    before: DatabaseSnapshot;
    sha256: string;
    archive: string;
    createdAt: string;
    toolVersion: string;
  }> => {
    const client = await connect(urlFor(name));
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const target = await identity(client);
      const container = await native([
        'psql',
        '-U',
        target.role,
        '-d',
        name,
        '-Atc',
        "SELECT system_identifier::text||':'||(SELECT oid FROM pg_database WHERE datname=current_database())::text FROM pg_control_system()",
      ]);
      assert.equal(
        container,
        `${target.systemIdentifier}:${target.databaseOid}`,
        'Container source mismatch',
      );
      const tool = await native(['pg_dump', '--version']);
      const version = /\b(16\.\d+)\b/.exec(tool)?.[1];
      assert.ok(version, 'Native PG16 tools required');
      const token = (
        await client.query<{ snapshot: string }>('SELECT pg_export_snapshot() AS snapshot')
      ).rows[0].snapshot;
      const before = await snapshot(client);
      put(label + '.snapshot.json', before);
      console.log(
        JSON.stringify({
          phase: 'snapshot',
          database: name,
          tables: before.tables.length,
          rows: before.rows,
          catalogue: before.catalogue.length,
        }),
      );
      const archive = path.join(directory, label + '.dump'),
        createdAt = new Date().toISOString();
      await native(
        ['pg_dump', '-U', target.role, '-d', name, '-Fc', '--snapshot', token],
        undefined,
        archive,
      );
      await client.query('ROLLBACK');
      const listing = await native(['pg_restore', '--list'], archive);
      assert.ok(listing.includes('TABLE DATA'), 'Archive has no table data');
      put(label + '.archive-list.json', { listing });
      const sha256 = await fileSha256(archive);
      put(label + '.backup.json', {
        source: target,
        sourceSnapshot: before.timestamp,
        exportedSnapshot: token,
        migrations: before.migrations,
        tool: 'pg_dump',
        toolVersion: version,
        format: 'custom',
        archivePath: archive,
        createdAt,
        sha256,
        verifiedWith: 'pg_restore --list',
      });
      return { before, sha256, archive, createdAt, toolVersion: version };
    } finally {
      await client.end();
    }
  };

  if (mode === 'prepare') {
    const saved = await backup('cinesphere', 'source');
    for (const migration of saved.before.migrations) {
      assert.match(migration.name, /^\d{14}_[a-z0-9_]+$/);
      assert.equal(
        await fileSha256(
          path.resolve(__dirname, '../../prisma/migrations', migration.name, 'migration.sql'),
        ),
        migration.checksum,
        'Source migration checksum differs from local SQL',
      );
    }
    const stamp = new Date()
      .toISOString()
      .replace(/[-:TZ.]/g, '')
      .slice(0, 14);
    const targetName = `cinesphere_test_gate_d_${stamp}_${randomUUID().slice(0, 8)}`;
    const verifyName = targetName + '_verify';
    await createTarget(targetName, saved.before.target);
    await native(
      ['pg_restore', '-U', saved.before.target.role, '-d', targetName, '--exit-on-error'],
      saved.archive,
    );
    const restored = await capture(urlFor(targetName));
    put('initial-restore.snapshot.json', restored);
    assert.equal(
      restored.fingerprint,
      saved.before.fingerprint,
      'Full source/restore fingerprint mismatch',
    );
    assert.deepEqual(restored.migrations, saved.before.migrations);
    put('restore-fidelity.json', {
      verified: true,
      source: saved.before.target,
      restored: restored.target,
      sourceFingerprint: saved.before.fingerprint,
      restoredFingerprint: restored.fingerprint,
      rows: restored.rows,
      tables: restored.tables,
      migrations: restored.migrations,
    });
    const state: State = {
      source: saved.before.target,
      target: restored.target,
      targetName,
      verifyName,
      toolVersion: saved.toolVersion,
      sourceArchiveSha256: saved.sha256,
    };
    put('state.json', state);
    console.log(JSON.stringify({ phase: 'restore_verified', ...state, rows: restored.rows }));
    return;
  }

  const state = loadEvidence<State>(directory, 'state.json');
  assert.match(state.targetName, /^cinesphere_test_gate_d_[a-z0-9_]+$/);
  assert.notEqual(state.target.databaseOid, state.source.databaseOid);
  const targetUrl = urlFor(state.targetName),
    check = await connect(targetUrl);
  try {
    assert.deepEqual(await identity(check), state.target);
  } finally {
    await check.end();
  }
  process.env.CINESPHERE_E2E_DATABASE_URL = targetUrl;
  process.env.DATABASE_URL = targetUrl;
  const prisma = new PrismaService();
  await prisma.$connect();
  const backfill = new ProvenanceBackfillService(prisma, new PipelineTrackingService(prisma)),
    controlled = new ProvenanceExecutionService(prisma, backfill);
  try {
    if (mode === 'target-backup') {
      const boundary = await prisma.$transaction((tx) => controlled.inspectTarget(tx));
      put('migration-verification.json', boundary);
      const saved = await backup(state.targetName, 'target-recovery');
      const original = loadEvidence<DatabaseSnapshot>(directory, 'source.snapshot.json');
      assert.deepEqual(saved.before.catalogue, original.catalogue, 'Migration changed catalogue');
      for (const table of original.tables) {
        if (table.name !== '_prisma_migrations')
          assert.deepEqual(
            saved.before.tables.find((t) => t.name === table.name),
            table,
            'Migration changed existing table data',
          );
      }
      await createTarget(state.verifyName, state.source);
      await native(
        ['pg_restore', '-U', state.target.role, '-d', state.verifyName, '--exit-on-error'],
        saved.archive,
      );
      const restored = await capture(urlFor(state.verifyName));
      put('recovery-restore.snapshot.json', restored);
      assert.equal(
        restored.fingerprint,
        saved.before.fingerprint,
        'Recovery-point restore mismatch',
      );
      const report: RestoreReport = {
        version: 1,
        archiveSha256: saved.sha256,
        source: state.target,
        restoredTarget: restored.target,
        migrationDigest: artifactDigest(boundary.migrations),
        verifiedAt: new Date().toISOString(),
        sourceFingerprint: saved.before.fingerprint,
        restoredFingerprint: restored.fingerprint,
        sourceRows: saved.before.rows,
        restoredRows: restored.rows,
        restoreExitCode: 0,
      };
      put('recovery-restore-report.json', report);
      const manifest: BackupManifest = {
        version: 1,
        source: state.target,
        migrationDigest: report.migrationDigest,
        createdAt: saved.createdAt,
        tool: 'pg_dump',
        toolVersion: saved.toolVersion,
        format: 'custom',
        archivePath: saved.archive,
        archiveSha256: saved.sha256,
        restoreReportPath: path.join(directory, 'recovery-restore-report.json'),
        restoreReportSha256: await fileSha256(path.join(directory, 'recovery-restore-report.json')),
      };
      put('recovery-manifest.json', manifest);
      const audit = await new ProvenanceAuditService(prisma).runAudit({
        expectedDatabaseName: state.targetName,
      });
      put('audit-before.json', audit);
      const plan = await backfill.plan();
      await backfill.verify(plan);
      put('plan.json', plan);
      put('plan-binding.json', {
        planDigest: plan.digest,
        migrations: boundary.migrations,
        migrationDigest: report.migrationDigest,
        candidates: expectedCandidates(plan),
        rawArtifacts: plan.artifacts,
      });
      assert.equal(
        new Set(plan.candidates.map((c) => c.id)).size,
        plan.candidates.length,
        'Ambiguous UUID ownership',
      );
      console.log(
        JSON.stringify({
          phase: 'fresh_plan',
          database: state.targetName,
          digest: plan.digest,
          totals: plan.totals,
          aggregates: plan.aggregates,
        }),
      );
      return;
    }
    const plan = loadEvidence<BackfillPlan>(directory, 'plan.json'),
      manifest = loadEvidence<BackupManifest>(directory, 'recovery-manifest.json');
    const journalFile = path.join(directory, 'journal.json');
    if (mode === 'authorize') {
      assert.ok(plan.candidates.length > 0, 'Interruption rehearsal requires a nonempty plan');
      await backfill.verify(plan);
      const approval: BackfillAuthorization = {
        version: 1,
        scope: 'M1C_UNKNOWN_TO_TMDB',
        policy: 'DISPOSABLE_REHEARSAL_ONLY',
        previousAuthorizationDigest: null,
        runId: randomUUID(),
        planDigest: plan.digest,
        target: state.target,
        migrationDigest: manifest.migrationDigest,
        evidenceDigest: artifactDigest(plan.artifacts),
        candidates: expectedCandidates(plan),
        backupManifestDigest: artifactDigest(manifest),
        journalPath: journalFile,
        approvedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 59 * 60 * 1000).toISOString(),
      };
      await validateBackup(manifest, approval);
      put('authorization.json', approval);
      put('authorization-pin.json', { digest: artifactDigest(approval) });
      console.log(
        JSON.stringify({
          phase: 'rehearsal_authorized',
          runId: approval.runId,
          planDigest: plan.digest,
          target: state.target,
          candidates: approval.candidates,
        }),
      );
      return;
    }
    const approval = loadEvidence<BackfillAuthorization>(directory, 'authorization.json');
    const options: ControlledExecutionOptions = {
      policy: 'DISPOSABLE_REHEARSAL_ONLY',
      execute: true,
      authorizationFile: path.join(directory, 'authorization.json'),
      approvedAuthorizationDigest: loadEvidence<{ digest: string }>(
        directory,
        'authorization-pin.json',
      ).digest,
      backupManifestFile: path.join(directory, 'recovery-manifest.json'),
      journalFile,
    };
    const before = loadEvidence<DatabaseSnapshot>(directory, 'target-recovery.snapshot.json'),
      approved = new Set(plan.candidates.map((c) => `${c.mediaType}:${c.id}`));
    const reconcile = async (label: string, revisions: 1 | 2): Promise<void> => {
      const after = await capture(targetUrl);
      put(label + '.snapshot.json', after);
      assertCatalogueTransitions(before.catalogue, after.catalogue, approved, revisions);
      assertOtherTables(before, after, allowedTables);
      const receipts = await prisma.provenanceBackfillChunk.findMany({
          where: { runId: approval.runId },
          orderBy: { chunkId: 'asc' },
        }),
        journal = readJournal(journalFile);
      assert.equal(receipts.length, Math.ceil(plan.candidates.length / 50));
      const ids = receipts.flatMap((r) => r.candidateIds);
      assert.equal(new Set(ids).size, ids.length);
      assert.deepEqual([...ids].sort(), plan.candidates.map((c) => c.id).sort());
      assert.deepEqual([...journal.promotedIds].sort(), [...ids].sort());
      assert.ok(receipts.every((r) => r.planDigest === plan.digest));
      if (revisions === 2) {
        assert.deepEqual(receipts.flatMap((r) => r.recoveredIds).sort(), [...ids].sort());
        assert.deepEqual([...journal.recoveredIds].sort(), [...ids].sort());
      }
      const telemetry = await prisma.pipelineRun.findUniqueOrThrow({
        where: { id: journal.telemetryRunId! },
      });
      assert.equal(telemetry.status, 'SUCCEEDED');
      assert.equal(telemetry.recordsUpdated, plan.candidates.length);
      const independent = await connect(targetUrl);
      try {
        for (const [table, column, ownedId] of [
          ['pipeline_runs', 'id', journal.telemetryRunId!],
          ['provenance_backfill_chunks', 'run_id', approval.runId],
        ]) {
          const unchanged = (
            await independent.query<{ count: number; hash: string }>(
              `SELECT count(*)::int AS count,encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE "C"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM ${table} t WHERE ${column} <> $1::uuid) rows`,
              [ownedId],
            )
          ).rows[0];
          assert.deepEqual(
            { name: table, ...unchanged },
            before.tables.find((t) => t.name === table),
            'Unrelated operational rows changed',
          );
        }
      } finally {
        await independent.end();
      }
      put(label + '.receipts.json', receipts);
      put(label + '.journal.json', journal);
      put(label + '.telemetry.json', telemetry);
      put(label + '.integrity.json', {
        passed: true,
        candidates: ids.length,
        chunks: receipts.length,
        expectedRevisionDelta: revisions,
        allOtherTablesUnchanged: true,
        embeddingsUnchanged: true,
        personalDataUnchanged: true,
      });
      console.log(
        JSON.stringify({
          phase: label,
          verified: true,
          candidates: ids.length,
          chunks: receipts.length,
        }),
      );
    };
    if (mode === 'interrupt') {
      assert.ok(!fs.existsSync(journalFile), 'Refusing to overwrite existing run');
      const rename = fs.renameSync;
      // Rehearsal-only fault seam: process exits after the executor committed chunk 0,
      // before the next atomic publication. No production service branch is changed.
      Object.defineProperty(fs, 'renameSync', {
        configurable: true,
        writable: true,
        value: (from: fs.PathLike, to: fs.PathLike): void => {
          if (to === journalFile) {
            const next = JSON.parse(fs.readFileSync(from, 'utf8')) as { promotedIds: string[] };
            if (next.promotedIds.length >= Math.min(50, plan.candidates.length)) {
              put('interruption.json', {
                pid: process.pid,
                runId: approval.runId,
                planDigest: plan.digest,
                committedCandidates: next.promotedIds.length,
                exitCode: 86,
                point: 'after_commit_before_journal_rename',
              });
              console.log(
                JSON.stringify({
                  phase: 'deterministic_interruption',
                  committedCandidates: next.promotedIds.length,
                  exitCode: 86,
                }),
              );
              process.exit(86);
            }
          }
          rename(from, to);
        },
      });
      await controlled.execute(plan, options);
      throw new Error('Expected interruption was not reached');
    }
    if (mode === 'resume') {
      const interruption = loadEvidence<{
        pid: number;
        runId: string;
        planDigest: string;
        committedCandidates: number;
      }>(directory, 'interruption.json');
      assert.equal(interruption.runId, approval.runId);
      assert.equal(interruption.planDigest, plan.digest);
      let alive = true;
      try {
        process.kill(interruption.pid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') alive = false;
        else throw error;
      }
      assert.equal(alive, false, 'Interrupted process is still alive');
      const receipts = await prisma.provenanceBackfillChunk.findMany({
        where: { runId: approval.runId },
      });
      assert.equal(receipts.length, 1);
      assert.deepEqual(
        receipts[0].candidateIds,
        plan.candidates.slice(0, 50).map((c) => c.id),
      );
      const interrupted = await capture(targetUrl);
      put('interrupted.snapshot.json', interrupted);
      assertCatalogueTransitions(
        before.catalogue,
        interrupted.catalogue,
        new Set(plan.candidates.slice(0, 50).map((c) => `${c.mediaType}:${c.id}`)),
        1,
      );
      assertOtherTables(before, interrupted, allowedTables);
      put('interrupted.receipts.json', receipts);
      put('interrupted.journal.json', readJournal(journalFile));
      assert.equal(readJournal(journalFile).promotedIds.length, 0);
      const lock = journalFile + '.lock';
      assert.equal(path.dirname(lock), directory);
      assert.ok(fs.existsSync(lock));
      fs.unlinkSync(lock);
      put('restart-lock-release.json', {
        oldPid: interruption.pid,
        newPid: process.pid,
        runId: approval.runId,
        verifiedReceiptCount: receipts.length,
        reason: 'verified terminated fault-injection process',
      });
      await controlled.execute(plan, options);
      await reconcile('executed', 1);
      return;
    }
    if (mode === 'recover') {
      await controlled.execute(plan, options, 'recover');
      await reconcile('recovered', 2);
      put(
        'audit-recovered.json',
        await new ProvenanceAuditService(prisma).runAudit({
          expectedDatabaseName: state.targetName,
        }),
      );
      return;
    }
    if (mode === 'probe') {
      // A normal repository refresh after complete recovery creates a legitimate later
      // state. Recovery must refuse it; no ad-hoc SQL revision reset is used.
      const candidate = plan.candidates.find((c) => c.mediaType === 'MOVIE');
      assert.ok(candidate);
      const movie = await prisma.movie.findUniqueOrThrow({
        where: { id: candidate.id },
        include: { genres: true, keywords: true, personCredits: { include: { person: true } } },
      });
      await new CatalogueRepository(prisma).saveMovie({
        ...movie,
        cast: movie.personCredits.map((c) => ({ tmdbId: c.person.tmdbId, name: c.person.name })),
      });
      const legitimate = await capture(targetUrl);
      put('legitimate-refresh.snapshot.json', legitimate);
      const journalHash = await fileSha256(journalFile);
      let refused = false;
      try {
        await controlled.execute(plan, options, 'recover');
      } catch (error) {
        assert.match((error as Error).message, /Catalogue row changed outside/);
        refused = true;
      }
      assert.ok(refused, 'Recovery accepted a legitimately refreshed row');
      const after = await capture(targetUrl);
      assert.equal(after.fingerprint, legitimate.fingerprint, 'Refused recovery changed data');
      assert.equal(await fileSha256(journalFile), journalHash, 'Refusal altered journal');
      put('changed-row-refusal.json', {
        passed: true,
        method: 'CatalogueRepository.saveMovie after full selective recovery',
        id: candidate.id,
        tmdbId: candidate.tmdbId,
        preRefusalFingerprint: legitimate.fingerprint,
        postRefusalFingerprint: after.fingerprint,
        journalUnchanged: true,
      });
      console.log(JSON.stringify({ phase: 'legitimate_change_refused', verified: true }));
      return;
    }
    if (mode === 'cleanup') {
      for (const name of [
        'executed.integrity.json',
        'recovered.integrity.json',
        'changed-row-refusal.json',
      ])
        assert.equal(loadEvidence<{ passed: boolean }>(directory, name).passed, true);
      const sourceFinal = await capture(sourceUrl);
      put('source-final.snapshot.json', sourceFinal);
      const sourceBefore = loadEvidence<DatabaseSnapshot>(directory, 'source.snapshot.json');
      assert.equal(
        sourceFinal.fingerprint,
        sourceBefore.fingerprint,
        'Development changed during rehearsal',
      );
      assert.deepEqual(sourceFinal.target, sourceBefore.target);
      const files = [];
      for (const file of fs.readdirSync(directory).sort()) {
        if (fs.statSync(path.join(directory, file)).isFile())
          files.push({
            file,
            sha256: await fileSha256(path.join(directory, file)),
            bytes: fs.statSync(path.join(directory, file)).size,
          });
      }
      put('evidence-index.json', {
        files,
        verifiedAt: new Date().toISOString(),
        sourceUnchanged: true,
      });
      for (const file of files)
        assert.equal(await fileSha256(path.join(directory, file.file)), file.sha256);
      await prisma.$disconnect();
      const admin = await connect(urlFor('postgres'), false);
      try {
        assert.equal((await identity(admin)).systemIdentifier, state.source.systemIdentifier);
        for (const name of [state.verifyName, state.targetName]) {
          assert.match(name, /^cinesphere_test_gate_d_[a-z0-9_]+$/);
          const expected = loadEvidence<ExecutionTarget>(directory, name + '.created.json');
          const actual = (
            await admin.query<{ oid: number }>(
              'SELECT oid::int FROM pg_database WHERE datname=$1',
              [name],
            )
          ).rows[0];
          assert.equal(actual?.oid, expected.databaseOid);
          assert.notEqual(actual.oid, state.source.databaseOid);
          await admin.query(`DROP DATABASE "${name}"`);
        }
        assert.equal(
          (
            await admin.query('SELECT datname FROM pg_database WHERE datname=ANY($1::text[])', [
              [state.verifyName, state.targetName],
            ])
          ).rowCount,
          0,
        );
      } finally {
        await admin.end();
      }
      put('cleanup.json', {
        passed: true,
        removed: [state.targetName, state.verifyName],
        sourceUnchanged: true,
        backupRetained: true,
        completedAt: new Date().toISOString(),
      });
      console.log(
        JSON.stringify({
          phase: 'cleanup_verified',
          sourceUnchanged: true,
          removed: [state.targetName, state.verifyName],
        }),
      );
      return;
    }
    throw new Error('Unknown rehearsal phase');
  } finally {
    await prisma.$disconnect();
  }
}
main().catch((error: unknown) => {
  console.error(
    `GATE_D_FAILED: ${error instanceof assert.AssertionError ? error.message.split('\n')[0] : error instanceof Error ? error.message.split('\n')[0] : 'unknown failure'}`,
  );
  process.exitCode = 1;
});
