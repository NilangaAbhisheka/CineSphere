import { ConfigService } from '@nestjs/config';
import type { CurrentMedia } from '../database/vector-embedding.repository.js';
import type { VectorRepository } from '../database/vector.repository.js';
import type { SingleUserBootstrap } from '../database/single-user-bootstrap.js';
import { AttributePreferences, scoreCandidate, scoringWeights } from './baseline-scoring.js';
import type { CandidateService } from './candidate.service.js';
import { ScoringService } from './scoring.service.js';

const now = new Date('2026-01-01T00:00:00Z');
const item: CurrentMedia = {
  displayTitle: 'Example',
  posterPath: null,
  title: {
    mediaId: 'movie',
    mediaType: 'MOVIE',
    embeddingId: 'vector',
    metadataRevision: 0,
    contentHash: 'hash',
  },
  genres: ['Comedy'],
  keywords: ['coming of age'],
  voteAverage: 8,
  voteCount: 100,
  popularity: 50,
  released: now,
};
const defaults = scoringWeights();

describe('baseline scoring', () => {
  it('reproduces the five-term formula and retains every component', () => {
    const preferences = new AttributePreferences();
    preferences.add(item, 10);
    const score = scoreCandidate(item, 0.8, 0.25, preferences, defaults, now, 'light');
    expect(score).toEqual({
      semanticSimilarity: 0.8,
      preferenceMatch: 0.75,
      moodMatch: 1,
      qualitySignal: 0.4,
      noveltyScore: 0.75,
      totalScore: expect.closeTo(0.7825, 12),
    });
  });

  it('keeps positive and negative evidence separate and treats explicit neutral ratings as neutral', () => {
    const preferences = new AttributePreferences();
    for (const rating of [4.5, 5, 6.5]) preferences.add(item, rating);
    expect(preferences.match(item)).toBe(0.5);
    preferences.add({ ...item, genres: [' comedy ', 'COMEDY'], keywords: [] }, 10);
    expect(preferences.match(item)).toBe(0.625);
    preferences.add({ genres: [], keywords: ['coming of age'] }, 1);
    expect(preferences.match(item)).toBe(0.5);
    expect(preferences.match({ genres: [], keywords: item.keywords })).toBe(0.25);
    expect(preferences.match({ genres: [], keywords: ['comedy'] })).toBe(0.5);
  });

  it('uses neutral missing evidence, clamps opposing vectors and handles sparse metadata', () => {
    const missing = { ...item, genres: [], keywords: [], popularity: null };
    const score = scoreCandidate(
      missing,
      -0.9,
      null,
      new AttributePreferences(),
      defaults,
      now,
      'tense',
    );
    expect(score).toMatchObject({
      semanticSimilarity: 0,
      preferenceMatch: 0.5,
      moodMatch: 0.5,
      qualitySignal: 0.5,
      noveltyScore: 0.5,
    });
    expect(
      scoreCandidate(item, 1, -1, new AttributePreferences(), defaults, now).noveltyScore,
    ).toBe(1);
  });

  it('matches explicit moods by genre or keyword and discounts older releases', () => {
    const past = { ...item, released: new Date('2025-01-01T00:00:00Z') };
    const preferences = new AttributePreferences();
    expect(scoreCandidate(past, 1, 1, preferences, defaults, now, 'reflective')).toMatchObject({
      moodMatch: 1,
      qualitySignal: expect.closeTo(0.38),
      noveltyScore: 0,
    });
    expect(scoreCandidate(item, 1, 0, preferences, defaults, now, 'tense').moodMatch).toBe(0);
    expect(scoreCandidate(item, 1, 0, preferences, defaults, now).moodMatch).toBe(0.5);
  });

  it('accepts a pure semantic configuration and rejects non-finite signals', () => {
    const semantic = scoringWeights('{"S":1,"P":0,"M":0,"Q":0,"N":0}');
    expect(
      scoreCandidate(item, 0.25, 1, new AttributePreferences(), semantic, now).totalScore,
    ).toBe(0.25);
    expect(() => scoreCandidate(item, NaN, 0, new AttributePreferences(), semantic, now)).toThrow(
      'INVALID_SCORING_INPUT',
    );
  });
  it.each([
    '',
    'null',
    '{}',
    '{"S":"1","P":0,"M":0,"Q":0,"N":0}',
    '{"S":1,"P":1,"M":0,"Q":0,"N":0}',
    '{"S":1,"P":-1,"M":1,"Q":0,"N":0}',
    '{"S":1,"P":0,"M":0,"Q":0,"N":0,"X":0}',
  ])('rejects invalid weights %#', (raw) => {
    expect(() => scoringWeights(raw)).toThrow('INVALID_RECOMMENDATION_WEIGHTS');
  });
  it.each(['NO_POSITIVE_PROFILE', 'READY'])(
    'preserves empty %s results without reading context',
    async (status) => {
      const result = { status, candidates: [] };
      const scoring = new ScoringService(
        { generate: async () => result } as unknown as CandidateService,
        {} as VectorRepository,
        {} as SingleUserBootstrap,
        new ConfigService({ RECOMMENDATION_WEIGHTS: '{"S":1,"P":0,"M":0,"Q":0,"N":0}' }),
      );
      expect(await scoring.rank()).toEqual(
        status === 'READY' ? { ...result, evaluated: 0 } : result,
      );
    },
  );
});
