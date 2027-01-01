import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { UniverseModule } from './universe/universe.module.js';
import { CatalogueScheduler } from './tmdb/catalogue.scheduler.js';
import { DatabaseModule } from './database/database.module.js';
import { PrismaService } from './database/prisma.service.js';
import { EmbeddingBatchService } from './embeddings/embedding-batch.service.js';
import { HealthModule } from './health/health.module.js';
import { TmdbModule } from './tmdb/tmdb.module.js';
import { CatalogueModule } from './catalogue/catalogue.module.js';
import { LibraryModule } from './library/library.module.js';
import { RecommendationsModule } from './recommendations/recommendations.module.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { StatsModule } from './stats/stats.module.js';
import { ImportModule } from './import/import.module.js';
import { ExportModule } from './export/export.module.js';
import { ObservabilityModule } from './observability/observability.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['../../.env', '.env'],
    }),
    ScheduleModule.forRoot(),
    DatabaseModule,
    ObservabilityModule,
    HealthModule,
    TmdbModule,
    CatalogueModule,
    LibraryModule,
    RecommendationsModule,
    UniverseModule,
    DashboardModule,
    StatsModule,
    ImportModule,
    ExportModule,
  ],
  providers: [
    CatalogueScheduler,
    {
      provide: EmbeddingBatchService,
      inject: [PrismaService],
      useFactory: (db: PrismaService): EmbeddingBatchService => new EmbeddingBatchService(db),
    },
  ],
})
export class AppModule {}
