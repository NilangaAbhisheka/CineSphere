import { diversify, diversityModes, modeWeights } from './diversity.js';
import { scoringWeights } from './baseline-scoring.js';

describe('recommendation diversity', () => {
  const ranked = [1, 0.98, 0.9, 0.7].map((totalScore, index) => ({
    title: { embeddingId: String(index) },
    score: { totalScore },
  }));
  const vectors = new Map([
    ['0', [1, 0]],
    ['1', [2, 0]],
    ['2', [0.5, Math.sqrt(0.75)]],
    ['3', [0, 1]],
  ]);
  it.each([
    ['safe', 50, 1],
    ['balanced', 100, 2],
    ['experimental', 200, 3],
  ] as const)('selects a distinct second title in %s mode', (mode, take, second) => {
    expect(diversityModes[mode].take).toBe(take);
    const result = diversify(ranked, vectors, mode, 2);
    expect(result.slice(0, 2)).toEqual([ranked[0], ranked[second]]);
    expect(new Set(result)).toEqual(new Set(ranked));
    expect(ranked.map((r) => r.score.totalScore)).toEqual([1, 0.98, 0.9, 0.7]);
  });
  it('retains relevance order on ties and compares against every selected title', () => {
    const items = ranked.map((r) => ({ ...r, score: { totalScore: 1 } }));
    expect(diversify(items, vectors, 'balanced', 10)).toEqual([
      items[0],
      items[3],
      items[2],
      items[1],
    ]);
    expect(diversify(items, new Map(), 'safe', 1)).toEqual(items);
    expect(diversify([], new Map(), 'balanced', 10)).toEqual([]);
  });
  it('rejects missing or unusable embeddings', () => {
    expect(() => diversify(ranked, new Map(), 'balanced', 2)).toThrow('STALE_CANDIDATE_POOL');
    expect(() => diversify(ranked, new Map(vectors).set('1', [0, 0]), 'safe', 2)).toThrow(
      'INVALID_CANDIDATE_VECTOR',
    );
  });
  it('keeps balanced weights, respects configured zeros and normalizes each mode', () => {
    const base = scoringWeights(undefined);
    expect(modeWeights(undefined, 'balanced')).toEqual(base);
    expect(modeWeights(undefined, 'safe').S).toBeGreaterThan(base.S);
    expect(modeWeights(undefined, 'experimental').N).toBeGreaterThan(base.N);
    for (const mode of ['safe', 'balanced', 'experimental'] as const) {
      const weights = modeWeights('{"S":0.5,"P":0.25,"M":0,"Q":0,"N":0.25}', mode);
      expect(weights.M).toBe(0);
      expect(weights.Q).toBe(0);
      expect(weights.S + weights.P + weights.N).toBeCloseTo(1);
    }
  });
});
