import { EMBEDDING_MODEL_NAME, EMBEDDING_MODEL_VERSION } from '@cinesphere/shared';
import { isUUID } from 'class-validator';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { PrismaService } from '../database/prisma.service.js';
import { ClusteringItem, VectorRepository } from '../database/vector.repository.js';
import { PIPELINE_ERROR_CODES, PIPELINE_NAMES } from '../observability/observability.constants.js';
import { PipelineTrackingService } from '../observability/pipeline-tracking.service.js';
import { checkTarget } from './evaluate-clustering.js';

// Worker, storage and preview share signed integer millionths of a layout unit.
type Point = { embeddingId: string; x: number; y: number; anchor: boolean };
const config = {
  n_components: 2,
  n_neighbors: 15,
  min_dist: 0.1,
  metric: 'cosine',
  random_state: 42,
  transform_seed: 42,
  n_jobs: 1,
  compatibility_layout: true,
};

function header(count: number, inputSha256: string) {
  return {
    version: 'umap-v1',
    modelName: EMBEDDING_MODEL_NAME,
    modelVersion: EMBEDDING_MODEL_VERSION,
    count,
    inputSha256,
  };
}

export function decodeProjection(
  output: string,
  ids: string[],
  digest: string,
  previous: Map<string, Point>,
): Point[] {
  const rows = output
    .trimEnd()
    .split('\n')
    .map((s) => JSON.parse(s) as Record<string, unknown>);
  const summary = rows.pop();
  if (
    rows.length !== ids.length ||
    !isDeepStrictEqual(summary, { ...header(ids.length, digest), config, umap: '0.6.1' })
  )
    throw new Error('INVALID_PROJECTION_SUMMARY');
  return rows.map((row, i) => {
    const { embeddingId, x, y, anchor } = row;
    if (
      typeof embeddingId !== 'string' ||
      embeddingId !== ids[i] ||
      typeof x !== 'number' ||
      typeof y !== 'number' ||
      ![x, y].every((v) => Number.isInteger(v) && v >= -2147483648 && v <= 2147483647) ||
      typeof anchor !== 'boolean'
    )
      throw new Error('INVALID_POINT');
    const old = previous.get(embeddingId);
    if (
      old ? old.x !== x || old.y !== y || old.anchor !== anchor : anchor !== (previous.size === 0)
    )
      throw new Error('INVALID_ANCHOR');
    return { embeddingId, x, y, anchor };
  });
}

function fit(
  python: string,
  items: ClusteringItem[],
  digest: string,
  previous: Map<string, Point>,
): Point[] {
  const lines = items.map((item) => {
    const prior = previous.get(item.embeddingId);
    return JSON.stringify({
      item,
      previous: prior ? { x: prior.x, y: prior.y, anchor: prior.anchor } : null,
    });
  });
  const child = spawnSync(
    python,
    ['-B', resolve(__dirname, '../../../../ml/scripts/project_catalogue.py')],
    {
      env: {
        SystemRoot: process.env.SystemRoot,
        OPENBLAS_NUM_THREADS: '1',
        OMP_NUM_THREADS: '1',
        MKL_NUM_THREADS: '1',
        NUMBA_NUM_THREADS: '1',
      },
      windowsHide: true,
      timeout: 600000,
      maxBuffer: 16 * 1024 * 1024,
      encoding: 'utf8',
      input: [JSON.stringify(header(items.length, digest)), ...lines, ''].join('\n'),
    },
  );
  if (child.error || child.status !== 0) throw new Error('PROJECTION_WORKER_FAILED');
  return decodeProjection(
    child.stdout,
    items.map((i) => i.embeddingId),
    digest,
    previous,
  );
}

