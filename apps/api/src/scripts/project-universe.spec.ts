import { EMBEDDING_MODEL_NAME, EMBEDDING_MODEL_VERSION } from '@cinesphere/shared';
import { decodeProjection } from './project-universe.js';

const original = { embeddingId: 'one', x: -1, y: 2, anchor: true };
const added = { embeddingId: 'two', x: 12119462, y: -7056649, anchor: false };
const summary = {
  version: 'umap-v1',
  modelName: EMBEDDING_MODEL_NAME,
  modelVersion: EMBEDDING_MODEL_VERSION,
  count: 2,
  inputSha256: 'digest',
  config: {
    n_components: 2,
    n_neighbors: 15,
    min_dist: 0.1,
    metric: 'cosine',
    random_state: 42,
    transform_seed: 42,
    n_jobs: 1,
    compatibility_layout: true,
  },
  umap: '0.6.1',
};
function decode(...rows: unknown[]): ReturnType<typeof decodeProjection> {
  return decodeProjection(
    rows.map((r) => JSON.stringify(r)).join('\n'),
    ['one', 'two'],
    'digest',
    new Map([['one', original]]),
  );
}
it('accepts a stable layout extension', () => {
  expect(decode(original, added, summary)).toEqual([original, added]);
});
it.each([
  [original, summary],
  [added, original, summary],
  [original, original, summary],
  [{ ...original, x: 0 }, added, summary],
  [original, { ...added, anchor: true }, summary],
  [original, { ...added, x: Infinity }, summary],
  [original, { ...added, x: 12.119462013244629 }, summary],
  [original, { ...added, y: 2147483648 }, summary],
  [original, added, { ...summary, inputSha256: 'different' }],
  [original, added, { ...summary, config: { ...summary.config, metric: 'euclidean' } }],
])('rejects inconsistent worker output %#', (...rows) => {
  expect(() => decode(...rows)).toThrow();
});
