import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CatalogueScheduler } from './catalogue.scheduler.js';
import { CatalogueSyncService } from './catalogue-sync.service.js';

describe('CatalogueScheduler', () => {
  let registry: SchedulerRegistry;
  const run = jest.fn();
  function bootstrap(settings: Record<string, string>): void {
    const config = {
      get: (key: string, fallback?: string) => settings[key] ?? fallback,
    } as unknown as ConfigService;
    new CatalogueScheduler(config, registry, {
      run,
    } as unknown as CatalogueSyncService).onApplicationBootstrap();
  }
  const enabled = { CATALOGUE_SYNC_ENABLED: 'true', TMDB_READ_ACCESS_TOKEN: 'fixture' };
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-12-31T02:59:59Z') });
    registry = new SchedulerRegistry();
    run.mockReset().mockResolvedValue({ status: 'SUCCEEDED' });
  });
  afterEach(() => {
    for (const name of registry.getCronJobs().keys()) registry.deleteCronJob(name);
    jest.useRealTimers();
  });

  it('registers nothing by default', () => {
    bootstrap({});
    expect(registry.getCronJobs().size).toBe(0);
  });
  it('runs once daily at 03:00 UTC by default without ingestion at startup', async () => {
    bootstrap(enabled);
    expect(run).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledWith('SCHEDULED', 5, 'daily');
    await jest.advanceTimersByTimeAsync(86400000);
    expect(run).toHaveBeenCalledTimes(2);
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
    expect(run).toHaveBeenCalledWith('SCHEDULED', 2, 'daily');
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
