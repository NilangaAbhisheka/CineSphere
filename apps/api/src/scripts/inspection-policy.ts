import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { performance } from 'perf_hooks';
import { createRequire } from 'module';
import {
  INSPECTION_QUERIES,
  INSPECTION_MIGRATIONS,
  INSPECTION_TABLES,
} from './inspection-contract.js';

export const INSPECTION_OPERATION = 'M1D_DEVELOPMENT_READ_ONLY_INSPECTION_V1';
export type InspectionReason =
  | 'AUTHORIZATION'
  | 'EXPIRED'
  | 'CLOCK'
  | 'REPLAY'
  | 'FILESYSTEM'
  | 'RUNTIME_CHANGED'
  | 'TARGET_MISMATCH'
  | 'VISIBILITY'
  | 'HISTORY'
  | 'ACTIVITY'
  | 'LEASES'
  | 'COORDINATION'
  | 'PIPELINE'
  | 'INVENTORY'
  | 'RESULT_SHAPE'
  | 'RESULT_LIMIT'
  | 'QUERY_FORBIDDEN'
  | 'CONNECTION'
  | 'QUERY_FAILED'
  | 'CLEANUP'
  | 'EVIDENCE_INTEGRITY';
export class InspectionError extends Error {
  constructor(readonly reason: InspectionReason) {
    super('Inspection refused: ' + reason);
  }
}
export function insist(value: unknown, reason: InspectionReason): asserts value {
  if (!value) throw new InspectionError(reason);
}
export function inspectionDigest(value: unknown): string {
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
export const INSPECTION_CONTRACT_DIGEST = inspectionDigest({
  version: 1,
  queries: INSPECTION_QUERIES,
  tables: INSPECTION_TABLES,
  migrations: INSPECTION_MIGRATIONS,
});
export interface InspectionTarget {
  databaseName: 'cinesphere';
  databaseOid: number;
  systemIdentifier: string;
  role: string;
  serverAddress: string;
  port: 5432;
  host: 'localhost' | '127.0.0.1';
}
export interface InspectionPackage {
  version: 1;
  operation: typeof INSPECTION_OPERATION;
  classification: 'DEVELOPMENT';
  target: InspectionTarget;
  contractDigest: string;
  runtimeHashes: Record<string, string>;
  evidenceDirectory: string;
  receiptDirectory: string;
  credentialReference: string;
}
export interface InspectionGrant {
  version: 1;
  operation: typeof INSPECTION_OPERATION;
  classification: 'DEVELOPMENT';
  id: string;
  packageDigest: string;
  issuedAt: string;
  expiresAt: string;
  approval: string;
}
export interface InspectionRequest {
  package: InspectionPackage;
  grant: InspectionGrant;
}
export interface InspectionCapability {
  readonly kind: 'READ_ONLY_INSPECTION';
}
export interface InspectionSession {
  readonly package: InspectionPackage;
  readonly grantId: string;
  readonly grantDigest: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly authorizedAt: string;
  lastObservation(): { at: string; elapsedMs: number };
  readonly packageDigest: string;
  check(): number;
  reserve(): void;
}
const states = new WeakMap<
  InspectionCapability,
  {
    request: InspectionRequest;
    used: boolean;
    wall: number;
    mono: number;
    deadline: number;
    startWall: number;
    startMono: number;
  }
>();
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function exact(value: object, keys: string): void {
  insist(Object.keys(value).sort().join(',') === keys.split(',').sort().join(','), 'AUTHORIZATION');
}
function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const v of Object.values(value)) freeze(v);
    Object.freeze(value);
  }
  return value;
}
export function inspectionCodeFiles(): string[] {
  const root = path.resolve(__dirname, '../../../..');
  const extension = path.extname(__filename);
  // Bind complete installed pg dependency package trees, not only entry files.
  const dependencyFiles = new Set<string>(),
    packages = new Set<string>();
  const visit = (manifestPath: string): void => {
    manifestPath = fs.realpathSync(manifestPath);
    if (packages.has(manifestPath)) return;
    packages.add(manifestPath);
    const folder = path.dirname(manifestPath);
    const walk = (directory: string): void => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.name === 'node_modules') continue;
        const file = path.join(directory, entry.name);
        insist(!entry.isSymbolicLink(), 'RUNTIME_CHANGED');
        if (entry.isDirectory()) walk(file);
        else if (entry.isFile()) dependencyFiles.add(file);
      }
    };
    walk(folder);
    const metadata = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    const dependencyManifest = (name: string): string => {
      let current = path.dirname(createRequire(manifestPath).resolve(name));
      for (;;) {
        const candidate = path.join(current, 'package.json');
        if (
          fs.existsSync(candidate) &&
          (JSON.parse(fs.readFileSync(candidate, 'utf8')) as { name: string }).name === name
        )
          return candidate;
        const parent = path.dirname(current);
        insist(parent !== current, 'RUNTIME_CHANGED');
        current = parent;
      }
    };
    for (const dependency of Object.keys(metadata.dependencies ?? {}))
      visit(dependencyManifest(dependency));
    for (const dependency of Object.keys(metadata.optionalDependencies ?? {})) {
      let resolved: string;
      try {
        resolved = dependencyManifest(dependency);
      } catch {
        continue;
      } // Absent optional packages are not loaded by the fixed client configuration.
      visit(resolved);
    }
  };
  visit(require.resolve('pg/package.json'));
  return [
    ...new Set([
      ...dependencyFiles,
      ...['inspection-contract', 'inspection-policy', 'development-inspection'].flatMap((name) => [
        path.join(root, 'apps/api/src/scripts', name + '.ts'),
        path.join(__dirname, name + extension),
      ]),
      path.join(root, 'pnpm-lock.yaml'),
      process.execPath,
      require.resolve('pg'),
      require.resolve('pg/package.json'),
    ]),
  ].sort();
}
export function inspectionNoLinks(file: string): void {
  insist(path.isAbsolute(file), 'FILESYSTEM');
  for (let current = path.resolve(file); ; current = path.dirname(current)) {
    insist(!fs.lstatSync(current).isSymbolicLink(), 'FILESYSTEM');
    if (path.dirname(current) === current) break;
  }
}
function directory(file: string): void {
  inspectionNoLinks(file);
  insist(fs.statSync(file).isDirectory(), 'FILESYSTEM');
}
function runtime(pkg: InspectionPackage): void {
  const names = inspectionCodeFiles();
  insist(Object.keys(pkg.runtimeHashes).sort().join('|') === names.join('|'), 'RUNTIME_CHANGED');
  for (const name of names) {
    inspectionNoLinks(name);
    insist(
      HASH.test(pkg.runtimeHashes[name]) &&
        createHash('sha256').update(fs.readFileSync(name)).digest('hex') ===
          pkg.runtimeHashes[name],
      'RUNTIME_CHANGED',
    );
  }
}
export function durableInspectionFile(file: string, data: string): void {
  inspectionNoLinks(path.dirname(file));
  const fd = fs.openSync(file, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
export function authorizeInspection(input: InspectionRequest): InspectionCapability {
  const mono = performance.now(),
    wall = Date.now();
  insist(Number.isFinite(mono) && Number.isFinite(wall), 'CLOCK');
  insist(input && typeof input === 'object', 'AUTHORIZATION');
  exact(input, 'package,grant');
  const request = structuredClone(input);
  const p = request.package,
    g = request.grant;
  insist(p && g && typeof p === 'object' && typeof g === 'object', 'AUTHORIZATION');
  exact(
    p,
    'version,operation,classification,target,contractDigest,runtimeHashes,evidenceDirectory,receiptDirectory,credentialReference',
  );
  exact(g, 'version,operation,classification,id,packageDigest,issuedAt,expiresAt,approval');
  insist(
    p.version === 1 &&
      g.version === 1 &&
      p.operation === INSPECTION_OPERATION &&
      g.operation === INSPECTION_OPERATION &&
      p.classification === 'DEVELOPMENT' &&
      g.classification === 'DEVELOPMENT' &&
      p.contractDigest === INSPECTION_CONTRACT_DIGEST,
    'AUTHORIZATION',
  );
  const t = p.target;
  insist(t && typeof t === 'object', 'AUTHORIZATION');
  exact(t, 'databaseName,databaseOid,systemIdentifier,role,serverAddress,port,host');
  insist(
    t.databaseName === 'cinesphere' &&
      Number.isSafeInteger(t.databaseOid) &&
      t.databaseOid > 0 &&
      /^[0-9]+$/.test(t.systemIdentifier) &&
      /^[a-z_][a-z0-9_]*$/.test(t.role) &&
      /^[0-9a-fA-F.:/]+$/.test(t.serverAddress) &&
      t.port === 5432 &&
      ['localhost', '127.0.0.1'].includes(t.host),
    'AUTHORIZATION',
  );
  insist(
    typeof p.credentialReference === 'string' &&
      /^[a-zA-Z0-9_.-]{1,100}$/.test(p.credentialReference),
    'AUTHORIZATION',
  );
  const issued = Date.parse(g.issuedAt),
    expires = Date.parse(g.expiresAt);
  insist(
    Number.isFinite(issued) &&
      Number.isFinite(expires) &&
      new Date(issued).toISOString() === g.issuedAt &&
      new Date(expires).toISOString() === g.expiresAt &&
      issued <= wall &&
      wall < expires &&
      expires - issued > 0 &&
      expires - issued <= 1800000,
    'AUTHORIZATION',
  );
  insist(
    UUID.test(g.id) &&
      HASH.test(g.packageDigest) &&
      g.packageDigest === inspectionDigest(p) &&
      g.approval ===
        `APPROVE ${INSPECTION_OPERATION} ${g.id} ${g.packageDigest} ${g.issuedAt} ${g.expiresAt}`,
    'AUTHORIZATION',
  );
  directory(p.evidenceDirectory);
  directory(p.receiptDirectory);
  insist(
    path.resolve(p.evidenceDirectory) !== path.resolve(p.receiptDirectory) &&
      fs.readdirSync(p.evidenceDirectory).length === 0,
    'FILESYSTEM',
  );
  insist(!fs.existsSync(path.join(p.receiptDirectory, g.id + '.spent.json')), 'REPLAY');
  runtime(p);
  const cap = Object.freeze({ kind: 'READ_ONLY_INSPECTION' as const });
  states.set(cap, {
    request: freeze(request),
    used: false,
    startWall: wall,
    startMono: mono,
    wall,
    mono,
    deadline: mono + Math.min(expires - wall, 600000),
  });
  return cap;
}
export function beginInspection(cap: InspectionCapability): InspectionSession {
  const state = states.get(cap);
  insist(state && !state.used, 'REPLAY');
  state.used = true;
  const p = state.request.package,
    g = state.request.grant;
  const check = (): number => {
    const wall = Date.now(),
      mono = performance.now();
    insist(
      Number.isFinite(wall) && Number.isFinite(mono) && wall >= state.wall && mono >= state.mono,
      'CLOCK',
    );
    state.wall = wall;
    state.mono = mono;
    insist(wall < Date.parse(g.expiresAt) && mono < state.deadline, 'EXPIRED');
    return Math.min(state.deadline - mono, Date.parse(g.expiresAt) - wall);
  };
  check();
  runtime(p);
  check();
  let reserved = false;
  return Object.freeze({
    package: p,
    grantId: g.id,
    grantDigest: inspectionDigest(g),
    issuedAt: g.issuedAt,
    expiresAt: g.expiresAt,
    authorizedAt: new Date(state.startWall).toISOString(),
    lastObservation: (): { at: string; elapsedMs: number } => ({
      at: new Date(state.wall).toISOString(),
      elapsedMs: state.mono - state.startMono,
    }),
    packageDigest: g.packageDigest,
    check,
    reserve: (): void => {
      insist(!reserved, 'REPLAY');
      reserved = true;
      directory(p.evidenceDirectory);
      insist(fs.readdirSync(p.evidenceDirectory).length === 0, 'FILESYSTEM');
      check();
      insist(!fs.existsSync(path.join(p.receiptDirectory, g.id + '.spent.json')), 'REPLAY');
      durableInspectionFile(
        path.join(p.receiptDirectory, g.id + '.spent.json'),
        JSON.stringify({
          version: 1,
          operation: INSPECTION_OPERATION,
          grantId: g.id,
          grantDigest: inspectionDigest(g),
          issuedAt: g.issuedAt,
          expiresAt: g.expiresAt,
          packageDigest: g.packageDigest,
          outcome: 'ATTEMPT_RESERVED',
          reservedAt: new Date(state.wall).toISOString(),
        }),
      );
      check();
    },
  });
}
