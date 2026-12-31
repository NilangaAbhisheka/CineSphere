import type { MediaType } from './media.js';

export interface PortfolioTitle {
  id: string;
  title: string;
  year: number;
  mediaType: MediaType;
  overview: string;
  genres: string[];
}

export interface Portfolio {
  titles: PortfolioTitle[];
  favourites: string[];
  picks: { sourceId: string; id: string }[];
}
