import { createHash, randomUUID } from 'crypto';
import type { ExecutionPolicy } from './provenance-authorization.js';
import { assertControlledOwnerCapability } from './provenance-execution.service.js';
import * as fs from 'fs';
import { CatalogueProvenance, PipelineTriggerType, Prisma } from '@prisma/client';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { PipelineTrackingService } from '../observability/pipeline-tracking.service.js';
import {
  DEFAULT_SYNTHETIC_FIXTURE_IDENTITIES,
  loadAndValidateEvidence,
  resolveDefaultFixturesDir,
} from './provenance-audit.evidence.js';
import { ValidatedEvidenceBundle } from './provenance-audit.types.js';

type Media = 'MOVIE' | 'TV';
type Identity = {
  databaseName: string;
  port: number;
  systemIdentifier: string;
  databaseOid: number;
};
export type BackfillCandidate = {
  mediaType: Media;
  id: string;
  tmdbId: number;
  currentProvenance: 'UNKNOWN';
  proposedProvenance: 'TMDB';
  evidence: 'completed_checkpoint';
  reason: 'verified_completed_tmdb_evidence';
  metadataRevision: number;
  syncedAt: string;
};
export type BackfillPlan = {
  version: 3;
  generatedAt: string;
  database: Identity;
  evidenceDigests: Record<string, string>;
  candidates: BackfillCandidate[];
  exclusions: Record<string, number>;
  digest: string;
  ledger: LedgerEntry[];
  aggregates: Record<string, Record<string, number>>;
  artifacts: Record<
    string,
    {
      rawSha256: string;
      canonicalDigest: string | null;
      pairedWith: string | null;
      schemaVersion: string | null;
      status: string;
    }
  >;
  snapshot: {
    timestamp: string;
    isolation: string;
    readOnly: string;
    serverAddress: string | null;
    version: string;
    migrations: string[];
    migrationChecksums: Array<{ name: string; checksum: string }>;
  };
  totals: {
    catalogueRows: number;
    completedEvidence: number;
    eligibleRows: number;
    excludedRows: number;
    absentCompleted: number;
  };
};
export type LedgerEntry = {
  mediaType: Media;
  id: string | null;
  tmdbId: number;
  currentProvenance: CatalogueProvenance | null;
  proposedProvenance: 'TMDB' | null;
  metadataRevision: number | null;
  syncedAt: string | null;
  completedEvidence: boolean;
  partialEvidence: boolean;
  failedEvidence: boolean;
  syntheticEvidence: boolean;
  classification: string;
  exclusionReason: string | null;
  eligibleUpgrade: boolean;
  embeddingMetadataUsable: boolean;
  embeddingEligibleNow: boolean;
  artifactReferences: string[];
  evidenceSources: ValidatedEvidenceBundle['claims'];
  syntheticSource: string | null;
  evidenceIdentityMatches: boolean;
  metadataDigest: string | null;
};
type Chunk = {
  id: number;
  status: 'pending' | 'started' | 'completed' | 'failed';
  candidateIds: string[];
};
export type BackfillJournal = {
  authorizationDigest?: string;
  backupManifestDigest?: string;
  version: 1;
  runId: string;
  planDigest: string;
  database: Identity;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  reconciliationStatus: 'pending' | 'verified' | 'failed';
  status: 'created' | 'validated' | 'running' | 'failed' | 'completed' | 'recovered';
  chunks: Chunk[];
  promotedIds: string[];
  recoveredIds: string[];
  telemetryRunId: string | null;
  retryCount: number;
};

export interface ExecutionChecks {
  policy: ExecutionPolicy;
  approvedTarget: Identity;
  runId: string;
  authorizationDigest: string;
  backupManifestDigest: string;
  preflight: () => Promise<void>;
  transactionGuard: (tx: Prisma.TransactionClient) => Promise<void>;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function computeBackfillPlanDigest(
  plan: Omit<BackfillPlan, 'digest'> | BackfillPlan,
): string {
  const core = {
    ...plan,
    generatedAt: undefined,
    digest: undefined,
    snapshot: { ...plan.snapshot, timestamp: undefined },
  };
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value))
      return value.map(canonical).sort((a, b) => compare(JSON.stringify(a), JSON.stringify(b)));
    if (value !== null && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value)
          .filter(([, v]) => v !== undefined)
          .sort(([a], [b]) => compare(a, b))
          .map(([k, v]) => [k, canonical(v)]),
      );
    return value;
  };
  return digest(canonical(core));
}

function assertPlanIntegrity(plan: BackfillPlan): void {
  if (plan.version !== 3 || computeBackfillPlanDigest(plan) !== plan.digest) {
    throw new Error('Backfill plan failed integrity validation.');
  }
}

