import {
  reconcileEmbeddings,
  ExpectedEmbedding,
  StoredEmbedding,
} from './embedding-reconciliation.js';

const expected: ExpectedEmbedding = {
  mediaId: 'fixture',
  mediaType: 'MOVIE',
  sourceRevision: 3,
  contentHash: 'a'.repeat(64),
  modelName: 'sentence-transformers/all-mpnet-base-v2',
  modelVersion: '9a3225965996d404b775526de6dbfe85d3368642',
  runId: 'run',
  vector: [1, ...new Array<number>(767).fill(0)],
  stale: false,
};
const stored: StoredEmbedding = {
  ...expected,
  provenance: 'TMDB',
  dimensions: 768,
  lifecycle: 'ACTIVE',
  status: 'COMPLETED',
};

it('independently matches all expected properties', () =>
  expect(reconcileEmbeddings([expected], [stored])).toMatchObject({
    matched: 1,
    passed: true,
    missing: 0,
    unexpected: 0,
  }));
it.each<{ change: Partial<StoredEmbedding>; counter: string }>([
  { change: { dimensions: 3 }, counter: 'invalidDimensions' },
  { change: { vector: [NaN, ...new Array<number>(767).fill(0)] }, counter: 'nonFinite' },
  { change: { vector: new Array<number>(768).fill(0) }, counter: 'normalizationFailures' },
  { change: { modelVersion: 'wrong' }, counter: 'modelMismatches' },
  { change: { sourceRevision: 4 }, counter: 'sourceRevisionMismatches' },
  { change: { contentHash: 'wrong' }, counter: 'inputHashMismatches' },
  { change: { stale: true }, counter: 'currentnessMismatches' },
  { change: { provenance: 'UNKNOWN' }, counter: 'provenanceMismatches' },
  { change: { runId: 'wrong' }, counter: 'runMismatches' },
  { change: { vector: [0, 1, ...new Array<number>(766).fill(0)] }, counter: 'vectorMismatches' },
])('detects $counter', ({ change, counter }) =>
  expect(reconcileEmbeddings([expected], [{ ...stored, ...change }])).toMatchObject({
    [counter]: 1,
    passed: false,
  }),
);
it('reports missing, unexpected and duplicated rows', () => {
  expect(reconcileEmbeddings([expected], [])).toMatchObject({ missing: 1, passed: false });
  expect(reconcileEmbeddings([], [stored])).toMatchObject({ unexpected: 1, passed: false });
  expect(reconcileEmbeddings([expected], [stored, stored])).toMatchObject({
    duplicates: 1,
    passed: false,
  });
});
it('audits historical payloads alongside a replacement active vector', () => {
  const previous: ExpectedEmbedding = {
    ...expected,
    embeddingId: 'old',
    lifecycle: 'HISTORICAL',
    stale: true,
  };
  const current: ExpectedEmbedding = { ...expected, embeddingId: 'new', lifecycle: 'ACTIVE' };
  const history = { ...stored, embeddingId: 'old', lifecycle: 'HISTORICAL', stale: true };
  expect(
    reconcileEmbeddings([previous, current], [history, { ...stored, embeddingId: 'new' }]),
  ).toMatchObject({ matched: 2, passed: true });
  expect(
    reconcileEmbeddings(
      [previous, current],
      [
        { ...history, vector: [0, 1, ...new Array<number>(766).fill(0)] },
        { ...stored, embeddingId: 'new' },
      ],
    ),
  ).toMatchObject({ vectorMismatches: 1, passed: false });
});
it.each(
  [
    new Array<number>(768),
    [NaN, ...new Array<number>(767).fill(0)],
    [],
    new Array<number>(768).fill(0),
  ].map((vector) => ({ vector })),
)('refuses an invalid oracle vector', ({ vector }) => {
  expect(() => reconcileEmbeddings([{ ...expected, vector }], [stored])).toThrow(
    'INVALID_EXPECTED_VECTOR',
  );
});
it('rejects duplicate active vectors even when their row IDs differ', () => {
  expect(() =>
    reconcileEmbeddings(
      [
        { ...expected, embeddingId: 'a' },
        { ...expected, embeddingId: 'b' },
      ],
      [],
    ),
  ).toThrow('DUPLICATE_EXPECTED_ACTIVE');
  expect(
    reconcileEmbeddings(
      [{ ...expected, embeddingId: 'a' }],
      [
        { ...stored, embeddingId: 'a' },
        { ...stored, embeddingId: 'b' },
      ],
    ),
  ).toMatchObject({ duplicates: 1, passed: false });
});
