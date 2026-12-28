import * as fs from 'fs';
import * as path from 'path';
import { PrismaService } from '../database/prisma.service.js';
import {
  EmbeddingBatchService,
  DEFAULT_MAX_CANDIDATES,
  DEFAULT_PYTHON_BATCH_SIZE,
  MAX_CANDIDATES,
} from '../embeddings/embedding-batch.service.js';
import { DisposableEmbeddingTarget } from '../database/vector-embedding.repository.js';

async function main(): Promise<void> {
  const args = process.argv.slice(2),
    values = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    if (
      !['--target', '--python', '--report', '--batch-size', '--max-candidates'].includes(args[i]) ||
      !args[i + 1] ||
      values.has(args[i])
    )
      throw new Error('INVALID_ARGUMENTS');
    values.set(args[i], args[i + 1]);
  }
  for (const key of ['--target', '--python', '--report'])
    if (!values.has(key)) throw new Error('MISSING_ARGUMENT');
  const maxCandidates = Number(values.get('--max-candidates') ?? DEFAULT_MAX_CANDIDATES);
  if (!Number.isInteger(maxCandidates) || maxCandidates < 1 || maxCandidates > MAX_CANDIDATES)
    throw new Error('INVALID_MAX_CANDIDATES');
  const raw = process.env.CINESPHERE_EMBEDDING_REHEARSAL_DATABASE_URL;
  if (!raw) throw new Error('EXPLICIT_REHEARSAL_URL_REQUIRED');
  const target = JSON.parse(
    fs.readFileSync(values.get('--target')!, 'utf8'),
  ) as DisposableEmbeddingTarget;
  const url = new URL(raw);
  if (
    decodeURIComponent(url.pathname.slice(1)) !== target.databaseName ||
    !/^cinesphere_test_m1d_[a-f0-9]{32}$/.test(target.databaseName)
  )
    throw new Error('DISPOSABLE_TARGET_REQUIRED');
  process.env.DATABASE_URL = raw;
  delete process.env.CINESPHERE_E2E_DATABASE_URL;
  const prisma = new PrismaService(),
    abort = new AbortController();
  const stop = (): void => abort.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    await prisma.$connect();
    const service = new EmbeddingBatchService(prisma);
    const result = await service.run({
      target,
      python: path.resolve(values.get('--python')!),
      script: path.resolve('ml/scripts/generate_embeddings.py'),
      reportPath: path.resolve(values.get('--report')!),
      batchSize: Number(values.get('--batch-size') ?? DEFAULT_PYTHON_BATCH_SIZE),
      maxCandidates,
      signal: abort.signal,
    });
    console.log(JSON.stringify(result));
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    await prisma.$disconnect();
  }
}
void main().catch(() => {
  console.error(
    'EMBEDDING_REHEARSAL_FAILED: inspect private journal and database; do not retry blindly.',
  );
  process.exitCode = 1;
});
