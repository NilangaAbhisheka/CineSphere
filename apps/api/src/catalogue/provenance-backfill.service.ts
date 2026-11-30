import { createHash, randomUUID } from 'crypto';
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
  version: 1;
  generatedAt: string;
  database: Identity;
  evidenceDigests: Record<string, string>;
  candidates: BackfillCandidate[];
  exclusions: Record<string, number>;
  digest: string;
};
type Chunk = {
  id: number;
  status: 'pending' | 'started' | 'completed' | 'failed';
  candidateIds: string[];
};
export type BackfillJournal = {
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

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function assertPlanIntegrity(plan: BackfillPlan): void {
  const core = {
    version: plan.version,
    database: plan.database,
    evidenceDigests: plan.evidenceDigests,
    candidates: plan.candidates,
    exclusions: plan.exclusions,
  };
  if (plan.version !== 1 || digest(core) !== plan.digest) {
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
  fs.renameSync(temp, file);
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
    const snapshot = await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
        return {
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
      const present = new Set<number>();
      for (const row of rows) {
        present.add(row.tmdbId);
        let reason: string | null = null;
        if (synthetic.has(row.tmdbId) || partial.has(row.tmdbId) || failed.has(row.tmdbId))
          reason = 'conflicting_or_incomplete';
        else if (!completed.has(row.tmdbId)) reason = 'no_completed_evidence';
        else if (row.provenance !== 'UNKNOWN') reason = 'already_classified';
        else if (!row.syncedAt || !row.label.trim() || !row.overview?.trim())
          reason = 'incomplete_catalogue_row';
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
        [...completed].filter((id) => !present.has(id)).length;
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
    const core = { version: 1 as const, database, evidenceDigests, candidates, exclusions };
    return { ...core, generatedAt: new Date().toISOString(), digest: digest(core) };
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
  ): Promise<BackfillJournal> {
    return withJournalLock(journalFile, () =>
      this.executeUnlocked(
        plan,
        journalFile,
        approvedDigest,
        expectedDatabaseName,
        enabled,
        fixturesDir,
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
  ): Promise<BackfillJournal> {
    const identity = await this.identity();
    assertDisposableExecution(identity, expectedDatabaseName, enabled);
    assertPlanIntegrity(plan);
    if (approvedDigest !== plan.digest) throw new Error('Approved plan digest does not match.');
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
            value.status !== 'VALID' || value.computedDigest !== plan.evidenceDigests[key],
        )
      ) {
        throw new Error('Evidence changed since the original plan.');
      }
      if (journal.status === 'completed') return journal;
    } else {
      journal = {
        version: 1,
        runId: randomUUID(),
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
    if (!journal.telemetryRunId) {
      const metadata = {
        backfillRunId: journal.runId,
        planDigest: plan.digest,
        evidenceDigest: digest(plan.evidenceDigests),
        executionMode: 'test',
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
      chunk.status = 'started';
      journal.status = 'running';
      journal.updatedAt = new Date().toISOString();
      saveJournal(journalFile, journal);
      const candidates = plan.candidates.filter((c) => chunk.candidateIds.includes(c.id));
      try {
        await this.prisma.$transaction(
          async (tx) => {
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
        await this.tracking.heartbeat(journal.telemetryRunId);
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
    return journal;
  }

  public async recover(
    plan: BackfillPlan,
    journalFile: string,
    expectedDatabaseName: string,
    enabled: boolean,
  ): Promise<BackfillJournal> {
    return withJournalLock(journalFile, () =>
      this.recoverUnlocked(plan, journalFile, expectedDatabaseName, enabled),
    );
  }

  private async recoverUnlocked(
    plan: BackfillPlan,
    journalFile: string,
    expectedDatabaseName: string,
    enabled: boolean,
  ): Promise<BackfillJournal> {
    const identity = await this.identity();
    assertDisposableExecution(identity, expectedDatabaseName, enabled);
    assertPlanIntegrity(plan);
    const journal = readJournal(journalFile);
    if (journal.planDigest !== plan.digest || !sameIdentity(journal.database, identity))
      throw new Error('Recovery journal and plan do not match target database.');
    await this.reconcileReceipts(plan, journal);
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
      const result =
        candidate.mediaType === 'MOVIE'
          ? await this.prisma.movie.updateMany({
              where,
              data: { provenance: CatalogueProvenance.UNKNOWN },
            })
          : await this.prisma.tvShow.updateMany({
              where,
              data: { provenance: CatalogueProvenance.UNKNOWN },
            });
      if (result.count !== 1) throw new Error('Recovery stopped: row changed since promotion.');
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
