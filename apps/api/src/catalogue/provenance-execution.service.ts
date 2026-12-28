import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import {
  BackfillJournal,
  ExecutionChecks,
  BackfillPlan,
  ProvenanceBackfillService,
  assertDisposableExecution,
  computeBackfillPlanDigest,
  readJournal,
} from './provenance-backfill.service.js';
import {
  BackfillAuthorization,
  ExecutionTarget,
  MigrationState,
  artifactDigest,
  assertAuthorization,
  assertExecutionIntent,
  expectedCandidates,
  readArtifact,
  validateBackup,
} from './provenance-authorization.js';

// Only this module can issue a capability, after full read-only preflight. A plain
// caller-constructed ExecutionChecks object cannot enable non-disposable writes.
const ownerCapabilities = new WeakMap<
  object,
  { planDigest: string; journalPath: string; operation: 'execute' | 'recover' }
>();
export function assertControlledOwnerCapability(
  checks: ExecutionChecks,
  planDigest: string,
  journalPath: string,
  operation: 'execute' | 'recover',
): void {
  const bound = ownerCapabilities.get(checks);
  if (
    !bound ||
    bound.planDigest !== planDigest ||
    bound.journalPath !== path.resolve(journalPath) ||
    bound.operation !== operation
  )
    throw new Error(
      'Backfill write refused: controlled authorization capability required for this plan, journal and operation.',
    );
}

export interface ControlledExecutionOptions {
  ownerApprovedRunId?: string;
  policy: string;
  execute: boolean;
  authorizationFile: string;
  approvedAuthorizationDigest: string;
  backupManifestFile: string;
  journalFile: string;
  fixturesDir?: string;
}

