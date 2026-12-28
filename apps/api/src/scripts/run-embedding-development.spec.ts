import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { artifactDigest } from '../catalogue/provenance-authorization.js';
import { PrismaService } from '../database/prisma.service.js';
import type { DevelopmentGenerationRequest } from '../embeddings/development-generation.js';
import { EmbeddingBatchService } from '../embeddings/embedding-batch.service.js';
import { runEmbeddingDevelopment } from './run-embedding-development.js';

jest.mock('../database/prisma.service.js', () => ({ PrismaService: jest.fn() }));

const url = 'postgresql://operator@localhost:5432/cinesphere?schema=public';
const target = {
  databaseName: 'cinesphere' as const,
  databaseOid: 12345,
  systemIdentifier: '123456789',
  serverAddress: '172.18.0.2/32',
  port: 5432,
  role: 'operator',
};

// Only Prisma is simulated. Exercise the real authorization, receipt, identity,
// coordination, empty cohort and terminal reconciliation paths without a worker.
function offlineDatabase() {
  const runId = randomUUID();
  const db = {
    $disconnect: jest.fn().mockResolvedValue(undefined),
    $queryRaw: jest.fn(async (parts: TemplateStringsArray) => {
      const sql = parts.join('?');
      if (sql.includes('current_database()')) return [{ ...target, version: 160000 }];
      if (sql.includes('INSERT INTO "pipeline_runs"')) return [{ id: runId }];
      if (sql.includes('RETURNING fencing_token')) return [{ token: 1n }];
      if (sql.includes('selectionCursor')) return [];
      if (sql.includes('FOR UPDATE') || sql.includes(' AS ok')) return [{ ok: true }];
      throw new Error('UNEXPECTED_QUERY');
    }),
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: jest.fn(),
    movie: { findMany: jest.fn().mockResolvedValue([]) },
    tvShow: { findMany: jest.fn().mockResolvedValue([]) },
    pipelineRun: {
      findUnique: jest.fn().mockResolvedValue({
        status: 'SUCCEEDED',
        recordsInserted: 0,
        recordsRead: 0,
        recordsRejected: 0,
        recordsSkipped: 0,
        recordsUpdated: 0,
      }),
    },
  };
  db.$transaction.mockImplementation((action: (tx: typeof db) => Promise<unknown>) => action(db));
  return db;
}

