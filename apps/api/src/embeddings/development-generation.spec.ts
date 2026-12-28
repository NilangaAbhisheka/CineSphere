import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { artifactDigest } from '../catalogue/provenance-authorization.js';
import { PrismaService } from '../database/prisma.service.js';
import { VectorEmbeddingRepository } from '../database/vector-embedding.repository.js';
import { EmbeddingBatchService } from './embedding-batch.service.js';
import {
  authorizeDevelopmentGeneration,
  DevelopmentGenerationRequest,
} from './development-generation.js';

describe('development generation authorization and repository boundary (offline)', () => {
  let dir: string;
  let request: DevelopmentGenerationRequest;
  const target = {
    databaseName: 'cinesphere' as const,
    databaseOid: 12345,
    systemIdentifier: '123456789',
    serverAddress: '127.0.0.1',
    port: 5432,
    role: 'test_owner',
  };
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'generation-authorization-test-'));
    request = {
      version: 1,
      operation: 'M1D_DEVELOPMENT_GENERATION_V1',
      classification: 'DEVELOPMENT',
      id: randomUUID(),
      issuedAt: new Date(Date.now() - 1000).toISOString(),
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      target: { ...target },
      receiptDirectory: dir,
      run: {
        python: path.join(dir, 'python'),
        script: path.join(dir, 'inference.py'),
        reportPath: path.join(dir, 'report.jsonl'),
      },
    };
  });
  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  function database() {
    const db = {
      $queryRaw: jest.fn().mockResolvedValue([{ ...target, version: 160000 }]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      $transaction: jest.fn(),
    };
    db.$transaction.mockImplementation(async (action: (tx: typeof db) => Promise<unknown>) =>
      action(db),
    );
    return db;
  }
  const approve = (r: DevelopmentGenerationRequest) =>
    authorizeDevelopmentGeneration(r, artifactDigest(r), r.id);

  it.each([undefined, null, {}, { operation: 'DISPOSABLE_REHEARSAL_ONLY' }])(
    'refuses missing/malformed authorization before any external work: %j',
    async (invalid) => {
      const db = database();
      const service = new EmbeddingBatchService(db as unknown as PrismaService);
      await expect(service.runDevelopment(invalid, '0'.repeat(64), randomUUID())).rejects.toThrow();
      expect(db.$queryRaw).not.toHaveBeenCalled();
      expect(db.$executeRaw).not.toHaveBeenCalled();
      expect(fs.readdirSync(dir)).toEqual([]);
    },
  );
  it.each([
    { operation: 'M1D_DEVELOPMENT_READ_ONLY_INSPECTION_V1' },
    { classification: 'DISPOSABLE' },
    { version: 2 },
    { id: 'invalid' },
    { extra: true },
    { expiresAt: 'invalid' },
    { issuedAt: 'invalid' },
    { expiresAt: '2000-01-01T00:00:00.000Z' },
  ])('rejects invalid scope, shape and time: %j', (change) => {
    expect(() => approve({ ...request, ...change } as DevelopmentGenerationRequest)).toThrow();
  });
  it('requires the externally approved digest and separate exact confirmation', () => {
    expect(() => authorizeDevelopmentGeneration(request, '0'.repeat(64), request.id)).toThrow();
    expect(() =>
      authorizeDevelopmentGeneration(request, artifactDigest(request), randomUUID()),
    ).toThrow();
    const digest = artifactDigest(request);
    request.run.reportPath += '-substituted';
    expect(() => authorizeDevelopmentGeneration(request, digest, request.id)).toThrow();
  });
  it.each([0, 33, NaN, null, '16'])('rejects invalid cohort limits %j', (maximum) => {
    request.run.maxCandidates = maximum as number;
    expect(() => approve(request)).toThrow('INVALID_RUN_OPTIONS');
  });
  it.each(['other', 'cinesphere_test_m1d_' + 'a'.repeat(32)])(
    'refuses non-development targets %s',
    (name) => {
      request.target.databaseName = name as 'cinesphere';
      expect(() => approve(request)).toThrow();
    },
  );
  it.each([0, 33, 1.5, null])('rejects invalid Python batch size %j', (batch) => {
    request.run.batchSize = batch as number;
    expect(() => approve(request)).toThrow('INVALID_RUN_OPTIONS');
  });
  it('rejects future approval and excessive windows', () => {
    request.issuedAt = new Date(Date.now() + 1000).toISOString();
    expect(() => approve(request)).toThrow();
    request.issuedAt = new Date(Date.now() - 1000).toISOString();
    request.expiresAt = new Date(Date.now() + 3600000).toISOString();
    expect(() => approve(request)).toThrow();
  });
  it('issues a distinct frozen capability, checks role, and consumes authorization durably', async () => {
    const db = database();
    const repo = new VectorEmbeddingRepository(db as unknown as PrismaService);
    const permit = approve(request);
    request.target.role = 'changed';
    const cap = await repo.verifyDevelopment(permit);
    expect(cap.kind).toBe('DEVELOPMENT');
    expect(Object.isFrozen(cap.target)).toBe(true);
    expect(fs.readdirSync(dir)).toEqual([`${request.id}.json`]);
    await repo.assertCapability(cap);
    await expect(repo.verifyDevelopment(permit)).rejects.toThrow('GENERATION_AUTHORIZATION_REPLAY');
    request.target.role = target.role;
    await expect(repo.verifyDevelopment(approve(request))).rejects.toThrow();
    const other = new VectorEmbeddingRepository(db as unknown as PrismaService);
    await expect(other.assertCapability(cap)).rejects.toThrow('DISPOSABLE_CAPABILITY_REQUIRED');
  });
  it.each([
    'databaseName',
    'databaseOid',
    'systemIdentifier',
    'serverAddress',
    'port',
    'role',
    'version',
  ])('rejects observed identity mismatch: %s', async (key) => {
    const db = database();
    db.$queryRaw.mockResolvedValue([
      { ...target, version: 160000, [key]: key === 'version' ? 150000 : 'wrong' },
    ]);
    const repo = new VectorEmbeddingRepository(db as unknown as PrismaService);
    await expect(repo.verifyDevelopment(approve(request))).rejects.toThrow(
      'DATABASE_IDENTITY_MISMATCH',
    );
    expect(db.$executeRaw).not.toHaveBeenCalled();
    expect(fs.readdirSync(dir)).toEqual([`${request.id}.json`]);
  });
  it('fails closed if receipt persistence fails, without target access', async () => {
    const db = database();
    const repo = new VectorEmbeddingRepository(db as unknown as PrismaService);
    jest.spyOn(fs, 'fsyncSync').mockImplementation(() => {
      throw new Error('TEST_FSYNC_FAILED');
    });
    await expect(repo.verifyDevelopment(approve(request))).rejects.toThrow('TEST_FSYNC_FAILED');
    expect(db.$queryRaw).not.toHaveBeenCalled();
    expect(fs.readdirSync(dir)).toEqual([`${request.id}.json`]);
  });
  it('rechecks expiry after identity lookup and before issuing a usable capability', async () => {
    const db = database();
    db.$queryRaw.mockImplementation(async () => {
      jest.spyOn(Date, 'now').mockReturnValue(Date.parse(request.expiresAt));
      return [{ ...target, version: 160000 }];
    });
    await expect(
      new VectorEmbeddingRepository(db as unknown as PrismaService).verifyDevelopment(
        approve(request),
      ),
    ).rejects.toThrow('GENERATION_AUTHORIZATION_EXPIRED');
  });
  it('retains real lease and coordination fencing for development', async () => {
    const db = database();
    const repo = new VectorEmbeddingRepository(db as unknown as PrismaService);
    const cap = await repo.verifyDevelopment(approve(request));
    const lease = { owner: randomUUID(), token: 7n };
    db.$queryRaw
      .mockResolvedValueOnce([{ ...target, version: 160000 }])
      .mockResolvedValueOnce([{ token: 7n }]);
    await expect(repo.acquire(cap, lease.owner)).resolves.toEqual(lease);
    db.$queryRaw
      .mockResolvedValueOnce([{ ...target, version: 160000 }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const action = jest.fn();
    await expect(repo.withCoordination(cap, lease, action)).rejects.toThrow('LEASE_NOT_HELD');
    expect(action).not.toHaveBeenCalled();
    db.$executeRaw.mockResolvedValue(0);
    await expect(repo.renew(cap, lease)).rejects.toThrow('LEASE_NOT_HELD');
  });
  it('keeps disposable target rejection and capability minting unchanged', async () => {
    const db = database();
    const repo = new VectorEmbeddingRepository(db as unknown as PrismaService);
    await expect(repo.verifyDisposable(target)).rejects.toThrow('DISPOSABLE_TARGET_REQUIRED');
    expect(db.$queryRaw).not.toHaveBeenCalled();
    const disposable = { ...target, databaseName: 'cinesphere_test_m1d_' + 'b'.repeat(32) };
    db.$queryRaw.mockResolvedValue([{ ...disposable, version: 160000 }]);
    const cap = await repo.verifyDisposable(disposable);
    expect(cap.kind).toBe('DISPOSABLE');
    await repo.assertCapability(cap);
    await expect(repo.verifyDevelopment(cap as never)).rejects.toThrow();
  });
  it('rechecks expiry after a coordination action and still permits fenced cleanup', async () => {
    const db = database();
    const repo = new VectorEmbeddingRepository(db as unknown as PrismaService);
    const cap = await repo.verifyDevelopment(approve(request));
    const lease = { owner: randomUUID(), token: 8n };
    db.$queryRaw
      .mockResolvedValueOnce([{ ...target, version: 160000 }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ ok: true }])
      .mockResolvedValueOnce([{ ok: true }])
      .mockResolvedValueOnce([{ ok: true }]);
    await expect(
      repo.withCoordination(cap, lease, async () => {
        jest.spyOn(Date, 'now').mockReturnValue(Date.parse(request.expiresAt));
      }),
    ).rejects.toThrow('GENERATION_AUTHORIZATION_EXPIRED');
    await expect(repo.renew(cap, lease)).rejects.toThrow('GENERATION_AUTHORIZATION_EXPIRED');
    await expect(repo.release(cap, lease)).resolves.toBeUndefined();
    expect(db.$executeRaw).toHaveBeenCalledTimes(1);
    expect(db.$executeRaw.mock.calls[0].slice(1)).toEqual([lease.owner, lease.token]);
  });
  it('retains per-record validation and generation-run attribution in real persistence logic', async () => {
    const db = database();
    const runId = randomUUID(),
      mediaId = randomUUID();
    const input = {
      mediaType: 'MOVIE' as const,
      mediaId,
      metadataRevision: 1,
      provenance: 'TMDB' as const,
      title: 'Test',
      originalTitle: null,
      overview: 'Plot',
      tagline: null,
      year: null,
      genres: [],
      keywords: [],
      cast: [],
    };
    const { contentHash } = await import('./canonical-text.js');
    const now = Date.now();
    const output = {
      runId,
      mediaId,
      mediaType: 'MOVIE' as const,
      metadataRevision: 1,
      modelName: 'sentence-transformers/all-mpnet-base-v2',
      modelVersion: '9a3225965996d404b775526de6dbfe85d3368642',
      dimension: 768,
      contentHash: contentHash(input),
      generatedAt: new Date(now).toISOString(),
      status: 'COMPLETED' as const,
      error: null,
      embedding: [1, ...Array<number>(767).fill(0)],
    };
    Object.assign(db, {
      movie: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ ...input, id: mediaId, releaseDate: null, personCredits: [] }),
      },
    });
    const repo = new VectorEmbeddingRepository(db as unknown as PrismaService);
    const cap = await repo.verifyDevelopment(approve(request));
    const lease = { owner: runId, token: 9n };
    db.$queryRaw
      .mockResolvedValueOnce([{ ...target, version: 160000 }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ ok: true }])
      .mockResolvedValueOnce([{ ok: true }])
      .mockResolvedValueOnce([{ id: runId }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ current: true }])
      .mockResolvedValueOnce([{ ok: true }]);
    await expect(
      repo.persist(cap, lease, input, output, { runId, startedAtMs: now, finishedAtMs: now }),
    ).resolves.toBe('GENERATED');
    const insert = db.$executeRaw.mock.calls.find((call: unknown[]) =>
      (call[0] as TemplateStringsArray).join('').includes('INSERT INTO media_embeddings'),
    );
    expect(insert).toBeDefined();
    expect((insert![0] as TemplateStringsArray).join('')).toContain('generation_run_id');
    expect(insert!.at(-1)).toBe(runId);
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'ReadCommitted',
      timeout: 30000,
    });
    await expect(
      repo.persist(cap, { ...lease, owner: randomUUID() }, input, output, {
        runId,
        startedAtMs: now,
        finishedAtMs: now,
      }),
    ).rejects.toThrow('INVALID_EMBEDDING_OUTPUT');
  });
});
