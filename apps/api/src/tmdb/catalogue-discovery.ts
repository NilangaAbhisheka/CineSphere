import type { TmdbHttpClient } from './tmdb-http.client.js';
import type { RawTmdbSearchResponse } from './tmdb.types.js';

type Media = 'movie' | 'tv';
type Feed = 'trending' | 'popular';

export interface ReleaseCursor {
  day: string;
  page: number;
}

export interface ReleaseWindow {
  through: string;
  movie: ReleaseCursor;
  tv: ReleaseCursor;
}

export function feedPath(media: Media, feed: Feed, window: 'day' | 'week' = 'day'): string {
  return feed === 'trending' ? `/trending/${media}/${window}` : `/${media}/popular`;
}

export interface CatalogueCandidate {
  media: Media;
  tmdbId: number;
  refreshSeasons?: boolean;
}

export const ONGOING_TV_STATUSES = ['Returning Series', 'In Production'];

export interface CatalogueDiscovery {
  candidates: CatalogueCandidate[];
  pagesRead: number;
  duplicates: number;
  invalidRecords: number;
  failedPages: {
    media: Media;
    feed: Feed | 'releases';
    page: number;
    reason: 'request' | 'payload';
  }[];
  complete: boolean;
}

// Inspect raw pages before the interactive discovery endpoints apply empty-list defaults.
export async function discoverCatalogueCandidates(
  client: TmdbHttpClient,
  pagesPerFeed: number,
  beforePage?: () => Promise<void>,
  releases?: ReleaseWindow,
): Promise<CatalogueDiscovery> {
  if (!Number.isSafeInteger(pagesPerFeed) || pagesPerFeed < 1 || pagesPerFeed > 500) {
    throw new RangeError('pagesPerFeed must be an integer from 1 to 500');
  }
  const candidates: CatalogueDiscovery['candidates'] = [];
  const failedPages: CatalogueDiscovery['failedPages'] = [];
  let pagesRead = 0;
  let duplicates = 0;
  let invalidRecords = 0;

  for (const media of ['movie', 'tv'] as const) {
    const seen = new Set<number>();
    for (const feed of ['trending', 'popular', 'releases'] as const) {
      if (feed === 'releases' && !releases) continue;
      const cursor = feed === 'releases' ? releases?.[media] : undefined;
      let lastPage = pagesPerFeed;
      for (let index = 1; index <= lastPage; index++) {
        if (cursor && releases && cursor.day > releases.through) break;
        const page = cursor?.page ?? index;
        await beforePage?.();
        let raw: RawTmdbSearchResponse<{ id: number; media_type?: string }>;
        try {
          if (feed === 'releases') {
            const field = media === 'movie' ? 'primary_release_date' : 'first_air_date';
            raw = await client.get(`/discover/${media}`, {
              page,
              [`${field}.gte`]: cursor?.day,
              [`${field}.lte`]: cursor?.day,
              sort_by: `${field}.asc`,
              include_adult: false,
            });
          } else {
            raw = await client.get(feedPath(media, feed), { page });
          }
        } catch {
          failedPages.push({ media, feed, page, reason: 'request' });
          break;
        }
        if (
          raw?.page !== page ||
          !Number.isSafeInteger(raw.total_pages) ||
          raw.total_pages < 0 ||
          (cursor && raw.total_pages > 500) ||
          !Number.isSafeInteger(raw.total_results) ||
          raw.total_results < 0 ||
          !Array.isArray(raw.results) ||
          raw.results.length > raw.total_results ||
          (raw.results.length === 0
            ? page !== 1 || raw.total_results !== 0 || raw.total_pages > 1
            : raw.total_pages < page)
        ) {
          failedPages.push({ media, feed, page, reason: 'payload' });
          break;
        }
        pagesRead++;
        if (!cursor) lastPage = Math.min(lastPage, raw.total_pages);
        const invalidBefore = invalidRecords;
        for (const item of raw.results) {
          if (
            !Number.isInteger(item?.id) ||
            item.id < 1 ||
            item.id > 2147483647 ||
            (item.media_type !== undefined && item.media_type !== media)
          ) {
            invalidRecords++;
          } else if (seen.has(item.id)) {
            duplicates++;
          } else {
            seen.add(item.id);
            candidates.push({ media, tmdbId: item.id });
          }
        }
        if (cursor) {
          if (invalidRecords !== invalidBefore) break;
          if (page < raw.total_pages) cursor.page++;
          else {
            cursor.day = new Date(Date.parse(cursor.day) + 86400000).toISOString().slice(0, 10);
            cursor.page = 1;
          }
        }
      }
    }
  }
  return {
    candidates,
    pagesRead,
    duplicates,
    invalidRecords,
    failedPages,
    complete: failedPages.length === 0 && invalidRecords === 0,
  };
}
