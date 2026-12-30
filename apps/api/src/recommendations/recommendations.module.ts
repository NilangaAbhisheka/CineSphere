import { Module } from '@nestjs/common';
import { LibraryModule } from '../library/library.module.js';
import { ObservabilityModule } from '../observability/observability.module.js';
import { RecommendationsController } from './recommendations.controller.js';
import { RecommendationsService } from './recommendations.service.js';
import { TasteProfileService } from './taste-profile.service.js';
import { TasteProfileController } from './taste-profile.controller.js';
import { TasteEvolutionService } from './taste-evolution.service.js';

@Module({
  imports: [LibraryModule, ObservabilityModule],
  controllers: [RecommendationsController, TasteProfileController],
  providers: [RecommendationsService, TasteProfileService, TasteEvolutionService],
})
export class RecommendationsModule {}
