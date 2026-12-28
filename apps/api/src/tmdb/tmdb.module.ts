import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { ObservabilityModule } from '../observability/observability.module.js';
import { CatalogueSyncRepository } from './catalogue-sync.repository.js';
import { CatalogueSyncService } from './catalogue-sync.service.js';
import { TmdbHttpClient } from './tmdb-http.client.js';
import { CatalogueRepository } from './catalogue.repository.js';
import { TmdbService } from './tmdb.service.js';
import { TmdbController } from './tmdb.controller.js';
import { DiscoverController } from './discover.controller.js';

@Module({
  imports: [DatabaseModule, ObservabilityModule],
  controllers: [TmdbController, DiscoverController],
  providers: [
    TmdbHttpClient,
    CatalogueRepository,
    TmdbService,
    CatalogueSyncRepository,
    CatalogueSyncService,
  ],
  exports: [TmdbService, TmdbHttpClient, CatalogueRepository, CatalogueSyncService],
})
export class TmdbModule {}