/** Operator entry point. Legacy service execution remains a disposable-only test harness. */
export class ProvenanceExecutionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly backfill: ProvenanceBackfillService,
  ) {}

  public async inspectTarget(
    tx: Prisma.TransactionClient,
  ): Promise<{ target: ExecutionTarget; migrations: MigrationState }> {
    const [target] = await tx.$queryRaw<
      ExecutionTarget[]
    >`SELECT current_database() AS "databaseName", current_user AS role,
      (SELECT system_identifier::text FROM pg_control_system()) AS "systemIdentifier",
      (SELECT oid::int FROM pg_database WHERE datname=current_database()) AS "databaseOid",
      inet_server_addr()::text AS "serverAddress",inet_server_port() AS port`;
    if (!target) throw new Error('Cannot establish execution target identity.');
    const rows = await tx.$queryRaw<
      Array<{ name: string; checksum: string; finished: boolean; rolledBack: boolean }>
    >`
      SELECT migration_name AS name,checksum,finished_at IS NOT NULL AS finished,rolled_back_at IS NOT NULL AS "rolledBack"
      FROM _prisma_migrations ORDER BY migration_name`;
    const directory = path.resolve(__dirname, '../../prisma/migrations');
    const expected = fs
      .readdirSync(directory, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => ({
        name: e.name,
        checksum: createHash('sha256')
          .update(fs.readFileSync(path.join(directory, e.name, 'migration.sql')))
          .digest('hex'),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (
      expected.length !== 12 ||
      expected.at(-1)?.name !== '20261130160000_m1c_atomic_recovery' ||
      rows.some((r) => !r.finished || r.rolledBack) ||
      artifactDigest(rows.map(({ name, checksum }) => ({ name, checksum }))) !==
        artifactDigest(expected)
    )
      throw new Error('Required exact migration state is absent, failed, or drifted.');
    const [permissions] = await tx.$queryRaw<Array<{ allowed: boolean }>>`SELECT
      bool_and(has_table_privilege(current_user,table_name,privilege)) AS allowed FROM (VALUES
      ('movies','SELECT'),('movies','UPDATE'),('tv_shows','SELECT'),('tv_shows','UPDATE'),
      ('provenance_backfill_chunks','SELECT'),('provenance_backfill_chunks','INSERT'),('provenance_backfill_chunks','UPDATE'),
      ('pipeline_runs','SELECT'),('pipeline_runs','INSERT'),('pipeline_runs','UPDATE')) AS required(table_name,privilege)`;
    if (!permissions?.allowed) throw new Error('Required execution permissions are missing.');
    return { target, migrations: expected };
  }

  private async boundary(
    approval: BackfillAuthorization,
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    const actual = await this.inspectTarget(tx);
    if (approval.policy === 'DISPOSABLE_REHEARSAL_ONLY')
      assertDisposableExecution(actual.target, approval.target.databaseName, true);
    if (
      artifactDigest(actual.target) !== artifactDigest(approval.target) ||
      artifactDigest(actual.migrations) !== approval.migrationDigest
    )
      throw new Error('Execution target identity or migration mismatch.');
  }

  public async execute(
    plan: BackfillPlan,
    options: ControlledExecutionOptions,
    operation: 'execute' | 'recover' = 'execute',
  ): Promise<BackfillJournal> {
    if (
      !['DISPOSABLE_REHEARSAL_ONLY', 'OWNER_APPROVED_DEVELOPMENT_ONCE'].includes(options.policy) ||
      options.execute !== true
    )
      throw new Error('Explicit target policy and execution flag required.');
    const value = readArtifact(options.authorizationFile);
    assertAuthorization(value, options.approvedAuthorizationDigest);
    const approval = value;
    assertExecutionIntent(approval, options.policy, options.execute, options.ownerApprovedRunId);
    if (approval.policy === 'DISPOSABLE_REHEARSAL_ONLY')
      assertDisposableExecution(approval.target, approval.target.databaseName, true);
    if (
      plan.version !== 3 ||
      computeBackfillPlanDigest(plan) !== plan.digest ||
      approval.planDigest !== plan.digest ||
      artifactDigest(plan.snapshot.migrationChecksums) !== approval.migrationDigest ||
      artifactDigest(expectedCandidates(plan)) !== artifactDigest(approval.candidates) ||
      artifactDigest(plan.artifacts) !== approval.evidenceDigest
    )
      throw new Error('Approved plan, evidence, or candidate set mismatch.');
    if (
      path.resolve(options.journalFile) !== approval.journalPath ||
      !path.isAbsolute(options.journalFile) ||
      [options.authorizationFile, options.backupManifestFile].includes(options.journalFile)
    )
      throw new Error('Journal path differs from authorization.');
    if (
      (!fs.existsSync(options.journalFile) &&
        Date.now() - Date.parse(plan.snapshot.timestamp) > 24 * 60 * 60 * 1000) ||
      Date.parse(plan.snapshot.timestamp) > Date.now() ||
      !Number.isFinite(Date.parse(plan.snapshot.timestamp))
    )
      throw new Error('Plan snapshot is stale.');
    // Deterministic chunks, independent of JSON record ordering accepted by the plan digest.
    plan = {
      ...plan,
      candidates: [...plan.candidates].sort(
        (a, b) => a.mediaType.localeCompare(b.mediaType) || a.tmdbId - b.tmdbId,
      ),
    };
    const preflight = async (): Promise<void> => {
      const fresh = readArtifact(options.authorizationFile);
      assertAuthorization(fresh, options.approvedAuthorizationDigest);
      if (artifactDigest(fresh) !== artifactDigest(approval))
        throw new Error('Authorization replaced during execution.');
      await validateBackup(
        readArtifact(options.backupManifestFile),
        approval,
        Date.now(),
        fs.existsSync(options.journalFile),
      );
      await this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
          const [state] = await tx.$queryRaw<
            Array<{ ro: string; isolation: string }>
          >`SELECT current_setting('transaction_read_only') AS ro,current_setting('transaction_isolation') AS isolation`;
          if (state?.ro !== 'on' || state.isolation !== 'repeatable read')
            throw new Error('Preflight is not read-only repeatable-read.');
          await this.boundary(approval, tx);
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
      );
      await this.verifyProgress(plan, approval, options, operation);
    };
    await preflight(); // No journal publication or telemetry before all initial checks pass.
    const checks = {
      policy: approval.policy,
      approvedTarget: Object.freeze({ ...approval.target }),
      runId: approval.runId,
      authorizationDigest: options.approvedAuthorizationDigest,
      backupManifestDigest: approval.backupManifestDigest,
      preflight,
      transactionGuard: async (tx: Prisma.TransactionClient): Promise<void> => {
        assertAuthorization(approval, options.approvedAuthorizationDigest);
        const [lock] = await tx.$queryRaw<
          Array<{ locked: boolean }>
        >`SELECT pg_try_advisory_xact_lock(5101,3) AS locked`;
        if (!lock?.locked) throw new Error('Another provenance chunk is executing.');
        await this.boundary(approval, tx);
      },
    };
    Object.freeze(checks);
    ownerCapabilities.set(checks, {
      planDigest: plan.digest,
      journalPath: path.resolve(options.journalFile),
      operation,
    });
    try {
      return await (operation === 'recover'
        ? this.backfill.recover(
            plan,
            options.journalFile,
            approval.target.databaseName,
            true,
            checks,
          )
        : this.backfill.execute(
            plan,
            options.journalFile,
            plan.digest,
            approval.target.databaseName,
            true,
            options.fixturesDir,
            checks,
          ));
    } finally {
      ownerCapabilities.delete(checks);
    }
  }

  private async verifyProgress(
    plan: BackfillPlan,
    approval: BackfillAuthorization,
    options: ControlledExecutionOptions,
    operation: 'execute' | 'recover',
  ): Promise<void> {
    const receipts = await this.prisma.provenanceBackfillChunk.findMany({
      where: { runId: approval.runId },
      orderBy: { chunkId: 'asc' },
    });
    const chunks = Array.from({ length: Math.ceil(plan.candidates.length / 50) }, (_, id) => ({
      id,
      candidateIds: plan.candidates.slice(id * 50, id * 50 + 50).map((c) => c.id),
    }));
    const committed = new Set<string>();
    const recovered = new Set<string>();
    for (const receipt of receipts) {
      if (
        receipt.planDigest !== plan.digest ||
        (operation === 'execute' && receipt.recoveredIds.length) ||
        artifactDigest(receipt.candidateIds) !==
          artifactDigest(chunks[receipt.chunkId]?.candidateIds)
      )
        throw new Error('Receipt does not match authorization or was recovered.');
      receipt.candidateIds.forEach((id) => committed.add(id));
      receipt.recoveredIds.forEach((id) => recovered.add(id));
    }
    if (fs.existsSync(options.journalFile)) {
      if (fs.lstatSync(options.journalFile).isSymbolicLink())
        throw new Error('Journal symlinks are refused.');
      const journal = readJournal(options.journalFile);
      if (
        journal.runId !== approval.runId ||
        (journal.authorizationDigest !== options.approvedAuthorizationDigest &&
          journal.authorizationDigest !== approval.previousAuthorizationDigest) ||
        journal.backupManifestDigest !== approval.backupManifestDigest ||
        journal.planDigest !== plan.digest ||
        artifactDigest(journal.database) !== artifactDigest(plan.database) ||
        artifactDigest(journal.chunks.map(({ id, candidateIds }) => ({ id, candidateIds }))) !==
          artifactDigest(chunks) ||
        journal.promotedIds.some((id) => !committed.has(id)) ||
        journal.recoveredIds.some((id) => !recovered.has(id))
      )
        throw new Error('Journal identity, ownership, or chunks were replaced.');
      if (journal.status === 'completed' && committed.size !== plan.candidates.length)
        throw new Error('Journal falsely claims completion.');
      if (
        new Set(journal.promotedIds).size !== journal.promotedIds.length ||
        journal.chunks.some(
          (c) => c.status === 'completed' && !receipts.some((r) => r.chunkId === c.id),
        )
      )
        throw new Error('Journal duplicates or invents receipts.');
      if (journal.telemetryRunId) {
        const telemetry = await this.prisma.pipelineRun.findUnique({
          where: { id: journal.telemetryRunId },
        });
        const metadata = telemetry?.metadata;
        if (
          !telemetry ||
          telemetry.pipelineName !== 'provenance_backfill' ||
          !metadata ||
          typeof metadata !== 'object' ||
          Array.isArray(metadata) ||
          metadata.backfillRunId !== approval.runId ||
          metadata.planDigest !== plan.digest
        )
          throw new Error('Journal telemetry ownership mismatch.');
      }
    } else if (receipts.length || approval.previousAuthorizationDigest !== null)
      throw new Error(
        'Existing execution receipts require the original journal; approval reuse refused.',
      );
    const current = await this.backfill.plan(options.fixturesDir);
    if (!committed.size) {
      await this.backfill.verify(plan, options.fixturesDir);
      return;
    }
    if (
      artifactDigest(current.database) !== artifactDigest(plan.database) ||
      artifactDigest(current.artifacts) !== artifactDigest(plan.artifacts) ||
      current.ledger.length !== plan.ledger.length
    )
      throw new Error('Plan state changed during resume.');
    for (const original of plan.ledger) {
      const actual = current.ledger.find(
        (r) => r.mediaType === original.mediaType && r.tmdbId === original.tmdbId,
      );
      const expected =
        original.id !== null && recovered.has(original.id)
          ? { ...original, metadataRevision: original.metadataRevision! + 2 }
          : original.id !== null && committed.has(original.id)
            ? {
                ...original,
                currentProvenance: 'TMDB',
                proposedProvenance: null,
                metadataRevision: original.metadataRevision! + 1,
                classification: 'ALREADY_TMDB',
                exclusionReason: 'ALREADY_TMDB',
                eligibleUpgrade: false,
                embeddingEligibleNow: true,
              }
            : original;
      if (artifactDigest(actual) !== artifactDigest(expected))
        throw new Error('Catalogue row changed outside the approved execution.');
    }
  }
}