describe('offline development generation operator', () => {
  let root: string;
  let file: string;
  let request: DevelopmentGenerationRequest;
  let db: ReturnType<typeof offlineDatabase>;
  const args = (value: unknown = request): string[] => {
    fs.writeFileSync(file, JSON.stringify(value));
    return [file, artifactDigest(value), request.id];
  };
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'embedding-operator-'));
    file = path.join(root, 'request.json');
    request = {
      version: 1,
      operation: 'M1D_DEVELOPMENT_GENERATION_V1',
      classification: 'DEVELOPMENT',
      id: randomUUID(),
      issuedAt: new Date(Date.now() - 1000).toISOString(),
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      target,
      receiptDirectory: root,
      run: {
        python: path.join(root, 'unused'),
        script: path.join(root, 'unused.py'),
        reportPath: path.join(root, 'journal.jsonl'),
      },
    };
    jest.replaceProperty(process, 'env', {
      CINESPHERE_DEVELOPMENT_DATABASE_URL: url,
      DATABASE_URL: 'unused',
    });
    db = offlineDatabase();
    jest
      .mocked(PrismaService)
      .mockReset()
      .mockImplementation(() => {
        expect(process.env.DATABASE_URL).toBe(url);
        return db as unknown as PrismaService;
      });
  });
  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('requires all three arguments and rejects extras', async () => {
    const valid = args();
    for (const input of [[], valid.slice(0, 1), valid.slice(0, 2), [...valid, '--force']])
      await expect(runEmbeddingDevelopment(input)).rejects.toThrow('INVALID_ARGUMENTS');
    expect(PrismaService).not.toHaveBeenCalled();
  });

  it.each(['digest', 'confirmation', 'malformed', 'disposable', 'oversize'])(
    'rejects %s before any database access',
    async (kind) => {
      const input = args({
        ...request,
        ...(kind === 'malformed' && { extra: true }),
        ...(kind === 'disposable' && { classification: 'DISPOSABLE' }),
        ...(kind === 'oversize' && { run: { ...request.run, maxCandidates: 33 } }),
      });
      if (kind === 'digest') input[1] = '0'.repeat(64);
      if (kind === 'confirmation') input[2] = randomUUID();
      await expect(runEmbeddingDevelopment(input)).rejects.toThrow(
        kind === 'oversize' ? 'INVALID_RUN_OPTIONS' : 'GENERATION_AUTHORIZATION_REQUIRED',
      );
      expect(db.$queryRaw).not.toHaveBeenCalled();
      expect(db.$disconnect).toHaveBeenCalledTimes(1);
      expect(fs.readdirSync(root)).toEqual(['request.json']);
    },
  );

  it.each([
    '',
    url.replace('localhost', 'remote.invalid'),
    url.replace('operator', 'other'),
    url.replace('5432', '5433'),
    url.replace('cinesphere', 'cinesphere_test'),
    url.replace('public', 'other'),
    url + '&host=remote.invalid',
  ])('rejects missing or substituted datasource %#', async (value) => {
    process.env.CINESPHERE_DEVELOPMENT_DATABASE_URL = value;
    await expect(runEmbeddingDevelopment(args())).rejects.toThrow();
    expect(PrismaService).not.toHaveBeenCalled();
  });

  it('refuses the Prisma E2E override', async () => {
    process.env.CINESPHERE_E2E_DATABASE_URL = url;
    await expect(runEmbeddingDevelopment(args())).rejects.toThrow(
      'EXPLICIT_DEVELOPMENT_URL_REQUIRED',
    );
    expect(PrismaService).not.toHaveBeenCalled();
  });

  it('consumes the receipt before a failed identity check and prevents replay', async () => {
    db.$queryRaw.mockResolvedValueOnce([{ ...target, databaseOid: 999, version: 160000 }]);
    const input = args();
    await expect(runEmbeddingDevelopment(input)).rejects.toThrow('DATABASE_IDENTITY_MISMATCH');
    await expect(runEmbeddingDevelopment(input)).rejects.toThrow(/EEXIST/);
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
    expect(db.$executeRaw).not.toHaveBeenCalled();
    expect(db.$disconnect).toHaveBeenCalledTimes(2);
  });

  it('delegates once and returns the reconciled cohort without credentials', async () => {
    const run = jest.spyOn(EmbeddingBatchService.prototype, 'runDevelopment');
    const summary = await runEmbeddingDevelopment(args());
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(
      request,
      artifactDigest(request),
      request.id,
      expect.any(AbortSignal),
    );
    expect(summary).toMatchObject({
      selected: 0,
      maxCandidates: 16,
      catalogueCompletion: 'not_asserted',
    });
    expect(JSON.stringify(summary)).not.toContain(url);
    expect(process.env.DATABASE_URL).toBe('unused');
    expect(db.$disconnect).toHaveBeenCalledTimes(1);
  });

  it('propagates a cohort failure and disconnects', async () => {
    db.movie.findMany.mockRejectedValueOnce(new Error('PAGE_FAILED'));
    await expect(runEmbeddingDevelopment(args())).rejects.toThrow('PAGE_FAILED');
    expect(db.pipelineRun.findUnique).not.toHaveBeenCalled();
    expect(db.$disconnect).toHaveBeenCalledTimes(1);
  });

  it.each(['SIGINT', 'SIGTERM'] as const)(
    'cancels on %s and removes both listeners',
    async (signal) => {
      const listeners = () => [process.listeners('SIGINT'), process.listeners('SIGTERM')];
      const before = listeners();
      db.movie.findMany.mockImplementationOnce(async () => {
        process.listeners(signal).at(-1)!(signal);
        return [];
      });
      await expect(runEmbeddingDevelopment(args())).rejects.toThrow('EMBEDDING_CANCELLED');
      expect(db.pipelineRun.findUnique).not.toHaveBeenCalled();
      expect(db.$disconnect).toHaveBeenCalledTimes(1);
      expect(listeners()).toEqual(before);
    },
  );

  it('keeps the rehearsal CLI closed to development even with its own URL supplied', async () => {
    fs.writeFileSync(file, JSON.stringify(target));
    process.env.CINESPHERE_EMBEDDING_REHEARSAL_DATABASE_URL = url;
    jest.replaceProperty(process, 'argv', [
      'node',
      'rehearsal',
      '--target',
      file,
      '--python',
      'unused',
      '--report',
      request.run.reportPath,
    ]);
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const previous = process.exitCode;
    try {
      jest.requireActual('./run-embedding-rehearsal.js');
      await Promise.resolve();
      expect(error).toHaveBeenCalledWith(expect.stringContaining('EMBEDDING_REHEARSAL_FAILED'));
      expect(process.exitCode).toBe(1);
      expect(PrismaService).not.toHaveBeenCalled();
    } finally {
      process.exitCode = previous;
    }
  });
});
