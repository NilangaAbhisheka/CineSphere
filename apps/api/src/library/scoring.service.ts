import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  DiscoveryCategory,
  DiversityMode,
  RecommendationScoreBreakdown,
} from '@cinesphere/shared';
import type { SimilarityTitle } from '../database/vector-embedding.repository.js';
import { SingleUserBootstrap } from '../database/single-user-bootstrap.js';
import { MediaRef, VectorRepository } from '../database/vector.repository.js';
import { AttributePreferences, Mood, scoreCandidate } from './baseline-scoring.js';
import { diversify, diversityModes, modeWeights } from './diversity.js';
import { discoveryCategory } from './discovery-category.js';
import { CandidateService } from './candidate.service.js';

export type ScoredPool =
  | { status: 'NO_POSITIVE_PROFILE'; candidates: [] }
  | {
      status: 'READY';
      evaluated: number;
      candidates: { title: SimilarityTitle; score: RecommendationScoreBreakdown }[];
    };

@Injectable()
export class ScoringService {
  constructor(
    private readonly candidates: CandidateService,
    private readonly vectors: VectorRepository,
    private readonly user: SingleUserBootstrap,
    private readonly config: ConfigService,
  ) {}

  public async rank(
    options: {
      take?: number;
      category?: DiscoveryCategory;
      mood?: Mood;
      recentRecommendations?: readonly MediaRef[];
      diversity?: { mode: DiversityMode; limit: number };
    } = {},
  ): Promise<ScoredPool> {
    const { diversity } = options;
    const weights = modeWeights(
      this.config.get<string>('RECOMMENDATION_WEIGHTS'),
      diversity?.mode ?? 'balanced',
    );
    const result = await this.candidates.generate(
      diversity ? diversityModes[diversity.mode].take : options.take,
    );
    if (result.status === 'NO_POSITIVE_PROFILE') return result;
    if (!result.candidates.length) return { status: 'READY', evaluated: 0, candidates: [] };
    const now = new Date();
    const since = new Date(now.getTime() - 30 * 86400000);
    const { rated, pool, vectors } = await this.vectors.scoringSnapshot(
      this.user.getUserId(),
      result.candidates,
      since,
      now,
      options.recentRecommendations ?? [],
      !!diversity && diversity.limit > 1 && result.candidates.length > 1,
    );
    const preferences = new AttributePreferences();
    for (const { item, rating } of rated) preferences.add(item, rating);
    const candidates = pool.flatMap(({ item, cosine, recentSimilarity }) => {
      const score = scoreCandidate(
        item,
        cosine,
        recentSimilarity,
        preferences,
        weights,
        now,
        options.mood,
      );
      if (options.category && discoveryCategory(item, score) !== options.category) return [];
      return [{ title: item.title, score }];
    });
    // Stable sort preserves the exact Stage 5.5 order for equal totals.
    candidates.sort((a, b) => b.score.totalScore - a.score.totalScore);
    return {
      status: 'READY',
      evaluated: pool.length,
      candidates: diversity
        ? diversify(candidates, vectors, diversity.mode, diversity.limit)
        : candidates,
    };
  }
}
