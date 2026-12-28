import { readArtifact } from '../catalogue/provenance-authorization.js';
import { PrismaService } from '../database/prisma.service.js';
import type { DevelopmentGenerationRequest } from '../embeddings/development-generation.js';
import {
  EmbeddingBatchService,
  EmbeddingRunSummary,
} from '../embeddings/embedding-batch.service.js';

function developmentClient(request: unknown): PrismaService {
  const raw = process.env.CINESPHERE_DEVELOPMENT_DATABASE_URL;
  if (!raw || process.env.CINESPHERE_E2E_DATABASE_URL)
    throw new Error('EXPLICIT_DEVELOPMENT_URL_REQUIRED');

  // Local Docker publishes a loopback endpoint. The repository verifies the
  // server-side address, cluster, OID and role after consuming the permit.
  const target = (request as Partial<DevelopmentGenerationRequest> | null)?.target;
  const url = new URL(raw);
  if (
    !target ||
    !['postgresql:', 'postgres:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    Number(url.port || 5432) !== target.port ||
    url.pathname !== '/cinesphere' ||
    target.databaseName !== 'cinesphere' ||
    decodeURIComponent(url.username) !== target.role ||
    url.hash ||
    (url.search && url.search !== '?schema=public')
  )
    throw new Error('DEVELOPMENT_DATASOURCE_MISMATCH');

  // PrismaService captures its datasource synchronously. Keep the override
  // scoped to construction and leave connection lazy until authorized identity lookup.
  const previous = process.env.DATABASE_URL;
  try {
    process.env.DATABASE_URL = raw;
    return new PrismaService();
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  }
}

export async function runEmbeddingDevelopment(
  args: readonly string[],
): Promise<EmbeddingRunSummary> {
  if (args.length !== 3 || args.some((arg) => !arg)) throw new Error('INVALID_ARGUMENTS');
  const [file, approvedDigest, confirmationId] = args;
  const request = readArtifact(file);
  const prisma = developmentClient(request);
  const abort = new AbortController();
  const stop = (): void => abort.abort();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    return await new EmbeddingBatchService(prisma).runDevelopment(
      request,
      approvedDigest,
      confirmationId,
      abort.signal,
    );
  } finally {
    try {
      await prisma.$disconnect();
    } finally {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
    }
  }
}

if (require.main === module)
  void runEmbeddingDevelopment(process.argv.slice(2))
    .then((summary) => {
      process.stdout.write(JSON.stringify(summary) + '\n');
      if (summary.failed || summary.conflicts || summary.warnings?.length) process.exitCode = 1;
    })
    .catch(() => {
      process.stderr.write(
        'Development generation stopped. Reconcile the receipt, journal and committed records before retrying.\n',
      );
      process.exitCode = 1;
    });
