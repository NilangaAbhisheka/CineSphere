import { evaluate, EvaluationBatch } from './evaluation.js';

function batch(count = 10, version = 'v1'): EvaluationBatch {
  return {
    algorithmVersion: version,
    batchId: 'batch',
    generatedAt: new Date(0).toISOString(),
    items: Array.from({ length: count }, (_, i) => ({
      rank: i + 1,
      recommendationId: String(i + 1),
      exposed: true,
      personalRating: null,
      watchlisted: false,
      feedback: null,
    })),
  };
}
describe('recommendation evaluation', () => {
  it('uses stored rank, personal rating precedence and the ideal order over the entire list', () => {
    const list = batch(11);
    list.items[0].feedback = 'interested';
    list.items[1].feedback = 'watched_and_loved';
    list.items[1].personalRating = 3;
    list.items[2].personalRating = 8;
    list.items[10].personalRating = 10;
    list.items.reverse();
    const [r] = evaluate([list]).batches;
    expect(r).toMatchObject({
      precisionAt10: 0.2,
      judged: 4,
      judgedAt10: 3,
      ratings: 3,
      meanPersonalRating: 7,
    });
    expect(r.ndcgAt10).toBeCloseTo((3 + 3 / 2) / (7 + 3 / Math.log2(3) + 3 / 2), 10);
  });
  it('separates neutral prior viewing, missing evidence, negative judgments and short lists', () => {
    expect(evaluate([])).toEqual({ batches: [], versions: [] });
    const list = batch();
    list.items[0].feedback = 'already_watched';
    expect(evaluate([list]).versions[0]).toMatchObject({
      precisionAt10: null,
      ndcgAt10: null,
      acceptanceRate: null,
      judged: 0,
      meanPersonalRating: null,
    });
    list.items[1].feedback = 'not_my_type';
    expect(evaluate([list]).batches[0]).toMatchObject({
      precisionAt10: 0,
      ndcgAt10: null,
      acceptanceRate: 0,
    });
    const short = batch(1);
    short.items[0].feedback = 'watched_and_loved';
    expect(evaluate([short]).batches[0]).toMatchObject({
      precisionAt10: null,
      ndcgAt10: null,
      acceptanceRate: 1,
    });
  });
  it('compares versions with list means for rankings and pooled event rates', () => {
    const a = batch(),
      b = batch(),
      c = batch(0, 'v2');
    a.items[0].feedback = 'watched_and_loved';
    a.items[0].watchlisted = true;
    b.items[0].feedback = 'not_interested';
    b.items[1].feedback = 'watched_and_disappointed';
    b.items[2].exposed = false;
    const { versions } = evaluate([a, b, c]);
    expect(versions[0]).toMatchObject({
      algorithmVersion: 'v1',
      batches: 2,
      precisionBatches: 2,
      precisionAt10: 0.05,
      ndcgBatches: 1,
      ndcgAt10: 1,
      acceptanceRate: 1 / 3,
      watchlistConversionRate: 1 / 19,
    });
    expect(versions[1]).toMatchObject({
      algorithmVersion: 'v2',
      watchlistConversionRate: null,
      precisionBatches: 0,
    });
  });
});
