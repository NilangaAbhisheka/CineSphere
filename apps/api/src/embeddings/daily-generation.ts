import { createHash } from 'node:crypto';
import { isUUID } from 'class-validator';
import { EMBEDDING_MODEL_NAME, EMBEDDING_MODEL_VERSION } from '@cinesphere/shared';
import type { DisposableEmbeddingTarget } from '../database/vector-embedding.repository.js';

export type DailyTarget = DisposableEmbeddingTarget & { role: string };
export interface DailyWindow {
  readonly syncRunId: string;
  readonly since: number;
  readonly through: number;
}

// A local opt-in pinned to a specific cluster, database, role, model and
// activation time. Never infer permission from possession of a connection.
export function dailyBinding(target: DailyTarget, since: string): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'daily-catalogue-v1',
        target.databaseName,
        target.databaseOid,
        target.systemIdentifier,
        target.serverAddress,
        target.port,
        target.role,
        EMBEDDING_MODEL_NAME,
        EMBEDDING_MODEL_VERSION,
        since,
      ]),
    )
    .digest('hex');
}

export function requireLocalCatalogue(): void {
  const url = URL.parse(process.env.DATABASE_URL ?? '');
  if (
    process.env.CATALOGUE_SYNC_ENABLED !== 'true' ||
    process.env.CINESPHERE_E2E_DATABASE_URL ||
    (process.env.HOSTED_MODE ?? 'false') !== 'false' ||
    !url ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.pathname !== '/cinesphere'
  )
    throw new Error('DAILY_EMBEDDING_AUTHORIZATION_REQUIRED');
}

export function dailyWindow(
  target: DailyTarget,
  sync: { id: string; startedAt: Date; completedAt: Date | null },
): DailyWindow {
  requireLocalCatalogue();
  const since = process.env.CATALOGUE_EMBEDDINGS_SINCE ?? '';
  const through = sync.completedAt?.getTime() ?? NaN;
  if (
    process.env.CATALOGUE_EMBEDDINGS_ENABLED !== 'true' ||
    target.databaseName !== 'cinesphere' ||
    !isUUID(sync.id, '4') ||
    !Number.isFinite(Date.parse(since)) ||
    sync.startedAt.getTime() < Date.parse(since) ||
    !Number.isFinite(through) ||
    through < sync.startedAt.getTime() ||
    through > Date.now() + 5000 ||
    Date.now() - through > 3600000 ||
    process.env.CATALOGUE_EMBEDDINGS_BINDING !== dailyBinding(target, since)
  )
    throw new Error('DAILY_EMBEDDING_AUTHORIZATION_REQUIRED');
  return Object.freeze({ syncRunId: sync.id, since: Date.parse(since), through });
}
