import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { TmdbModule } from '../tmdb/tmdb.module.js';
import { LibraryRepository } from './library.repository.js';
import { LibraryService } from './library.service.js';
import { PreferenceService } from './preference.service.js';
import { CandidateService } from './candidate.service.js';
import { ScoringService } from './scoring.service.js';
import { LibraryController } from './library.controller.js';

@Module({
  imports: [DatabaseModule, TmdbModule],
  controllers: [LibraryController],
  providers: [
    LibraryRepository,
    LibraryService,
    PreferenceService,
    CandidateService,
    ScoringService,
  ],
  exports: [LibraryRepository, LibraryService, PreferenceService, CandidateService, ScoringService],
})
export class LibraryModule {}
