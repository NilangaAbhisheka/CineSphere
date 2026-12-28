export const EMBEDDING_CONTRACT_VERSION = '2';
export const EMBEDDING_MODEL_NAME = 'sentence-transformers/all-mpnet-base-v2';
export const EMBEDDING_MODEL_VERSION = '9a3225965996d404b775526de6dbfe85d3368642';
export const EMBEDDING_DIMENSIONS = 768;
export const EMBEDDING_NORM_TOLERANCE = 0.001;

export interface EmbeddingInput {
  mediaId: string;
  mediaType: 'MOVIE' | 'TV';
  metadataRevision: number;
  provenance: 'TMDB' | 'UNKNOWN' | 'SYNTHETIC';
  title: string;
  originalTitle: string | null;
  year: number | null;
  genres: string[];
  cast: string[];
  keywords: string[];
  overview: string | null;
  tagline: string | null;
}

export interface EmbeddingOutput {
  runId: string;
  mediaId: EmbeddingInput['mediaId'];
  mediaType: EmbeddingInput['mediaType'];
  metadataRevision: number;
  contentHash: string;
  modelName: string;
  modelVersion: string;
  dimension: number;
  generatedAt: string;
  status: 'COMPLETED' | 'FAILED';
  embedding: number[] | null;
  error: string | null;
}
