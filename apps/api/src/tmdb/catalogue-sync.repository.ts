import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import { PIPELINE_NAMES } from '../observability/observability.constants.js';
import {
  ONGOING_TV_STATUSES,
  type CatalogueCandidate,
  type ReleaseCursor,
  type ReleaseWindow,
} from './catalogue-discovery.js';

export interface SyncLease {
  owner: string;
  token: bigint;
}

const pendingKey = 'sync_catalogue_pending_v1';

function readCursor(value: string): ReleaseCursor {
  const cursor: unknown = JSON.parse(value);
  if (
    !cursor ||
    typeof cursor !== 'object' ||
    !('day' in cursor) ||
    typeof cursor.day !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(cursor.day) ||
    new Date(cursor.day).toISOString().slice(0, 10) !== cursor.day ||
    !('page' in cursor) ||
    typeof cursor.page !== 'number' ||
    !Number.isInteger(cursor.page) ||
    cursor.page < 1 ||
    cursor.page > 500
  )
    throw new Error('INVALID_RELEASE_CURSOR');
  return { day: cursor.day, page: cursor.page };
}

// In a transaction the row lock also prevents takeover until the write commits.
export async function renewSyncLease(
  tx: Prisma.TransactionClient,
  lease: SyncLease,
): Promise<void> {
  const count = await tx.$executeRaw`
    UPDATE job_leases SET heartbeat_at=clock_timestamp(), updated_at=clock_timestamp(),
      expires_at=clock_timestamp()+interval '120 seconds'
    WHERE lease_name='sync_catalogue' AND status='ACQUIRED' AND owner_job_id=${lease.owner}::uuid
      AND fencing_token=${lease.token} AND expires_at >= clock_timestamp()`;
  if (count !== 1) throw new Error('CATALOGUE_LEASE_LOST');
}

@Injectable()
export class CatalogueSyncRepository {
  constructor(private readonly prisma: PrismaService) {}

  public async lastDailyStart(): Promise<Date | null> {
    // A partial pass has committed its checkpoint. Leave its backlog for the
    // next scheduled pass instead of exhausting the page budget on restarts.
    const last = await this.prisma.pipelineRun.findFirst({
      where: {
        pipelineName: PIPELINE_NAMES.CATALOGUE_SYNC,
        status: { in: ['SUCCEEDED', 'PARTIAL_SUCCESS'] },
        metadata: { path: ['completionScope'], equals: 'daily' },
      },
      orderBy: { startedAt: 'desc' },
      select: { startedAt: true },
    });
    return last?.startedAt ?? null;
  }

  public async acquire(): Promise<SyncLease | null> {
    const owner = randomUUID();
    const [row] = await this.prisma.$queryRaw<{ token: bigint }[]>`
      UPDATE job_leases SET owner_job_id=${owner}::uuid, fencing_token=fencing_token+1,
        status='ACQUIRED', heartbeat_at=clock_timestamp(), updated_at=clock_timestamp(),
        expires_at=clock_timestamp()+interval '120 seconds'
      WHERE lease_name='sync_catalogue' AND (status='AVAILABLE'
        OR (status='ACQUIRED' AND expires_at < clock_timestamp()))
      RETURNING fencing_token AS token`;
    if (row) return { owner, token: row.token };
    const existing = await this.prisma.jobLease.findUnique({
      where: { leaseName: 'sync_catalogue' },
    });
    if (!existing) throw new Error('CATALOGUE_LEASE_MISSING');
    return null;
  }

  public async renew(lease: SyncLease): Promise<void> {
    await renewSyncLease(this.prisma, lease);
  }

  public async release(lease: SyncLease): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE job_leases SET status='AVAILABLE', owner_job_id=NULL, heartbeat_at=NULL,
        expires_at=NULL, updated_at=clock_timestamp()
      WHERE lease_name='sync_catalogue' AND status='ACQUIRED'
        AND owner_job_id=${lease.owner}::uuid AND fencing_token=${lease.token}`;
  }

  public async ongoingShows(): Promise<CatalogueCandidate[]> {
    const shows = await this.prisma.tvShow.findMany({
      where: { provenance: 'TMDB', status: { in: ONGOING_TV_STATUSES } },
      select: { tmdbId: true },
      orderBy: { tmdbId: 'asc' },
    });
    return shows.map(({ tmdbId }) => ({ media: 'tv', tmdbId, refreshSeasons: true }));
  }

  public async pending(): Promise<CatalogueCandidate[]> {
    const record = await this.prisma.systemConfig.findUnique({ where: { key: pendingKey } });
    if (!record) return [];
    const items: unknown = JSON.parse(record.value);
    if (
      !Array.isArray(items) ||
      !items.every(
        (item: unknown): item is CatalogueCandidate =>
          !!item &&
          typeof item === 'object' &&
          'media' in item &&
          (item.media === 'movie' || item.media === 'tv') &&
          (!('refreshSeasons' in item) || (item.media === 'tv' && item.refreshSeasons === true)) &&
          'tmdbId' in item &&
          typeof item.tmdbId === 'number' &&
          Number.isInteger(item.tmdbId) &&
          item.tmdbId > 0 &&
          item.tmdbId <= 2147483647,
      )
    ) {
      throw new Error('INVALID_CATALOGUE_CHECKPOINT');
    }
    return items;
  }

  // Anchor the first complete UTC day before HTTP, even if the first worker crashes.
  public async releaseWindow(lease: SyncLease): Promise<ReleaseWindow> {
    return this.prisma.$transaction(async (tx) => {
      await renewSyncLease(tx, lease);
      const [row] = await tx.$queryRaw<{ through: string }[]>`
        SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date - 1, 'YYYY-MM-DD') AS through`;
      const load = async (key: string): Promise<ReleaseCursor> => {
        const record = await tx.systemConfig.upsert({
          where: { key },
          update: {},
          create: { key, value: JSON.stringify({ day: row.through, page: 1 }) },
        });
        return readCursor(record.value);
      };
      return {
        through: row.through,
        movie: await load('sync_watermark_movie'),
        tv: await load('sync_watermark_tv'),
      };
    });
  }

  public async checkpoint(
    lease: SyncLease,
    candidates: CatalogueCandidate[],
    complete?: (tx: Prisma.TransactionClient) => Promise<void>,
    releases?: ReleaseWindow,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await renewSyncLease(tx, lease);
      const value = JSON.stringify(candidates);
      await tx.systemConfig.upsert({
        where: { key: pendingKey },
        create: { key: pendingKey, value },
        update: { value },
      });
      // Retire a page only in the transaction that saves its IDs for replay.
      if (releases) {
        for (const media of ['movie', 'tv'] as const) {
          await tx.systemConfig.update({
            where: { key: `sync_watermark_${media}` },
            data: { value: JSON.stringify(releases[media]) },
          });
        }
      }
      await complete?.(tx);
    });
  }
}