function sameIdentity(a: Identity, b: Identity): boolean {
  return (
    a.databaseName === b.databaseName &&
    a.port === b.port &&
    a.systemIdentifier === b.systemIdentifier &&
    a.databaseOid === b.databaseOid
  );
}

export function assertDisposableExecution(
  identity: Identity,
  expectedName: string,
  enabled: boolean,
): void {
  if (
    !enabled ||
    !expectedName ||
    identity.databaseName !== expectedName ||
    !/^(?:test|e2e|cinesphere_test|cinesphere_e2e)[a-z0-9_]*$/i.test(identity.databaseName) ||
    identity.databaseName.toLowerCase() === 'cinesphere'
  ) {
    throw new Error(
      'Backfill write refused: target is not an explicitly enabled disposable test database.',
    );
  }
}

/** Local operator journal; publish each state change atomically before proceeding. */
export function saveJournal(file: string, journal: BackfillJournal): void {
  const temp = `${file}.${process.pid}.tmp`;
  const descriptor = fs.openSync(temp, 'wx', 0o600);
  try {
    fs.writeFileSync(descriptor, JSON.stringify(journal, null, 2));
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
  try {
    fs.renameSync(temp, file);
  } catch (error) {
    fs.unlinkSync(temp);
    throw error;
  }
}

export function readJournal(file: string): BackfillJournal {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as BackfillJournal;
}

async function withJournalLock<T>(file: string, action: () => Promise<T>): Promise<T> {
  const lock = `${file}.lock`;
  const descriptor = fs.openSync(lock, 'wx', 0o600);
  try {
    return await action();
  } finally {
    fs.closeSync(descriptor);
    fs.unlinkSync(lock);
  }
}

@Injectable()
export class ProvenanceBackfillService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tracking: PipelineTrackingService,
  ) {}

  private async reconcileReceipts(plan: BackfillPlan, journal: BackfillJournal): Promise<void> {
    for (const chunk of journal.chunks) {
      const receipt = await this.prisma.provenanceBackfillChunk.findUnique({
        where: { runId_chunkId: { runId: journal.runId, chunkId: chunk.id } },
      });
      if (receipt) {
        if (
          receipt.planDigest !== plan.digest ||
          JSON.stringify(receipt.candidateIds) !== JSON.stringify(chunk.candidateIds)
        ) {
          throw new Error('Database chunk receipt differs from the approved plan.');
        }
        chunk.status = 'completed';
        journal.promotedIds.push(
          ...chunk.candidateIds.filter((id) => !journal.promotedIds.includes(id)),
        );
      } else {
        if (
          chunk.status === 'completed' ||
          chunk.candidateIds.some((id) => journal.promotedIds.includes(id))
        ) {
          throw new Error('Journal claims promotion without an atomic database receipt.');
        }
        chunk.status = 'pending';
      }
    }
  }

  private async identity(): Promise<Identity> {
    const result = await this.prisma.checkConnection();
    if (
      !result.connected ||
      !result.databaseName ||
      result.port == null ||
      !result.systemIdentifier ||
      result.databaseOid == null
    ) {
      throw new Error('Cannot verify database identity.');
    }
    return {
      databaseName: result.databaseName,
      port: result.port,
      systemIdentifier: result.systemIdentifier,
      databaseOid: result.databaseOid,
    };
  }

  public async plan(fixturesDir: string = resolveDefaultFixturesDir()): Promise<BackfillPlan> {
    const first = loadAndValidateEvidence(fixturesDir, DEFAULT_SYNTHETIC_FIXTURE_IDENTITIES);
    const bytes = Object.fromEntries(
      Object.entries(first.artifacts).map(([key, a]) => [
        key,
        fs.existsSync(a.path) ? fs.readFileSync(a.path) : Buffer.alloc(0),
      ]),
    );
    const evidence = loadAndValidateEvidence(fixturesDir, DEFAULT_SYNTHETIC_FIXTURE_IDENTITIES);
    if (
      !evidence.seedingTrusted ||
      !evidence.probesTrusted ||
      Object.values(evidence.artifacts).some((a) => a.status !== 'VALID' || !a.digestValid)
    ) {
      throw new Error('Backfill plan refused: provenance evidence is not fully validated.');
    }
    const database = await this.identity();
    const evidenceDigests = Object.fromEntries(
      Object.entries(evidence.artifacts).map(([key, value]) => [key, value.computedDigest ?? '']),
    );
    const artifacts = Object.fromEntries(
      Object.entries(evidence.artifacts).map(([key, artifact]) => [
        key,
        {
          rawSha256: createHash('sha256').update(bytes[key]).digest('hex'),
          canonicalDigest: artifact.computedDigest,
          pairedWith: artifact.pairedWith,
          schemaVersion: artifact.schemaVersion,
          status: artifact.status,
        },
      ]),
    );
    for (const [key, artifact] of Object.entries(evidence.artifacts)) {
      if (!bytes[key].equals(fs.readFileSync(artifact.path)))
        throw new Error('Evidence changed during validation.');
    }
    const snapshot = await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
        const [boundary] = await tx.$queryRaw<
          Array<{
            timestamp: string;
            isolation: string;
            readOnly: string;
            serverAddress: string | null;
            version: string;
          }>
        >`
          SELECT transaction_timestamp()::text AS timestamp,
          current_setting('transaction_isolation') AS isolation,
          current_setting('transaction_read_only') AS "readOnly",
          inet_server_addr()::text AS "serverAddress", version() AS version`;
        if (boundary?.isolation !== 'repeatable read' || boundary.readOnly !== 'on') {
          throw new Error('Planner requires independently verified READ ONLY REPEATABLE READ.');
        }
        const [snapshotIdentity] = await tx.$queryRaw<Identity[]>`
          SELECT current_database() AS "databaseName", current_setting('port')::int AS port,
          (SELECT system_identifier::text FROM pg_control_system()) AS "systemIdentifier",
          (SELECT oid::int FROM pg_database WHERE datname=current_database()) AS "databaseOid"`;
        if (!snapshotIdentity || !sameIdentity(database, snapshotIdentity))
          throw new Error('Snapshot database identity mismatch.');
        boundary.timestamp = new Date(boundary.timestamp).toISOString();
        const migrations = await tx.$queryRaw<
          Array<{
            migration_name: string;
            checksum: string;
            finished: boolean;
            rolledBack: boolean;
          }>
        >`
          SELECT migration_name,checksum,finished_at IS NOT NULL AS finished,
          rolled_back_at IS NOT NULL AS "rolledBack" FROM _prisma_migrations ORDER BY migration_name`;
        if (
          !migrations.length ||
          new Set(migrations.map((m) => m.migration_name)).size !== migrations.length ||
          migrations.some((m) => !m.finished || m.rolledBack || !/^[a-f0-9]{64}$/.test(m.checksum))
        )
          throw new Error('Planner requires complete, unambiguous migration checksums.');
        return {
          boundary: {
            ...boundary,
            migrations: migrations.map((m) => m.migration_name),
            migrationChecksums: migrations.map((m) => ({
              name: m.migration_name,
              checksum: m.checksum,
            })),
          },
          movies: await tx.movie.findMany({
            select: {
              id: true,
              tmdbId: true,
              provenance: true,
              metadataRevision: true,
              syncedAt: true,
              title: true,
              overview: true,
            },
            orderBy: { tmdbId: 'asc' },
          }),
          tv: await tx.tvShow.findMany({
            select: {
              id: true,
              tmdbId: true,
              provenance: true,
              metadataRevision: true,
              syncedAt: true,
              name: true,
              overview: true,
            },
            orderBy: { tmdbId: 'asc' },
          }),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 20000 },
    );
    const candidates: BackfillCandidate[] = [];
    const ledger: LedgerEntry[] = [];
    const exclusions: Record<string, number> = {};
    const classify = (
      mediaType: Media,
      rows: Array<{
        id: string;
        tmdbId: number;
        provenance: CatalogueProvenance;
        metadataRevision: number;
        syncedAt: Date | null;
        overview: string | null;
        label: string;
      }>,
      completed: ReadonlySet<number>,
      synthetic: ReadonlyMap<number, string>,
      partial: ReadonlySet<number>,
      failed: ReadonlySet<number>,
    ): void => {
      const claims = evidence.claims.filter((c) => c.mediaType === mediaType);
      const claimedCompleted = new Set(
        claims.filter((c) => c.status === 'COMPLETED').map((c) => c.tmdbId),
      );
      const references = (tmdbId: number): string[] =>
        [
          ...new Set(
            claims
              .filter((c) => c.tmdbId === tmdbId)
              .flatMap((c) =>
                c.source === 'seedingCheckpoint'
                  ? ['seedingManifest', 'seedingCheckpoint']
                  : ['probesFixture', 'probeCheckpoint'],
              ),
          ),
        ].sort();
      const present = new Set<number>();
      for (const row of rows) {
        if (present.has(row.tmdbId)) throw new Error('Duplicate catalogue identity in snapshot.');
        present.add(row.tmdbId);
        let reason: string | null = null;
        if (synthetic.has(row.tmdbId) || partial.has(row.tmdbId) || failed.has(row.tmdbId))
          reason = 'conflicting_or_incomplete';
        else if (!completed.has(row.tmdbId)) reason = 'no_completed_evidence';
        else if (row.provenance !== 'UNKNOWN') reason = 'already_classified';
        else if (!row.syncedAt || !row.label.trim() || !row.overview?.trim())
          reason = 'incomplete_catalogue_row';
        const usable = Boolean(row.label.trim() && row.overview?.trim());
        const classification =
          row.provenance === 'TMDB'
            ? 'ALREADY_TMDB'
            : row.provenance === 'SYNTHETIC'
              ? 'EXISTING_SYNTHETIC'
              : claimedCompleted.has(row.tmdbId) &&
                  (synthetic.has(row.tmdbId) || partial.has(row.tmdbId) || failed.has(row.tmdbId))
                ? 'EVIDENCE_CONFLICT'
                : synthetic.has(row.tmdbId)
                  ? 'SYNTHETIC_ORIGIN_UNRESOLVED'
                  : partial.has(row.tmdbId)
                    ? 'PARTIAL_EVIDENCE'
                    : failed.has(row.tmdbId)
                      ? 'FAILED_EVIDENCE'
                      : !completed.has(row.tmdbId)
                        ? 'UNKNOWN_WITHOUT_COMPLETED_EVIDENCE'
                        : reason
                          ? 'METADATA_OR_IDENTITY_MISMATCH'
                          : 'ELIGIBLE_TMDB_UPGRADE';
        ledger.push({
          mediaType,
          id: row.id,
          tmdbId: row.tmdbId,
          currentProvenance: row.provenance,
          proposedProvenance: reason ? null : 'TMDB',
          metadataRevision: row.metadataRevision,
          syncedAt: row.syncedAt?.toISOString() ?? null,
          completedEvidence: claimedCompleted.has(row.tmdbId),
          partialEvidence: partial.has(row.tmdbId),
          failedEvidence: failed.has(row.tmdbId),
          syntheticEvidence: synthetic.has(row.tmdbId),
          classification,
          exclusionReason: reason ? classification : null,
          eligibleUpgrade: !reason,
          embeddingMetadataUsable: usable,
          embeddingEligibleNow: row.provenance === 'TMDB' && usable,
          artifactReferences: references(row.tmdbId),
          evidenceSources: claims.filter((c) => c.tmdbId === row.tmdbId),
          syntheticSource: synthetic.get(row.tmdbId) ?? null,
          evidenceIdentityMatches: claims.some((c) => c.tmdbId === row.tmdbId),
          metadataDigest: digest({ label: row.label, overview: row.overview }),
        });
        if (reason) {
          exclusions[reason] = (exclusions[reason] ?? 0) + 1;
          continue;
        }
        candidates.push({
          mediaType,
          id: row.id,
          tmdbId: row.tmdbId,
          currentProvenance: 'UNKNOWN',
          proposedProvenance: 'TMDB',
          evidence: 'completed_checkpoint',
          reason: 'verified_completed_tmdb_evidence',
          metadataRevision: row.metadataRevision,
          syncedAt: row.syncedAt!.toISOString(),
        });
      }
      exclusions.missing_catalogue_record =
        (exclusions.missing_catalogue_record ?? 0) +
        [...claimedCompleted].filter((id) => !present.has(id)).length;
      for (const tmdbId of [
        ...new Set([...claimedCompleted, ...partial, ...failed, ...synthetic.keys()]),
      ].filter((id) => !present.has(id))) {
        ledger.push({
          mediaType,
          id: null,
          tmdbId,
          currentProvenance: null,
          proposedProvenance: null,
          metadataRevision: null,
          syncedAt: null,
          completedEvidence: claimedCompleted.has(tmdbId),
          partialEvidence: partial.has(tmdbId),
          failedEvidence: failed.has(tmdbId),
          syntheticEvidence: synthetic.has(tmdbId),
          classification: 'MISSING_FROM_DATABASE',
          exclusionReason: 'ABSENT_EXCLUDED_NO_INSERT',
          eligibleUpgrade: false,
          embeddingMetadataUsable: false,
          embeddingEligibleNow: false,
          artifactReferences: references(tmdbId),
          evidenceSources: claims.filter((c) => c.tmdbId === tmdbId),
          syntheticSource: synthetic.get(tmdbId) ?? null,
          evidenceIdentityMatches: false,
          metadataDigest: null,
        });
      }
    };
    classify(
      'MOVIE',
      snapshot.movies.map((r) => ({ ...r, label: r.title })),
      evidence.completedMovieTmdbIds,
      evidence.syntheticMovieIdentities,
      evidence.partialMovieTmdbIds,
      evidence.failedMovieTmdbIds,
    );
    classify(
      'TV',
      snapshot.tv.map((r) => ({ ...r, label: r.name })),
      evidence.completedTvTmdbIds,
      evidence.syntheticTvIdentities,
      evidence.partialTvTmdbIds,
      evidence.failedTvTmdbIds,
    );
    candidates.sort((a, b) => a.mediaType.localeCompare(b.mediaType) || a.tmdbId - b.tmdbId);
    ledger.sort(
      (a, b) =>
        a.mediaType.localeCompare(b.mediaType) ||
        a.tmdbId - b.tmdbId ||
        (a.id ?? '').localeCompare(b.id ?? ''),
    );
    const totals = {
      catalogueRows: snapshot.movies.length + snapshot.tv.length,
      completedEvidence: new Set(
        evidence.claims
          .filter((c) => c.status === 'COMPLETED')
          .map((c) => `${c.mediaType}:${c.tmdbId}`),
      ).size,
      eligibleRows: candidates.length,
      excludedRows: ledger.filter((r) => r.id !== null && !r.eligibleUpgrade).length,
      absentCompleted: ledger.filter((r) => r.id === null && r.completedEvidence).length,
    };
    if (
      totals.catalogueRows !== totals.eligibleRows + totals.excludedRows ||
      totals.completedEvidence !== ledger.filter((r) => r.completedEvidence).length
    )
      throw new Error('Ledger does not reconcile.');
    const aggregates: Record<string, Record<string, number>> = {};
    for (const row of ledger) {
      for (const [key, value] of Object.entries({
        mediaType: row.mediaType,
        currentProvenance: row.currentProvenance ?? 'ABSENT',
        classification: row.classification,
        eligibility: row.eligibleUpgrade ? 'ELIGIBLE' : 'EXCLUDED',
        exclusionReason: row.exclusionReason ?? 'NONE',
      })) {
        const counts = (aggregates[key] ??= {});
        counts[value] = (counts[value] ?? 0) + 1;
      }
    }
    if (
      new Set(ledger.map((r) => `${r.mediaType}:${r.tmdbId}`)).size !== ledger.length ||
      ledger.filter((r) => r.id !== null).length !== totals.catalogueRows ||
      Object.values(aggregates).some(
        (counts) => Object.values(counts).reduce((a, b) => a + b, 0) !== ledger.length,
      )
    )
      throw new Error('Ledger identities or aggregates do not reconcile.');
    const core = {
      version: 3 as const,
      database,
      evidenceDigests,
      candidates,
      exclusions,
      ledger,
      artifacts,
      snapshot: snapshot.boundary,
      totals,
      aggregates,
      generatedAt: new Date().toISOString(),
    };
    return { ...core, digest: computeBackfillPlanDigest(core) };
  }

  public async verify(plan: BackfillPlan, fixturesDir?: string): Promise<void> {
    assertPlanIntegrity(plan);
    const current = await this.plan(fixturesDir);
    if (!sameIdentity(plan.database, current.database) || plan.digest !== current.digest) {
      throw new Error(
        'Backfill plan is stale, changed, or targets another database. Regenerate it.',
      );
    }
  }

  public async execute(
    plan: BackfillPlan,
    journalFile: string,
    approvedDigest: string,
    expectedDatabaseName: string,
    enabled: boolean,
    fixturesDir?: string,
    checks?: ExecutionChecks,
  ): Promise<BackfillJournal> {
    return withJournalLock(journalFile, () =>
      this.executeUnlocked(
        plan,
        journalFile,
        approvedDigest,
        expectedDatabaseName,
        enabled,
        fixturesDir,
        checks,
      ),
    );
  }

  private async executeUnlocked(
    plan: BackfillPlan,
    journalFile: string,
    approvedDigest: string,
    expectedDatabaseName: string,
    enabled: boolean,
    fixturesDir?: string,
    checks?: ExecutionChecks,
  ): Promise<BackfillJournal> {
    const identity = await this.identity();
    if (checks?.policy === 'OWNER_APPROVED_DEVELOPMENT_ONCE') {
      assertControlledOwnerCapability(checks, plan.digest, journalFile, 'execute');
      if (
        !enabled ||
        identity.databaseName !== expectedDatabaseName ||
        !sameIdentity(identity, checks.approvedTarget)
      )
        throw new Error('Backfill write refused: owner-approved target mismatch.');
    } else assertDisposableExecution(identity, expectedDatabaseName, enabled);
    assertPlanIntegrity(plan);
    if (approvedDigest !== plan.digest) throw new Error('Approved plan digest does not match.');
    if (checks) await checks.preflight();
    let journal: BackfillJournal;
    const resumed = fs.existsSync(journalFile);
    if (!resumed) await this.verify(plan, fixturesDir);
    if (fs.existsSync(journalFile)) {
      journal = readJournal(journalFile);
      if (
        journal.planDigest !== plan.digest ||
        !sameIdentity(journal.database, identity) ||
        journal.status === 'recovered'
      )
        throw new Error('Journal does not match the approved run.');
      journal.retryCount += 1;
      const evidence = loadAndValidateEvidence(
        fixturesDir ?? resolveDefaultFixturesDir(),
        DEFAULT_SYNTHETIC_FIXTURE_IDENTITIES,
      );
      if (
        !evidence.seedingTrusted ||
        !evidence.probesTrusted ||
        Object.entries(evidence.artifacts).some(
          ([key, value]) =>
            value.status !== 'VALID' ||
            value.computedDigest !== plan.evidenceDigests[key] ||
            createHash('sha256').update(fs.readFileSync(value.path)).digest('hex') !==
              plan.artifacts[key]?.rawSha256,
        )
      ) {
        throw new Error('Evidence changed since the original plan.');
      }
      if (checks) journal.authorizationDigest = checks.authorizationDigest;
      if (journal.status === 'completed') {
        if (checks) {
          await this.reconcileReceipts(plan, journal);
          saveJournal(journalFile, journal);
        }
        if (!checks) return journal;
        const telemetry = journal.telemetryRunId
          ? await this.prisma.pipelineRun.findUnique({ where: { id: journal.telemetryRunId } })
          : null;
        if (telemetry?.status === 'SUCCEEDED') return journal;
        journal.status = 'failed';
      }
    } else {
      journal = {
        version: 1,
        runId: checks?.runId ?? randomUUID(),
        ...(checks
          ? {
              authorizationDigest: checks.authorizationDigest,
              backupManifestDigest: checks.backupManifestDigest,
            }
          : {}),
        planDigest: plan.digest,
        database: identity,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        completedAt: null,
        reconciliationStatus: 'pending',
        status: 'created',
        chunks: Array.from({ length: Math.ceil(plan.candidates.length / 50) }, (_, id) => ({
          id,
          status: 'pending' as const,
          candidateIds: plan.candidates.slice(id * 50, id * 50 + 50).map((c) => c.id),
        })),
        promotedIds: [],
        recoveredIds: [],
        telemetryRunId: null,
        retryCount: 0,
      };
      saveJournal(journalFile, journal);
    }
    // The receipt commits with the updates. Never infer ownership from a TMDB row alone.
    await this.reconcileReceipts(plan, journal);
    if (resumed) {
      for (const c of plan.candidates.filter((c) => !journal.promotedIds.includes(c.id))) {
        const state =
          c.mediaType === 'MOVIE'
            ? await this.prisma.movie.findUnique({
                where: { id: c.id },
                select: {
                  tmdbId: true,
                  provenance: true,
                  metadataRevision: true,
                  syncedAt: true,
                },
              })
            : await this.prisma.tvShow.findUnique({
                where: { id: c.id },
                select: {
                  tmdbId: true,
                  provenance: true,
                  metadataRevision: true,
                  syncedAt: true,
                },
              });
        if (
          !state ||
          state.tmdbId !== c.tmdbId ||
          state.provenance !== 'UNKNOWN' ||
          state.metadataRevision !== c.metadataRevision ||
          state.syncedAt?.toISOString() !== c.syncedAt
        ) {
          throw new Error('Pending candidate changed since planning; resume refused.');
        }
      }
    }
    journal.status = 'validated';
    journal.updatedAt = new Date().toISOString();
    saveJournal(journalFile, journal);
    if (checks) await checks.preflight();
    if (!journal.telemetryRunId) {
      const metadata = {
        backfillRunId: journal.runId,
        planDigest: plan.digest,
        evidenceDigest: digest(plan.evidenceDigests),
        executionMode:
          checks?.policy === 'OWNER_APPROVED_DEVELOPMENT_ONCE'
            ? 'owner_approved_development'
            : 'test',
        chunkCount: journal.chunks.length,
        retryCount: journal.retryCount,
        unresolvedCount: Object.values(plan.exclusions).reduce((a, b) => a + b, 0),
        reconciliationStatus: 'pending',
      };
      journal.telemetryRunId = await this.tracking.startRun({
        pipelineName: 'provenance_backfill',
        triggerType: PipelineTriggerType.MANUAL,
        metadata,
      });
      if (!journal.telemetryRunId) throw new Error('Cannot start backfill telemetry run.');
      saveJournal(journalFile, journal);
    }
    for (const chunk of journal.chunks.filter((c) => c.status !== 'completed')) {
      if (checks) {
        await checks.preflight();
        if (!(await this.tracking.heartbeat(journal.telemetryRunId)))
          throw new Error('Execution stopped: telemetry heartbeat failed.');
      }
      chunk.status = 'started';
      journal.status = 'running';
      journal.updatedAt = new Date().toISOString();
      saveJournal(journalFile, journal);
      const candidates = plan.candidates.filter((c) => chunk.candidateIds.includes(c.id));
      try {
        await this.prisma.$transaction(
          async (tx) => {
            if (checks) await checks.transactionGuard(tx);
            for (const c of candidates) {
              const where = {
                id: c.id,
                tmdbId: c.tmdbId,
                provenance: CatalogueProvenance.UNKNOWN,
                metadataRevision: c.metadataRevision,
                syncedAt: new Date(c.syncedAt),
              };
              const result =
                c.mediaType === 'MOVIE'
                  ? await tx.movie.updateMany({
                      where,
                      data: { provenance: CatalogueProvenance.TMDB },
                    })
                  : await tx.tvShow.updateMany({
                      where,
                      data: { provenance: CatalogueProvenance.TMDB },
                    });
              if (result.count !== 1)
                throw new Error('Candidate changed during execution; chunk rolled back.');
              if (checks) {
                const state =
                  c.mediaType === 'MOVIE'
                    ? await tx.movie.findUniqueOrThrow({ where: { id: c.id } })
                    : await tx.tvShow.findUniqueOrThrow({ where: { id: c.id } });
                if (
                  state.metadataRevision !== c.metadataRevision + 1 ||
                  state.provenance !== 'TMDB'
                )
                  throw new Error('Unexpected provenance trigger result; chunk rolled back.');
              }
            }
            await tx.provenanceBackfillChunk.create({
              data: {
                runId: journal.runId,
                chunkId: chunk.id,
                planDigest: plan.digest,
                candidateIds: chunk.candidateIds,
              },
            });
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 20000 },
        );
        journal.promotedIds.push(...chunk.candidateIds);
        chunk.status = 'completed';
        journal.updatedAt = new Date().toISOString();
        saveJournal(journalFile, journal);
        const heartbeat = await this.tracking.heartbeat(journal.telemetryRunId);
        if (checks && !heartbeat) throw new Error('Execution stopped: telemetry heartbeat failed.');
      } catch (error) {
        chunk.status = 'failed';
        journal.status = 'failed';
        journal.updatedAt = new Date().toISOString();
        saveJournal(journalFile, journal);
        await this.tracking.failRun(journal.telemetryRunId, {
          errorCode: 'BACKFILL_CHUNK_FAILED',
          recordsUpdated: journal.promotedIds.length,
          errorSummary: 'Conditional backfill chunk failed.',
          metadata: { failurePhase: 'chunk', retryCount: journal.retryCount },
        });
        journal.telemetryRunId = null;
        saveJournal(journalFile, journal);
        throw error;
      }
    }
    const finalStates = await Promise.all(
      plan.candidates.map(async (c) =>
        c.mediaType === 'MOVIE'
          ? this.prisma.movie.findUnique({
              where: { id: c.id },
              select: { tmdbId: true, provenance: true, metadataRevision: true },
            })
          : this.prisma.tvShow.findUnique({
              where: { id: c.id },
              select: { tmdbId: true, provenance: true, metadataRevision: true },
            }),
      ),
    );
    if (
      finalStates.some(
        (state, i) =>
          !state ||
          state.tmdbId !== plan.candidates[i].tmdbId ||
          state.provenance !== 'TMDB' ||
          state.metadataRevision !== plan.candidates[i].metadataRevision + 1,
      )
    ) {
      journal.status = 'failed';
      journal.reconciliationStatus = 'failed';
      journal.updatedAt = new Date().toISOString();
      saveJournal(journalFile, journal);
      await this.tracking.failRun(journal.telemetryRunId, {
        errorCode: 'BACKFILL_RECONCILIATION_FAILED',
        errorSummary: 'Final backfill state differs from approved plan.',
        recordsUpdated: journal.promotedIds.length,
        metadata: { failurePhase: 'reconciliation', reconciliationStatus: 'failed' },
      });
      throw new Error('Final backfill reconciliation failed; inspect the journal and database.');
    }
    journal.reconciliationStatus = 'verified';
    journal.status = 'completed';
    journal.completedAt = new Date().toISOString();
    journal.updatedAt = new Date().toISOString();
    saveJournal(journalFile, journal);
    await this.tracking.completeRun(journal.telemetryRunId, {
      recordsRead: plan.candidates.length,
      recordsUpdated: journal.promotedIds.length,
      recordsSkipped: Object.values(plan.exclusions).reduce((a, b) => a + b, 0),
      metadata: { reconciliationStatus: 'completed', retryCount: journal.retryCount },
    });
    if (checks) {
      const telemetry = await this.prisma.pipelineRun.findUnique({
        where: { id: journal.telemetryRunId },
      });
      if (telemetry?.status !== 'SUCCEEDED') {
        journal.status = 'failed';
        journal.completedAt = null;
        saveJournal(journalFile, journal);
        throw new Error('Final telemetry reconciliation failed; execution is not complete.');
      }
    }
    return journal;
  }

  public async recover(
    plan: BackfillPlan,
    journalFile: string,
    expectedDatabaseName: string,
    enabled: boolean,
    checks?: ExecutionChecks,
  ): Promise<BackfillJournal> {
    return withJournalLock(journalFile, () =>
      this.recoverUnlocked(plan, journalFile, expectedDatabaseName, enabled, checks),
    );
  }

  private async recoverUnlocked(
    plan: BackfillPlan,
    journalFile: string,
    expectedDatabaseName: string,
    enabled: boolean,
    checks?: ExecutionChecks,
  ): Promise<BackfillJournal> {
    const identity = await this.identity();
    if (checks?.policy === 'OWNER_APPROVED_DEVELOPMENT_ONCE') {
      assertControlledOwnerCapability(checks, plan.digest, journalFile, 'recover');
      if (
        !enabled ||
        identity.databaseName !== expectedDatabaseName ||
        !sameIdentity(identity, checks.approvedTarget)
      )
        throw new Error('Backfill write refused: owner-approved target mismatch.');
    } else assertDisposableExecution(identity, expectedDatabaseName, enabled);
    assertPlanIntegrity(plan);
    if (checks) await checks.preflight();
    const journal = readJournal(journalFile);
    if (checks) journal.authorizationDigest = checks.authorizationDigest;
    if (journal.planDigest !== plan.digest || !sameIdentity(journal.database, identity))
      throw new Error('Recovery journal and plan do not match target database.');
    await this.reconcileReceipts(plan, journal);
    saveJournal(journalFile, journal);
    // Database receipts are authoritative, including when publication of the
    // local journal was interrupted after a compensating transaction committed.
    const receipts = await this.prisma.provenanceBackfillChunk.findMany({
      where: { runId: journal.runId },
    });
    journal.recoveredIds = receipts.flatMap((receipt) => receipt.recoveredIds);
    saveJournal(journalFile, journal);
    for (const id of [...journal.promotedIds].reverse()) {
      if (journal.recoveredIds.includes(id)) continue;
      const candidate = plan.candidates.find((c) => c.id === id);
      if (!candidate) throw new Error('Recovery journal contains an unknown candidate.');
      const where = {
        id,
        tmdbId: candidate.tmdbId,
        provenance: CatalogueProvenance.TMDB,
        metadataRevision: candidate.metadataRevision + 1,
        syncedAt: new Date(candidate.syncedAt),
      };
      const chunk = journal.chunks.find((entry) => entry.candidateIds.includes(id));
      if (!chunk) throw new Error('Recovery candidate has no approved chunk.');
      await this.prisma.$transaction(
        async (tx) => {
          if (checks) await checks.transactionGuard(tx);
          // Serialize recovery for this receipt even across different local journal
          // paths/processes. The second caller sees the committed marker and skips.
          await tx.$queryRaw`SELECT run_id FROM provenance_backfill_chunks
          WHERE run_id = ${journal.runId}::uuid AND chunk_id = ${chunk.id} FOR UPDATE`;
          const receipt = await tx.provenanceBackfillChunk.findUniqueOrThrow({
            where: { runId_chunkId: { runId: journal.runId, chunkId: chunk.id } },
          });
          if (receipt.planDigest !== plan.digest || !receipt.candidateIds.includes(id)) {
            throw new Error('Recovery receipt does not authorize this candidate.');
          }
          if (receipt.recoveredIds.includes(id)) return;
          const result =
            candidate.mediaType === 'MOVIE'
              ? await tx.movie.updateMany({
                  where,
                  data: { provenance: CatalogueProvenance.UNKNOWN },
                })
              : await tx.tvShow.updateMany({
                  where,
                  data: { provenance: CatalogueProvenance.UNKNOWN },
                });
          if (result.count !== 1) throw new Error('Recovery stopped: row changed since promotion.');
          await tx.provenanceBackfillChunk.update({
            where: { runId_chunkId: { runId: journal.runId, chunkId: chunk.id } },
            data: { recoveredIds: { push: id } },
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 20000 },
      );
      journal.recoveredIds.push(id);
      journal.updatedAt = new Date().toISOString();
      saveJournal(journalFile, journal);
    }
    journal.status = 'recovered';
    journal.updatedAt = new Date().toISOString();
    saveJournal(journalFile, journal);
    return journal;
  }
}
