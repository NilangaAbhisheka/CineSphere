import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../database/prisma.service.js';
import { VectorEmbeddingRepository } from '../database/vector-embedding.repository.js';
import { dailyBinding, dailyWindow } from './daily-generation.js';
import { EmbeddingBatchService } from './embedding-batch.service.js';

describe('daily embedding authorization', () => {
  const target = {
    databaseName: 'cinesphere',
    databaseOid: 12345,
    systemIdentifier: '112233',
    serverAddress: '127.0.0.1/32',
    port: 5432,
    role: 'fixture',
    version: 160000,
  };
  const since = new Date(Date.now() - 86400000).toISOString();
  const sync = {
    id: randomUUID(),
    startedAt: new Date(Date.now() - 1000),
    completedAt: new Date(),
  };
  const latest = jest.fn();
  const identity = jest.fn();
  const db = {
    pipelineRun: { findFirstOrThrow: latest },
    $queryRaw: identity,
  } as unknown as PrismaService;
  beforeEach(() => {
    latest.mockReset().mockResolvedValue(sync);
    identity.mockReset().mockResolvedValue([target]);
    jest.replaceProperty(process, 'env', {
      ...process.env,
      DATABASE_URL: 'postgresql://localhost/cinesphere',
      HOSTED_MODE: 'false',
      CINESPHERE_E2E_DATABASE_URL: '',
      CATALOGUE_SYNC_ENABLED: 'true',
      CATALOGUE_EMBEDDINGS_ENABLED: 'true',
      CATALOGUE_EMBEDDINGS_SINCE: since,
      CATALOGUE_EMBEDDINGS_BINDING: dailyBinding(target, since),
    });
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });
  it('reproduces local settings without granting write access or changing the activation date', async () => {
    const repo = new VectorEmbeddingRepository(db);
    process.env.CATALOGUE_EMBEDDINGS_ENABLED = 'false';
    expect(await repo.dailySettings()).toEqual({ since, binding: dailyBinding(target, since) });
    await expect(repo.verifyDaily(sync.id)).rejects.toThrow(
      'DAILY_EMBEDDING_AUTHORIZATION_REQUIRED',
    );
  });
  it('only accepts the latest committed scheduled daily sync and checks the binding again before writes', async () => {
    const repo = new VectorEmbeddingRepository(db);
    await expect(repo.verifyDaily(randomUUID())).rejects.toThrow('DAILY_SYNC_MISMATCH');
    const cap = await repo.verifyDaily(sync.id);
    expect(latest).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          pipelineName: 'sync_catalogue',
          triggerType: 'SCHEDULED',
          status: { in: ['SUCCEEDED', 'PARTIAL_SUCCESS'] },
          metadata: { path: ['completionScope'], equals: 'daily' },
        },
      }),
    );
    expect(cap.window).toEqual({
      since: Date.parse(since),
      through: sync.completedAt.getTime(),
      syncRunId: sync.id,
    });
    await repo.assertCapability(cap);
    identity.mockResolvedValueOnce([{ ...target, role: 'changed' }]);
    await expect(repo.assertCapability(cap)).rejects.toThrow('DATABASE_IDENTITY_MISMATCH');
    process.env.CATALOGUE_EMBEDDINGS_ENABLED = 'false';
    await expect(repo.assertCapability(cap)).rejects.toThrow(
      'DAILY_EMBEDDING_AUTHORIZATION_REQUIRED',
    );
  });
  it.each([
    { DATABASE_URL: 'postgresql://remote/cinesphere' },
    { HOSTED_MODE: 'true' },
    { CINESPHERE_E2E_DATABASE_URL: 'test' },
    { CATALOGUE_EMBEDDINGS_SINCE: new Date(0).toISOString() },
    { CATALOGUE_SYNC_ENABLED: 'false' },
    { CATALOGUE_EMBEDDINGS_BINDING: dailyBinding({ ...target, systemIdentifier: '99' }, since) },
  ])('rejects disabled, redirected or unbound configurations', (change) => {
    Object.assign(process.env, change);
    expect(() => dailyWindow(target, sync)).toThrow('DAILY_EMBEDDING_AUTHORIZATION_REQUIRED');
  });
  it('rejects expired, pre-activation and unfinished runs', () => {
    for (const changes of [
      { completedAt: null },
      { startedAt: new Date(0) },
      { startedAt: new Date(Date.now() - 4000000), completedAt: new Date(Date.now() - 3700000) },
    ])
      expect(() => dailyWindow(target, { ...sync, ...changes })).toThrow(
        'DAILY_EMBEDDING_AUTHORIZATION_REQUIRED',
      );
  });
  it('bounds each cohort and the total work even when titles remain pending', async () => {
    const batch = new EmbeddingBatchService(db);
    const runCohort = jest.fn().mockResolvedValue({ deferredAtSelection: 1000 });
    Object.assign(batch, { runCohort });
    const controller = new AbortController();
    await batch.runDaily(sync.id, controller.signal);
    expect(runCohort).toHaveBeenCalledTimes(16);
    expect(runCohort).toHaveBeenCalledWith(
      expect.objectContaining({ maxCandidates: 32 }),
      expect.any(Function),
      'scheduled_daily',
    );
    controller.abort();
    await expect(batch.runDaily(sync.id, controller.signal)).rejects.toThrow('EMBEDDING_CANCELLED');
    expect(runCohort).toHaveBeenCalledTimes(16);
  });
});
