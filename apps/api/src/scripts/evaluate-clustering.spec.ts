import { EMBEDDING_MODEL_NAME, EMBEDDING_MODEL_VERSION } from '@cinesphere/shared';
import { checkTarget, evaluationGrid, reconcile } from './evaluate-clustering.js';
import { VectorRepository, ClusteringItem } from '../database/vector.repository.js';
import type { PrismaService } from '../database/prisma.service.js';

const args = ['16384', '123', process.execPath];
const url = 'postgresql://cinesphere_user@localhost:5432/cinesphere?schema=public';
it('keeps the original grid and runs A plus seven refinements only on request', () => {
  expect(evaluationGrid(false)).toEqual([
    [10, 5],
    [10, 10],
    [20, 5],
    [20, 10],
    [30, 5],
    [30, 10],
  ]);
  expect(evaluationGrid(true)).toEqual([
    [10, 5],
    [5, 2],
    [5, 3],
    [5, 5],
    [8, 2],
    [8, 3],
    [10, 2],
    [10, 3],
  ]);
  checkTarget([...args, '--refine'], { DATABASE_URL: url });
  expect(() => checkTarget([...args, '--other'], { DATABASE_URL: url })).toThrow();
});
it('accepts only the local development route without overrides', () => {
  checkTarget(args, { DATABASE_URL: url });
  for (const bad of [
    url.replace('localhost', 'example.org'),
    url.replace('5432', '5433'),
    url.replace('/cinesphere?', '/other?'),
    url + '&host=other',
  ]) {
    expect(() => checkTarget(args, { DATABASE_URL: bad })).toThrow();
  }
  expect(() =>
    checkTarget(args, { DATABASE_URL: url, CINESPHERE_E2E_DATABASE_URL: url }),
  ).toThrow();
});

it('enforces read only before identity and stops on mismatch', async () => {
  const calls: string[] = [];
  const tx = {
    $executeRaw: async (sql: TemplateStringsArray) => calls.push(sql[0]),
    $queryRaw: async () => {
      calls.push('identity');
      return [{ ok: false }];
    },
  };
  const db = {
    $transaction: (fn: (client: typeof tx) => unknown) => fn(tx),
  } as unknown as PrismaService;
  const repo = new VectorRepository(db);
  const current = jest.spyOn(repo.embeddings, 'currentMedia');
  await expect(repo.clusteringSnapshot('1', '2')).rejects.toThrow('CLUSTER_TARGET_MISMATCH');
  expect(calls).toEqual(['SET TRANSACTION READ ONLY', 'identity']);
  expect(current).not.toHaveBeenCalled();
});

const items: ClusteringItem[] = Array.from({ length: 5 }, (_, i) => ({
  embeddingId: String(i),
  mediaId: String(i),
  mediaType: 'TV',
  contentHash: 'a'.repeat(64),
  metadataRevision: 1,
  title: 'Title ' + i,
  genres: [],
  keywords: [],
  embedding: i < 2 ? [1, 0] : [0, 1],
}));
function output(change: Record<string, unknown> = {}, row = 2): string {
  const lines: Record<string, unknown>[] = [
    ...[1, 2].map((id) => ({
      type: 'cluster',
      clusterId: id,
      size: 2,
      label: 'test',
      description: 'Test terms',
      representativeIds: id === 1 ? ['0', '1'] : ['2', '3'],
    })),
    ...items.map(({ embeddingId }, i) => ({
      type: 'assignment',
      embeddingId,
      clusterId: i === 4 ? null : i < 2 ? 1 : 2,
      noise: i === 4,
      strength: i === 4 ? 0 : 1,
    })),
    {
      type: 'summary',
      config: {
        version: 'clustering-v1',
        count: 5,
        minClusterSize: 2,
        minSamples: 2,
        modelName: EMBEDDING_MODEL_NAME,
        modelVersion: EMBEDDING_MODEL_VERSION,
      },
      metric: 'euclidean',
      sklearnVersion: '1.9.1',
      numpyVersion: '2.5.5',
      selection: 'eom',
      inputSha256: 'b'.repeat(64),
      clusterCount: 2,
      noiseCount: 1,
      minSize: 2,
      medianSize: 2,
      maxSize: 2,
    },
  ];
  Object.assign(lines[row], change);
  return lines.map((x) => JSON.stringify(x)).join('\n');
}
it('reports all-noise results without manufacturing separation or membership scores', () => {
  const lines = output().split('\n');
  const summary = JSON.parse(lines[lines.length - 1]) as Record<string, unknown>;
  const data = [
    ...items.map(({ embeddingId }) => ({
      type: 'assignment',
      embeddingId,
      clusterId: null,
      noise: true,
      strength: 0,
    })),
    { ...summary, clusterCount: 0, noiseCount: 5, minSize: null, maxSize: null, medianSize: null },
  ]
    .map((line) => JSON.stringify(line))
    .join('\n');
  expect(reconcile(data, items, 2, 2)).toMatchObject({
    noise: 5,
    clusterCount: 0,
    withinCosine: null,
    betweenCosine: null,
    meanStrength: null,
  });
  expect(() => reconcile(lines.slice(0, -1).join('\n'), items, 2, 2)).toThrow();
});

it('reconciles assignments and excludes noise from pair statistics', () => {
  const { details } = reconcile(output(), items, 2, 2);
  expect(details.map((d) => d.label)).toEqual(['test — Title 0', 'test — Title 2']);
  expect(details.map((d) => d.withinCosine)).toEqual([1, 1]);
  expect(reconcile(output(), items, 2, 2)).toMatchObject({
    withinCosine: 1,
    betweenCosine: 0,
    meanStrength: 1,
    noise: 1,
    clusterCount: 2,
  });
});
it.each([
  [2, { embeddingId: '1' }],
  [2, { strength: 1.1 }],
  [0, { size: 3 }],
  [1, { representativeIds: ['0', '1'] }],
  [6, { noise: false }],
  [6, { strength: 0.1 }],
  [0, { description: '' }],
  [7, { numpyVersion: null }],
  [7, { config: {} }],
  [7, { noiseCount: 0 }],
] as const)('rejects inconsistent worker output at %i', (i, change) => {
  expect(() => reconcile(output(change, i), items, 2, 2)).toThrow();
});
