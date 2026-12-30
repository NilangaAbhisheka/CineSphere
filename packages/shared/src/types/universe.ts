import type { LibraryStatus } from './library.js';
import type { MediaType } from './media.js';

export interface UniverseItem {
  /** Embedding UUID in this map. */
  id: string;
  mediaId: string;
  mediaType: MediaType;
  title: string;
  posterPath: string | null;
  genres: string[];
  cluster: number | null;
  x: number;
  y: number;
  libraryStatus?: LibraryStatus | null;
}

export interface UniversePage {
  version: string;
  page: number;
  limit: number;
  total: number;
  items: UniverseItem[];
}

export interface UniverseLegend {
  version: string;
  noise: { size: number; colour: string };
  clusters: { number: number; label: string; description: string; size: number; colour: string }[];
}

export interface UniverseNeighbours {
  version: string;
  source: UniverseItem;
  neighbours: (UniverseItem & { rank: number; cosineSimilarity: number })[];
}
