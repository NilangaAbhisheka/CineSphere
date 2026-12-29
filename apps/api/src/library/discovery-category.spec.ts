import { discoveryCategory } from './discovery-category.js';

const gem = { voteAverage: 7, voteCount: 100, popularity: 49 };
const strong = { semanticSimilarity: 0.6, preferenceMatch: 0.7, noveltyScore: 0.5 };
const adjacent = { ...strong, semanticSimilarity: 0.35, noveltyScore: 0.4 };

describe('discovery categories', () => {
  it('gives a well-supported hidden gem priority at both overlap boundaries', () => {
    expect(discoveryCategory(gem, strong)).toBe('hidden_gems');
    expect(discoveryCategory(gem, adjacent)).toBe('hidden_gems');
    expect(discoveryCategory({ ...gem, popularity: 50 }, strong)).toBe('similar_to_favourites');
    expect(discoveryCategory({ ...gem, voteCount: 99 }, adjacent)).toBe('unexpected_discoveries');
  });
  it.each([
    { voteAverage: null },
    { voteAverage: 6.99 },
    { voteCount: null },
    { popularity: null },
    { popularity: -1 },
  ])('requires evidence of quality and low popularity %#', (partial) => {
    expect(discoveryCategory({ ...gem, ...partial }, strong)).toBe('similar_to_favourites');
  });
  it('requires positive attribute support and avoids unrelated or repeated surprises', () => {
    const known = { ...gem, popularity: 80 };
    expect(discoveryCategory(known, adjacent)).toBe('unexpected_discoveries');
    expect(discoveryCategory(known, { ...adjacent, preferenceMatch: 0.5 })).toBeNull();
    expect(discoveryCategory(known, { ...adjacent, noveltyScore: 0 })).toBeNull();
    expect(discoveryCategory(gem, { ...strong, semanticSimilarity: 0.34 })).toBeNull();
  });
});
