import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash, randomUUID } from 'crypto';
import { EventEmitter } from 'events';
import type { Client as PgClient } from 'pg';
// eslint-disable-next-line @typescript-eslint/no-require-imports -- Untyped pure-JS subpath; preserve its CommonJS constructor and avoid pg's native selector.
const Client: typeof PgClient = require('pg/lib/client.js');
import {
  authorizeInspection,
  inspectionCodeFiles,
  inspectionDigest,
  INSPECTION_CONTRACT_DIGEST,
  INSPECTION_OPERATION,
  InspectionRequest,
} from './inspection-policy.js';
import {
  inspectDevelopment,
  INSPECTION_SEQUENCE,
  verifyInspectionEvidence,
} from './development-inspection.js';
import {
  INSPECTION_QUERIES,
  INSPECTION_TABLES,
  INSPECTION_MIGRATIONS,
} from './inspection-contract.js';

let mockWall = 0,
  mockMono = 0;
const mockConnect = jest.fn(),
  mockQuery = jest.fn(),
  mockEnd = jest.fn();
let mockClient: EventEmitter;
jest.mock('perf_hooks', () => ({ performance: { now: () => mockMono } }));
jest.mock('pg/lib/client.js', () =>
  jest.fn().mockImplementation(() => {
    mockClient = Object.assign(new (jest.requireActual('events').EventEmitter)(), {
      connect: mockConnect,
      query: mockQuery,
      end: mockEnd,
    });
    return mockClient;
  }),
);

