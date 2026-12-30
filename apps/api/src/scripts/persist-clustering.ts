import { createHash } from 'node:crypto';
import { PrismaService } from '../database/prisma.service.js';
import { VectorRepository } from '../database/vector.repository.js';
import { PIPELINE_ERROR_CODES, PIPELINE_NAMES } from '../observability/observability.constants.js';
import { PipelineTrackingService } from '../observability/pipeline-tracking.service.js';
import { checkTarget, fit, header } from './evaluate-clustering.js';

export async function publishClusters(
  db: PrismaService,
  database: 'cinesphere' | 'cinesphere_test',
  oid: string,
  system: string,
  python: string,
  expected: string,
): Promise<{ runId: string; itemCount: number; groupCount: number; noiseCount: number }> {
  const repository = new VectorRepository(db);
  const items = await repository.clusteringSnapshot(oid, system, database);
  const tracker = new PipelineTrackingService(db);
  const runId = await tracker.startRun({
    pipelineName: PIPELINE_NAMES.CLUSTERING,
    triggerType: 'CLI',
  });
  if (!runId) throw new Error('CLUSTER_TRACKING_UNAVAILABLE');
  try {
    const result = fit(python, items, 5, 2);
    if (result.inputSha256 !== expected) throw new Error('CLUSTER_DIGEST_MISMATCH');
    const config = {
      ...header(items.length, 5, 2),
      metric: 'euclidean',
      selection: 'eom',
      sklearn: result.sklearn,
      numpy: result.numpy,
      labels: 'keywords-v2',
    };
    const summary = {
      runId,
      itemCount: items.length,
      groupCount: result.clusterCount,
      noiseCount: result.noise,
    };
    await repository.withCurrentClusterInput(items, async (tx) => {
      await tx.clusterVersion.create({
        data: {
          ...summary,
          inputSha256: expected,
          recipe: createHash('sha256').update(JSON.stringify(config)).digest('hex'),
          config,
        },
      });
      if (result.details.length)
        await tx.cluster.createMany({
          data: result.details.map(({ id, label, description, representativeIds, size }) => ({
            runId,
            number: id,
            label,
            description,
            representativeIds,
            size,
          })),
        });
      for (let i = 0; i < items.length; i += 512) {
        await tx.clusterAssignment.createMany({
          data: items
            .slice(i, i + 512)
            .map(({ embeddingId, mediaType, mediaId, metadataRevision, contentHash }, j) => ({
              runId,
              embeddingId,
              mediaType,
              mediaId,
              metadataRevision,
              contentHash,
              ...result.assignments[i + j],
            })),
        });
      }
      await tracker.completeRun(
        runId,
        { recordsRead: items.length, recordsInserted: items.length },
        tx,
      );
    });
    return summary;
  } catch (error) {
    await tracker.failRun(runId, { errorCode: PIPELINE_ERROR_CODES.CLUSTERING_FAILED });
    throw error;
  }
}

async function main(args: string[]): Promise<void> {
  const [flag, oid, system, python, digest] = args;
  if (args.length !== 5 || flag !== '--publish-g' || !/^[0-9a-f]{64}$/.test(digest))
    throw new Error('INVALID_CLUSTER_ARGUMENTS');
  checkTarget([oid, system, python], process.env);
  const db = new PrismaService();
  try {
    console.log(
      JSON.stringify(await publishClusters(db, 'cinesphere', oid, system, python, digest)),
    );
  } finally {
    await db.$disconnect();
  }
}

if (require.main === module)
  void main(process.argv.slice(2)).catch(() => {
    console.error(
      'Cluster publication stopped. Check target, input digest and pipeline history before retrying.',
    );
    process.exitCode = 1;
  });
