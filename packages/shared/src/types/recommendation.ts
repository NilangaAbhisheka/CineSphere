export type DiversityMode = 'safe' | 'balanced' | 'experimental';

export const discoveryCategories = [
  'similar_to_favourites',
  'hidden_gems',
  'unexpected_discoveries',
] as const;
export type DiscoveryCategory = (typeof discoveryCategories)[number];

export interface RecommendationPreference {
  diversityMode: DiversityMode;
}

export const recommendationFeedbackTypes = [
  'interested',
  'not_interested',
  'already_watched',
  'not_my_type',
  'watched_and_loved',
  'watched_and_disappointed',
] as const;
export type RecommendationFeedbackType = (typeof recommendationFeedbackTypes)[number];

export interface RecommendationScoreBreakdown {
  semanticSimilarity: number; // S (0.35)
  preferenceMatch: number; // P (0.25)
  moodMatch: number; // M (0.20)
  qualitySignal: number; // Q (0.10)
  noveltyScore: number; // N (0.10)
  totalScore: number; // Composite
}

export interface RecommendationItemDTO {
  mediaId: string;
  title: string;
  mediaType: 'movie' | 'tv';
  posterPath: string | null;
  score: RecommendationScoreBreakdown;
  reason: string;
  diversityMode: DiversityMode;
}

export interface RecommendationExplanation {
  summary: string;
  factors: { label: string; contribution: number }[];
}

export interface StoredRecommendation extends RecommendationItemDTO {
  explanation: RecommendationExplanation | null;
  feedbackType: RecommendationFeedbackType | null;
  id: string;
  rank: number;
}

export interface RecommendationBatchDTO {
  id: string;
  category: DiscoveryCategory | null;
  diversityMode: DiversityMode;
  generatedAt: string;
  algorithmVersion: string;
  status: 'READY' | 'NO_POSITIVE_PROFILE';
  items: StoredRecommendation[];
}

export interface RecommendationHistoryBatch extends RecommendationBatchDTO {
  source: string;
  items: (StoredRecommendation & {
    firstShownAt: string | null;
    libraryAddedAt: string | null;
    watched: boolean;
    personalRating: number | null;
  })[];
}

export type CurrentRecommendations =
  RecommendationBatchDTO | { status: 'NOT_GENERATED'; items: [] };

export interface RecommendationMetrics {
  recommendations: number;
  exposed: number;
  judged: number;
  judgedAt10: number;
  precisionAt10: number | null;
  ndcgAt10: number | null;
  decisions: number;
  accepted: number;
  acceptanceRate: number | null;
  watchlistConversions: number;
  watchlistConversionRate: number | null;
  ratings: number;
  meanPersonalRating: number | null;
}

export interface RecommendationEvaluation {
  batches: (RecommendationMetrics & {
    batchId: string;
    algorithmVersion: string;
    generatedAt: string;
    outcomes: { recommendationId: string; personalRating: number | null; watchlisted: boolean }[];
  })[];
  versions: (RecommendationMetrics & {
    algorithmVersion: string;
    batches: number;
    precisionBatches: number;
    ndcgBatches: number;
  })[];
}
