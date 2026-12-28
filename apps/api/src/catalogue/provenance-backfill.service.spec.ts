import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CatalogueProvenance } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import { PipelineTrackingService } from '../observability/pipeline-tracking.service.js';
import { computeManifestDigest, computeProbesDigest } from './provenance-audit.evidence.js';
import {
  BackfillPlan,
  ExecutionChecks,
  computeBackfillPlanDigest,
  ProvenanceBackfillService,
} from './provenance-backfill.service.js';

describe('approval-grade provenance plan', () => {
  let dir: string;
  const identity = {
    databaseName: 'cinesphere_test',
    databaseOid: 42,
    systemIdentifier: '123',
    port: 5432,
  };
  const row = (tmdbId: number, provenance: CatalogueProvenance = 'UNKNOWN') => ({
    id: `id-${tmdbId}`,
    tmdbId,
    provenance,
    metadataRevision: 0,
    syncedAt: new Date('2026-11-30T00:00:00Z'),
    title: 'Title',
    overview: 'Overview',
  });
  let movies: ReturnType<typeof row>[];
  let readOnly: string;
  let service: ProvenanceBackfillService;
  let execute: jest.Mock;
  const write = (name: string, data: unknown): void =>
    fs.writeFileSync(path.join(dir, name), JSON.stringify(data));
  const edit = (name: string, action: (data: Record<string, unknown>) => void): void => {
    const data = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as Record<
      string,
      unknown
    >;
    action(data);
    write(name, data);
  };
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-b-'));
    const manifest = {
      schema_version: '1.0.0',
      movies: [11, 12, 13, 14, 15, 16].map((tmdb_id) => ({ tmdb_id })),
      tv_shows: [],
    };
    write('seeding_candidate_manifest.json', {
      ...manifest,
      manifest_digest: computeManifestDigest(manifest),
    });
    write('seeding_checkpoint.json', {
      schema_version: '1.0.0',
      manifest_digest: computeManifestDigest(manifest),
      completed_movie_ids: [11, 12, 13, 14, 15, 16],
      completed_tv_ids: [],
      partial_tv_ids: [100],
      failed_ids: ['movie_16', 'movie_17'],
    });
    const probes = [{ probe_id: 'PB-01', media_type: 'movie', tmdb_id: 18, title: 'Absent' }];
    write('probes_v1.json', probes);
    write('probe_ingestion_checkpoint.json', {
      schema_version: '1.0.0',
      probes_digest: computeProbesDigest(probes),
      completed_probe_ids: ['PB-01'],
      partial_tv_probe_ids: [],
      failed_probes: [],
    });
    movies = [
      row(11),
      row(12, 'TMDB'),
      row(13, 'SYNTHETIC'),
      { ...row(14), syncedAt: null } as unknown as ReturnType<typeof row>,
      row(16),
      row(17),
      row(99),
    ];
    readOnly = 'on';
    execute = jest.fn().mockResolvedValue(0);
    const tx = {
      $executeRawUnsafe: execute,
      $queryRaw: jest.fn(async (sql: TemplateStringsArray) => {
        const text = sql.join('');
        if (text.includes('transaction_timestamp'))
          return [
            {
              timestamp: '2026-11-30T00:00:00Z',
              isolation: 'repeatable read',
              readOnly,
              serverAddress: '127.0.0.1',
              version: 'PostgreSQL 16',
            },
          ];
        if (text.includes('pg_control_system')) return [identity];
        return [
          {
            migration_name: 'initial',
            checksum: 'a'.repeat(64),
            finished: true,
            rolledBack: false,
          },
        ];
      }),
      movie: { findMany: jest.fn(async () => movies) },
      tvShow: {
        findMany: jest.fn(async () => [
          { ...row(100), name: 'Partial' },
          { ...row(9_000_002), name: 'Fixture' },
        ]),
      },
    };
    const prisma = {
      checkConnection: jest.fn(async () => ({ connected: true, ...identity })),
      $transaction: jest.fn(async (action: (tx: unknown) => Promise<unknown>) => action(tx)),
    };
    service = new ProvenanceBackfillService(
      prisma as unknown as PrismaService,
      {} as PipelineTrackingService,
    );
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it.each(['execute', 'recover'] as const)(
    'refuses forged owner execution checks at the public %s boundary',
    async (operation) => {
      const plan = await service.plan(dir);
      const preflight = jest.fn().mockResolvedValue(undefined);
      const checks: ExecutionChecks = {
        policy: 'OWNER_APPROVED_DEVELOPMENT_ONCE',
        approvedTarget: identity,
        runId: '11111111-1111-4111-8111-111111111111',
        authorizationDigest: 'a'.repeat(64),
        backupManifestDigest: 'b'.repeat(64),
        preflight,
        transactionGuard: jest.fn().mockResolvedValue(undefined),
      };
      const verify = jest
        .spyOn(service, 'verify')
        .mockRejectedValue(new Error('Reached mutation pipeline'));
      try {
        const journal = path.join(dir, 'forged-owner-journal.json');
        const attempt =
          operation === 'execute'
            ? service.execute(plan, journal, plan.digest, identity.databaseName, true, dir, checks)
            : service.recover(plan, journal, identity.databaseName, true, checks);
        await expect(attempt).rejects.toThrow(/controlled authorization capability/i);
        expect(preflight).not.toHaveBeenCalled();
        expect(fs.existsSync(journal)).toBe(false);
      } finally {
        verify.mockRestore();
      }
    },
  );
  it('binds migration checksums in version-3 plans and refuses their substitution', async () => {
    const plan = await service.plan(dir);
    expect(plan.version).toBe(3);
    expect(
      (plan.snapshot as unknown as { migrationChecksums: unknown }).migrationChecksums,
    ).toEqual([{ name: 'initial', checksum: 'a'.repeat(64) }]);
    const altered = structuredClone(plan);
    Object.assign(altered.snapshot, {
      migrationChecksums: [{ name: 'initial', checksum: 'b'.repeat(64) }],
    });
    altered.digest = computeBackfillPlanDigest(altered);
    await expect(service.verify(altered, dir)).rejects.toThrow(/stale/i);
  });
  it('accounts for every database row, original completed claim, exclusion and absent identity', async () => {
    const plan = await service.plan(dir);
    expect(plan.totals).toEqual({
      catalogueRows: 9,
      completedEvidence: 7,
      eligibleRows: 1,
      excludedRows: 8,
      absentCompleted: 2,
    });
    expect(plan.ledger.filter((r) => r.id !== null)).toHaveLength(9);
    expect(plan.ledger.filter((r) => r.completedEvidence)).toHaveLength(7);
    expect(plan.candidates.map((r) => r.tmdbId)).toEqual([11]);
    const expected = new Map([
      [11, 'ELIGIBLE_TMDB_UPGRADE'],
      [12, 'ALREADY_TMDB'],
      [13, 'EXISTING_SYNTHETIC'],
      [14, 'METADATA_OR_IDENTITY_MISMATCH'],
      [16, 'EVIDENCE_CONFLICT'],
      [17, 'FAILED_EVIDENCE'],
      [99, 'UNKNOWN_WITHOUT_COMPLETED_EVIDENCE'],
      [100, 'PARTIAL_EVIDENCE'],
      [9_000_002, 'SYNTHETIC_ORIGIN_UNRESOLVED'],
    ]);
    for (const [id, classification] of expected)
      expect(plan.ledger.find((r) => r.tmdbId === id)?.classification).toBe(classification);
    for (const id of [15, 18])
      expect(plan.ledger.find((r) => r.tmdbId === id)).toMatchObject({
        id: null,
        classification: 'MISSING_FROM_DATABASE',
        exclusionReason: 'ABSENT_EXCLUDED_NO_INSERT',
        proposedProvenance: null,
        eligibleUpgrade: false,
      });
    expect(plan.ledger.find((r) => r.tmdbId === 18)?.evidenceSources).toEqual([
      {
        mediaType: 'MOVIE',
        tmdbId: 18,
        source: 'probeCheckpoint',
        evidenceIdentity: 'PB-01',
        status: 'COMPLETED',
      },
    ]);
    for (const counts of Object.values(plan.aggregates))
      expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(plan.ledger.length);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith('SET TRANSACTION READ ONLY');
  });

  it.each([
    [
      'candidate',
      (p: BackfillPlan) => {
        p.candidates[0].metadataRevision++;
      },
    ],
    [
      'excluded row',
      (p: BackfillPlan) => {
        p.ledger.find((r) => r.tmdbId === 99)!.metadataRevision = 2;
      },
    ],
    [
      'reason',
      (p: BackfillPlan) => {
        p.ledger[0].exclusionReason = 'changed';
      },
    ],
    [
      'artifact',
      (p: BackfillPlan) => {
        p.artifacts.seedingCheckpoint.rawSha256 = 'changed';
      },
    ],
    [
      'identity',
      (p: BackfillPlan) => {
        p.database.databaseOid++;
      },
    ],
    [
      'classification',
      (p: BackfillPlan) => {
        p.ledger[0].classification = 'changed';
      },
    ],
    [
      'source',
      (p: BackfillPlan) => {
        p.ledger[0].artifactReferences = [];
      },
    ],
  ] as const)('binds %s and detects serialized tampering', async (_name, mutate) => {
    const plan = await service.plan(dir);
    const changed = JSON.parse(JSON.stringify(plan)) as BackfillPlan;
    mutate(changed);
    expect(computeBackfillPlanDigest(changed)).not.toBe(plan.digest);
    await expect(service.verify(changed, dir)).rejects.toThrow(/integrity/);
  });

  it('is stable across record/key order and volatile timestamps', async () => {
    const plan = await service.plan(dir);
    plan.ledger.reverse();
    plan.candidates.reverse();
    plan.generatedAt = 'later';
    plan.snapshot.timestamp = 'later';
    expect(computeBackfillPlanDigest(plan)).toBe(plan.digest);
    movies.reverse();
    expect((await service.plan(dir)).digest).toBe(plan.digest);
  });
  it.each(['metadataRevision', 'title', 'tmdbId'] as const)('rejects stale %s', async (field) => {
    const plan = await service.plan(dir);
    if (field === 'title') movies[0].title = 'changed';
    else movies[0][field] += 1000;
    await expect(service.verify(plan, dir)).rejects.toThrow(/stale/);
  });
  it('detects byte substitution even when canonical pairing is unchanged', async () => {
    const plan = await service.plan(dir);
    fs.appendFileSync(path.join(dir, 'seeding_checkpoint.json'), '\n');
    await expect(service.verify(plan, dir)).rejects.toThrow(/stale/);
  });

  it('rejects a forged but internally consistent digest against fresh evidence', async () => {
    const plan = await service.plan(dir);
    plan.ledger.find((r) => r.tmdbId === 99)!.classification = 'ELIGIBLE_TMDB_UPGRADE';
    plan.digest = computeBackfillPlanDigest(plan);
    await expect(service.verify(plan, dir)).rejects.toThrow(/stale/);
  });

  it('retains absent failed evidence without creating an insert candidate', async () => {
    movies = movies.filter((r) => r.tmdbId !== 17);
    const plan = await service.plan(dir);
    expect(plan.ledger.find((r) => r.tmdbId === 17)).toMatchObject({
      id: null,
      failedEvidence: true,
      completedEvidence: false,
      exclusionReason: 'ABSENT_EXCLUDED_NO_INSERT',
      eligibleUpgrade: false,
    });
    expect(plan.totals.absentCompleted).toBe(2);
    expect(plan.totals.catalogueRows).toBe(8);
  });
  it('refuses duplicate catalogue identities', async () => {
    movies.push({ ...movies[0], id: 'different' });
    await expect(service.plan(dir)).rejects.toThrow(/Duplicate/);
  });
  it.each(['completed_movie_ids', 'partial_tv_ids', 'failed_ids'])(
    'refuses duplicate %s evidence',
    async (key) => {
      edit('seeding_checkpoint.json', (cp) => {
        const ids = cp[key] as unknown[];
        ids.push(ids[0]);
      });
      await expect(service.plan(dir)).rejects.toThrow(/not fully validated/);
    },
  );
  it('refuses unpaired evidence', async () => {
    edit('seeding_checkpoint.json', (cp) => {
      cp.manifest_digest = 'substitution';
    });
    await expect(service.plan(dir)).rejects.toThrow(/not fully validated/);
  });
  it('fails closed if the transaction reports writable state', async () => {
    readOnly = 'off';
    await expect(service.plan(dir)).rejects.toThrow(/READ ONLY/);
  });
});
