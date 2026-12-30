export type TasteDimension =
  'genres' | 'themes' | 'storytellingStyles' | 'tones' | 'characterTypes' | 'narrativePreferences';

export interface TasteSignal {
  label: string;
  titles: number;
  weight: number;
  confidence: number;
}

export interface TasteProfile {
  algorithmVersion: 'taste-v1';
  generatedAt: string;
  positiveTitles: number;
  negativeTitles: number;
  neutralTitles: number;
  classifiedTitles: number;
  confidenceScore: number;
  dimensions: Record<TasteDimension, { positive: TasteSignal[]; negative: TasteSignal[] }>;
}

export interface TasteSnapshot {
  libraryCount: number;
  profile: TasteProfile;
}
