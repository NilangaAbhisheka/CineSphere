import { EMBEDDING_MODEL_NAME, EMBEDDING_MODEL_VERSION } from '@cinesphere/shared';
import { spawnSync } from 'node:child_process';
import { isAbsolute, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { PrismaService } from '../database/prisma.service.js';
import { ClusteringItem, VectorRepository } from '../database/vector.repository.js';

export function evaluationGrid(refine: boolean): number[][] {
  return refine
    ? [
        [10, 5],
        [5, 2],
        [5, 3],
        [5, 5],
        [8, 2],
        [8, 3],
        [10, 2],
        [10, 3],
      ]
    : [10, 20, 30].flatMap((size) => [5, 10].map((samples) => [size, samples]));
}

export function checkTarget(args: string[], env: NodeJS.ProcessEnv): void {
  const [oid, system, python] = args;
  const url = new URL(env.DATABASE_URL || '');
  if (
    (args.length !== 3 && !(args.length === 4 && args[3] === '--refine')) ||
    !/^[1-9]\d*$/.test(oid) ||
    !/^[1-9]\d*$/.test(system) ||
    !isAbsolute(python) ||
    env.CINESPHERE_E2E_DATABASE_URL ||
    !['postgresql:', 'postgres:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    url.port !== '5432' ||
    url.pathname !== '/cinesphere' ||
    url.username !== 'cinesphere_user' ||
    url.hash ||
    (url.search && url.search !== '?schema=public')
  )
    throw new Error('CLUSTER_TARGET_MISMATCH');
}

export function header(count: number, minClusterSize: number, minSamples: number) {
  return {
    version: 'clustering-v1',
    modelName: EMBEDDING_MODEL_NAME,
    modelVersion: EMBEDDING_MODEL_VERSION,
    count,
    minClusterSize,
    minSamples,
  };
}

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error('INVALID_CLUSTER_OUTPUT');
}

// Sum of pairwise cosines from the squared length of the sum of unit vectors.
function pairs(items: ClusteringItem[]) {
  if (items.length < 2) return { total: 0, count: 0 };
  const sum = new Float64Array(items[0].embedding.length);
  for (const { embedding } of items) {
    const norm = Math.hypot(...embedding);
    embedding.forEach((v, i) => {
      sum[i] += v / norm;
    });
  }
  return {
    total: (sum.reduce((s, v) => s + v * v, 0) - items.length) / 2,
    count: (items.length * (items.length - 1)) / 2,
  };
}

export function reconcile(
  output: string,
  items: ClusteringItem[],
  minClusterSize: number,
  minSamples: number,
) {
  const records = output
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const last = records.pop();
  check(
    last?.type === 'summary' &&
      isDeepStrictEqual(last.config, header(items.length, minClusterSize, minSamples)) &&
      typeof last.inputSha256 === 'string' &&
      /^[a-f0-9]{64}$/.test(last.inputSha256) &&
      last.metric === 'euclidean' &&
      typeof last.sklearnVersion === 'string' &&
      last.sklearnVersion.trim() &&
      typeof last.numpyVersion === 'string' &&
      last.numpyVersion.trim() &&
      last.selection === 'eom',
  );
  const clusters = records.splice(0, records.length - items.length);
  check(last.clusterCount === clusters.length && records.length === items.length);
  const groups = clusters.map(() => new Map<string, ClusteringItem>());
  let noise = 0,
    strength = 0;
  const assignments = records.map((a, i) => {
    check(
      a.type === 'assignment' &&
        a.embeddingId === items[i].embeddingId &&
        typeof a.strength === 'number' &&
        a.strength >= 0 &&
        a.strength <= 1,
    );
    if (a.clusterId === null) {
      check(a.noise === true && a.strength === 0);
      noise++;
      return { clusterNumber: null, strength: a.strength };
    }
    check(
      a.noise === false &&
        typeof a.clusterId === 'number' &&
        Number.isInteger(a.clusterId) &&
        groups[a.clusterId - 1],
    );
    groups[a.clusterId - 1].set(items[i].embeddingId, items[i]);
    strength += a.strength;
    return { clusterNumber: a.clusterId, strength: a.strength };
  });
  check(noise === last.noiseCount);
  let within = 0,
    count = 0;
  const details = clusters.map((c, i) => {
    const members = groups[i];
    check(
      c.type === 'cluster' &&
        c.clusterId === i + 1 &&
        c.size === members.size &&
        members.size >= minClusterSize &&
        typeof c.label === 'string' &&
        c.label.trim() &&
        typeof c.description === 'string' &&
        c.description.trim() &&
        Array.isArray(c.representativeIds) &&
        c.representativeIds.length === Math.min(5, members.size) &&
        new Set(c.representativeIds).size === c.representativeIds.length,
    );
    const titles = c.representativeIds.map((id: unknown) => {
      check(typeof id === 'string');
      const item = members.get(id);
      check(item);
      return item.title;
    });
    const group = [...members.values()];
    const stats = pairs(group);
    within += stats.total;
    count += stats.count;
    return {
      id: i + 1,
      size: members.size,
      label: c.label,
      description: c.description,
      representativeIds: c.representativeIds as string[],
      withinCosine: stats.total / stats.count,
      movies: group.filter((m) => m.mediaType === 'MOVIE').length,
      titles,
    };
  });
  // Qualify repeated labels with an actual central example, never an inferred franchise.
  const names = new Set<string>();
  const repeated = new Set<string>();
  for (const group of details) {
    if (names.has(group.label)) repeated.add(group.label);
    names.add(group.label);
  }
  for (const group of details) {
    if (repeated.has(group.label)) group.label += ' — ' + group.titles[0];
  }
  const sizes = details.map((c) => c.size).sort((a, b) => a - b);
  const k = sizes.length;
  const median = k ? (sizes[Math.floor((k - 1) / 2)] + sizes[Math.floor(k / 2)]) / 2 : null;
  check(
    last.minSize === (sizes[0] ?? null) &&
      last.medianSize === median &&
      last.maxSize === (sizes[k - 1] ?? null),
  );
  const all = pairs(groups.flatMap((g) => [...g.values()]));
  return {
    minClusterSize,
    minSamples,
    inputSha256: last.inputSha256,
    sklearn: last.sklearnVersion,
    numpy: last.numpyVersion,
    noise,
    clusterCount: k,
    median,
    max: sizes[k - 1] ?? null,
    min: sizes[0] ?? null,
    meanStrength: count ? strength / (items.length - noise) : null,
    assignments,
    withinCosine: count ? within / count : null,
    betweenCosine: all.count > count ? (all.total - within) / (all.count - count) : null,
    details,
  };
}

export function fit(
  python: string,
  items: ClusteringItem[],
  size: number,
  samples: number,
  body = serialize(items),
): ReturnType<typeof reconcile> {
  const child = spawnSync(
    python,
    ['-B', resolve(__dirname, '../../../../ml/scripts/cluster_catalogue.py')],
    {
      env: {
        SystemRoot: process.env.SystemRoot,
        OPENBLAS_NUM_THREADS: '1',
        OMP_NUM_THREADS: '1',
        MKL_NUM_THREADS: '1',
      },
      windowsHide: true,
      timeout: 300000,
      maxBuffer: 16 * 1024 * 1024,
      encoding: 'utf8',
      input: JSON.stringify(header(items.length, size, samples)) + '\n' + body,
    },
  );
  if (child.error || child.status !== 0) throw new Error('CLUSTER_WORKER_FAILED');
  return reconcile(child.stdout, items, size, samples);
}

function serialize(items: ClusteringItem[]): string {
  return items.map((item) => JSON.stringify(item)).join('\n') + '\n';
}

async function evaluate(args: string[]): Promise<void> {
  checkTarget(args, process.env);
  const [oid, system, python] = args;
  const db = new PrismaService();
  const items = await new VectorRepository(db)
    .clusteringSnapshot(oid, system)
    .finally(() => db.$disconnect());
  const body = serialize(items);
  const results: Omit<ReturnType<typeof reconcile>, 'assignments'>[] = [];
  for (const [size, samples] of evaluationGrid(args[3] === '--refine')) {
    const started = Date.now();
    const { assignments, ...result } = fit(python, items, size, samples, body);
    if (results.length) check(result.inputSha256 === results[0].inputSha256);
    results.push(result);
    console.error(
      'Verified fit',
      size,
      samples,
      assignments.length,
      'items',
      Date.now() - started,
      'ms',
    );
  }
  console.log(
    JSON.stringify({
      count: items.length,
      movies: items.filter((i) => i.mediaType === 'MOVIE').length,
      results,
    }),
  );
}

if (require.main === module)
  void evaluate(process.argv.slice(2)).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : '';
    console.error(
      /^(CLUSTER_TARGET_MISMATCH|CLUSTER_GRID_SIZE|INVALID_CLUSTER_VECTOR|INVALID_CLUSTER_OUTPUT|CLUSTER_WORKER_FAILED|SIMILARITY_MODEL_UNAVAILABLE)$/.test(
        message,
      )
        ? message
        : 'Clustering evaluation failed. Check local configuration and database availability.',
    );
    process.exitCode = 1;
  });
