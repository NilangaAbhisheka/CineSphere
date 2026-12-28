import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { performance } from 'perf_hooks';
import {
  artifactDigest,
  ExecutionTarget,
  validateBackup,
} from '../catalogue/provenance-authorization.js';
import type { MigrationAOptions } from './migration-a-execution.js';
import type { DatabaseSnapshot } from './provenance-rehearsal.js';

export type DevelopmentTargetClassification = 'DEVELOPMENT' | 'DEVELOPMENT_REHEARSAL';
type Operation = 'READ_ONLY_PREFLIGHT' | 'MIGRATION_A_EXECUTION';
type PackageOptions = Omit<
  MigrationAOptions,
  'policy' | 'databaseUrl' | 'confirm' | 'evidenceDirectory'
>;
export interface DevelopmentMigrationAPackage {
  version: 1;
  classification: DevelopmentTargetClassification;
  migration: '20261204090000_m1d_taxonomy_rename_integrity';
  options: PackageOptions;
  identityEvidencePath: string;
  identityEvidenceSha256: string;
  sourceHashes: Record<string, string>;
  receiptDirectory: string;
}
export interface MigrationAOwnerGrant {
  version: 1;
  id: string;
  operation: Operation;
  classification: DevelopmentTargetClassification;
  packageDigest: string;
  issuedAt: string;
  expiresAt: string;
  approval: string;
}
export interface DevelopmentMigrationARequest {
  package: DevelopmentMigrationAPackage;
  packageSha256: string;
  readOnlyGrant: MigrationAOwnerGrant;
  readOnlyGrantSha256: string;
  executionGrant: MigrationAOwnerGrant;
  executionGrantSha256: string;
  databaseUrl: string;
  evidenceDirectory: string;
  confirm: (challenge: string) => Promise<string>;
}
export interface DevelopmentMigrationACapability {
  readonly kind: 'MIGRATION_A_DEVELOPMENT_CAPABILITY';
}
interface CapabilityState {
  request: DevelopmentMigrationARequest;
  started: boolean;
  consumed: boolean;
  lastWall: number;
  lastMonotonic: number;
  grantDeadline: number;
}
const capabilities = new WeakMap<DevelopmentMigrationACapability, CapabilityState>();
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const HASH = /^[a-f0-9]{64}$/;
function gate(value: unknown, reason: string): asserts value {
  if (!value) throw new Error('Migration A refused: ' + reason);
}
function sha(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}
function file(filePath: string): Buffer {
  gate(path.isAbsolute(filePath), 'absolute evidence path required');
  for (let current = path.resolve(filePath); ; current = path.dirname(current)) {
    gate(!fs.lstatSync(current).isSymbolicLink(), 'evidence link forbidden');
    if (path.dirname(current) === current) break;
  }
  return fs.readFileSync(filePath);
}
function directory(value: string): void {
  gate(
    path.isAbsolute(value) && fs.statSync(value).isDirectory(),
    'existing absolute receipt directory required',
  );
  for (let current = path.resolve(value); ; current = path.dirname(current)) {
    gate(!fs.lstatSync(current).isSymbolicLink(), 'receipt link forbidden');
    if (path.dirname(current) === current) break;
  }
}
export function validateDevelopmentMigrationATarget(
  url: string,
  target: ExecutionTarget,
  classification: DevelopmentTargetClassification,
  endpoint: { host: string; port: number },
): void {
  gate(
    classification === 'DEVELOPMENT' || classification === 'DEVELOPMENT_REHEARSAL',
    'explicit target classification required',
  );
  gate(
    classification === 'DEVELOPMENT'
      ? target.databaseName === 'cinesphere'
      : /^cinesphere_test_m1d_[a-f0-9]{32}$/.test(target.databaseName),
    'target classification mismatch',
  );
  gate(
    Number.isInteger(target.databaseOid) &&
      target.databaseOid > 0 &&
      /^\d+$/.test(target.systemIdentifier) &&
      target.role.length > 0 &&
      target.serverAddress.length > 0,
    'invalid independently verified identity',
  );
  const parsed = new URL(url);
  gate(
    ['postgresql:', 'postgres:'].includes(parsed.protocol) && !parsed.hash,
    'invalid explicit datasource',
  );
  gate(
    decodeURIComponent(parsed.pathname.slice(1)) === target.databaseName &&
      decodeURIComponent(parsed.username) === target.role,
    'datasource target or role mismatch',
  );
  gate(
    parsed.hostname === endpoint.host &&
      Number(parsed.port || 5432) === endpoint.port &&
      endpoint.port === target.port,
    'datasource endpoint mismatch',
  );
  gate(
    [...parsed.searchParams].every(([k, v]) => k === 'schema' && v === 'public') &&
      parsed.searchParams.getAll('schema').length <= 1,
    'datasource override forbidden',
  );
}
export function validateMigrationAOwnerGrant(
  value: unknown,
  digest: string,
  operation: Operation,
  packageDigest: string,
  classification: DevelopmentTargetClassification,
  now = Date.now(),
): asserts value is MigrationAOwnerGrant {
  gate(value !== null && typeof value === 'object', 'explicit owner grant required');
  const g = value as MigrationAOwnerGrant;
  gate(
    Object.keys(g).sort().join('|') ===
      [
        'version',
        'id',
        'operation',
        'classification',
        'packageDigest',
        'issuedAt',
        'expiresAt',
        'approval',
      ]
        .sort()
        .join('|'),
    'owner grant shape',
  );
  gate(HASH.test(digest) && artifactDigest(g) === digest, 'owner grant digest mismatch');
  gate(
    g.version === 1 &&
      UUID.test(g.id) &&
      g.operation === operation &&
      g.classification === classification &&
      g.packageDigest === packageDigest,
    'owner grant scope mismatch',
  );
  const issued = Date.parse(g.issuedAt),
    expires = Date.parse(g.expiresAt);
  gate(
    Number.isFinite(issued) &&
      Number.isFinite(expires) &&
      issued <= now &&
      expires > now &&
      expires > issued &&
      expires - issued <= 30 * 60 * 1000,
    'owner grant expired or invalid',
  );
  gate(
    g.approval === `APPROVE ${operation} ${classification} ${packageDigest}`,
    'explicit owner approval missing',
  );
}
/** Local durable single-use ledger. Removing its receipt is outside the trusted-operator model. */
export function claimMigrationAGrant(receiptDirectory: string, id: string, receipt: unknown): void {
  directory(receiptDirectory);
  gate(UUID.test(id), 'invalid grant id');
  const descriptor = fs.openSync(path.join(receiptDirectory, id + '.spent.json'), 'wx', 0o600);
  try {
    fs.writeFileSync(descriptor, JSON.stringify(receipt, null, 2));
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}
/** Fixed source/runtime allowlist: the approved caller cannot omit a launcher/helper or swap an engine. */
export function migrationADevelopmentCodeFiles(): string[] {
  const root = path.resolve(__dirname, '../../../..');
  const names = [
    'scripts/migration-a-execution',
    'scripts/run-migration-a',
    'scripts/migration-a-development-policy',
    'scripts/run-migration-a-development',
    'scripts/provenance-rehearsal',
    'catalogue/provenance-authorization',
  ];
  const cli = require.resolve('prisma/build/index.js');
  const engines = path.resolve(
    path.dirname(require.resolve('@prisma/engines', { paths: [path.dirname(cli)] })),
    '..',
  );
  const engineFiles = fs
    .readdirSync(engines)
    .filter((name) => /^schema-engine-/.test(name) && !name.endsWith('.sha256'));
  gate(engineFiles.length === 1, 'one installed schema engine required');
  return [
    ...names.flatMap((name) => [
      path.join(root, 'apps/api/src', name + '.ts'),
      path.join(root, 'apps/api/dist', name + '.js'),
    ]),
    path.join(root, 'pnpm-lock.yaml'),
    path.join(root, 'apps/api/prisma/schema.prisma'),
    path.join(root, 'apps/api/prisma/migrations/migration_lock.toml'),
    ...fs
      .readdirSync(path.join(root, 'apps/api/prisma/migrations'))
      .filter((name) =>
        fs.existsSync(path.join(root, 'apps/api/prisma/migrations', name, 'migration.sql')),
      )
      .map((name) => path.join(root, 'apps/api/prisma/migrations', name, 'migration.sql')),
    process.execPath,
    cli,
    path.join(engines, engineFiles[0]),
  ].sort();
}
function validatePackage(request: DevelopmentMigrationARequest, now = Date.now()): void {
  const p = request.package;
  gate(
    p?.version === 1 && p.migration === '20261204090000_m1d_taxonomy_rename_integrity',
    'exact Migration A package required',
  );
  gate(
    HASH.test(request.packageSha256) && artifactDigest(p) === request.packageSha256,
    'development package digest mismatch',
  );
  validateDevelopmentMigrationATarget(
    request.databaseUrl,
    p.options.expectedTarget,
    p.classification,
    p.options.expectedEndpoint,
  );
  gate(
    p.options.expectedPgVersion === '160015' &&
      p.options.timeouts.lock === '5s' &&
      p.options.timeouts.statement === '120s',
    'fixed development engine configuration required',
  );
  validateMigrationAOwnerGrant(
    request.readOnlyGrant,
    request.readOnlyGrantSha256,
    'READ_ONLY_PREFLIGHT',
    request.packageSha256,
    p.classification,
    now,
  );
  validateMigrationAOwnerGrant(
    request.executionGrant,
    request.executionGrantSha256,
    'MIGRATION_A_EXECUTION',
    request.packageSha256,
    p.classification,
    now,
  );
  gate(
    request.readOnlyGrant.id !== request.executionGrant.id,
    'separate operation grants required',
  );
  directory(p.receiptDirectory);
  const expected = migrationADevelopmentCodeFiles();
  gate(
    Object.keys(p.sourceHashes).sort().join('|') === expected.join('|'),
    'complete source/runtime hashes required',
  );
  for (const name of expected)
    gate(
      HASH.test(p.sourceHashes[name]) && sha(file(name)) === p.sourceHashes[name],
      'source/runtime changed',
    );
  const bytes = file(p.identityEvidencePath);
  gate(sha(bytes) === p.identityEvidenceSha256, 'independent identity evidence changed');
  const evidence = JSON.parse(bytes.toString()) as {
    version: number;
    operation: string;
    target: ExecutionTarget;
    endpoint: unknown;
    pgVersion: string;
    verifiedAt: string;
    fingerprint: string;
    rows: number;
    migrationDigest: string;
  };
  gate(
    evidence.version === 1 &&
      evidence.operation === 'READ_ONLY_PREFLIGHT' &&
      artifactDigest(evidence.target) === artifactDigest(p.options.expectedTarget) &&
      artifactDigest(evidence.endpoint) === artifactDigest(p.options.expectedEndpoint) &&
      evidence.pgVersion === p.options.expectedPgVersion,
    'independent target evidence mismatch',
  );
  const verified = Date.parse(evidence.verifiedAt);
  gate(
    Number.isFinite(verified) &&
      verified <= Date.parse(request.executionGrant.issuedAt) &&
      now - verified <= 60 * 60 * 1000,
    'independent identity evidence stale',
  );
  gate(
    HASH.test(evidence.fingerprint) &&
      Number.isSafeInteger(evidence.rows) &&
      evidence.rows >= 0 &&
      evidence.migrationDigest === p.options.backupManifest.migrationDigest,
    'independent state evidence invalid',
  );
  gate(typeof request.confirm === 'function', 'explicit operator confirmation required');
}
export async function authorizeDevelopmentMigrationA(
  request: DevelopmentMigrationARequest,
): Promise<DevelopmentMigrationACapability> {
  // Anchor before hashing/backup validation: their elapsed time must consume the budget.
  const monotonic = performance.now();
  const wall = Date.now();
  gate(Number.isFinite(wall) && Number.isFinite(monotonic), 'invalid authorization clock');
  const { confirm, ...values } = request;
  const copy = { ...structuredClone(values), confirm };
  validatePackage(copy);
  gate(
    !fs.existsSync(
      path.join(copy.package.receiptDirectory, copy.executionGrant.id + '.spent.json'),
    ),
    'execution approval already consumed',
  );
  await validateBackup(copy.package.options.backupManifest, {
    target: copy.package.options.expectedTarget,
    migrationDigest: copy.package.options.backupManifest.migrationDigest,
    backupManifestDigest: copy.package.options.backupManifestSha256,
    approvedAt: copy.executionGrant.issuedAt,
  });
  const capability = Object.freeze({ kind: 'MIGRATION_A_DEVELOPMENT_CAPABILITY' as const });
  capabilities.set(capability, {
    request: copy,
    started: false,
    consumed: false,
    lastWall: wall,
    lastMonotonic: monotonic,
    grantDeadline:
      monotonic +
      Math.min(
        Date.parse(copy.readOnlyGrant.expiresAt),
        Date.parse(copy.executionGrant.expiresAt),
      ) -
      wall,
  });
  return capability;
}
export function validateDevelopmentMigrationACapability(
  capability: DevelopmentMigrationACapability,
  options: Omit<MigrationAOptions, 'policy'>,
  snapshot?: DatabaseSnapshot,
): void {
  const state = capabilities.get(capability);
  gate(state, 'unrecognized development capability');
  validatePackage(state.request);
  const {
    databaseUrl,
    evidenceDirectory,
    confirm,
    policy: ignoredPolicy,
    ...actual
  } = options as MigrationAOptions;
  void confirm;
  void ignoredPolicy;
  gate(
    databaseUrl === state.request.databaseUrl &&
      evidenceDirectory === state.request.evidenceDirectory &&
      artifactDigest(actual) === artifactDigest(state.request.package.options),
    'authorized execution options changed',
  );
  if (snapshot) {
    const evidence = JSON.parse(file(state.request.package.identityEvidencePath).toString()) as {
      fingerprint: string;
      rows: number;
    };
    gate(
      snapshot.fingerprint === evidence.fingerprint && snapshot.rows === evidence.rows,
      'fresh state differs from independent evidence',
    );
  }
}
export function beginDevelopmentMigrationA(
  capability: DevelopmentMigrationACapability,
  options: Omit<MigrationAOptions, 'policy'>,
): void {
  validateDevelopmentMigrationACapability(capability, options);
  const state = capabilities.get(capability)!;
  gate(!state.started && !state.consumed, 'development capability already used');
  state.started = true;
}
export function consumeDevelopmentMigrationA(
  capability: DevelopmentMigrationACapability,
  options: Omit<MigrationAOptions, 'policy'>,
  gateDigest: string,
): void {
  validateDevelopmentMigrationACapability(capability, options);
  const state = capabilities.get(capability)!;
  gate(state.started && !state.consumed, 'development capability not available');
  claimMigrationAGrant(state.request.package.receiptDirectory, state.request.executionGrant.id, {
    version: 1,
    operation: 'MIGRATION_A_EXECUTION',
    classification: state.request.package.classification,
    target: state.request.package.options.expectedTarget,
    packageDigest: state.request.packageSha256,
    approvalDigest: state.request.executionGrantSha256,
    gateDigest,
    consumedAt: new Date().toISOString(),
    outcome: 'ATTEMPT_RESERVED_REQUIRES_INSPECTION',
  });
  state.consumed = true;
}

/** No I/O: call after launch preparation, immediately before the process spawn. */
export function assertDevelopmentMigrationALaunchAllowed(
  capability: DevelopmentMigrationACapability,
): void {
  const state = capabilities.get(capability);
  gate(state?.started && state.consumed, 'development capability not consumed');
  const wall = Date.now();
  const monotonic = performance.now();
  gate(
    Number.isFinite(wall) &&
      Number.isFinite(monotonic) &&
      wall >= state.lastWall &&
      monotonic >= state.lastMonotonic,
    'launch clock invalid or moved backward',
  );
  state.lastWall = wall;
  state.lastMonotonic = monotonic;
  for (const grant of [state.request.readOnlyGrant, state.request.executionGrant])
    gate(
      Date.parse(grant.issuedAt) <= wall && wall < Date.parse(grant.expiresAt),
      'owner grant expired at launch',
    );
  gate(monotonic < state.grantDeadline, 'owner grant elapsed deadline expired at launch');
}
