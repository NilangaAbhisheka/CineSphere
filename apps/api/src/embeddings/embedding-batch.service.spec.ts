import * as fs from 'fs';
import type { ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import * as os from 'os';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { artifactDigest } from '../catalogue/provenance-authorization.js';
import { EMBEDDING_MODEL_NAME, EMBEDDING_MODEL_VERSION, EmbeddingInput } from '@cinesphere/shared';
import { contentHash } from './canonical-text.js';
import { PipelineTrackingService } from '../observability/pipeline-tracking.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import { EmbeddingBatchService, parseEmbeddingOutput } from './embedding-batch.service.js';
describe('embedding child output boundary', () => {
  it.each(['null', '[]', '{}', 'not json'])('rejects malformed child output %s', (line) =>
    expect(() => parseEmbeddingOutput(line)).toThrow(),
  );
  it('rejects oversized output', () =>
    expect(() => parseEmbeddingOutput(' '.repeat(1048577))).toThrow());
});

describe('empty run fencing', () => {
  it.each([1, 2, 0])(
    'returns the database outcome for coordination failure at boundary %s (0 means committed)',
    async (failedBoundary) => {
      const id = '12345678-1234-4234-8234-123456789abc';
      const db = {
        pipelineRun: {
          findUnique: jest.fn().mockResolvedValue({
            status: 'SUCCEEDED',
            recordsInserted: 0,
            recordsRead: 0,
            recordsSkipped: 0,
            recordsRejected: 0,
            recordsUpdated: 0,
          }),
        },
      };
      const service = new EmbeddingBatchService(db as unknown as PrismaService);
      const target = {
        databaseName: 'test',
        databaseOid: 1,
        systemIdentifier: '1',
        serverAddress: 'localhost',
        port: 5432,
      };
      const repo = service['vectors'].embeddings;
      jest.spyOn(repo, 'verifyDisposable').mockResolvedValue({ kind: 'DISPOSABLE', target });
      jest.spyOn(repo, 'acquire').mockResolvedValue({ owner: id, token: 1n });
      jest.spyOn(repo, 'renew').mockResolvedValue();
      const release = jest.spyOn(repo, 'release').mockResolvedValue();
      jest.spyOn(repo, 'page').mockResolvedValue([]);
      let calls = 0;
      Object.assign(repo, {
        withCoordination: jest.fn(
          async (_cap: unknown, _lease: unknown, action: (tx: typeof db) => Promise<unknown>) => {
            if (++calls === failedBoundary) throw new Error('MODEL_COORDINATION_MISMATCH');
            return action(db);
          },
        ),
      });
      const tracking = service['tracking'];
      jest.spyOn(tracking, 'startRun').mockResolvedValue(id);
      jest.spyOn(tracking, 'heartbeat').mockResolvedValue(true);
      jest.spyOn(tracking, 'readEmbeddingSelectionCursor').mockResolvedValue(null);
      const complete = jest.spyOn(tracking, 'completeRun').mockResolvedValue();
      const fail = jest.spyOn(tracking, 'failRun').mockResolvedValue();
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'embedding-unit-'));
      try {
        const nativeFs = jest.requireActual<typeof fs>('fs');
        if (!failedBoundary) {
          release.mockRejectedValue(new Error('private lease error'));
          jest
            .spyOn(nativeFs, 'fsyncSync')
            .mockImplementationOnce(() => {})
            .mockImplementationOnce(() => {
              throw new Error('private journal error');
            });
          const remove = nativeFs.rmdirSync;
          jest.spyOn(nativeFs, 'rmdirSync').mockImplementationOnce((dir) => {
            remove(dir);
            throw new Error('private cleanup error');
          });
        }
        const outcome = service.run({
          target,
          python: 'unused',
          script: 'unused',
          reportPath: path.join(dir, 'journal'),
        });
        if (failedBoundary) {
          await expect(outcome).rejects.toThrow('MODEL_COORDINATION_MISMATCH');
          expect(complete).not.toHaveBeenCalled();
          expect(fail).toHaveBeenCalledTimes(1);
        } else {
          await expect(outcome).resolves.toMatchObject({
            warnings: [
              'COMPLETION_JOURNAL_UNCONFIRMED',
              'LEASE_RELEASE_UNCONFIRMED_RECONCILE_OR_AWAIT_EXPIRY',
              'TEMP_CLEANUP_UNCONFIRMED',
            ],
          });
          expect(complete).toHaveBeenCalledTimes(1);
          expect(fail).not.toHaveBeenCalled();
        }
      } finally {
        jest.restoreAllMocks();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

describe('ordered JSONL attempt validation', () => {
  const input: EmbeddingInput = {
    mediaType: 'TV',
    mediaId: 'first',
    metadataRevision: 4,
    provenance: 'TMDB',
    title: 'Title',
    originalTitle: null,
    year: null,
    genres: [],
    cast: [],
    keywords: [],
    overview: 'Plot',
    tagline: null,
  };
  const timestamp = new Date('2026-02-03T12:00:00.000Z');
  const attempt = {
    runId: '12345678-1234-4234-8234-123456789abc',
    startedAtMs: timestamp.getTime(),
    finishedAtMs: timestamp.getTime(),
  };
  const result = {
    runId: attempt.runId,
    mediaId: input.mediaId,
    mediaType: input.mediaType,
    metadataRevision: input.metadataRevision,
    contentHash: contentHash(input),
    modelName: EMBEDDING_MODEL_NAME,
    modelVersion: EMBEDDING_MODEL_VERSION,
    dimension: 768,
    status: 'FAILED',
    error: 'INVALID_VECTOR',
    embedding: null,
    generatedAt: timestamp.toISOString(),
  };
  it.each([
    { outputs: [result, result], error: 'OUTPUT_IDENTITY_MISMATCH' },
    { outputs: [{ ...result, mediaId: 'unexpected' }], error: 'OUTPUT_IDENTITY_MISMATCH' },
    { outputs: [result], error: 'MISSING_OUTPUT_RECORD' },
    { outputs: [{ ...result, generatedAt: undefined }], error: 'INVALID_OUTPUT_CONTRACT' },
    { outputs: [result, { ...result, mediaId: 'second' }, result], error: 'EXTRA_OUTPUT_RECORD' },
  ])('rejects transport mismatch $error', async ({ outputs, error }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'embedding-wire-'));
    const service = new EmbeddingBatchService({} as PrismaService);
    try {
      const source = path.join(dir, 'in'),
        target = path.join(dir, 'out');
      fs.writeFileSync(
        source,
        [input, { ...input, mediaId: 'second' }]
          .map((value) => JSON.stringify(value) + '\n')
          .join(''),
      );
      fs.writeFileSync(target, outputs.map((value) => JSON.stringify(value) + '\n').join(''));
      await expect(service['outputs'](source, target, attempt, async () => {})).rejects.toThrow(
        error,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('fenced telemetry completion', () => {
  it('requires exactly one RUNNING to terminal transition inside the transaction', async () => {
    const tracking = new PipelineTrackingService({} as PrismaService);
    const executor = { $executeRaw: jest.fn().mockResolvedValue(0) };
    await expect(
      tracking.completeRun('12345678-1234-4234-8234-123456789abc', {}, executor),
    ).rejects.toThrow('TELEMETRY_TERMINAL_MISMATCH');
  });
});

it('ends the attempt clock at child close even when a heartbeat is pending', async () => {
  const child = new EventEmitter();
  const exe = jest.requireActual<typeof import('child_process')>('child_process');
  jest.spyOn(exe, 'spawn').mockReturnValue(child as ChildProcess);
  jest.useFakeTimers({ now: 1000 });
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const beat = jest.fn(() => pending);
  const target = {
    databaseName: 'test',
    databaseOid: 1,
    systemIdentifier: '1',
    serverAddress: 'localhost',
    port: 5432,
  };
  try {
    const service = new EmbeddingBatchService({} as PrismaService);
    const result = service['infer'](
      { target, python: 'unused', script: 'unused', reportPath: 'unused' },
      'in',
      'out',
      beat,
      'run-id',
    );
    jest.advanceTimersByTime(10000);
    expect(beat).toHaveBeenCalledTimes(1);
    child.emit('close', 0);
    jest.advanceTimersByTime(5000);
    release();
    await expect(result).resolves.toBe(11000);
  } finally {
    jest.useRealTimers();
    jest.restoreAllMocks();
  }
});

describe.each(['disposable', 'development'] as const)('bounded cohort invocation: %s', (mode) => {
  const target = {
    databaseName: 'test',
    databaseOid: 1,
    systemIdentifier: '1',
    serverAddress: 'localhost',
    port: 5432,
  };
  const id = '12345678-1234-4234-8234-123456789abc';
  const rows = Array.from({ length: 40 }, (_, n) => ({
    input: {
      mediaType: n < 20 ? 'MOVIE' : 'TV',
      mediaId: `00000000-0000-4000-8000-${String(n + 1).padStart(12, '0')}`,
      metadataRevision: 1,
      provenance: 'TMDB',
      title: 'Title',
      originalTitle: null,
      year: null,
      genres: [],
      cast: [],
      keywords: [],
      overview: 'Plot',
      tagline: null,
    } as EmbeddingInput,
    category: 'MISSING' as const,
  }));
  function fixture(inventory = rows) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'embedding-cap-'));
    const developmentTarget = { ...target, databaseName: 'cinesphere', role: 'test_owner' };
    const db = {
      pipelineRun: { findUnique: jest.fn() },
      $queryRaw: jest.fn().mockResolvedValue([{ ...developmentTarget, version: 160000 }]),
    };
    const service = new EmbeddingBatchService(db as unknown as PrismaService);
    const repo = service['vectors'].embeddings;
    jest.spyOn(repo, 'verifyDisposable').mockResolvedValue({ kind: 'DISPOSABLE', target });
    jest.spyOn(repo, 'acquire').mockResolvedValue({ owner: id, token: 1n });
    jest.spyOn(repo, 'renew').mockResolvedValue();
    jest.spyOn(repo, 'release').mockResolvedValue();
    jest
      .spyOn(repo, 'page')
      .mockImplementation(async (type, after, take) =>
        inventory
          .filter((r) => r.input.mediaType === type && (!after || r.input.mediaId > after))
          .slice(0, take),
      );
    Object.assign(repo, {
      withCoordination: async (
        _c: unknown,
        _l: unknown,
        action: (tx: typeof db) => Promise<unknown>,
      ) => action(db),
    });
    const tracking = service['tracking'];
    jest.spyOn(tracking, 'startRun').mockResolvedValue(id);
    jest.spyOn(tracking, 'heartbeat').mockResolvedValue(true);
    jest.spyOn(tracking, 'failRun').mockResolvedValue();
    let cursor: string | null = null;
    Object.assign(tracking, {
      readEmbeddingSelectionCursor: async () => cursor,
      recordEmbeddingSelection: async (_id: string, _token: bigint, value: string) => {
        cursor = value;
      },
    });
    const batches: string[][] = [];
    Object.assign(service, {
      infer: async (_options: unknown, input: string) => {
        batches.push(
          fs
            .readFileSync(input, 'utf8')
            .trim()
            .split('\n')
            .map((line) => (JSON.parse(line) as EmbeddingInput).mediaId),
        );
        throw new Error('SIMULATED_WORKER_FAILURE');
      },
    });
    let call = 0;
    const run = (extra: Record<string, unknown> = {}) => {
      const options = {
        target,
        python: path.join(dir, 'unused-python'),
        script: path.join(dir, 'unused-script'),
        reportPath: path.join(dir, `report-${call++}`),
        ...extra,
      };
      if (mode === 'disposable') return service.run(options);
      const {
        target: _target,
        signal,
        ...runOptions
      } = options as typeof options & { signal?: AbortSignal };
      void _target;
      const request = {
        version: 1,
        operation: 'M1D_DEVELOPMENT_GENERATION_V1',
        classification: 'DEVELOPMENT',
        id: randomUUID(),
        issuedAt: new Date(Date.now() - 1000).toISOString(),
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        target: developmentTarget,
        receiptDirectory: dir,
        run: runOptions,
      };
      return service.runDevelopment(request, artifactDigest(request), request.id, signal);
    };
    return {
      run,
      batches,
      repo,
      service,
      db,
      inventory,
      dir,
      cleanup: () => {
        jest.restoreAllMocks();
        fs.rmSync(dir, { recursive: true, force: true });
      },
    };
  }
  function successful(f: ReturnType<typeof fixture>): void {
    const committed = new Set<string>();
    jest.spyOn(f.repo, 'page').mockImplementation(async (type, after, take) =>
      f.inventory
        .filter((r) => r.input.mediaType === type && (!after || r.input.mediaId > after))
        .slice(0, take)
        .map((r) => ({ ...r, category: committed.has(r.input.mediaId) ? 'CURRENT' : 'MISSING' })),
    );
    jest.spyOn(f.repo, 'persist').mockImplementation(async (_cap, _lease, record) => {
      committed.add(record.mediaId);
      return 'GENERATED';
    });
    jest.spyOn(f.service['tracking'], 'completeRun').mockImplementation(async (_id, counters) => {
      f.db.pipelineRun.findUnique.mockResolvedValue({
        status: counters?.status ?? 'SUCCEEDED',
        recordsInserted: counters?.recordsInserted,
        recordsRead: counters?.recordsRead,
        recordsSkipped: counters?.recordsSkipped,
        recordsRejected: counters?.recordsRejected,
        recordsUpdated: 0,
      });
    });
    Object.assign(f.service, {
      infer: async (_options: unknown, input: string, output: string) => {
        const records = fs
          .readFileSync(input, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as EmbeddingInput);
        f.batches.push(records.map((r) => r.mediaId));
        fs.writeFileSync(
          output,
          records
            .map(
              (record) =>
                JSON.stringify({
                  runId: id,
                  mediaId: record.mediaId,
                  mediaType: record.mediaType,
                  metadataRevision: record.metadataRevision,
                  contentHash: contentHash(record),
                  modelName: EMBEDDING_MODEL_NAME,
                  modelVersion: EMBEDDING_MODEL_VERSION,
                  dimension: 768,
                  status: 'COMPLETED',
                  embedding: [1, ...Array<number>(767).fill(0)],
                  error: null,
                  generatedAt: new Date().toISOString(),
                }) + '\n',
            )
            .join(''),
        );
        return Date.now();
      },
    });
  }
  it('completes a cohort with deferred work and retries only still-eligible records', async () => {
    const f = fixture();
    successful(f);
    try {
      await expect(f.run({ maxCandidates: 16 })).resolves.toMatchObject({
        selected: 16,
        generated: 16,
        deferredAtSelection: 24,
        catalogueCompletion: 'not_asserted',
      });
      await expect(f.run({ maxCandidates: 16 })).resolves.toMatchObject({
        selected: 16,
        generated: 16,
        deferredAtSelection: 8,
        current: 16,
      });
      await expect(f.run({ maxCandidates: 16 })).resolves.toMatchObject({
        selected: 8,
        generated: 8,
        deferredAtSelection: 0,
        current: 32,
        catalogueCompletion: 'not_asserted',
      });
      await expect(f.run()).resolves.toMatchObject({ selected: 0, generated: 0, current: 40 });
      expect(f.batches.flat()).toEqual(rows.map((r) => r.input.mediaId));
      expect(f.service['tracking'].startRun).toHaveBeenCalledWith(
        expect.objectContaining({
          pipelineName: 'ml_embedding_generation',
          metadata: expect.objectContaining({
            executionMode:
              mode === 'development' ? 'owner_approved_development_once' : 'disposable_only',
          }),
        }),
      );
    } finally {
      f.cleanup();
    }
  });
  if (mode === 'development') {
    it('refuses expiry during preparation before inference launch', async () => {
      const f = fixture();
      const complete = jest.spyOn(f.service['tracking'], 'completeRun');
      const close = fs.closeSync;
      jest.spyOn(fs, 'closeSync').mockImplementation((fd) => {
        close(fd);
        // Receipt closes before identity access; input closes after selection.
        if (f.db.$queryRaw.mock.calls.length > 0) {
          jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 120000);
        }
      });
      try {
        await expect(f.run({ maxCandidates: 1 })).rejects.toThrow(
          'GENERATION_AUTHORIZATION_EXPIRED',
        );
        expect(f.batches).toEqual([]);
        expect(complete).not.toHaveBeenCalled();
      } finally {
        f.cleanup();
      }
    });
  }
  it.each([1, 2])(
    'isolates %s oversized inputs in a default cohort and skips committed peers on retry',
    async (invalidCount) => {
      const inventory = rows.slice(0, invalidCount + 1).map((row, index) => ({
        ...row,
        input: {
          ...row.input,
          overview: index < invalidCount ? 'x'.repeat(1048576) : 'Healthy plot',
        },
      }));
      const f = fixture(inventory);
      successful(f);
      try {
        await expect(f.run()).resolves.toMatchObject({
          maxCandidates: 16,
          selected: invalidCount + 1,
          generated: 1,
          failed: invalidCount,
          deferredAtSelection: 0,
        });
        expect(f.batches).toEqual([[inventory[invalidCount].input.mediaId]]);
        expect(f.repo.persist).toHaveBeenCalledTimes(1);
        expect(f.repo.persist).toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          inventory[invalidCount].input,
          expect.objectContaining({ mediaId: inventory[invalidCount].input.mediaId }),
          expect.anything(),
        );
        expect(f.service['tracking'].completeRun).toHaveBeenCalledWith(
          id,
          expect.objectContaining({
            status: 'PARTIAL_SUCCESS',
            recordsInserted: 1,
            recordsRejected: invalidCount,
            metadata: expect.objectContaining({
              selectedCount: invalidCount + 1,
              unresolvedCount: invalidCount,
            }),
          }),
          expect.anything(),
        );
        const events = fs
          .readFileSync(path.join(f.dir, 'report-0'), 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        expect(
          events.filter((event) => event.event === 'result' && event.outcome === 'FAILED'),
        ).toEqual(
          inventory.slice(0, invalidCount).map(({ input }) =>
            expect.objectContaining({
              mediaId: input.mediaId,
              mediaType: input.mediaType,
              metadataRevision: input.metadataRevision,
              code: 'INPUT_TOO_LARGE',
            }),
          ),
        );
        for (let retry = 0; retry < 2; retry++) {
          await expect(f.run()).rejects.toThrow('INPUT_TOO_LARGE');
        }
        expect(f.batches).toHaveLength(1);
        expect(f.repo.persist).toHaveBeenCalledTimes(1);
        expect(f.service['tracking'].failRun).toHaveBeenLastCalledWith(
          id,
          expect.objectContaining({
            recordsRead: inventory.length,
            recordsInserted: 0,
            recordsSkipped: 1,
            recordsRejected: invalidCount,
          }),
        );
      } finally {
        f.cleanup();
      }
    },
  );
  it('reports every invalid candidate without starting inference for an all-invalid cohort', async () => {
    const f = fixture(
      rows
        .slice(0, 2)
        .map((row) => ({ ...row, input: { ...row.input, overview: 'x'.repeat(1048576) } })),
    );
    successful(f);
    try {
      await expect(f.run()).rejects.toThrow('INPUT_TOO_LARGE');
      expect(f.batches).toEqual([]);
      expect(f.repo.persist).not.toHaveBeenCalled();
      expect(f.service['tracking'].failRun).toHaveBeenCalledWith(
        id,
        expect.objectContaining({ recordsRejected: 2, recordsInserted: 0 }),
      );
      const journal = fs.readFileSync(path.join(f.dir, 'report-0'), 'utf8');
      for (const row of f.inventory) expect(journal).toContain(row.input.mediaId);
    } finally {
      f.cleanup();
    }
  });
  it.each(['serialization', 'write', 'inference', 'persistence'])(
    'keeps %s failures fatal after candidate preparation rejection',
    async (boundary) => {
      const f = fixture(
        rows.slice(0, 3).map((row, index) => ({
          ...row,
          input: { ...row.input, overview: index === 0 ? 'x'.repeat(1048576) : 'Plot' },
        })),
      );
      successful(f);
      const error = new Error('SIMULATED_BOUNDARY_FAILURE');
      if (boundary === 'serialization') {
        Object.defineProperty(f.inventory[1].input, 'toJSON', {
          value: () => {
            throw error;
          },
        });
      } else if (boundary === 'write') {
        const actual = fs.writeSync;
        jest.spyOn(fs, 'writeSync').mockImplementation(((
          ...args: Parameters<typeof fs.writeSync>
        ) => {
          if (typeof args[1] === 'string' && args[1].includes('"title":"Title"')) throw error;
          return actual(...args);
        }) as typeof fs.writeSync);
      } else if (boundary === 'inference')
        Object.assign(f.service, {
          infer: async () => {
            throw error;
          },
        });
      else jest.spyOn(f.repo, 'persist').mockRejectedValue(error);
      try {
        await expect(f.run()).rejects.toBe(error);
        expect(f.service['tracking'].completeRun).not.toHaveBeenCalled();
        expect(f.service['tracking'].failRun).toHaveBeenCalledWith(
          id,
          expect.objectContaining({ recordsRejected: 1, recordsInserted: 0 }),
        );
        if (boundary !== 'persistence') expect(f.repo.persist).not.toHaveBeenCalled();
      } finally {
        f.cleanup();
      }
    },
  );
  it('retries after a later persistence failure without duplicating the committed healthy peer', async () => {
    const f = fixture(
      rows.slice(0, 3).map((row, index) => ({
        ...row,
        input: { ...row.input, overview: index === 0 ? 'x'.repeat(1048576) : 'Plot' },
      })),
    );
    successful(f);
    const persist = jest.mocked(f.repo.persist).getMockImplementation()!;
    let attempts = 0;
    jest.spyOn(f.repo, 'persist').mockImplementation(async (...args) => {
      if (++attempts === 2) throw new Error('SIMULATED_PERSISTENCE_FAILURE');
      return persist(...args);
    });
    try {
      await expect(f.run()).rejects.toThrow('SIMULATED_PERSISTENCE_FAILURE');
      expect(f.service['tracking'].failRun).toHaveBeenCalledWith(
        id,
        expect.objectContaining({ recordsInserted: 1, recordsRejected: 1 }),
      );
      await expect(f.run()).resolves.toMatchObject({
        selected: 2,
        generated: 1,
        failed: 1,
        current: 1,
      });
      expect(f.batches).toEqual([
        [f.inventory[1].input.mediaId, f.inventory[2].input.mediaId],
        [f.inventory[2].input.mediaId],
      ]);
      expect(jest.mocked(f.repo.persist).mock.calls.map((call) => call[2].mediaId)).toEqual([
        f.inventory[1].input.mediaId,
        f.inventory[2].input.mediaId,
        f.inventory[2].input.mediaId,
      ]);
    } finally {
      f.cleanup();
    }
  });
  it('rejects output attributed to a filtered oversized candidate before any persistence', async () => {
    const f = fixture(
      rows.slice(0, 2).map((row, index) => ({
        ...row,
        input: { ...row.input, overview: index === 0 ? 'x'.repeat(1048576) : 'Plot' },
      })),
    );
    successful(f);
    const infer = f.service['infer'].bind(f.service);
    Object.assign(f.service, {
      infer: async (...args: Parameters<typeof infer>) => {
        const finish = await infer(...args);
        const output = JSON.parse(fs.readFileSync(args[2], 'utf8').trim()) as Record<
          string,
          unknown
        >;
        output.mediaId = f.inventory[0].input.mediaId;
        fs.writeFileSync(args[2], JSON.stringify(output) + '\n');
        return finish;
      },
    });
    try {
      await expect(f.run()).rejects.toThrow('OUTPUT_IDENTITY_MISMATCH');
      expect(f.batches).toEqual([[f.inventory[1].input.mediaId]]);
      expect(f.repo.persist).not.toHaveBeenCalled();
      expect(f.service['tracking'].completeRun).not.toHaveBeenCalled();
      expect(f.service['tracking'].failRun).toHaveBeenCalledWith(
        id,
        expect.objectContaining({ recordsInserted: 0, recordsRejected: 1 }),
      );
    } finally {
      f.cleanup();
    }
  });
  it('advances past an oversized selected input so later candidates are not starved', async () => {
    const f = fixture();
    const originalOverview = rows[0].input.overview;
    rows[0].input.overview = 'x'.repeat(1048576);
    try {
      await expect(f.run({ maxCandidates: 1 })).rejects.toThrow('INPUT_TOO_LARGE');
      await expect(f.run({ maxCandidates: 1 })).rejects.toThrow('SIMULATED_WORKER_FAILURE');
      expect(f.batches).toEqual([[rows[1].input.mediaId]]);
    } finally {
      rows[0].input.overview = originalOverview;
      f.cleanup();
    }
  });
  it('does not start inference when the selection fence is stale', async () => {
    const f = fixture();
    let boundaries = 0;
    Object.assign(f.repo, {
      withCoordination: async (
        _c: unknown,
        _l: unknown,
        action: (tx: typeof f.db) => Promise<unknown>,
      ) => {
        if (++boundaries === 2) throw new Error('LEASE_NOT_HELD');
        return action(f.db);
      },
    });
    try {
      await expect(f.run({ maxCandidates: 3 })).rejects.toThrow('LEASE_NOT_HELD');
      expect(f.batches).toEqual([]);
    } finally {
      f.cleanup();
    }
  });
  it.each(['missing', 'outsider'])(
    'validates all selected output before any persistence: %s',
    async (mode) => {
      const f = fixture();
      successful(f);
      const infer = f.service['infer'].bind(f.service);
      Object.assign(f.service, {
        infer: async (...args: Parameters<typeof infer>) => {
          const finish = await infer(...args);
          const lines = fs.readFileSync(args[2], 'utf8').trim().split('\n');
          if (mode === 'missing') lines.pop();
          else {
            const last = JSON.parse(lines[lines.length - 1]) as Record<string, unknown>;
            last.mediaId = rows[39].input.mediaId;
            lines[lines.length - 1] = JSON.stringify(last);
          }
          fs.writeFileSync(args[2], lines.join('\n') + '\n');
          return finish;
        },
      });
      try {
        await expect(f.run({ maxCandidates: 3 })).rejects.toThrow(
          mode === 'missing' ? 'MISSING_OUTPUT_RECORD' : 'OUTPUT_IDENTITY_MISMATCH',
        );
        expect(f.repo.persist).not.toHaveBeenCalled();
        expect(f.service['tracking'].completeRun).not.toHaveBeenCalled();
      } finally {
        f.cleanup();
      }
    },
  );
  it('honors cancellation during full-output validation before the persistence pass', async () => {
    const f = fixture();
    successful(f);
    const abort = new AbortController();
    const outputs = f.service['outputs'].bind(f.service);
    let passes = 0;
    Object.assign(f.service, {
      outputs: async (...args: Parameters<typeof outputs>) => {
        passes++;
        abort.abort();
        return outputs(...args);
      },
    });
    try {
      await expect(f.run({ maxCandidates: 3, signal: abort.signal })).rejects.toThrow(
        'EMBEDDING_CANCELLED',
      );
      expect(passes).toBe(1);
      expect(f.repo.persist).not.toHaveBeenCalled();
    } finally {
      f.cleanup();
    }
  });
  it.each([0, -1, 33, 1.5, NaN, Infinity, null, '2'])(
    'rejects explicit invalid maximum %s before target access',
    async (maxCandidates) => {
      const f = fixture();
      try {
        await expect(f.run({ maxCandidates })).rejects.toThrow('INVALID_RUN_OPTIONS');
        expect(f.repo.verifyDisposable).not.toHaveBeenCalled();
      } finally {
        f.cleanup();
      }
    },
  );
  it.each([1, 32])(
    'limits total input independently of Python batch size %s',
    async (batchSize) => {
      const f = fixture();
      try {
        await expect(f.run({ maxCandidates: 3, batchSize })).rejects.toThrow(
          'SIMULATED_WORKER_FAILURE',
        );
        expect(f.batches[0]).toEqual(rows.slice(0, 3).map((r) => r.input.mediaId));
      } finally {
        f.cleanup();
      }
    },
  );
  it('uses the measured four-record Python batch by default independently of the cohort cap', async () => {
    const f = fixture();
    const original = f.service['infer'].bind(f.service);
    const calls: number[] = [];
    Object.assign(f.service, {
      infer: async (...args: Parameters<typeof original>) => {
        calls.push(args[0].batchSize!);
        return original(...args);
      },
    });
    try {
      await expect(f.run()).rejects.toThrow('SIMULATED_WORKER_FAILURE');
      expect(calls).toEqual([4]);
      expect(f.batches[0]).toHaveLength(16);
    } finally {
      f.cleanup();
    }
  });
  it('defaults to bounded input and rotates failed cohorts through TV and wraps', async () => {
    const f = fixture();
    try {
      for (let n = 0; n < 3; n++) await expect(f.run()).rejects.toThrow('SIMULATED_WORKER_FAILURE');
      expect(f.batches.map((b) => b.length)).toEqual([16, 16, 16]);
      expect(f.batches[1]).toEqual(rows.slice(16, 32).map((r) => r.input.mediaId));
      expect(f.batches[2]).toEqual(
        [...rows.slice(32), ...rows.slice(0, 8)].map((r) => r.input.mediaId),
      );
    } finally {
      f.cleanup();
    }
  });
});

it.each(['timeout', 'abort', 'lease'])(
  'terminates the worker and rejects on %s without leaving timers',
  async (reason) => {
    const child = Object.assign(new EventEmitter(), { kill: jest.fn() });
    const exe = jest.requireActual<typeof import('child_process')>('child_process');
    jest.spyOn(exe, 'spawn').mockReturnValue(child as unknown as ChildProcess);
    jest.useFakeTimers();
    const abort = new AbortController();
    try {
      const service = new EmbeddingBatchService({} as PrismaService);
      const result = service['infer'](
        {
          target: {
            databaseName: 'test',
            databaseOid: 1,
            systemIdentifier: '1',
            serverAddress: 'localhost',
            port: 5432,
          },
          python: 'unused',
          script: 'unused',
          reportPath: 'unused',
          signal: abort.signal,
        },
        'input',
        'output',
        async () => {
          if (reason === 'lease') throw new Error('LEASE_NOT_HELD');
        },
        'run',
      );
      const rejected = expect(result).rejects.toThrow(
        reason === 'timeout'
          ? 'INFERENCE_TIMEOUT'
          : reason === 'abort'
            ? 'EMBEDDING_CANCELLED'
            : 'HEARTBEAT_OR_LEASE_LOST',
      );
      if (reason === 'abort') abort.abort();
      else await jest.advanceTimersByTimeAsync(reason === 'timeout' ? 30 * 60 * 1000 : 10000);
      expect(child.kill).toHaveBeenCalled();
      child.emit('close', 1);
      await rejected;
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
      jest.restoreAllMocks();
    }
  },
);

it('fails closed if durable selection journaling does not update one running run', async () => {
  const tracking = new PipelineTrackingService({} as PrismaService);
  await expect(
    tracking.recordEmbeddingSelection(
      '12345678-1234-4234-8234-123456789abc',
      1n,
      'MOVIE:00000000-0000-4000-8000-000000000001',
      1,
      20,
      { $executeRaw: jest.fn().mockResolvedValue(0) },
    ),
  ).rejects.toThrow('TELEMETRY_SELECTION_MISMATCH');
});
it('rejects malformed durable cursor instead of resetting rotation', async () => {
  const tracking = new PipelineTrackingService({} as PrismaService);
  await expect(
    tracking.readEmbeddingSelectionCursor({
      $queryRaw: jest.fn().mockResolvedValue([{ cursor: 'invalid' }]),
    }),
  ).rejects.toThrow('INVALID_SELECTION_CURSOR');
});
