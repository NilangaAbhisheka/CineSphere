import * as fs from 'fs';
import * as path from 'path';
import { performance } from 'perf_hooks';
import { isUUID } from 'class-validator';
import { artifactDigest } from '../catalogue/provenance-authorization.js';
import type { DisposableEmbeddingTarget } from '../database/vector-embedding.repository.js';

export interface DevelopmentGenerationRequest {
  version: 1;
  operation: 'M1D_DEVELOPMENT_GENERATION_V1';
  classification: 'DEVELOPMENT';
  id: string;
  issuedAt: string;
  expiresAt: string;
  target: DisposableEmbeddingTarget & { databaseName: 'cinesphere'; role: string };
  receiptDirectory: string;
  run: {
    python: string;
    script: string;
    reportPath: string;
    maxCandidates?: number;
    batchSize?: number;
  };
}
export interface DevelopmentGenerationPermit {
  readonly kind: 'DEVELOPMENT_GENERATION';
  readonly request: Readonly<DevelopmentGenerationRequest>;
}
interface AuthorizationState {
  request: DevelopmentGenerationRequest;
  digest: string;
  used: boolean;
  check: () => void;
}
const permits = new WeakMap<DevelopmentGenerationPermit, AuthorizationState>();
function requireAuthorization(value: unknown): asserts value {
  if (!value) throw new Error('GENERATION_AUTHORIZATION_REQUIRED');
}
function object(
  value: unknown,
  required: string[],
  optional: string[] = [],
): Record<string, unknown> {
  requireAuthorization(value !== null && typeof value === 'object' && !Array.isArray(value));
  const record = value as Record<string, unknown>;
  requireAuthorization(
    required.every((key) => Object.hasOwn(record, key)) &&
      Object.keys(record).every((key) => required.includes(key) || optional.includes(key)),
  );
  return record;
}
function absolute(value: unknown): asserts value is string {
  requireAuthorization(
    typeof value === 'string' &&
      path.isAbsolute(value) &&
      !value.startsWith('\\\\') &&
      !value.includes('\0'),
  );
}
function timestamp(value: unknown): number {
  requireAuthorization(
    typeof value === 'string' &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString() === value,
  );
  return Date.parse(value);
}

/** Trusted operator API, not owner authentication. As with provenance execution,
 * the digest and exact request ID must arrive through the independently approved
 * owner channel. No environment flag, default approval, connection or CLI fallback.
 * The owner approves the exact target, paths, bounds and one-use time window.
 */
export function authorizeDevelopmentGeneration(
  value: unknown,
  approvedDigest: string,
  confirmationId: string,
): DevelopmentGenerationPermit {
  const r = object(value, [
    'version',
    'operation',
    'classification',
    'id',
    'issuedAt',
    'expiresAt',
    'target',
    'receiptDirectory',
    'run',
  ]);
  requireAuthorization(
    r.version === 1 &&
      r.operation === 'M1D_DEVELOPMENT_GENERATION_V1' &&
      r.classification === 'DEVELOPMENT' &&
      typeof r.id === 'string' &&
      isUUID(r.id, 4) &&
      r.id === r.id.toLowerCase() &&
      confirmationId === r.id,
  );
  const t = object(r.target, [
    'databaseName',
    'databaseOid',
    'systemIdentifier',
    'serverAddress',
    'port',
    'role',
  ]);
  requireAuthorization(
    t.databaseName === 'cinesphere' &&
      Number.isSafeInteger(t.databaseOid) &&
      Number(t.databaseOid) > 0 &&
      typeof t.systemIdentifier === 'string' &&
      /^\d+$/.test(t.systemIdentifier) &&
      typeof t.serverAddress === 'string' &&
      t.serverAddress.length > 0 &&
      Number.isSafeInteger(t.port) &&
      Number(t.port) > 0 &&
      Number(t.port) <= 65535 &&
      typeof t.role === 'string' &&
      /^[a-zA-Z0-9_]+$/.test(t.role),
  );
  const run = object(r.run, ['python', 'script', 'reportPath'], ['maxCandidates', 'batchSize']);
  const maximum = Object.hasOwn(run, 'maxCandidates') ? run.maxCandidates : 16;
  const batch = Object.hasOwn(run, 'batchSize') ? run.batchSize : 4;
  if (
    !Number.isInteger(maximum) ||
    Number(maximum) < 1 ||
    Number(maximum) > 32 ||
    !Number.isInteger(batch) ||
    Number(batch) < 1 ||
    Number(batch) > 32
  ) {
    throw new Error('INVALID_RUN_OPTIONS');
  }
  for (const key of ['python', 'script', 'reportPath']) absolute(run[key]);
  absolute(r.receiptDirectory);
  const issued = timestamp(r.issuedAt),
    expires = timestamp(r.expiresAt),
    wall = Date.now();
  requireAuthorization(
    issued <= wall && expires > wall && expires > issued && expires - issued <= 60 * 60 * 1000,
  );
  requireAuthorization(
    typeof approvedDigest === 'string' &&
      /^[a-f0-9]{64}$/.test(approvedDigest) &&
      artifactDigest(value) === approvedDigest,
  );
  const request = JSON.parse(JSON.stringify(value)) as DevelopmentGenerationRequest;
  Object.freeze(request.target);
  Object.freeze(request.run);
  Object.freeze(request);
  const mono = performance.now();
  let lastWall = wall;
  const check = (): void => {
    const now = Date.now();
    if (now < lastWall || now >= expires || performance.now() - mono >= expires - wall)
      throw new Error('GENERATION_AUTHORIZATION_EXPIRED');
    lastWall = now;
  };
  const permit = Object.freeze({ kind: 'DEVELOPMENT_GENERATION' as const, request });
  permits.set(permit, { request, digest: approvedDigest, used: false, check });
  return permit;
}

/** Fail closed: even failed identity lookup/receipt persistence consumes this attempt.
 * Receipts are never deleted or renewed here. Trusted receipt-directory ownership
 * and retention (including parent-directory durability) remain operator prerequisites.
 */
export function consumeDevelopmentGenerationPermit(permit: DevelopmentGenerationPermit): {
  request: DevelopmentGenerationRequest;
  check: () => void;
} {
  const state = permits.get(permit);
  requireAuthorization(state);
  if (state.used) throw new Error('GENERATION_AUTHORIZATION_REPLAY');
  state.check();
  state.used = true;
  const directory = fs.lstatSync(state.request.receiptDirectory);
  requireAuthorization(directory.isDirectory() && !directory.isSymbolicLink());
  const receipt = path.join(state.request.receiptDirectory, `${state.request.id}.json`);
  const fd = fs.openSync(receipt, 'wx', 0o600);
  try {
    fs.writeFileSync(
      fd,
      JSON.stringify({
        operation: state.request.operation,
        id: state.request.id,
        approvedDigest: state.digest,
        consumedAt: new Date().toISOString(),
      }) + '\n',
    );
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  state.check();
  return { request: state.request, check: state.check };
}

/** Synchronous final launch check; also valid after the one-use receipt is consumed. */
export function checkDevelopmentGenerationPermit(permit: DevelopmentGenerationPermit): void {
  const state = permits.get(permit);
  requireAuthorization(state);
  state.check();
}
