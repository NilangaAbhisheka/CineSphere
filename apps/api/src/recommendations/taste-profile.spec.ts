import { TasteEvolutionService } from './taste-evolution.service.js';
import { ConfigService } from '@nestjs/config';
import { SingleUserBootstrap } from '../database/single-user-bootstrap.js';
import { PrismaService } from '../database/prisma.service.js';
import { buildTasteProfile, TasteInput } from './taste-profile.js';
import { TasteProfileService } from './taste-profile.service.js';

const now = new Date(0);
const title = (rating: number | null, genres = ['Drama'], keywords: string[] = []): TasteInput => ({
  rating,
  genres,
  keywords,
});
describe('taste-v1', () => {
  it('keeps evidence separate on both sides and orders by share, support and label', () => {
    const rows = [
      title(7, ['Comedy', 'Drama']),
      title(10, ['Action', 'Thriller', 'Drama']),
      title(4),
      title(1, ['Comedy']),
      title(6.5),
      title(4.5),
      title(null),
    ];
    const result = buildTasteProfile(rows, now);
    expect(result).toEqual(buildTasteProfile([...rows].reverse(), now));
    expect(result).toMatchObject({
      positiveTitles: 2,
      negativeTitles: 2,
      neutralTitles: 3,
      classifiedTitles: 4,
      confidenceScore: 4 / 9,
    });
    expect(result.dimensions.genres.positive.map((s) => s.label)).toEqual([
      'Drama',
      'Action',
      'Thriller',
      'Comedy',
    ]);
    expect(result.dimensions.genres.positive[0]).toEqual({
      label: 'Drama',
      weight: 1,
      titles: 2,
      confidence: 2 / 7,
    });
    expect(result.dimensions.genres.negative.map((s) => [s.label, s.weight])).toEqual([
      ['Comedy', 10 / 17],
      ['Drama', 7 / 17],
    ]);
  });
  it('counts aliases once per title across all six dimensions', () => {
    const profile = buildTasteProfile(
      [
        title(
          9,
          ['Drama', ' DRAMA '],
          [
            'friendship',
            'best friend',
            'flashback',
            'dark comedy',
            'anti-hero',
            'coming-of-age',
            'coming of age',
          ],
        ),
      ],
      now,
    );
    expect(
      Object.values(profile.dimensions).map((g) => g.positive.map((s) => [s.label, s.titles])),
    ).toEqual(
      [
        'Drama',
        'Friendship',
        'Nonlinear storytelling',
        'Darkly comic',
        'Antiheroes',
        'Coming of age',
      ].map((name) => [[name, 1]]),
    );
  });
  it('does not infer tone or character types from genre or partial keyword matches', () => {
    const result = buildTasteProfile(
      [title(8, ['Comedy'], ['not a detective', 'dark comedy club'])],
      now,
    );
    expect(result.dimensions.tones.positive).toEqual([]);
    expect(result.dimensions.characterTypes.positive).toEqual([]);
  });
  it('returns explicit zero coverage for absent, neutral or unclassified evidence', () => {
    for (const rows of [[], [title(5)], [title(10, [], ['unmapped'])]]) {
      const profile = buildTasteProfile(rows, now);
      expect(profile.confidenceScore).toBe(0);
      expect(
        Object.values(profile.dimensions).every((g) => !g.positive.length && !g.negative.length),
      ).toBe(true);
    }
  });
  it('blocks hosted access before reading data and sanitizes failures', async () => {
    const db = { $transaction: jest.fn().mockRejectedValue(new Error('private')) };
    const service = (mode: string) =>
      new TasteProfileService(
        db as unknown as PrismaService,
        { getUserId: () => 'owner' } as SingleUserBootstrap,
        new ConfigService({ HOSTED_MODE: mode }),
      );
    await expect(service('true').current()).rejects.toMatchObject({ status: 403 });
    expect(db.$transaction).not.toHaveBeenCalled();
    await expect(service('false').current()).rejects.toThrow(/^Taste profile unavailable$/);
  });
});

it('never captures by default or in hosted mode and refuses hosted history', async () => {
  const getUserId = jest.fn();
  const service = (mode: string, enabled?: string) =>
    new TasteEvolutionService(
      {} as PrismaService,
      { getUserId } as unknown as SingleUserBootstrap,
      new ConfigService({ HOSTED_MODE: mode, TASTE_SNAPSHOTS_ENABLED: enabled }),
    );
  await service('false', 'false').capture();
  await service('true', 'true').capture();
  await expect(service('true').history()).rejects.toMatchObject({ status: 403 });
  expect(getUserId).not.toHaveBeenCalled();
});
