import { Injectable } from '@nestjs/common';
import { PIPELINE_ERROR_CODES, PIPELINE_NAMES } from '../observability/observability.constants.js';
import {
  HeartbeatThrottler,
  PipelineTrackingService,
} from '../observability/pipeline-tracking.service.js';
import type { NormalizedRunCounters } from '../observability/observability.types.js';
import {
  CatalogueCandidate,
  CatalogueDiscovery,
  discoverCatalogueCandidates,
} from './catalogue-discovery.js';
import { CatalogueSyncRepository } from './catalogue-sync.repository.js';
import { TmdbHttpClient } from './tmdb-http.client.js';
import { TmdbService } from './tmdb.service.js';

export type SyncResult =
  | { status: 'BUSY' }
  | {
      status: 'SUCCEEDED' | 'PARTIAL_SUCCESS' | 'FAILED';
      runId: string;
      counters: NormalizedRunCounters;
      failedPages: CatalogueDiscovery['failedPages'];
      failedCandidates: CatalogueCandidate[];
    };

@Injectable()
export class CatalogueSyncService {
  constructor(
    private readonly http: TmdbHttpClient,
    private readonly tmdb: TmdbService,
    private readonly repository: CatalogueSyncRepository,
    private readonly tracking: PipelineTrackingService,
  ) {}

  public async run(
    triggerType: 'MANUAL' | 'SCHEDULED',
    pagesPerFeed = 1,
    scope: 'feeds' | 'daily' = 'feeds',
  ): Promise<SyncResult> {
    const lease = await this.repository.acquire();
    if (!lease) return { status: 'BUSY' };
    let runId: string | null = null;
    const counters = {
      recordsRead: 0,
      recordsInserted: 0,
      recordsUpdated: 0,
      recordsSkipped: 0,
      recordsRejected: 0,
    };
    const metadata = {
      pagesProcessed: 0,
      pagesFailed: 0,
      duplicateCount: 0,
      protectedCount: 0,
      unchangedCount: 0,
      retryCount: 0,
      unresolvedCount: 0,
      validationErrorCount: 0,
    };
    let failurePhase = 'discovery';
    try {
      runId = await this.tracking.startRun({
        pipelineName: PIPELINE_NAMES.CATALOGUE_SYNC,
        triggerType,
        metadata: { leaseName: 'sync_catalogue', completionScope: scope },
      });
      if (!runId) throw new Error('CATALOGUE_TELEMETRY_UNAVAILABLE');
      const heartbeat = new HeartbeatThrottler();
      const maintain = async (): Promise<void> => {
        await this.repository.renew(lease);
        if ((await heartbeat.maybeBeat(runId, this.tracking)) === 'failed') {
          throw new Error('CATALOGUE_HEARTBEAT_FAILED');
        }
      };
      const pending = await this.repository.pending();
      const releases = scope === 'daily' ? await this.repository.releaseWindow(lease) : undefined;
      const discovery = await discoverCatalogueCandidates(
        this.http,
        pagesPerFeed,
        maintain,
        releases,
      );
      metadata.pagesProcessed = discovery.pagesRead;
      metadata.pagesFailed = discovery.failedPages.length;
      metadata.duplicateCount = discovery.duplicates;
      metadata.validationErrorCount = discovery.invalidRecords;
      counters.recordsRead = counters.recordsRejected = discovery.invalidRecords;

      // Bound retries independently so persistent failures cannot crowd out fresh discoveries.
      const key = (item: CatalogueCandidate): string => `${item.media}:${item.tmdbId}`;
      const selected = new Map(discovery.candidates.map((item) => [key(item), item]));
      const deferred: CatalogueCandidate[] = [];
      const selectionLimit = selected.size + 20 * pagesPerFeed;
      for (const item of pending) {
        if (!selected.has(key(item)) && selected.size >= selectionLimit) {
          deferred.push(item);
        } else {
          selected.set(key(item), item);
          metadata.retryCount++;
        }
      }
      // A crash replays the selected IDs even if tomorrow's feeds change. Committed
      // rows compare unchanged, and successful completion retires them atomically.
      const candidates = [...selected.values()];
      await this.repository.checkpoint(lease, [...candidates, ...deferred], undefined, releases);
      failurePhase = 'records';
      const failedCandidates: CatalogueCandidate[] = [];
      for (const item of candidates) {
        await maintain();
        counters.recordsRead++;
        try {
          const { outcome } = await this.tmdb.syncCandidate(item.media, item.tmdbId, lease);
          if (outcome === 'inserted') counters.recordsInserted++;
          else if (outcome === 'updated') counters.recordsUpdated++;
          else {
            counters.recordsSkipped++;
            if (outcome === 'protected') metadata.protectedCount++;
            else metadata.unchangedCount++;
          }
        } catch {
          counters.recordsRejected++;
          failedCandidates.push(item);
          // A lost fence or unavailable database must stop the sweep.
          await this.repository.renew(lease);
        }
      }
      metadata.unresolvedCount = failedCandidates.length + deferred.length;
      const backlog =
        releases && (releases.movie.day <= releases.through || releases.tv.day <= releases.through);
      const incomplete = !discovery.complete || metadata.unresolvedCount > 0 || backlog;
      const status = !incomplete
        ? 'SUCCEEDED'
        : counters.recordsRead > counters.recordsRejected ||
            (backlog && discovery.complete && counters.recordsRead === 0)
          ? 'PARTIAL_SUCCESS'
          : 'FAILED';
      failurePhase = 'completion';
      const terminalMetadata = backlog
        ? { ...metadata, reconciliationStatus: 'RELEASE_BACKLOG' }
        : metadata;
      await this.repository.checkpoint(lease, [...deferred, ...failedCandidates], (tx) =>
        status === 'FAILED'
          ? this.tracking.failRun(
              runId,
              {
                ...counters,
                metadata: terminalMetadata,
                errorCode: PIPELINE_ERROR_CODES.CATALOGUE_SYNC_FAILED,
              },
              tx,
            )
          : this.tracking.completeRun(
              runId,
              { ...counters, metadata: terminalMetadata, status },
              tx,
            ),
      );
      return { status, runId, counters, failedPages: discovery.failedPages, failedCandidates };
    } catch {
      if (runId)
        await this.tracking.failRun(runId, {
          ...counters,
          metadata: { ...metadata, failurePhase },
          errorCode: PIPELINE_ERROR_CODES.CATALOGUE_SYNC_FAILED,
        });
      throw new Error('CATALOGUE_SYNC_ABORTED');
    } finally {
      await this.repository.release(lease);
    }
  }
}
