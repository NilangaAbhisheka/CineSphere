import { Module } from '@nestjs/common';
import { LibraryModule } from '../library/library.module.js';
import { ObservabilityModule } from '../observability/observability.module.js';
import { RecommendationsController } from './recommendations.controller.js';
import { RecommendationsService } from './recommendations.service.js';

@Module({
  imports: [LibraryModule, ObservabilityModule],
  controllers: [RecommendationsController],
  providers: [RecommendationsService],
})
export class RecommendationsModule {}
