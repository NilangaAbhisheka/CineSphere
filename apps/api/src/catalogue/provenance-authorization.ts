import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { isUUID } from 'class-validator';
import { BackfillPlan } from './provenance-backfill.service.js';

export type ExecutionTarget = BackfillPlan['database'] & { serverAddress: string; role: string };
export type MigrationState = Array<{ name: string; checksum: string }>;
export type ExecutionPolicy = 'DISPOSABLE_REHEARSAL_ONLY' | 'OWNER_APPROVED_DEVELOPMENT_ONCE';

export interface BackfillAuthorization {
  previousAuthorizationDigest: string | null;
  version: 1;
  scope: 'M1C_UNKNOWN_TO_TMDB';
  policy: ExecutionPolicy;
  runId: string;
  planDigest: string;
  target: ExecutionTarget;
  migrationDigest: string;
  evidenceDigest: string;
  candidates: { total: number; movies: number; tv: number; identityDigest: string };
  backupManifestDigest: string;
  journalPath: string;
  approvedAt: string;
  expiresAt: string;
}
export interface BackupManifest {
  version: 1;
  source: ExecutionTarget;
  migrationDigest: string;
  createdAt: string;
  tool: 'pg_dump';
  toolVersion: string;
  format: 'custom';
  archivePath: string;
  archiveSha256: string;
  restoreReportPath: string;
  restoreReportSha256: string;
}
export interface RestoreReport {
  version: 1;
  archiveSha256: string;
  source: ExecutionTarget;
  restoredTarget: ExecutionTarget;
  migrationDigest: string;
  verifiedAt: string;
  // Full schema/data fingerprints produced by the restore verifier, not a success boolean.
  sourceFingerprint: string;
  restoredFingerprint: string;
  sourceRows: number;
  restoredRows: number;
  restoreExitCode: 0;
}

