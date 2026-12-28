import type { TmdbHttpClient } from './tmdb-http.client.js';
import type { RawTmdbSearchResponse } from './tmdb.types.js';

type Media = 'movie' | 'tv';
type Feed = 'trending' | 'popular';

export function feedPath(media: Media, feed: Feed, window: 'day' | 'week' = 'day'): string {
  return feed === 'trending' ? `/trending/${media}/${window}` : `/${media}/popular`;
}

export interface CatalogueCandidate {
  media: Media;
  tmdbId: number;
}

export interface CatalogueDiscovery {
  candidates: CatalogueCandidate[];
  pagesRead: number;
  duplicates: number;
  invalidRecords: number;
  failedPages: { media: Media; feed: Feed; page: number; reason: 'request' | 'payload' }[];
  complete: boolean;
}

// Inspect raw pages before the interactive discovery endpoints apply empty-list defaults.
export async function discoverCatalogueCandidates(
  client: TmdbHttpClient,
  pagesPerFeed: number,
  beforePage?: () => Promise<void>,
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
    for (const feed of ['trending', 'popular'] as const) {
      let lastPage = pagesPerFeed;
      for (let page = 1; page <= lastPage; page++) {
        await beforePage?.();
        let raw: RawTmdbSearchResponse<{ id: number; media_type?: string }>;
        try {
          raw = await client.get(feedPath(media, feed), { page });
        } catch {
          failedPages.push({ media, feed, page, reason: 'request' });
          break;
        }
        if (
          raw?.page !== page ||
          !Number.isSafeInteger(raw.total_pages) ||
          raw.total_pages < 0 ||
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
        lastPage = Math.min(lastPage, raw.total_pages);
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
