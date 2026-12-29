import { explain, savedWeights } from './explanation.js';

const scores = {
  semanticSimilarity: 0.9,
  preferenceMatch: 0.8,
  moodMatch: 1,
  qualitySignal: 0.6,
  noveltyScore: 0.5,
  totalScore: 0.8,
};
const weights = { S: 0.1, P: 0.5, M: 0.2, Q: 0.1, N: 0.1 };

describe('recommendation explanations', () => {
  it('orders actual weighted points, independent of raw scores and current settings', () => {
    const { summary, factors } = explain(scores, weights);
    expect(summary).toContain('Genre and keyword preferences contributed the most');
    expect(summary).toContain('Mood match came next');
    expect(factors.map((f) => f.contribution)).toEqual([
      0.4,
      0.2,
      expect.closeTo(0.09, 12),
      0.06,
      0.05,
    ]);
    expect(factors.reduce((sum, f) => sum + f.contribution, 0)).toBeCloseTo(0.8, 12);
  });
  it('reports ties in stable order and avoids claiming neutral values are matches', () => {
    const r = explain(
      { ...scores, preferenceMatch: 0.5, moodMatch: 0.5 },
      { S: 0, P: 0.5, M: 0.5, Q: 0, N: 0 },
    );
    expect(r.summary).toContain('Neutral genre and keyword score and Neutral mood score tied');
    expect(r.factors.slice(0, 2).map((f) => f.contribution)).toEqual([0.25, 0.25]);
  });
  it('does not invent a leading factor when all contributions vanish', () => {
    expect(
      explain({ ...scores, semanticSimilarity: 0 }, { S: 1, P: 0, M: 0, Q: 0, N: 0 }).summary,
    ).toContain('No scoring factor');
  });
  it('never substitutes defaults for missing or malformed stored weights', () => {
    expect(savedWeights(weights)).toEqual(weights);
    for (const bad of [undefined, null, {}, 'invalid', { ...weights, S: 1 }])
      expect(savedWeights(bad)).toBeNull();
  });
});
