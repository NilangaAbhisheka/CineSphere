import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash, randomUUID } from 'crypto';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { spawn } from 'child_process';
import { artifactDigest, BackupManifest } from '../catalogue/provenance-authorization.js';
import * as policy from './migration-a-development-policy.js';
import {
  executeAuthorizedDevelopmentMigrationA,
  MIGRATION_A,
  MIGRATION_A_PREDECESSORS,
} from './migration-a-execution.js';

let mockWall = 0;
let mockMono = 0;
let mockPhase = '';
let mockSnapshot: unknown;
let mockTarget: unknown;
jest.mock('perf_hooks', () => ({ performance: { now: () => mockMono } }));
jest.mock('pg', () => ({
  Client: jest.fn().mockImplementation(() => ({
    connect: jest.fn().mockResolvedValue(undefined),
    end: jest.fn().mockResolvedValue(undefined),
    on: jest.fn(),
    query: jest.fn(async (sql: string) => ({
      rows: [
        sql.includes('current_database() AS')
          ? mockTarget
          : { version: '160015', locked: true, clear: true },
      ],
    })),
  })),
}));
jest.mock('./provenance-rehearsal.js', () => ({
  ...jest.requireActual('./provenance-rehearsal.js'),
  snapshot: jest.fn(async () => mockSnapshot),
}));
jest.mock('../catalogue/provenance-authorization.js', () => ({
  ...jest.requireActual('../catalogue/provenance-authorization.js'),
  validateBackup: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('child_process', () => ({ ...jest.requireActual('child_process'), spawn: jest.fn() }));

const rawFs = jest.requireActual<typeof fs>('fs');
const base = Date.UTC(2026, 11, 18);
const hash = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');
const cached = new Map<string, Buffer>();
let root: string;
let onRead: (file: string) => void;
let onOpen: (file: string) => void;
let onReceipt: (operation: string) => void;
let corrupt = false;
const target = {
  databaseName: 'cinesphere_test_m1d_' + 'a'.repeat(32),
  databaseOid: 900001,
  systemIdentifier: '123456789',
  serverAddress: '127.0.0.1/32',
  port: 5432,
  role: 'test_operator',
};
function advance(ms: number): void {
  mockWall += ms;
  mockMono += ms;
}
function fixture(roTtl = 15000, exTtl = 15000): policy.DevelopmentMigrationARequest {
  const write = (name: string, value: string | Buffer): string => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value);
    return file;
  };
  const bundle = path.join(root, 'bundle');
  const files: Record<string, string> = {};
  const names = [
    'schema.prisma',
    'migrations/migration_lock.toml',
    ...[...MIGRATION_A_PREDECESSORS.map((m) => m.name), MIGRATION_A].map(
      (n) => 'migrations/' + n + '/migration.sql',
    ),
  ];
  for (const name of names) {
    const bytes = fs.readFileSync(
      name === 'schema.prisma'
        ? path.join(__dirname, 'fixtures/migration-a.prisma')
        : path.resolve(__dirname, '../../prisma', name),
    );
    write('bundle/' + name, bytes);
    files[name] = hash(bytes);
  }
  const manifest = JSON.stringify({ version: 1, files });
  write('bundle/manifest.json', manifest);
  const migrationDigest = artifactDigest(MIGRATION_A_PREDECESSORS);
  const archivePath = write('fixture.dump', 'PGDMP offline fixture');
  const report = JSON.stringify({ sourceFingerprint: 'b'.repeat(64), sourceRows: 0 });
  const restoreReportPath = write('restore.json', report);
  const backupManifest: BackupManifest = {
    version: 1,
    source: target,
    migrationDigest,
    createdAt: new Date(base - 3000).toISOString(),
    tool: 'pg_dump',
    toolVersion: '16.15',
    format: 'custom',
    archivePath,
    archiveSha256: hash(fs.readFileSync(archivePath)),
    restoreReportPath,
    restoreReportSha256: hash(report),
  };
  const identity = JSON.stringify({
    version: 1,
    operation: 'READ_ONLY_PREFLIGHT',
    target,
    endpoint: { host: 'localhost', port: 5432 },
    pgVersion: '160015',
    verifiedAt: new Date(base - 2000).toISOString(),
    fingerprint: 'b'.repeat(64),
    rows: 0,
    migrationDigest,
  });
  const identityEvidencePath = write('identity.json', identity);
  const receiptDirectory = path.join(root, 'receipts');
  const evidenceDirectory = path.join(root, 'evidence');
  fs.mkdirSync(receiptDirectory);
  fs.mkdirSync(evidenceDirectory);
  const pkg: policy.DevelopmentMigrationAPackage = {
    version: 1,
    classification: 'DEVELOPMENT_REHEARSAL',
    migration: MIGRATION_A,
    options: {
      expectedTarget: target,
      expectedEndpoint: { host: 'localhost', port: 5432 },
      expectedPgVersion: '160015',
      timeouts: { lock: '5s', statement: '120s' },
      bundleDirectory: bundle,
      manifestSha256: hash(manifest),
      backupManifest,
      backupManifestSha256: artifactDigest(backupManifest),
    },
    identityEvidencePath,
    identityEvidenceSha256: hash(identity),
    sourceHashes: Object.fromEntries([...cached].map(([file, bytes]) => [file, hash(bytes)])),
    receiptDirectory,
  };
  const digest = artifactDigest(pkg);
  const grant = (
    operation: policy.MigrationAOwnerGrant['operation'],
    ttl: number,
  ): policy.MigrationAOwnerGrant => ({
    version: 1,
    id: randomUUID(),
    operation,
    classification: 'DEVELOPMENT_REHEARSAL',
    packageDigest: digest,
    issuedAt: new Date(base).toISOString(),
    expiresAt: new Date(base + ttl).toISOString(),
    approval: 'APPROVE ' + operation + ' DEVELOPMENT_REHEARSAL ' + digest,
  });
  const readOnlyGrant = grant('READ_ONLY_PREFLIGHT', roTtl),
    executionGrant = grant('MIGRATION_A_EXECUTION', exTtl);
  return {
    package: pkg,
    packageSha256: digest,
    readOnlyGrant,
    readOnlyGrantSha256: artifactDigest(readOnlyGrant),
    executionGrant,
    executionGrantSha256: artifactDigest(executionGrant),
    databaseUrl: 'postgresql://test_operator@localhost:5432/' + target.databaseName,
    evidenceDirectory,
    confirm: async (challenge) => challenge,
  };
}
async function rejectedSpent(
  request: policy.DevelopmentMigrationARequest,
  calls = 0,
): Promise<void> {
  await expect(executeAuthorizedDevelopmentMigrationA(request)).rejects.toThrow();
  expect(spawn).toHaveBeenCalledTimes(calls);
  expect(
    fs.existsSync(
      path.join(request.package.receiptDirectory, request.executionGrant.id + '.spent.json'),
    ),
  ).toBe(true);
  mockWall = base;
  mockMono = 0;
  mockPhase = '';
  corrupt = false;
  onRead = () => undefined;
  onOpen = () => undefined;
  onReceipt = () => undefined;
  await expect(
    executeAuthorizedDevelopmentMigrationA({
      ...request,
      evidenceDirectory: path.join(root, 'replay'),
    }),
  ).rejects.toThrow(/consumed/);
  expect(spawn).toHaveBeenCalledTimes(calls);
}
describe('offline Migration A launch boundary', () => {
  beforeAll(() => {
    for (const file of policy.migrationADevelopmentCodeFiles())
      cached.set(file, fs.readFileSync(file));
  });
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'm1d-b1-offline-'));
    mockWall = base;
    mockMono = 0;
    mockPhase = '';
    corrupt = false;
    onRead = () => undefined;
    onOpen = () => undefined;
    onReceipt = () => undefined;
    mockTarget = target;
    mockSnapshot = {
      target,
      migrations: MIGRATION_A_PREDECESSORS,
      fingerprint: 'b'.repeat(64),
      rows: 0,
    };
    jest.spyOn(Date, 'now').mockImplementation(() => mockWall);
    jest
      .mocked(spawn)
      .mockReset()
      .mockImplementation(() => {
        const child = Object.assign(new EventEmitter(), {
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          kill: jest.fn(),
        });
        queueMicrotask(() => {
          mockPhase = 'post-probe';
          child.emit('close', 0);
        });
        return child as unknown as ReturnType<typeof spawn>;
      });
    const consume = policy.consumeDevelopmentMigrationA;
    jest.spyOn(policy, 'consumeDevelopmentMigrationA').mockImplementation((...args) => {
      mockPhase = 'consume';
      try {
        consume(...args);
      } finally {
        mockPhase = 'after-consume';
      }
    });
    const read = rawFs.readFileSync,
      open = rawFs.openSync,
      write = rawFs.writeFileSync,
      sync = rawFs.fsyncSync,
      close = rawFs.closeSync;
    const receipts = new Set<number>();
    jest.spyOn(rawFs, 'readFileSync').mockImplementation(((
      file: fs.PathOrFileDescriptor,
      ...args: unknown[]
    ) => {
      const name = String(file);
      onRead(name);
      if (cached.has(name) && args.length === 0) {
        return corrupt && mockPhase === 'post-probe' && name === process.execPath
          ? Buffer.from('changed')
          : cached.get(name)!;
      }
      return Reflect.apply(read, rawFs, [file, ...args]);
    }) as typeof fs.readFileSync);
    jest.spyOn(rawFs, 'openSync').mockImplementation((file, flags, mode) => {
      onOpen(String(file));
      const fd = open(file, flags, mode);
      if (String(file).endsWith('.spent.json')) receipts.add(fd);
      return fd;
    });
    jest.spyOn(rawFs, 'writeFileSync').mockImplementation((file, data, options) => {
      write(file, data, options);
      if (typeof file === 'number' && receipts.has(file)) onReceipt('write');
    });
    jest.spyOn(rawFs, 'fsyncSync').mockImplementation((fd) => {
      sync(fd);
      if (receipts.has(fd)) onReceipt('fsync');
    });
    jest.spyOn(rawFs, 'closeSync').mockImplementation((fd) => {
      close(fd);
      if (receipts.delete(fd)) onReceipt('close');
    });
  });
  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });
  it('rejects the original 15s grant with 22s elapsed during consumption hashing', async () => {
    const r = fixture();
    onRead = (file) => {
      if (mockPhase === 'consume' && file === process.execPath) advance(22000);
    };
    await rejectedSpent(r);
  });
  it.each(['write', 'fsync', 'close'])(
    'rejects expiry during receipt %s and retains replay protection',
    async (op) => {
      const r = fixture();
      onReceipt = (operation) => {
        if (operation === op) advance(22000);
      };
      await rejectedSpent(r);
    },
  );
  it.each(['source', 'bundle'])('rejects expiry during post-probe %s validation', async (stage) => {
    const r = fixture();
    onRead = (file) => {
      if (
        mockPhase === 'post-probe' &&
        (stage === 'source'
          ? file === process.execPath
          : file.endsWith('manifest.json') && file.includes('isolated-prefix'))
      )
        advance(22000);
    };
    await rejectedSpent(r, 1);
  });
  it.each(['timeout-probe.log', 'deploy.log'])(
    'rejects exact expiry after opening %s',
    async (name) => {
      const r = fixture();
      onOpen = (file) => {
        if (file.endsWith(name)) advance(15000);
      };
      await rejectedSpent(r, name === 'deploy.log' ? 1 : 0);
    },
  );
  it.each(['readOnly', 'execution'])('requires the %s grant to remain valid', async (which) => {
    const r = fixture(
      which === 'readOnly' ? 15000 : 300000,
      which === 'execution' ? 15000 : 300000,
    );
    onReceipt = (op) => {
      if (op === 'close') advance(15000);
    };
    await rejectedSpent(r);
  });
  it('checks confirmation expiry after deploy-log opening using monotonic time', async () => {
    const r = fixture(300000, 300000);
    onOpen = (file) => {
      if (file.endsWith('deploy.log')) mockMono = 60000;
    };
    await rejectedSpent(r, 1);
  });
  it('does not extend a grant when wall time freezes', async () => {
    const r = fixture();
    onReceipt = (op) => {
      if (op === 'close') mockMono = 22000;
    };
    await rejectedSpent(r);
  });
  it('fails closed on observed wall-clock rollback', async () => {
    const r = fixture();
    onOpen = (file) => {
      if (file.endsWith('deploy.log')) mockWall -= 500;
    };
    await rejectedSpent(r, 1);
  });
  it('counts time spent in initial authorization hashing against the monotonic grant budget', async () => {
    const r = fixture();
    let delayed = false;
    onRead = (file) => {
      if (!delayed && mockPhase === '' && file === process.execPath) {
        delayed = true;
        mockMono = 22000;
      }
    };
    await rejectedSpent(r);
    expect(delayed).toBe(true);
  });
  it.each(['wall', 'monotonic'])(
    'fails closed on invalid %s clock at deployment',
    async (clock) => {
      const r = fixture();
      onOpen = (file) => {
        if (file.endsWith('deploy.log')) {
          if (clock === 'wall') mockWall = NaN;
          else mockMono = NaN;
        }
      };
      await rejectedSpent(r, 1);
    },
  );
  it('fails closed on monotonic rollback at deployment', async () => {
    const r = fixture();
    onOpen = (file) => {
      if (file.endsWith('deploy.log')) mockMono = -1;
    };
    await rejectedSpent(r, 1);
  });
  it('does not launch if receipt creation fails', async () => {
    const r = fixture();
    onOpen = (file) => {
      if (file.endsWith('.spent.json')) throw new Error('receipt unavailable');
    };
    await expect(executeAuthorizedDevelopmentMigrationA(r)).rejects.toThrow();
    expect(spawn).not.toHaveBeenCalled();
    expect(fs.readdirSync(r.package.receiptDirectory)).toEqual([]);
  });
  it('retains the receipt on a post-consumption hash mismatch', async () => {
    const r = fixture();
    corrupt = true;
    await rejectedSpent(r, 1);
  });
  it('allows exactly the stub probe and stub deployment while deadlines remain valid', async () => {
    const result = await executeAuthorizedDevelopmentMigrationA(fixture());
    expect(result.outcome).toBe('CLI_ACKNOWLEDGED_REQUIRES_INSPECTION');
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(jest.mocked(spawn).mock.calls[0][1]).toEqual(expect.arrayContaining(['db', 'execute']));
    expect(jest.mocked(spawn).mock.calls[1][1]).toEqual(
      expect.arrayContaining(['migrate', 'deploy']),
    );
  });
});