export async function projectUniverse(
  db: PrismaService,
  target: {
    database: 'cinesphere' | 'cinesphere_test';
    oid: string;
    system: string;
    python: string;
    clusterRunId: string;
    parentId?: string;
    publish: boolean;
  },
): Promise<{ points: Point[]; pipelineId: string | null }> {
  const { database, oid, system, python, clusterRunId, parentId, publish } = target;
  const repo = new VectorRepository(db);
  const items = await repo.clusteringSnapshot(oid, system, database);
  const current = new Map(items.map((i) => [i.embeddingId, i]));
  const { digest, previous } = await db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const version = await tx.clusterVersion.findUniqueOrThrow({
        where: { runId: clusterRunId },
        include: { assignments: true },
      });
      if (version.itemCount !== items.length || version.assignments.length !== items.length)
        throw new Error('STALE_CLUSTER_VERSION');
      const matches = (a: (typeof version.assignments)[number]) => {
        const i = current.get(a.embeddingId);
        return (
          i &&
          i.mediaId === a.mediaId &&
          i.mediaType === a.mediaType &&
          i.contentHash === a.contentHash &&
          i.metadataRevision === a.metadataRevision
        );
      };
      if (!version.assignments.every(matches)) throw new Error('STALE_CLUSTER_VERSION');
      const previous = new Map<string, Point>();
      if (parentId) {
        const parent = await tx.universeProjection.findUniqueOrThrow({
          where: { clusterRunId: parentId },
          include: { version: true, points: { include: { assignment: true } } },
        });
        if (
          parent.points.length !== parent.version.itemCount ||
          parent.points.length >= items.length ||
          !parent.points.every((p) => matches(p.assignment))
        )
          throw new Error('NOT_APPEND_ONLY');
        for (const point of parent.points) previous.set(point.embeddingId, point);
      }
      return { digest: version.inputSha256, previous };
    },
    { isolationLevel: 'RepeatableRead', timeout: 30000 },
  );
  if (!publish) return { points: fit(python, items, digest, previous), pipelineId: null };
  const tracker = new PipelineTrackingService(db);
  const pipelineId = await tracker.startRun({
    pipelineName: PIPELINE_NAMES.PROJECTION,
    triggerType: 'CLI',
  });
  if (!pipelineId) throw new Error('PROJECTION_TRACKING_UNAVAILABLE');
  try {
    const points = fit(python, items, digest, previous);
    await repo.withCurrentClusterInput(items, async (tx) => {
      await tx.universeProjection.create({
        data: {
          clusterRunId,
          pipelineId,
          parentId,
          config: { ...header(items.length, digest), config, umap: '0.6.1' },
        },
      });
      for (let i = 0; i < points.length; i += 512)
        await tx.universePoint.createMany({
          data: points.slice(i, i + 512).map((p) => ({ ...p, clusterRunId })),
        });
      await tracker.completeRun(
        pipelineId,
        { recordsRead: items.length, recordsInserted: points.length },
        tx,
      );
    });
    return { points, pipelineId };
  } catch (error) {
    await tracker.failRun(pipelineId, { errorCode: PIPELINE_ERROR_CODES.PROJECTION_FAILED });
    throw error;
  }
}

async function main(args: string[]): Promise<void> {
  const [mode, oid, system, python, clusterRunId, parentId] = args;
  if (
    !['--preview', '--publish'].includes(mode) ||
    ![5, 6].includes(args.length) ||
    !isUUID(clusterRunId) ||
    (args.length === 6 && !isUUID(parentId))
  )
    throw new Error('INVALID_PROJECTION_ARGUMENTS');
  checkTarget([oid, system, python], process.env);
  const db = new PrismaService();
  try {
    const { points, pipelineId } = await projectUniverse(db, {
      database: 'cinesphere',
      oid,
      system,
      python,
      clusterRunId,
      parentId,
      publish: mode === '--publish',
    });
    console.log(
      JSON.stringify({
        pipelineId,
        clusterRunId,
        count: points.length,
        coordinateScale: 1000000,
        anchors: points.filter((p) => p.anchor).length,
        ...(!pipelineId ? { points } : {}),
      }),
    );
  } finally {
    await db.$disconnect();
  }
}
if (require.main === module)
  void main(process.argv.slice(2)).catch(() => {
    console.error(
      'Universe projection stopped. Check inventory, Python environment and run history.',
    );
    process.exitCode = 1;
  });
