import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { EmbeddingBatchService } from '../embeddings/embedding-batch.service.js';
import { CatalogueSyncService } from './catalogue-sync.service.js';

@Injectable()
export class CatalogueScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(CatalogueScheduler.name);
  private retry?: NodeJS.Timeout;
  private stopped = false;
  private readonly shutdown = new AbortController();

  constructor(
    private readonly config: ConfigService,
    private readonly registry: SchedulerRegistry,
    private readonly sync: CatalogueSyncService,
    private readonly embeddings: EmbeddingBatchService,
  ) {}

  public onApplicationBootstrap(): void {
    const enabled = this.config.get<string>('CATALOGUE_SYNC_ENABLED', 'false');
    if (enabled === 'false' || this.config.get<string>('CINESPHERE_E2E_DATABASE_URL')) return;
    if (enabled !== 'true' || !this.config.get<string>('TMDB_READ_ACCESS_TOKEN')?.trim()) {
      throw new Error('Daily catalogue sync requires explicit enablement and TMDB authentication');
    }
    const time = this.config.get<string>('CATALOGUE_SYNC_UTC', '03:00');
    const pages = Number(this.config.get<string>('CATALOGUE_SYNC_PAGES_PER_FEED', '5'));
    if (
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
      !Number.isInteger(pages) ||
      pages < 1 ||
      pages > 500
    ) {
      throw new Error('Invalid catalogue schedule. Expected UTC HH:mm and 1–500 pages per feed');
    }
    const [hour, minute] = time.split(':').map(Number);
    const job = CronJob.from({
      cronTime: `0 ${minute} ${hour} * * *`,
      timeZone: 'UTC',
      waitForCompletion: true,
      onTick: () => this.checkSchedule(hour, minute, pages),
    });
    this.registry.addCronJob('sync_catalogue', job);
    job.start();
    // Do not hold up API startup while fetching catalogue data.
    void this.checkSchedule(hour, minute, pages);
  }

  public onModuleDestroy(): void {
    this.stopped = true;
    this.shutdown.abort();
    clearTimeout(this.retry);
  }

  private async checkSchedule(
    hour: number,
    minute: number,
    pages: number,
    retry = true,
  ): Promise<void> {
    try {
      const last = await this.sync.lastDailyStart();
      const now = new Date();
      const due = new Date(now);
      due.setUTCHours(hour, minute, 0, 0);
      if (due > now) {
        // On first use wait for today's tick. After downtime yesterday's
        // scheduled run may be missing even before today's tick.
        if (!last) return;
        due.setUTCDate(due.getUTCDate() - 1);
      }
      if (this.stopped || (last && last >= due)) return;
      const result = await this.sync.run('SCHEDULED', pages, 'daily', due);
      if (
        (result.status === 'SUCCEEDED' || result.status === 'PARTIAL_SUCCESS') &&
        !this.stopped &&
        this.config.get<string>('CATALOGUE_EMBEDDINGS_ENABLED') === 'true'
      ) {
        try {
          const lastBatch = await this.embeddings.runDaily(result.runId, this.shutdown.signal);
          if (
            lastBatch.deferredAtSelection ||
            lastBatch.failed ||
            lastBatch.conflicts ||
            lastBatch.warnings?.length
          ) {
            this.logger.warn('Daily embeddings have outstanding work. Check pipeline_runs.');
          }
        } catch {
          // A failed worker cannot undo committed catalogue progress or replay discovery.
          this.logger.error(
            'Daily embeddings stopped. Check local model configuration and pipeline_runs.',
          );
        }
      }
      if (result.status === 'SUCCEEDED' || result.status === 'UP_TO_DATE') return;
      this.logger.warn(`Catalogue sync: ${result.status}`);
      if (result.status !== 'BUSY') return;
    } catch {
      this.logger.error('Catalogue sync check failed. Check pipeline_runs before resuming.');
    }
    // An interrupted API can leave its 120-second lease behind. Recheck once
    // after expiry, also allowing a database starting alongside the API to settle.
    if (retry && !this.stopped) {
      clearTimeout(this.retry);
      this.retry = setTimeout(() => void this.checkSchedule(hour, minute, pages, false), 125_000);
      this.retry.unref();
    }
  }
}
