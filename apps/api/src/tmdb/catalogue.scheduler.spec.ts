import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CatalogueScheduler } from './catalogue.scheduler.js';
import { CatalogueSyncService } from './catalogue-sync.service.js';
import { EmbeddingBatchService } from '../embeddings/embedding-batch.service.js';

describe('CatalogueScheduler', () => {
  let registry: SchedulerRegistry;
  let scheduler: CatalogueScheduler;
  const run = jest.fn();
  const lastDailyStart = jest.fn();
  const runDaily = jest.fn();
  function bootstrap(settings: Record<string, string>): void {
    const config = {
      get: (key: string, fallback?: string) => settings[key] ?? fallback,
    } as unknown as ConfigService;
    scheduler = new CatalogueScheduler(
      config,
      registry,
      {
        run,
        lastDailyStart,
      } as unknown as CatalogueSyncService,
      { runDaily } as unknown as EmbeddingBatchService,
    );
    scheduler.onApplicationBootstrap();
  }
  const enabled = { CATALOGUE_SYNC_ENABLED: 'true', TMDB_READ_ACCESS_TOKEN: 'fixture' };
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-12-31T02:59:59Z') });
    registry = new SchedulerRegistry();
    run.mockReset().mockResolvedValue({ status: 'SUCCEEDED' });
    lastDailyStart.mockReset().mockResolvedValue(null);
    runDaily.mockReset().mockResolvedValue({ deferredAtSelection: 0 });
  });
  afterEach(() => {
    scheduler.onModuleDestroy();
    for (const name of registry.getCronJobs().keys()) registry.deleteCronJob(name);
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it.each([{}, { ...enabled, CINESPHERE_E2E_DATABASE_URL: 'test' }])(
    'leaves disabled and E2E APIs idle',
    (settings) => {
      bootstrap(settings);
      expect(registry.getCronJobs().size).toBe(0);
      expect(lastDailyStart).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
    },
  );
  it('waits for 03:00 UTC on first use before the scheduled time, then runs daily', async () => {
    bootstrap(enabled);
    await jest.advanceTimersByTimeAsync(0);
    expect(run).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledWith('SCHEDULED', 5, 'daily', new Date('2026-12-31T03:00:00Z'));
    await jest.advanceTimersByTimeAsync(86400000);
    expect(run).toHaveBeenCalledTimes(2);
    expect(runDaily).not.toHaveBeenCalled();
  });
  it.each(['SUCCEEDED', 'PARTIAL_SUCCESS', 'FAILED', 'BUSY', 'UP_TO_DATE'])(
    'chains generation only after a committed daily sync (%s)',
    async (status) => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      run.mockResolvedValueOnce({ status, runId: 'daily-id' });
      bootstrap({ ...enabled, CATALOGUE_EMBEDDINGS_ENABLED: 'true' });
      await jest.advanceTimersByTimeAsync(1000);
      if (status === 'SUCCEEDED' || status === 'PARTIAL_SUCCESS') {
        expect(runDaily).toHaveBeenCalledWith('daily-id', expect.any(AbortSignal));
        scheduler.onModuleDestroy();
        expect(runDaily.mock.calls[0][1].aborted).toBe(true);
      } else expect(runDaily).not.toHaveBeenCalled();
    },
  );
  it('keeps the committed sync on worker failure and sanitizes errors', async () => {
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    runDaily.mockRejectedValueOnce(new Error('private path'));
    bootstrap({ ...enabled, CATALOGUE_EMBEDDINGS_ENABLED: 'true' });
    await jest.advanceTimersByTimeAsync(130000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(runDaily).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toContain('private path');
  });
  it.each<[string, string | null, string]>([
    ['2027-01-01T10:00:00Z', null, '2027-01-01T04:30:00Z'],
    ['2027-01-01T04:30:00Z', '2026-12-20T04:30:00Z', '2027-01-01T04:30:00Z'],
    ['2027-01-01T02:00:00Z', '2026-12-30T05:00:00Z', '2026-12-31T04:30:00Z'],
  ])('catches up once for the latest due time on startup at %s', async (now, last, due) => {
    jest.setSystemTime(new Date(now));
    lastDailyStart.mockResolvedValue(last && new Date(last));
    bootstrap({ ...enabled, CATALOGUE_SYNC_UTC: '04:30', CATALOGUE_SYNC_PAGES_PER_FEED: '3' });
    await jest.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith('SCHEDULED', 3, 'daily', new Date(due));
  });
  it.each([
    ['2027-01-01T02:00:00Z', '2026-12-31T03:00:00Z'],
    ['2027-01-01T06:00:00Z', '2027-01-01T04:00:00Z'],
  ])('skips a covered schedule on restart at %s', async (now, last) => {
    jest.setSystemTime(new Date(now));
    lastDailyStart.mockResolvedValue(new Date(last));
    bootstrap(enabled);
    await jest.advanceTimersByTimeAsync(0);
    expect(run).not.toHaveBeenCalled();
  });
  it('rechecks a busy lease once after expiry and skips work completed in the meantime', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.setSystemTime(new Date('2027-01-01T05:00:00Z'));
    run.mockResolvedValueOnce({ status: 'BUSY' });
    bootstrap(enabled);
    await jest.advanceTimersByTimeAsync(120000);
    expect(lastDailyStart).toHaveBeenCalledTimes(1);
    lastDailyStart.mockResolvedValue(new Date('2027-01-01T05:00:00Z'));
    await jest.advanceTimersByTimeAsync(5000);
    expect(lastDailyStart).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledTimes(1);
  });
  it('recovers from unavailable startup history without blocking bootstrap or logging details', async () => {
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.setSystemTime(new Date('2027-01-01T05:00:00Z'));
    lastDailyStart.mockRejectedValueOnce(new Error('private error'));
    bootstrap(enabled);
    await jest.advanceTimersByTimeAsync(125000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain('private error');
  });
  it('cancels a pending startup retry on shutdown', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.setSystemTime(new Date('2027-01-01T05:00:00Z'));
    run.mockResolvedValue({ status: 'BUSY' });
    bootstrap(enabled);
    await jest.advanceTimersByTimeAsync(0);
    scheduler.onModuleDestroy();
    await jest.advanceTimersByTimeAsync(250000);
    expect(run).toHaveBeenCalledTimes(1);
  });
  it('honors configured time and page budget and skips ticks while active', async () => {
    let finish!: () => void;
    run.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve({ status: 'SUCCEEDED' });
      }),
    );
    bootstrap({ ...enabled, CATALOGUE_SYNC_UTC: '03:01', CATALOGUE_SYNC_PAGES_PER_FEED: '2' });
    await jest.advanceTimersByTimeAsync(60000);
    expect(run).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1000 + 86400000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith('SCHEDULED', 2, 'daily', new Date('2026-12-31T03:01:00Z'));
    finish();
    await jest.advanceTimersByTimeAsync(86400000);
    expect(run).toHaveBeenCalledTimes(2);
  });
  it.each([
    { CATALOGUE_SYNC_ENABLED: 'true' },
    { ...enabled, CATALOGUE_SYNC_ENABLED: 'yes' },
    { ...enabled, CATALOGUE_SYNC_UTC: '25:00' },
    { ...enabled, CATALOGUE_SYNC_PAGES_PER_FEED: '0' },
    { ...enabled, CATALOGUE_SYNC_PAGES_PER_FEED: '501' },
  ])('rejects invalid configuration before registering any job', (settings) => {
    expect(() => bootstrap(settings)).toThrow();
    expect(registry.getCronJobs().size).toBe(0);
  });
});
