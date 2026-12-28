import {
  assertCatalogueTransitions,
  CatalogueState,
  canonicalConstraint,
} from './provenance-rehearsal.js';

describe('Gate D independent catalogue oracle', () => {
  it('recognizes only equivalent unbounded varchar-literal array casts', () => {
    const original =
      "CHECK (status = ANY ((ARRAY['A'::character varying, 'B'::character varying])::text[]))";
    const restored =
      "CHECK (status = ANY (ARRAY[('A'::character varying)::text, ('B'::character varying)::text]))";
    expect(canonicalConstraint(original)).toBe(canonicalConstraint(restored));
    expect(canonicalConstraint(original)).not.toBe(
      canonicalConstraint(restored.replace("'B'", "'C'")),
    );
    expect(canonicalConstraint(original)).not.toBe(
      canonicalConstraint(restored.replace(' = ', ' <> ')),
    );
    const bounded = "CHECK (x = ANY ((ARRAY['ABC'::character varying(2)])::text[]))";
    expect(canonicalConstraint(bounded)).toBe(bounded);
    expect(canonicalConstraint(original.replace("'A'", "'A::character varying'"))).toBe(
      canonicalConstraint(restored.replace("'A'", "'A::character varying'")),
    );
  });
  const original: CatalogueState = {
    media: 'MOVIE',
    id: 'one',
    tmdbId: 11,
    provenance: 'UNKNOWN',
    revision: 0,
    stableHash: 'unchanged',
    fullHash: 'before',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
  it('accepts exactly one approved promotion with stable unrelated fields', () => {
    expect(() =>
      assertCatalogueTransitions(
        [original],
        [{ ...original, provenance: 'TMDB', revision: 1, fullHash: 'after' }],
        new Set(['MOVIE:one']),
        1,
      ),
    ).not.toThrow();
  });
  it.each(['insert', 'unrelated field', 'repeated promotion', 'excluded modification'])(
    'rejects %s',
    (reason) => {
      const after = { ...original, provenance: 'TMDB', revision: 1, fullHash: 'after' };
      if (reason === 'unrelated field') after.stableHash = 'changed';
      if (reason === 'repeated promotion') after.revision = 2;
      const rows = reason === 'insert' ? [after, { ...after, id: 'new' }] : [after];
      expect(() =>
        assertCatalogueTransitions(
          [original],
          rows,
          new Set(reason === 'excluded modification' ? [] : ['MOVIE:one']),
          1,
        ),
      ).toThrow(/Catalogue|catalogue|Unexpected/);
    },
  );
});