const rawFs = jest.requireActual<typeof fs>('fs');
const base = Date.UTC(2026, 11, 18);
let directory: string;
let request: InspectionRequest;
let responses: Record<string, Record<string, unknown>[]>;
const hash = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
const cached = new Map<string, Buffer>();
const target = {
  databaseName: 'cinesphere' as const,
  databaseOid: 16384,
  systemIdentifier: '7000000000000000001',
  role: 'cinesphere_user',
  serverAddress: '192.0.2.10/32',
  port: 5432 as const,
  host: 'localhost' as const,
};
function reseal(): void {
  request.grant.packageDigest = inspectionDigest(request.package);
  request.grant.approval =
    'APPROVE ' +
    INSPECTION_OPERATION +
    ' ' +
    request.grant.id +
    ' ' +
    request.grant.packageDigest +
    ' ' +
    request.grant.issuedAt +
    ' ' +
    request.grant.expiresAt;
}
function defaults(): Record<string, Record<string, unknown>[]> {
  const r: Record<string, Record<string, unknown>[]> = {};
  for (const id of Object.keys(INSPECTION_QUERIES)) r[id] = [];
  r.Q02 = [
    {
      database_name: target.databaseName,
      database_oid: target.databaseOid,
      system_identifier: target.systemIdentifier,
      role: target.role,
      session_user: target.role,
      server_address: target.serverAddress,
      server_port: 5432,
      pg_version: '160015',
      default_read_only: 'on',
      transaction_read_only: 'on',
      isolation: 'repeatable read',
      search_path: 'pg_catalog',
      lock_timeout: '5s',
      statement_timeout: '2min',
      idle_timeout: '30s',
      inspector_pid: 100,
      in_recovery: false,
      snapshot_time: new Date(base),
      observed_at: new Date(base),
    },
  ];
  r.Q03 = [{ rolname: target.role, rolsuper: false, read_all_stats_usage: true }];
  r.Q04 = INSPECTION_MIGRATIONS.map((m) => ({
    migration_name: m.name,
    checksum: m.checksum,
    started_at: new Date(base - 1000),
    finished_at: new Date(base),
    rolled_back_at: null,
    applied_steps_count: 1,
    has_logs: false,
  }));
  r.Q06 = [{ pid: 100, granted: true, locktype: 'virtualxid', mode: 'ExclusiveLock' }];
  r.Q08 = ['embedding_generation', 'model_cutover', 'sync_catalogue'].map((lease_name) => ({
    lease_name,
    status: 'AVAILABLE',
    owner_job_id: null,
    expires_at: null,
    fencing_token: '0',
    heartbeat_at: null,
    updated_at: new Date(base),
  }));
  r.Q09 = [
    {
      id: 1,
      active_model_name: 'sentence-transformers/all-mpnet-base-v2',
      active_model_version: '9a3225965996d404b775526de6dbfe85d3368642',
      active_dimensions: 768,
      cutover_in_progress: false,
      pending_model_name: null,
      pending_model_version: null,
      pending_dimensions: null,
      cutover_started_at: null,
      updated_at: new Date(base),
    },
  ];
  r.Q11 = INSPECTION_TABLES.map((tablename) => ({ tablename }));
  for (const name of INSPECTION_TABLES) r['Q12:' + name] = [{ count: '0', hash: 'a'.repeat(64) }];
  r.Q13a = [
    {
      table_name: 'movies',
      column_name: 'id',
      ordinal_position: 1,
      data_type: 'uuid',
      udt_name: 'uuid',
      is_nullable: 'NO',
      column_default: null,
    },
  ];
  r.Q13b = [{ relname: 'movies', conname: 'pk', definition: 'PRIMARY KEY (id)' }];
  r.Q13c = [{ tablename: 'movies', indexname: 'pk', indexdef: 'CREATE INDEX' }];
  r.Q13d = [{ relname: 'movies', tgname: 'trigger', tgenabled: 'O', definition: 'CREATE TRIGGER' }];
  r.Q13e = [{ proname: 'function', arguments: '', definition: 'CREATE FUNCTION' }];
  r.Q13f = [{ extname: 'vector', extversion: '0.8.0' }];
  r.Q14a = [{ vector_rows: '0' }];
  r.Q14b = [
    { media: 'MOVIE', provenance: 'TMDB', count: '1999' },
    { media: 'TV', provenance: 'UNKNOWN', count: '3636' },
  ];
  return r;
}
function reply(id: string): {
  rows: Record<string, unknown>[];
  command: string;
  rowCount: number | null;
} {
  const rows = structuredClone(responses[id]);
  return {
    rows,
    command: id === 'Q01' ? 'BEGIN' : id === 'Q15' ? 'ROLLBACK' : 'SELECT',
    rowCount: id === 'Q01' || id === 'Q15' ? null : rows.length,
  };
}
function idOf(sql: string): string {
  const id = Object.keys(INSPECTION_QUERIES).find((k) => INSPECTION_QUERIES[k] === sql);
  if (!id) throw Error('RAW_SQL_FORBIDDEN');
  return id;
}
async function run(): Promise<Awaited<ReturnType<typeof inspectDevelopment>>> {
  return inspectDevelopment(authorizeInspection(request), 'fixture-password');
}
function spent(): boolean {
  return fs.existsSync(
    path.join(request.package.receiptDirectory, request.grant.id + '.spent.json'),
  );
}
describe('standalone offline inspection', () => {
  beforeAll(() => {
    for (const file of inspectionCodeFiles()) cached.set(file, fs.readFileSync(file));
  });
  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'm1d-inspection-offline-'));
    const evidenceDirectory = path.join(directory, 'evidence'),
      receiptDirectory = path.join(directory, 'receipts');
    fs.mkdirSync(evidenceDirectory);
    fs.mkdirSync(receiptDirectory);
    mockWall = base;
    mockMono = 0;
    responses = defaults();
    jest.spyOn(Date, 'now').mockImplementation(() => mockWall);
    const read = rawFs.readFileSync;
    jest.spyOn(rawFs, 'readFileSync').mockImplementation(((
      file: fs.PathOrFileDescriptor,
      ...args: unknown[]
    ) => {
      if (cached.has(String(file)) && args.length === 0) return cached.get(String(file))!;
      return Reflect.apply(read, rawFs, [file, ...args]);
    }) as typeof fs.readFileSync);
    mockConnect.mockReset().mockResolvedValue(undefined);
    mockEnd.mockReset().mockResolvedValue(undefined);
    mockQuery.mockReset().mockImplementation(async (sql: string) => reply(idOf(sql)));
    jest.mocked(Client).mockClear();
    request = {
      package: {
        version: 1,
        operation: INSPECTION_OPERATION,
        classification: 'DEVELOPMENT',
        target: { ...target },
        contractDigest: INSPECTION_CONTRACT_DIGEST,
        runtimeHashes: Object.fromEntries([...cached].map(([f, b]) => [f, hash(b)])),
        evidenceDirectory,
        receiptDirectory,
        credentialReference: 'fixture-only',
      },
      grant: {
        version: 1,
        operation: INSPECTION_OPERATION,
        classification: 'DEVELOPMENT',
        id: randomUUID(),
        packageDigest: '',
        issuedAt: new Date(base).toISOString(),
        expiresAt: new Date(base + 300000).toISOString(),
        approval: '',
      },
    };
    reseal();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  });
  it('pins exact SQL quoting and effective privilege contract', () => {
    expect(INSPECTION_QUERIES['Q12:movies']).toContain('public."movies" t');
    expect(INSPECTION_QUERIES['Q12:movies']).toContain('COLLATE "C"');
    expect(INSPECTION_QUERIES['Q12:movies']).not.toContain(String.fromCharCode(92));
    expect(INSPECTION_QUERIES.Q03).toContain("'USAGE'");
    expect(Object.isFrozen(INSPECTION_QUERIES)).toBe(true);
    expect(() => {
      (INSPECTION_QUERIES as Record<string, string>).Q01 = 'DELETE FROM movies';
    }).toThrow();
  });
  it('rejects altered grant window without renewed exact owner text', () => {
    request.grant.expiresAt = new Date(base + 400000).toISOString();
    expect(() => authorizeInspection(request)).toThrow(/AUTHORIZATION/);
  });
  it('detects partial SELECT results', async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      const id = idOf(sql),
        result = reply(id);
      if (id === 'Q04') result.rowCount = 13;
      return result;
    });
    expect(await run()).toMatchObject({ reason: 'RESULT_SHAPE', outcome: 'FAILED' });
  });
  it('does not certify null schema definitions', async () => {
    responses.Q13b = [{ relname: null, conname: null, definition: null }];
    expect(await run()).toMatchObject({ reason: 'RESULT_SHAPE', outcome: 'FAILED' });
  });
  it('does not certify a backend error during cleanup', async () => {
    mockEnd.mockImplementation(async () => {
      mockClient.emit('error', new Error('closed'));
    });
    expect(await run()).toMatchObject({ reason: 'CONNECTION', outcome: 'INCOMPLETE' });
  });
  it('binds pg implementation and transitive installed runtime files', () => {
    const names = inspectionCodeFiles().map((name) =>
      name.split(String.fromCharCode(92)).join('/'),
    );
    expect(names.some((name) => name.endsWith('/pg/lib/client.js'))).toBe(true);
    expect(names.some((name) => name.includes('/pg-protocol/'))).toBe(true);
  });
  it('counts initial hashing time against the monotonic budget before connect', async () => {
    const read = jest.mocked(rawFs.readFileSync).getMockImplementation()!;
    let delayed = false;
    jest.spyOn(rawFs, 'readFileSync').mockImplementation(((
      file: fs.PathOrFileDescriptor,
      ...args: unknown[]
    ) => {
      const bytes = Reflect.apply(read, rawFs, [file, ...args]);
      if (!delayed && String(file) === process.execPath) {
        mockMono = 300000;
        delayed = true;
      }
      return bytes;
    }) as typeof fs.readFileSync);
    await expect(run()).rejects.toThrow(/EXPIRED/);
    expect(mockConnect).not.toHaveBeenCalled();
  });
  it('rejects the same capability twice', async () => {
    const cap = authorizeInspection(request);
    expect(await inspectDevelopment(cap, 'fixture-password')).toMatchObject({
      outcome: 'INSPECTION_COMPLETE',
    });
    await expect(inspectDevelopment(cap, 'fixture-password')).rejects.toThrow(/REPLAY/);
    expect(mockConnect).toHaveBeenCalledTimes(1);
  });
  it('fails closed when evidence persistence fails after receipt consumption', async () => {
    const open = rawFs.openSync,
      sync = rawFs.fsyncSync;
    let evidenceFd = -1;
    jest.spyOn(rawFs, 'openSync').mockImplementation((f, flags, mode) => {
      const fd = open(f, flags, mode);
      if (String(f).endsWith('000.json')) evidenceFd = fd;
      return fd;
    });
    jest.spyOn(rawFs, 'fsyncSync').mockImplementation((fd) => {
      if (fd === evidenceFd) throw Error('disk');
      sync(fd);
    });
    expect(await run()).toMatchObject({
      outcome: 'INCOMPLETE',
      evidenceComplete: false,
      manifestSha256: null,
    });
    expect(spent()).toBe(true);
    expect(mockQuery.mock.calls.map(([sql]) => idOf(sql))).toEqual(['Q01', 'Q15']);
  });
  it('rejects duplicate migration rows and same-size table substitutions', async () => {
    responses.Q04[1] = responses.Q04[0];
    expect(await run()).toMatchObject({ reason: 'HISTORY' });
  });
  it('rejects a substituted table before constructing any fingerprint query', async () => {
    responses.Q11[0] = { tablename: 'evil"; DELETE FROM movies; --' };
    expect(await run()).toMatchObject({ reason: 'INVENTORY' });
    expect(mockQuery.mock.calls.some(([sql]) => idOf(sql).startsWith('Q12:'))).toBe(false);
  });
  it('rechecks identity on the same connection at the ending observation', async () => {
    let identities = 0;
    mockQuery.mockImplementation(async (sql: string) => {
      const id = idOf(sql),
        result = reply(id);
      if (id === 'Q02' && ++identities === 2) result.rows[0].database_oid = 99;
      return result;
    });
    expect(await run()).toMatchObject({ reason: 'TARGET_MISMATCH' });
    expect(mockConnect).toHaveBeenCalledTimes(1);
  });
  it('ignores ambient native-driver selection and connection defaults', async () => {
    const prior = {
      native: process.env.NODE_PG_FORCE_NATIVE,
      url: process.env.DATABASE_URL,
      host: process.env.PGHOST,
    };
    try {
      process.env.NODE_PG_FORCE_NATIVE = '1';
      process.env.DATABASE_URL = 'postgresql://wrong';
      delete process.env.PGHOST;
      expect(await run()).toMatchObject({ outcome: 'INSPECTION_COMPLETE' });
      expect(jest.mocked(Client).mock.calls[0][0]).toMatchObject({
        host: 'localhost',
        database: 'cinesphere',
      });
    } finally {
      for (const [key, value] of [
        ['NODE_PG_FORCE_NATIVE', prior.native],
        ['DATABASE_URL', prior.url],
        ['PGHOST', prior.host],
      ]) {
        if (value === undefined) delete process.env[key!];
        else process.env[key!] = value;
      }
    }
  });
  it.each(['PGHOST', 'PGREPLICATION', 'PGCLIENT_ENCODING', 'PGBINARY', 'PGSSLNEGOTIATION'])(
    'rejects ambient %s before constructing a client',
    async (key) => {
      const previous = process.env[key];
      try {
        process.env[key] = 'unexpected';
        await expect(run()).rejects.toThrow(/AUTHORIZATION/);
        expect(Client).not.toHaveBeenCalled();
        expect(mockConnect).not.toHaveBeenCalled();
      } finally {
        if (previous === undefined) delete process.env[key];
        else process.env[key] = previous;
      }
    },
  );
  it.each(['reject', 'timeout'])(
    'always closes its client when rollback cleanup fails: %s',
    async (failure) => {
      jest.useFakeTimers({ doNotFake: ['Date', 'performance'] });
      responses.Q02[0].database_oid = 99;
      mockQuery.mockImplementation(async (sql: string) => {
        const id = idOf(sql);
        if (id === 'Q15') {
          if (failure === 'reject') throw Error('rollback failed');
          return new Promise(() => undefined);
        }
        return reply(id);
      });
      const pending = run();
      await jest.advanceTimersByTimeAsync(2001);
      expect(await pending).toMatchObject({ outcome: 'INCOMPLETE', reason: 'CLEANUP' });
      expect(mockEnd).toHaveBeenCalledTimes(1);
      expect(mockConnect).toHaveBeenCalledTimes(1);
    },
  );
  it('rejects missing authorization and forged capabilities', async () => {
    expect(() => authorizeInspection(undefined as never)).toThrow();
    await expect(inspectDevelopment({} as never, 'unused')).rejects.toThrow();
    expect(mockConnect).not.toHaveBeenCalled();
  });
  it('collects only the frozen sequence with explicit read-only connection options and verifies evidence', async () => {
    const result = await run();
    expect(result).toMatchObject({
      outcome: 'INSPECTION_COMPLETE',
      reason: null,
      evidenceComplete: true,
    });
    expect(mockConnect).toHaveBeenCalledTimes(1);
    expect(mockEnd).toHaveBeenCalledTimes(1);
    expect(mockQuery.mock.calls.map(([sql]) => idOf(sql))).toEqual(INSPECTION_SEQUENCE);
    expect(jest.mocked(Client).mock.calls[0][0]).toMatchObject({
      host: 'localhost',
      database: 'cinesphere',
      user: 'cinesphere_user',
      password: 'fixture-password',
      ssl: false,
      options: expect.stringContaining('default_transaction_read_only=on'),
    });
    expect(spent()).toBe(true);
    const evidence = JSON.parse(
      fs.readFileSync(path.join(request.package.evidenceDirectory, '000.json'), 'utf8'),
    );
    expect(evidence.grantDigest).toBe(inspectionDigest(request.grant));
    expect(evidence.started).toEqual({ at: new Date(base).toISOString(), elapsedMs: 0 });
    expect(evidence.finished).toEqual({ at: new Date(base).toISOString(), elapsedMs: 0 });
    verifyInspectionEvidence(request.package.evidenceDirectory, result.manifestSha256!);
    expect(
      fs.readFileSync(path.join(request.package.evidenceDirectory, 'manifest.json'), 'utf8'),
    ).not.toContain('INSPECTION_COMPLETE');
  });
  it.each([
    ['database_name', 'other'],
    ['database_oid', 2],
    ['system_identifier', '1'],
    ['role', 'other'],
    ['session_user', 'other'],
    ['server_address', '127.0.0.1/32'],
    ['server_port', 5433],
    ['pg_version', '160014'],
    ['default_read_only', 'off'],
    ['transaction_read_only', 'off'],
    ['isolation', 'read committed'],
    ['search_path', 'public'],
    ['lock_timeout', '0'],
    ['statement_timeout', '0'],
    ['idle_timeout', '0'],
    ['in_recovery', true],
  ])('stops before public reads on identity/settings mismatch %s', async (key, value) => {
    responses.Q02[0][key as string] = value;
    expect(await run()).toMatchObject({ outcome: 'FAILED', reason: 'TARGET_MISMATCH' });
    expect(mockQuery.mock.calls.map(([sql]) => idOf(sql))).toEqual(['Q01', 'Q02', 'Q15']);
  });
  it.each([
    ['Q03', 'RESULT_SHAPE'],
    ['Q04', 'HISTORY'],
    ['Q05', 'ACTIVITY'],
    ['Q06', 'ACTIVITY'],
    ['Q07', 'ACTIVITY'],
    ['Q08', 'LEASES'],
    ['Q09', 'RESULT_SHAPE'],
    ['Q10a', 'PIPELINE'],
    ['Q10b', 'PIPELINE'],
    ['Q11', 'INVENTORY'],
    ['Q12:movies', 'RESULT_SHAPE'],
    ['Q13a', 'RESULT_SHAPE'],
    ['Q14a', 'INVENTORY'],
    ['Q14b', 'INVENTORY'],
  ])('fails closed on unexpected %s results', async (id, reason) => {
    responses[id] = ['Q05', 'Q06', 'Q07', 'Q10a', 'Q10b'].includes(id) ? [{}] : [];
    if (id === 'Q12:movies') responses[id] = [{ count: '0', hash: 'bad' }];
    if (id === 'Q14a') responses[id] = [{ vector_rows: '1' }];
    expect(await run()).toMatchObject({ outcome: 'FAILED', reason });
  });
  it('requires effective monitoring privileges, not membership', async () => {
    responses.Q03 = [
      {
        rolname: target.role,
        rolsuper: false,
        read_all_stats_usage: false,
        read_all_stats_member: true,
      },
    ];
    expect(await run()).toMatchObject({ reason: 'VISIBILITY' });
  });
  it.each([
    'operation',
    'classification',
    'packageDigest',
    'approval',
    'id',
    'expiresAt',
    'issuedAt',
  ])('rejects malformed grant %s before connect', (key) => {
    (request.grant as unknown as Record<string, unknown>)[key] = 'invalid';
    expect(() => authorizeInspection(request)).toThrow();
    expect(mockConnect).not.toHaveBeenCalled();
  });
  it('rejects extra grant fields and runtime tampering', () => {
    expect(() =>
      authorizeInspection({ ...request, grant: { ...request.grant, extra: true } } as never),
    ).toThrow();
    request.package.runtimeHashes[process.execPath] = '0'.repeat(64);
    reseal();
    expect(() => authorizeInspection(request)).toThrow(/RUNTIME_CHANGED/);
  });
  it('pins caller input against later mutation', async () => {
    const cap = authorizeInspection(request);
    request.package.target.role = 'wrong';
    expect(await inspectDevelopment(cap, 'fixture-password')).toMatchObject({
      outcome: 'INSPECTION_COMPLETE',
    });
  });
  it('rejects empty credentials with no environment fallback', async () => {
    await expect(inspectDevelopment(authorizeInspection(request), '')).rejects.toThrow(
      /AUTHORIZATION/,
    );
    expect(mockConnect).not.toHaveBeenCalled();
  });
  it('rejects equality expiry before connect', async () => {
    const cap = authorizeInspection(request);
    mockWall += 300000;
    mockMono += 300000;
    await expect(inspectDevelopment(cap, 'fixture-password')).rejects.toThrow(/EXPIRED/);
    expect(mockConnect).not.toHaveBeenCalled();
  });
  it.each(['write', 'fsync', 'close'])(
    'rejects expiry during receipt %s and retains replay protection',
    async (operation) => {
      const open = rawFs.openSync,
        write = rawFs.writeFileSync,
        sync = rawFs.fsyncSync,
        close = rawFs.closeSync;
      let receiptFd = -1;
      jest.spyOn(rawFs, 'openSync').mockImplementation((file, flags, mode) => {
        const fd = open(file, flags, mode);
        if (String(file).endsWith('.spent.json')) receiptFd = fd;
        return fd;
      });
      const delay = (fd: unknown, op: string): void => {
        if (fd === receiptFd && op === operation) {
          mockMono += 300000;
          mockWall += 300000;
        }
      };
      jest.spyOn(rawFs, 'writeFileSync').mockImplementation((f, data, options) => {
        write(f, data, options);
        delay(f, 'write');
      });
      jest.spyOn(rawFs, 'fsyncSync').mockImplementation((fd) => {
        sync(fd);
        delay(fd, 'fsync');
      });
      jest.spyOn(rawFs, 'closeSync').mockImplementation((fd) => {
        close(fd);
        delay(fd, 'close');
      });
      expect(await run()).toMatchObject({ outcome: 'INCOMPLETE', reason: 'EXPIRED' });
      expect(mockConnect).not.toHaveBeenCalled();
      expect(spent()).toBe(true);
      mockMono = 0;
      mockWall = base;
      request.package.evidenceDirectory = path.join(directory, 'replay');
      fs.mkdirSync(request.package.evidenceDirectory);
      reseal();
      expect(() => authorizeInspection(request)).toThrow(/REPLAY/);
    },
  );
  it('expires between queries and issues only cleanup', async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      const id = idOf(sql);
      if (id === 'Q04') {
        mockMono = 300000;
        mockWall = base + 300000;
      }
      return reply(id);
    });
    expect(await run()).toMatchObject({ outcome: 'INCOMPLETE', reason: 'EXPIRED' });
    expect(mockQuery.mock.calls.map(([sql]) => idOf(sql))).toEqual([
      'Q01',
      'Q02',
      'Q03',
      'Q04',
      'Q15',
    ]);
  });
  it.each(['wall', 'mono', 'invalid'])('fails closed on %s clock failure', async (kind) => {
    mockQuery.mockImplementation(async (sql: string) => {
      const id = idOf(sql);
      if (id === 'Q02') {
        if (kind === 'wall') mockWall--;
        else if (kind === 'mono') mockMono--;
        else mockMono = NaN;
      }
      return reply(id);
    });
    expect(await run()).toMatchObject({ outcome: 'INCOMPLETE', reason: 'CLOCK' });
  });
  it('does not extend grant when wall time freezes', async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      const id = idOf(sql);
      if (id === 'Q04') mockMono = 300000;
      return reply(id);
    });
    expect(await run()).toMatchObject({ reason: 'EXPIRED' });
  });
  it('watchdog closes the sole client when a query never settles', async () => {
    jest.useFakeTimers({ doNotFake: ['Date', 'performance'] });
    mockQuery.mockImplementation(async () => new Promise(() => undefined));
    const pending = run();
    await jest.advanceTimersByTimeAsync(300000);
    expect(await pending).toMatchObject({ outcome: 'INCOMPLETE', reason: 'EXPIRED' });
    expect(mockConnect).toHaveBeenCalledTimes(1);
    expect(mockEnd).toHaveBeenCalledTimes(1);
  });
  it('reserves even a failed connection and never retries', async () => {
    mockConnect.mockRejectedValue(new Error('secret postgres URL'));
    const result = await run();
    expect(result).toMatchObject({ outcome: 'INCOMPLETE', reason: 'CONNECTION' });
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(spent()).toBe(true);
    expect(mockConnect).toHaveBeenCalledTimes(1);
  });
  it('sanitizes query errors', async () => {
    mockQuery.mockRejectedValue(new Error('fixture-password'));
    expect(await run()).toMatchObject({ outcome: 'INCOMPLETE', reason: 'QUERY_FAILED' });
  });
  it('classifies cleanup failure as incomplete', async () => {
    mockEnd.mockRejectedValue(new Error('end failed'));
    expect(await run()).toMatchObject({ outcome: 'INCOMPLETE', reason: 'CLEANUP' });
  });
  it('rejects oversized evidence', async () => {
    responses.Q02[0].extra = 'x'.repeat(2000000);
    expect(await run()).toMatchObject({ outcome: 'INCOMPLETE', reason: 'RESULT_LIMIT' });
  });
  it('does not connect on receipt persistence failure', async () => {
    const open = rawFs.openSync;
    jest.spyOn(rawFs, 'openSync').mockImplementation((f, flags, mode) => {
      if (String(f).endsWith('.spent.json')) throw Error('disk');
      return open(f, flags, mode);
    });
    expect(await run()).toMatchObject({ reason: 'FILESYSTEM' });
    expect(mockConnect).not.toHaveBeenCalled();
  });
  it('detects changed evidence and unexpected files', async () => {
    const result = await run(),
      file = path.join(request.package.evidenceDirectory, '000.json');
    fs.appendFileSync(file, ' ');
    expect(() =>
      verifyInspectionEvidence(request.package.evidenceDirectory, result.manifestSha256!),
    ).toThrow(/EVIDENCE_INTEGRITY/);
  });
  it('retains only uncertified evidence if expiry occurs during manifest persistence', async () => {
    const open = rawFs.openSync,
      close = rawFs.closeSync;
    let manifestFd = -1;
    jest.spyOn(rawFs, 'openSync').mockImplementation((f, flags, mode) => {
      const fd = open(f, flags, mode);
      if (String(f).endsWith('manifest.json')) manifestFd = fd;
      return fd;
    });
    jest.spyOn(rawFs, 'closeSync').mockImplementation((fd) => {
      close(fd);
      if (fd === manifestFd) mockMono = 300000;
    });
    expect(await run()).toMatchObject({
      outcome: 'INCOMPLETE',
      reason: 'EXPIRED',
      manifestSha256: null,
      evidenceComplete: false,
    });
    const manifest = fs.readFileSync(
      path.join(request.package.evidenceDirectory, 'manifest.json'),
      'utf8',
    );
    expect(manifest).toContain('UNCERTIFIED_EVIDENCE');
    expect(manifest).not.toContain('INSPECTION_COMPLETE');
  });
});
