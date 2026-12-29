import { PrismaService } from '../database/prisma.service.js';
import { SimilarityRefresh, VectorRepository } from '../database/vector.repository.js';
import { PIPELINE_ERROR_CODES, PIPELINE_NAMES } from '../observability/observability.constants.js';
import { PipelineTrackingService } from '../observability/pipeline-tracking.service.js';

export async function refreshSimilarities(
  args: readonly string[],
): Promise<SimilarityRefresh & { runId: string }> {
  const [flag, database, oid, system] = args;
  if (
    args.length !== 4 ||
    flag !== '--refresh' ||
    !['cinesphere', 'cinesphere_test'].includes(database) ||
    !/^[1-9]\d*$/.test(oid) ||
    !/^[1-9]\d*$/.test(system)
  ) {
    throw new Error('INVALID_REFRESH_ARGUMENTS');
  }
  const override = process.env.CINESPHERE_E2E_DATABASE_URL;
  const url = new URL(override || process.env.DATABASE_URL || '');
  if (
    (override && database !== 'cinesphere_test') ||
    !['postgresql:', 'postgres:'].includes(url.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.pathname !== '/' + database ||
    url.hash ||
    (url.search && url.search !== '?schema=public')
  ) {
    throw new Error('REFRESH_TARGET_MISMATCH');
  }
  const db = new PrismaService();
  try {
    const identity = await db.checkConnection();
    if (
      !identity.connected ||
      identity.databaseName !== database ||
      String(identity.databaseOid) !== oid ||
      identity.systemIdentifier !== system
    ) {
      throw new Error('REFRESH_TARGET_MISMATCH');
    }
    const tracker = new PipelineTrackingService(db);
    const runId = await tracker.startRun({
      pipelineName: PIPELINE_NAMES.SIMILARITY_REFRESH,
      triggerType: 'CLI',
    });
    if (!runId) throw new Error('REFRESH_TRACKING_UNAVAILABLE');
    try {
      const result = await new VectorRepository(db).refreshSimilarities((summary, tx) =>
        tracker.completeRun(
          runId,
          {
            recordsRead: summary.eligibleCount,
            recordsUpdated: summary.replaced,
            recordsSkipped: summary.eligibleCount - summary.replaced,
            metadata: {
              recomputedSources: summary.recomputed,
              rerankedSources: summary.reranked,
              removedEdges: summary.removedEdges,
            },
          },
          tx,
        ),
      );
      return { runId, ...result };
    } catch {
      await tracker.failRun(runId, { errorCode: PIPELINE_ERROR_CODES.SIMILARITY_REFRESH_FAILED });
      throw new Error('SIMILARITY_REFRESH_FAILED');
    }
  } finally {
    await db.$disconnect();
  }
}

if (require.main === module) {
  void refreshSimilarities(process.argv.slice(2))
    .then((summary) => {
      process.stdout.write(JSON.stringify(summary) + '\n');
    })
    .catch(() => {
      process.stderr.write(
        'Similarity refresh stopped. Check the target and pipeline history before retrying.\n',
      );
      process.exitCode = 1;
    });
}
