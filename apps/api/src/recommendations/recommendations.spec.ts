import { randomUUID } from 'node:crypto';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../database/prisma.service.js';
import type { VectorRepository } from '../database/vector.repository.js';
import type { SingleUserBootstrap } from '../database/single-user-bootstrap.js';
import type { ScoringService } from '../library/scoring.service.js';
import type { PipelineTrackingService } from '../observability/pipeline-tracking.service.js';
import {
  GenerateRecommendationsDto,
  FeedbackDto,
  ImpressionDto,
  RecommendationPreferenceDto,
} from './recommendations.dto.js';
import { RecommendationsService } from './recommendations.service.js';

const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
describe('recommendation request validation', () => {
  it.each([
    { eventId: 'bad', feedbackType: 'interested' },
    { eventId: randomUUID(), feedbackType: 'unknown' },
    { eventId: randomUUID(), feedbackType: 'interested', userId: randomUUID() },
  ])('rejects invalid feedback %#', async (body) => {
    await expect(
      pipe.transform(body, { type: 'body', metatype: FeedbackDto }),
    ).rejects.toMatchObject({ status: 400 });
  });
  it.each([
    { limit: 0 },
    { limit: 51 },
    { limit: 2.5 },
    { limit: null },
    { mood: 'other' },
    { diversityMode: 'other' },
    { diversityMode: null },
    { category: null },
    { category: 'unknown' },
    { userId: 'other' },
    { score: 1 },
  ])('rejects invalid generation input %#', async (body) => {
    await expect(
      pipe.transform(body, { type: 'body', metatype: GenerateRecommendationsDto }),
    ).rejects.toMatchObject({ status: 400 });
  });
  it.each([
    {},
    { diversityMode: null },
    { diversityMode: 'familiar' },
    { diversityMode: 'balanced', userId: 'other' },
  ])('rejects invalid preference %#', async (body) => {
    await expect(
      pipe.transform(body, { type: 'body', metatype: RecommendationPreferenceDto }),
    ).rejects.toMatchObject({ status: 400 });
  });
  it.each([
    { position: 1 },
    { position: 0, eventId: randomUUID() },
    { position: 1, eventId: randomUUID(), shownAt: 'yesterday' },
  ])('rejects invalid display input %#', async (body) => {
    await expect(
      pipe.transform(body, { type: 'body', metatype: ImpressionDto }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

function setup(hosted = false) {
  const userId = randomUUID();
  const config = new ConfigService({
    HOSTED_MODE: String(hosted),
    RECOMMENDATION_WEIGHTS: '{"S":1,"P":0,"M":0,"Q":0,"N":0}',
  });
  const tracker = {
    startRun: jest.fn().mockResolvedValue(randomUUID()),
    failRun: jest.fn(),
    completeRun: jest.fn(),
  };
  const batch = { findFirst: jest.fn(), create: jest.fn() };
  const tx = {
    recommendationBatch: batch,
    userLibraryEntry: { findFirst: jest.fn() },
    recommendationFeedback: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const db = {
    systemConfig: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn() },
    recommendationBatch: batch,
    recommendationRecord: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn() },
    recommendationImpression: { createMany: jest.fn(), findFirst: jest.fn() },
    recommendationFeedback: { createMany: jest.fn(), findFirst: jest.fn() },
    $transaction: jest.fn((run: (client: typeof tx) => Promise<unknown>) => run(tx)),
  };
  const rank = jest.fn();
  const currentMedia = jest.fn();
  const service = new RecommendationsService(
    db as unknown as PrismaService,
    { getUserId: () => userId } as SingleUserBootstrap,
    { rank } as unknown as ScoringService,
    { embeddings: { currentMedia } } as unknown as VectorRepository,
    tracker as unknown as PipelineTrackingService,
    config,
  );
  return { userId, service, rank, tracker, batch, db, tx, currentMedia };
}

describe('personal recommendation publication', () => {
  it('prevents hosted access before any personal query or run', async () => {
    const { service, db, tracker } = setup(true);
    await expect(service.history()).rejects.toMatchObject({ status: 403 });
    await expect(service.current()).rejects.toMatchObject({ status: 403 });
    await expect(service.evaluation()).rejects.toMatchObject({ status: 403 });
    expect(db.$transaction).not.toHaveBeenCalled();
    await expect(
      service.feedback(randomUUID(), { eventId: randomUUID(), feedbackType: 'interested' }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(service.preference()).rejects.toMatchObject({ status: 403 });
    await expect(service.savePreference({ diversityMode: 'safe' })).rejects.toMatchObject({
      status: 403,
    });
    expect(db.systemConfig.findUnique).not.toHaveBeenCalled();
    expect(db.systemConfig.upsert).not.toHaveBeenCalled();
    await expect(service.generate({})).rejects.toMatchObject({ status: 403 });
    await expect(
      service.impression(randomUUID(), { eventId: randomUUID(), position: 1 }),
    ).rejects.toMatchObject({ status: 403 });
    expect(db.recommendationBatch.findFirst).not.toHaveBeenCalled();
    expect(db.recommendationRecord.findFirst).not.toHaveBeenCalled();
    expect(tracker.startRun).not.toHaveBeenCalled();
  });
  it('keeps overrides temporary and returns the historical mode regardless of current settings', async () => {
    const { service, db, rank, tracker, batch } = setup();
    db.systemConfig.findUnique.mockResolvedValue({ value: 'experimental' });
    rank.mockResolvedValue({ status: 'READY', evaluated: 12, candidates: [] });
    batch.create.mockImplementation(({ data }) => ({
      ...data,
      id: randomUUID(),
      generatedAt: new Date(),
      records: [],
    }));
    const empty = await service.generate({ category: 'hidden_gems' });
    expect(empty).toMatchObject({
      category: 'hidden_gems',
      diversityMode: 'experimental',
      algorithmVersion: 'discovery-v1',
      items: [],
    });
    expect(rank).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'hidden_gems',
        diversity: { mode: 'experimental', limit: 10 },
      }),
    );
    expect(tracker.completeRun).toHaveBeenCalledWith(
      expect.any(String),
      { recordsRead: 12, recordsInserted: 0, recordsSkipped: 12 },
      expect.anything(),
    );
    expect(await service.generate({ diversityMode: 'safe' })).toMatchObject({
      diversityMode: 'safe',
      category: null,
    });
    expect(db.systemConfig.upsert).not.toHaveBeenCalled();
    expect(await service.preference()).toEqual({ diversityMode: 'experimental' });
    batch.findFirst.mockResolvedValue({
      id: randomUUID(),
      algorithmVersion: 'baseline-v1',
      source: 'content_based',
      generatedAt: new Date(),
      status: 'READY',
      diversityMode: 'balanced',
      records: [],
    });
    expect(await service.current()).toMatchObject({
      algorithmVersion: 'baseline-v1',
      category: null,
      diversityMode: 'balanced',
    });
  });
  it('fails closed for corrupt saved settings before starting a run', async () => {
    const { service, db, tracker } = setup();
    db.systemConfig.findUnique.mockResolvedValue({ value: 'corrupt' });
    await expect(service.generate({})).rejects.toMatchObject({ status: 503 });
    expect(tracker.startRun).not.toHaveBeenCalled();
  });
  it.each(['safe', 'balanced', 'experimental'] as const)(
    'saves the requested %s policy even for a cold start',
    async (diversityMode) => {
      const { service, rank, batch } = setup();
      rank.mockResolvedValue({ status: 'NO_POSITIVE_PROFILE', candidates: [] });
      batch.create.mockImplementation(({ data }) => ({
        ...data,
        id: randomUUID(),
        generatedAt: new Date(),
        records: [],
      }));
      const result = await service.generate({ diversityMode });
      expect(rank).toHaveBeenCalledWith(
        expect.objectContaining({ diversity: { mode: diversityMode, limit: 10 } }),
      );
      expect(batch.create.mock.calls[0][0].data).toMatchObject({
        algorithmVersion: 'diversity-v1',
        diversityMode,
        weights: { S: 1, P: 0, M: 0, Q: 0, N: 0 },
      });
      expect(result.algorithmVersion).toBe('diversity-v1');
    },
  );
  it('reads only the latest owner snapshot, without generating or logging impressions', async () => {
    const { service, db, rank, userId } = setup();
    expect(await service.current()).toEqual({ status: 'NOT_GENERATED', items: [] });
    expect(db.recommendationBatch.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId },
        orderBy: [{ generatedAt: 'desc' }, { id: 'desc' }],
      }),
    );
    expect(rank).not.toHaveBeenCalled();
    expect(db.recommendationImpression.createMany).not.toHaveBeenCalled();
  });
  it('publishes an explicit cold start, rejects overlap and completes telemetry within the transaction', async () => {
    const { service, rank, batch, tracker, tx } = setup();
    rank.mockResolvedValue({ status: 'NO_POSITIVE_PROFILE', candidates: [] });
    batch.create.mockResolvedValue({
      id: randomUUID(),
      status: 'NO_POSITIVE_PROFILE',
      diversityMode: 'balanced',
      generatedAt: new Date(),
      records: [],
    });
    const pending = service.generate({});
    await expect(service.generate({})).rejects.toMatchObject({ status: 409 });
    expect(await pending).toMatchObject({ status: 'NO_POSITIVE_PROFILE', items: [] });
    expect(tracker.completeRun).toHaveBeenCalledWith(
      expect.any(String),
      { recordsRead: 0, recordsInserted: 0, recordsSkipped: 0 },
      tx,
    );
  });
  it('forwards recent titles, limits stored ranks and keeps personal data out of counters', async () => {
    const { service, db, rank, batch, currentMedia, tracker, tx } = setup();
    const title = {
      mediaType: 'TV',
      mediaId: randomUUID(),
      embeddingId: randomUUID(),
      contentHash: 'hash',
      metadataRevision: 3,
    };
    const score = {
      semanticSimilarity: 0.7,
      preferenceMatch: 0.5,
      moodMatch: 1,
      qualitySignal: 0.4,
      noveltyScore: 0,
      totalScore: 0.7,
    };
    db.recommendationRecord.findMany.mockResolvedValue([
      { movieId: null, tvShowId: title.mediaId },
    ]);
    rank.mockResolvedValue({
      status: 'READY',
      evaluated: 2,
      candidates: [
        { title, score },
        { title, score },
      ],
    });
    currentMedia.mockResolvedValue([{ title, displayTitle: 'Example', posterPath: null }]);
    batch.create.mockImplementation(({ data }) => ({
      ...data,
      id: randomUUID(),
      diversityMode: 'balanced',
      generatedAt: new Date(),
      records: data.records.createMany.data.map((row: object) => ({ ...row, feedback: [] })),
    }));
    const result = await service.generate({ limit: 1, mood: 'light' });
    expect(rank).toHaveBeenCalledWith({
      diversity: { mode: 'balanced', limit: 1 },
      mood: 'light',
      recentRecommendations: [{ mediaType: 'TV', mediaId: title.mediaId }],
    });
    expect(result.items).toHaveLength(1);
    expect(result.items[0].explanation?.factors[0]).toEqual({
      label: 'Similarity to your favourites',
      contribution: 0.7,
    });
    batch.findFirst.mockResolvedValue({
      ...result,
      source: 'content_based',
      generatedAt: new Date(),
      weights: { S: 0, P: 0, M: 0, Q: 1, N: 0 },
      records: [
        {
          ...score,
          totalScore: 0.4,
          reason: 'Historical reason',
          feedback: [],
          tvShowId: title.mediaId,
        },
      ],
    });
    expect(await service.current()).toMatchObject({
      items: [
        {
          reason: 'Historical reason',
          explanation: { summary: expect.stringContaining('Catalogue quality') },
        },
      ],
    });
    expect(result.items[0]).toMatchObject({
      rank: 1,
      score,
      mediaType: 'tv',
      title: 'Example',
      reason: expect.stringContaining('Similarity'),
    });
    expect(tracker.completeRun).toHaveBeenCalledWith(
      expect.any(String),
      { recordsRead: 2, recordsInserted: 1, recordsSkipped: 1 },
      tx,
    );
    tx.recommendationFeedback.findMany.mockResolvedValueOnce([
      {
        recommendation: { movieId: null, tvShowId: title.mediaId },
        feedbackType: 'not_interested',
      },
    ]);
    await expect(service.generate({})).rejects.toMatchObject({ status: 409 });
    tx.userLibraryEntry.findFirst.mockResolvedValue({ id: 'added' });
    await expect(service.generate({})).rejects.toMatchObject({ status: 409 });
    expect(batch.create).toHaveBeenCalledTimes(1);
  });
  it('records the ranking transaction error without private query details', async () => {
    const { service, rank, tracker, batch } = setup();
    rank.mockRejectedValue(Object.assign(new Error('private details'), { code: 'P2028' }));
    await expect(service.generate({})).rejects.toThrow(/^Recommendation generation unavailable$/);
    expect(tracker.failRun).toHaveBeenCalledWith(expect.any(String), {
      errorCode: 'RECOMMENDATION_TRANSACTION_P2028',
      metadata: { failurePhase: 'ranking' },
    });
    expect(batch.create).not.toHaveBeenCalled();
  });
  it('sanitizes errors and releases the overlap guard after failure', async () => {
    const { service, rank, tracker, batch } = setup();
    rank.mockRejectedValue(new Error('private details'));
    await expect(service.generate({})).rejects.toThrow(/^Recommendation generation unavailable$/);
    await expect(service.generate({})).rejects.toMatchObject({ status: 503 });
    expect(tracker.failRun).toHaveBeenCalledTimes(2);
    expect(batch.create).not.toHaveBeenCalled();
  });
  it('refuses missing records and sanitizes feedback storage errors', async () => {
    const { service, db } = setup();
    const id = randomUUID(),
      input = { eventId: randomUUID(), feedbackType: 'interested' as const };
    await expect(service.feedback(id, input)).rejects.toMatchObject({ status: 404 });
    expect(db.recommendationFeedback.createMany).not.toHaveBeenCalled();
    db.recommendationRecord.findFirst.mockResolvedValue({ id });
    db.recommendationFeedback.createMany.mockRejectedValue(new Error('private'));
    await expect(service.feedback(id, input)).rejects.toThrow(
      /^Recommendation feedback unavailable$/,
    );
  });
  it('sanitizes evaluation failures without starting generation', async () => {
    const { service, db, tracker } = setup();
    db.$transaction.mockRejectedValueOnce(new Error('private'));
    await expect(service.evaluation()).rejects.toThrow(/^Recommendation evaluation unavailable$/);
    expect(tracker.startRun).not.toHaveBeenCalled();
  });
  it('requires ownership and allows only identical impression retries', async () => {
    const { service, db, userId } = setup();
    const id = randomUUID(),
      eventId = randomUUID();
    await expect(service.impression(id, { eventId, position: 1 })).rejects.toMatchObject({
      status: 404,
    });
    expect(db.recommendationRecord.findFirst).toHaveBeenCalledWith({
      where: { id, batch: { userId } },
      select: { id: true },
    });
    expect(db.recommendationImpression.createMany).not.toHaveBeenCalled();
    db.recommendationRecord.findFirst.mockResolvedValue({ id });
    db.recommendationImpression.createMany.mockResolvedValue({ count: 0 });
    db.recommendationImpression.findFirst.mockResolvedValueOnce({ id: eventId });
    await service.impression(id, { eventId, position: 1 });
    expect(db.recommendationImpression.findFirst).toHaveBeenCalledWith({
      where: { id: eventId, recommendationId: id, position: 1 },
      select: { id: true },
    });
    await expect(service.impression(id, { eventId, position: 2 })).rejects.toMatchObject({
      status: 409,
    });
  });
});