export function artifactDigest(value: unknown): string {
  const canonical = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(canonical);
    if (item !== null && typeof item === 'object')
      return Object.fromEntries(
        Object.entries(item)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, v]) => [k, canonical(v)]),
      );
    return item;
  };
  return createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');
}
function requireCondition(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Execution authorization refused: ${message}.`);
}
function record(value: unknown, keys: string[]): Record<string, unknown> {
  requireCondition(
    value !== null && typeof value === 'object' && !Array.isArray(value),
    'invalid object',
  );
  const r = value as Record<string, unknown>;
  requireCondition(
    Object.keys(r).sort().join(',') === keys.sort().join(','),
    'missing or unsupported fields',
  );
  return r;
}
function hash(value: unknown): asserts value is string {
  requireCondition(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value), 'invalid SHA-256');
}
function count(value: unknown): asserts value is number {
  requireCondition(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0,
    'invalid count',
  );
}
function time(value: unknown): number {
  requireCondition(
    typeof value === 'string' &&
      /^\d{4}-\d\d-\d\dT/.test(value) &&
      Number.isFinite(Date.parse(value)),
    'invalid timestamp',
  );
  return Date.parse(value);
}
function target(value: unknown): asserts value is ExecutionTarget {
  const r = record(value, [
    'databaseName',
    'databaseOid',
    'systemIdentifier',
    'port',
    'serverAddress',
    'role',
  ]);
  requireCondition(
    typeof r.databaseName === 'string' && /^[a-zA-Z0-9_]+$/.test(r.databaseName),
    'invalid database name',
  );
  requireCondition(
    typeof r.systemIdentifier === 'string' && /^\d+$/.test(r.systemIdentifier),
    'invalid system identifier',
  );
  count(r.databaseOid);
  count(r.port);
  requireCondition(r.databaseOid > 0 && r.port > 0 && r.port <= 65535, 'invalid database identity');
  requireCondition(
    typeof r.serverAddress === 'string' &&
      r.serverAddress.length > 0 &&
      typeof r.role === 'string' &&
      /^[a-zA-Z0-9_]+$/.test(r.role),
    'invalid server or role',
  );
}
function localPath(value: unknown): asserts value is string {
  requireCondition(
    typeof value === 'string' && path.isAbsolute(value) && !value.startsWith('\\\\'),
    'absolute local path required',
  );
}
export function assertAuthorization(
  value: unknown,
  approvedDigest: string,
  now = Date.now(),
): asserts value is BackfillAuthorization {
  const r = record(value, [
    'version',
    'previousAuthorizationDigest',
    'scope',
    'policy',
    'runId',
    'planDigest',
    'target',
    'migrationDigest',
    'evidenceDigest',
    'candidates',
    'backupManifestDigest',
    'journalPath',
    'approvedAt',
    'expiresAt',
  ]);
  requireCondition(
    r.version === 1 &&
      r.scope === 'M1C_UNKNOWN_TO_TMDB' &&
      (r.policy === 'DISPOSABLE_REHEARSAL_ONLY' || r.policy === 'OWNER_APPROVED_DEVELOPMENT_ONCE'),
    'unsupported version, scope or target policy',
  );
  if (r.previousAuthorizationDigest !== null) hash(r.previousAuthorizationDigest);
  requireCondition(typeof r.runId === 'string' && isUUID(r.runId, 4), 'invalid execution run ID');
  target(r.target);
  localPath(r.journalPath);
  for (const k of ['planDigest', 'migrationDigest', 'evidenceDigest', 'backupManifestDigest'])
    hash(r[k]);
  const c = record(r.candidates, ['total', 'movies', 'tv', 'identityDigest']);
  count(c.total);
  count(c.movies);
  count(c.tv);
  hash(c.identityDigest);
  requireCondition(c.total === c.movies + c.tv, 'candidate counts do not reconcile');
  const approved = time(r.approvedAt),
    expires = time(r.expiresAt);
  requireCondition(
    approved <= now && expires > now && expires > approved && expires - approved <= 60 * 60 * 1000,
    'expired or invalid approval window (maximum one hour)',
  );
  hash(approvedDigest);
  requireCondition(artifactDigest(value) === approvedDigest, 'approval digest mismatch');
}
/** A digest detects artifact substitution; it does not attest human approval.
 * The operator separately supplies the reviewed run identity for owner mode. */
export function assertExecutionIntent(
  approval: BackfillAuthorization,
  requestedPolicy: string,
  execute: boolean,
  ownerApprovedRunId?: string,
): void {
  requireCondition(
    execute === true && requestedPolicy === approval.policy,
    'explicit matching policy and execution flag required',
  );
  if (approval.policy === 'OWNER_APPROVED_DEVELOPMENT_ONCE')
    requireCondition(
      ownerApprovedRunId === approval.runId,
      'separate owner-approved run ID required',
    );
  else
    requireCondition(
      ownerApprovedRunId === undefined,
      'owner confirmation cannot be used with rehearsal policy',
    );
}

export function expectedCandidates(plan: BackfillPlan): BackfillAuthorization['candidates'] {
  const candidates = [...plan.candidates].sort(
    (a, b) => a.mediaType.localeCompare(b.mediaType) || a.tmdbId - b.tmdbId,
  );
  return {
    total: candidates.length,
    movies: candidates.filter((c) => c.mediaType === 'MOVIE').length,
    tv: candidates.filter((c) => c.mediaType === 'TV').length,
    identityDigest: artifactDigest(
      candidates.map((c) => ({ mediaType: c.mediaType, id: c.id, tmdbId: c.tmdbId })),
    ),
  };
}
export function readArtifact(file: string): unknown {
  localPath(file);
  requireCondition(
    !fs.lstatSync(file).isSymbolicLink() &&
      fs.statSync(file).isFile() &&
      fs.statSync(file).size <= 8 * 1024 * 1024,
    'invalid artifact file',
  );
  return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
}
export async function fileSha256(file: string): Promise<string> {
  localPath(file);
  requireCondition(
    !fs.lstatSync(file).isSymbolicLink() && fs.statSync(file).isFile(),
    'invalid evidence file',
  );
  const hasher = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hasher.update(chunk as Buffer);
  return hasher.digest('hex');
}
export async function validateBackup(
  value: unknown,
  approval: Pick<
    BackfillAuthorization,
    'backupManifestDigest' | 'target' | 'migrationDigest' | 'approvedAt'
  >,
  now = Date.now(),
  existingRun = false,
): Promise<void> {
  const b = record(value, [
    'version',
    'source',
    'migrationDigest',
    'createdAt',
    'tool',
    'toolVersion',
    'format',
    'archivePath',
    'archiveSha256',
    'restoreReportPath',
    'restoreReportSha256',
  ]);
  requireCondition(
    b.version === 1 &&
      b.tool === 'pg_dump' &&
      b.format === 'custom' &&
      typeof b.toolVersion === 'string' &&
      /^16\.\d+$/.test(b.toolVersion),
    'unsupported backup format/tool',
  );
  target(b.source);
  hash(b.migrationDigest);
  hash(b.archiveSha256);
  hash(b.restoreReportSha256);
  localPath(b.archivePath);
  localPath(b.restoreReportPath);
  requireCondition(
    artifactDigest(value) === approval.backupManifestDigest,
    'backup manifest mismatch',
  );
  requireCondition(
    artifactDigest(b.source) === artifactDigest(approval.target) &&
      b.migrationDigest === approval.migrationDigest,
    'backup source mismatch',
  );
  const created = time(b.createdAt);
  requireCondition(
    created <= time(approval.approvedAt) && (existingRun || now - created <= 24 * 60 * 60 * 1000),
    'backup is stale or postdates approval',
  );
  requireCondition(
    (await fileSha256(b.archivePath)) === b.archiveSha256,
    'backup archive hash mismatch',
  );
  const descriptor = fs.openSync(b.archivePath, 'r');
  try {
    const magic = Buffer.alloc(5);
    fs.readSync(descriptor, magic, 0, 5, 0);
    requireCondition(magic.toString() === 'PGDMP', 'not a PostgreSQL custom archive');
  } finally {
    fs.closeSync(descriptor);
  }
  requireCondition(
    (await fileSha256(b.restoreReportPath)) === b.restoreReportSha256,
    'restore report hash mismatch',
  );
  const r = record(readArtifact(b.restoreReportPath), [
    'version',
    'archiveSha256',
    'source',
    'restoredTarget',
    'migrationDigest',
    'verifiedAt',
    'sourceFingerprint',
    'restoredFingerprint',
    'sourceRows',
    'restoredRows',
    'restoreExitCode',
  ]);
  target(r.source);
  target(r.restoredTarget);
  hash(r.sourceFingerprint);
  hash(r.restoredFingerprint);
  count(r.sourceRows);
  count(r.restoredRows);
  requireCondition(
    r.version === 1 &&
      r.restoreExitCode === 0 &&
      r.archiveSha256 === b.archiveSha256 &&
      r.migrationDigest === b.migrationDigest &&
      artifactDigest(r.source) === artifactDigest(b.source),
    'restore evidence mismatch',
  );
  requireCondition(
    r.sourceFingerprint === r.restoredFingerprint && r.sourceRows === r.restoredRows,
    'restore reconciliation mismatch',
  );
  requireCondition(
    /^(?:cinesphere_test|cinesphere_e2e|test|e2e)_/.test(r.restoredTarget.databaseName) &&
      (r.restoredTarget.systemIdentifier !== r.source.systemIdentifier ||
        r.restoredTarget.databaseOid !== r.source.databaseOid),
    'restore must target a distinct disposable database',
  );
  requireCondition(
    time(r.verifiedAt) >= created && time(r.verifiedAt) <= time(approval.approvedAt),
    'restore evidence must precede approval',
  );
}
