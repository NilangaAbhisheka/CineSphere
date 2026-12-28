import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { CatalogueSyncService } from './catalogue-sync.service.js';

@Injectable()
export class CatalogueScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(CatalogueScheduler.name);

  constructor(
    private readonly config: ConfigService,
    private readonly registry: SchedulerRegistry,
    private readonly sync: CatalogueSyncService,
  ) {}

  public onApplicationBootstrap(): void {
    const enabled = this.config.get<string>('CATALOGUE_SYNC_ENABLED', 'false');
    if (enabled === 'false') return;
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
      onTick: async () => {
        try {
          const result = await this.sync.run('SCHEDULED', pages, 'daily');
          if (result.status !== 'SUCCEEDED') this.logger.warn(`Catalogue sync: ${result.status}`);
        } catch {
          this.logger.error('Catalogue sync aborted. Check pipeline_runs before resuming.');
        }
      },
    });
    this.registry.addCronJob('sync_catalogue', job);
    job.start();
  }
}
