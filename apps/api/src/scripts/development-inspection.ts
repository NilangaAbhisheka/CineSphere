import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import type { Client as PgClient } from 'pg';
// Bypass pg's environment-selected native entry point; use the pinned pure-JS driver.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- Untyped pure-JS subpath; preserve its CommonJS constructor and avoid pg's native selector.
const Client: typeof PgClient = require('pg/lib/client.js');
import {
  INSPECTION_QUERIES,
  INSPECTION_MIGRATIONS,
  INSPECTION_TABLES,
} from './inspection-contract.js';
import {
  beginInspection,
  InspectionCapability,
  InspectionError,
  InspectionReason,
  InspectionSession,
  durableInspectionFile,
  inspectionDigest,
  inspectionNoLinks,
  insist,
} from './inspection-policy.js';

type Row = Record<string, unknown>;
export interface InspectionResult {
  outcome: 'INSPECTION_COMPLETE' | 'FAILED' | 'INCOMPLETE';
  reason: InspectionReason | null;
  evidenceComplete: boolean;
  manifestSha256: string | null;
}
interface Entry {
  file: string;
  sha256: string;
  id: string;
}
const MAX_RESULT_BYTES = 2_000_000,
  MAX_TOTAL_BYTES = 16_000_000;
function sha(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}
function single(rows: Row[]): Row {
  insist(rows.length === 1, 'RESULT_SHAPE');
  return rows[0];
}
function timestamp(value: unknown): boolean {
  try {
    return Number.isFinite(
      typeof value === 'string' ? Date.parse(value) : Date.prototype.getTime.call(value),
    );
  } catch {
    return false;
  }
}
function count(value: unknown): boolean {
  return typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value);
}
function validate(
  id: string,
  rows: Row[],
  session: InspectionSession,
  pid: number | null,
): number | null {
  const t = session.package.target;
  if (id === 'Q02') {
    const r = single(rows);
    insist(
      r.database_name === t.databaseName &&
        r.database_oid === t.databaseOid &&
        r.system_identifier === t.systemIdentifier &&
        r.role === t.role &&
        r.session_user === t.role &&
        r.server_address === t.serverAddress &&
        r.server_port === t.port &&
        r.pg_version === '160015' &&
        r.default_read_only === 'on' &&
        r.transaction_read_only === 'on' &&
        r.isolation === 'repeatable read' &&
        r.search_path === 'pg_catalog' &&
        r.lock_timeout === '5s' &&
        r.statement_timeout === '2min' &&
        r.idle_timeout === '30s' &&
        r.in_recovery === false &&
        Number.isSafeInteger(r.inspector_pid) &&
        Number(r.inspector_pid) > 0 &&
        timestamp(r.snapshot_time) &&
        timestamp(r.observed_at) &&
        (pid === null || r.inspector_pid === pid),
      'TARGET_MISMATCH',
    );
    return r.inspector_pid as number;
  }
  if (id === 'Q03') {
    const r = single(rows);
    insist(
      r.rolname === t.role && (r.rolsuper === true || r.read_all_stats_usage === true),
      'VISIBILITY',
    );
  } else if (id === 'Q04') {
    insist(rows.length === INSPECTION_MIGRATIONS.length, 'HISTORY');
    rows.forEach((r, i) =>
      insist(
        r.migration_name === INSPECTION_MIGRATIONS[i].name &&
          r.checksum === INSPECTION_MIGRATIONS[i].checksum &&
          timestamp(r.started_at) &&
          timestamp(r.finished_at) &&
          new Date(r.finished_at as string).getTime() >=
            new Date(r.started_at as string).getTime() &&
          r.rolled_back_at === null &&
          Number.isSafeInteger(r.applied_steps_count) &&
          Number(r.applied_steps_count) > 0 &&
          r.has_logs === false,
        'HISTORY',
      ),
    );
  } else if (id === 'Q05' || id === 'Q07') insist(rows.length === 0, 'ACTIVITY');
  else if (id === 'Q06') {
    insist(
      rows.every(
        (r) =>
          r.pid === pid &&
          r.granted === true &&
          ((r.locktype === 'relation' && r.mode === 'AccessShareLock') ||
            (r.locktype === 'virtualxid' && r.mode === 'ExclusiveLock')),
      ),
      'ACTIVITY',
    );
  } else if (id === 'Q08') {
    insist(
      rows.length === 3 &&
        rows.map((r) => r.lease_name).join('|') ===
          'embedding_generation|model_cutover|sync_catalogue' &&
        rows.every(
          (r) =>
            r.status === 'AVAILABLE' &&
            r.owner_job_id === null &&
            r.expires_at === null &&
            count(r.fencing_token) &&
            timestamp(r.updated_at) &&
            (r.heartbeat_at === null || timestamp(r.heartbeat_at)),
        ),
      'LEASES',
    );
  } else if (id === 'Q09') {
    const r = single(rows);
    insist(
      r.id === 1 &&
        r.active_model_name === 'sentence-transformers/all-mpnet-base-v2' &&
        r.active_model_version === '9a3225965996d404b775526de6dbfe85d3368642' &&
        r.active_dimensions === 768 &&
        r.cutover_in_progress === false &&
        [
          'pending_model_name',
          'pending_model_version',
          'pending_dimensions',
          'cutover_started_at',
        ].every((k) => r[k] === null) &&
        timestamp(r.updated_at),
      'COORDINATION',
    );
  } else if (id === 'Q10a') {
    const statuses = rows.map((r) => r.status);
    insist(
      new Set(statuses).size === statuses.length &&
        rows.every(
          (r) =>
            ['SUCCEEDED', 'PARTIAL_SUCCESS', 'FAILED', 'TIMED_OUT'].includes(String(r.status)) &&
            count(r.count),
        ),
      'PIPELINE',
    );
  } else if (id === 'Q10b') insist(rows.length === 0, 'PIPELINE');
  else if (id === 'Q11')
    insist(
      inspectionDigest(rows.map((r) => r.tablename)) === inspectionDigest(INSPECTION_TABLES),
      'INVENTORY',
    );
  else if (id.startsWith('Q12:')) {
    const r = single(rows);
    insist(
      count(r.count) && typeof r.hash === 'string' && /^[a-f0-9]{64}$/.test(r.hash),
      'RESULT_SHAPE',
    );
  } else if (id.startsWith('Q13')) {
    insist(rows.length > 0, 'RESULT_SHAPE');
    const required: Record<string, string[]> = {
      Q13a: [
        'table_name',
        'column_name',
        'ordinal_position',
        'data_type',
        'udt_name',
        'is_nullable',
        'column_default',
      ],
      Q13b: ['relname', 'conname', 'definition'],
      Q13c: ['tablename', 'indexname', 'indexdef'],
      Q13d: ['relname', 'tgname', 'tgenabled', 'definition'],
      Q13e: ['proname', 'arguments', 'definition'],
      Q13f: ['extname', 'extversion'],
    };
    insist(
      rows.every((r) => required[id].every((k) => Object.hasOwn(r, k))),
      'RESULT_SHAPE',
    );
    insist(
      rows.every((r) =>
        required[id].every((k) =>
          k === 'ordinal_position'
            ? Number.isSafeInteger(r[k]) && Number(r[k]) > 0
            : k === 'column_default'
              ? r[k] === null || typeof r[k] === 'string'
              : typeof r[k] === 'string' && (k === 'arguments' || (r[k] as string).length > 0),
        ),
      ),
      'RESULT_SHAPE',
    );
    if (id === 'Q13a')
      insist(
        rows.every(
          (r) =>
            ['YES', 'NO'].includes(String(r.is_nullable)) &&
            INSPECTION_TABLES.includes(String(r.table_name)),
        ),
        'RESULT_SHAPE',
      );
    if (id === 'Q13f')
      insist(
        rows.some((r) => r.extname === 'vector'),
        'RESULT_SHAPE',
      );
  } else if (id === 'Q14a') insist(single(rows).vector_rows === '0', 'INVENTORY');
  else if (id === 'Q14b') {
    insist(
      rows.every(
        (r) =>
          ['MOVIE', 'TV'].includes(String(r.media)) &&
          ['TMDB', 'UNKNOWN', 'SYNTHETIC'].includes(String(r.provenance)) &&
          count(r.count),
      ),
      'RESULT_SHAPE',
    );
    insist(
      new Set(rows.map((r) => r.media + ':' + r.provenance)).size === rows.length,
      'RESULT_SHAPE',
    );
    const total = (p: string): bigint =>
      rows.filter((r) => r.provenance === p).reduce((s, r) => s + BigInt(r.count as string), 0n);
    insist(
      total('TMDB') === 1999n && total('UNKNOWN') === 3636n && total('SYNTHETIC') === 0n,
      'INVENTORY',
    );
  } else if (id === 'Q01' || id === 'Q15') insist(rows.length === 0, 'RESULT_SHAPE');
  else throw new InspectionError('QUERY_FORBIDDEN');
  return pid;
}
const MAIN_IDS = Object.freeze([
  'Q01',
  'Q02',
  'Q03',
  'Q04',
  'Q05',
  'Q06',
  'Q07',
  'Q08',
  'Q09',
  'Q10a',
  'Q10b',
  'Q11',
  ...INSPECTION_TABLES.map((t) => 'Q12:' + t),
  'Q13a',
  'Q13b',
  'Q13c',
  'Q13d',
  'Q13e',
  'Q13f',
  'Q14a',
  'Q14b',
  'Q15',
  'Q01',
  'Q02',
  'Q03',
  'Q05',
  'Q06',
  'Q07',
  'Q08',
  'Q09',
  'Q10a',
  'Q10b',
  'Q15',
]);
export const INSPECTION_SEQUENCE: readonly string[] = MAIN_IDS;
function incomplete(reason: InspectionReason): boolean {
  return [
    'EXPIRED',
    'CLOCK',
    'FILESYSTEM',
    'RESULT_LIMIT',
    'CONNECTION',
    'QUERY_FAILED',
    'CLEANUP',
    'EVIDENCE_INTEGRITY',
  ].includes(reason);
}
async function bounded<T>(action: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      action,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new InspectionError('CLEANUP')), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
/** No CLI, application bootstrap, arbitrary SQL argument or migration dependency. */
export async function inspectDevelopment(
  capability: InspectionCapability,
  password: string,
): Promise<InspectionResult> {
  const session = beginInspection(capability);
  insist(typeof password === 'string' && password.length > 0, 'AUTHORIZATION');
  // pg has ambient replication/encoding/binary defaults beyond ordinary connection fields.
  insist(
    !Object.entries(process.env).some(([key, value]) => /^PG/i.test(key) && Boolean(value)),
    'AUTHORIZATION',
  );
  const t = session.package.target;
  const client = new Client({
    host: t.host,
    port: t.port,
    database: t.databaseName,
    user: t.role,
    password,
    ssl: false,
    application_name: 'cinesphere_m1d_readonly_preflight',
    connectionTimeoutMillis: 10000,
    query_timeout: 120000,
    options:
      '-c default_transaction_read_only=on -c search_path=pg_catalog -c timezone=UTC -c lock_timeout=5s -c statement_timeout=120s -c idle_in_transaction_session_timeout=30s',
  });
  let backendFailed = false,
    expired = false,
    connected = false,
    transaction = false;
  let timer: ReturnType<typeof setTimeout> | undefined, ending: Promise<void> | undefined;
  let rejectWatchdog: ((error: InspectionError) => void) | undefined;
  const end = (): Promise<void> => (ending ??= client.end());
  client.on('error', () => {
    backendFailed = true;
    rejectWatchdog?.(new InspectionError('CONNECTION'));
  });
  const entries: Entry[] = [];
  let connectionStarted: { at: string; elapsedMs: number } | null = null;
  let previous = '',
    totalBytes = 0,
    pid: number | null = null;
  let outcome: InspectionResult['outcome'] = 'INSPECTION_COMPLETE',
    reason: InspectionReason | null = null;
  try {
    session.reserve();
    const remaining = session.check();
    const watchdog = new Promise<never>((_, reject) => {
      rejectWatchdog = reject;
      timer = setTimeout(() => {
        expired = true;
        reject(new InspectionError('EXPIRED'));
        void end().catch(() => {
          backendFailed = true;
        });
      }, remaining);
    });
    connectionStarted = session.lastObservation();
    // Observe the deadline again after timer/log/receipt setup, directly before connect.
    session.check();
    try {
      await Promise.race([client.connect(), watchdog]);
    } catch (error) {
      throw error instanceof InspectionError ? error : new InspectionError('CONNECTION');
    }
    connected = true;
    session.check();
    for (const id of MAIN_IDS) {
      const sql = INSPECTION_QUERIES[id];
      insist(typeof sql === 'string', 'QUERY_FORBIDDEN');
      insist(!backendFailed, 'CONNECTION');
      session.check();
      const queryStarted = session.lastObservation();
      let result;
      try {
        session.check();
        result = await Promise.race([client.query(sql), watchdog]);
      } catch (error) {
        throw error instanceof InspectionError ? error : new InspectionError('QUERY_FAILED');
      }
      session.check();
      insist(!backendFailed, 'CONNECTION');
      if (id === 'Q01') transaction = true;
      if (id === 'Q15') transaction = false;
      insist(result && Array.isArray(result.rows) && result.rows.length <= 10000, 'RESULT_LIMIT');
      insist(
        id === 'Q01'
          ? result.command === 'BEGIN' && result.rowCount === null
          : id === 'Q15'
            ? result.command === 'ROLLBACK' && result.rowCount === null
            : result.command === 'SELECT' && result.rowCount === result.rows.length,
        'RESULT_SHAPE',
      );
      const rows = result.rows as Row[];
      insist(
        rows.every((r) => r !== null && typeof r === 'object' && !Array.isArray(r)),
        'RESULT_SHAPE',
      );
      const body = JSON.stringify({
        version: 1,
        grantId: session.grantId,
        grantDigest: session.grantDigest,
        started: queryStarted,
        finished: session.lastObservation(),
        packageDigest: session.packageDigest,
        sequence: entries.length,
        id,
        querySha256: sha(sql),
        previous,
        rows,
      });
      const bytes = Buffer.byteLength(body);
      insist(bytes <= MAX_RESULT_BYTES && totalBytes + bytes <= MAX_TOTAL_BYTES, 'RESULT_LIMIT');
      // Keep rejected observations too; validation never turns a partial result into PASS.
      const file = String(entries.length).padStart(3, '0') + '.json';
      durableInspectionFile(path.join(session.package.evidenceDirectory, file), body);
      previous = sha(body);
      totalBytes += bytes;
      entries.push({ file, sha256: previous, id });
      session.check();
      pid = validate(id, rows, session, pid);
    }
    session.check();
  } catch (error) {
    reason = error instanceof InspectionError ? error.reason : 'FILESYSTEM';
    outcome = incomplete(reason) ? 'INCOMPLETE' : 'FAILED';
  } finally {
    if (timer) clearTimeout(timer);
    rejectWatchdog = undefined;
    try {
      if (connected && transaction && !expired && !backendFailed && !ending)
        await bounded(client.query(INSPECTION_QUERIES.Q15), 2000);
    } catch {
      outcome = 'INCOMPLETE';
      reason = 'CLEANUP';
    }
    // A failed/timed-out rollback must never skip closing our own connection.
    try {
      await bounded(end(), 2000);
    } catch {
      outcome = 'INCOMPLETE';
      reason = 'CLEANUP';
    }
  }
  try {
    if (outcome === 'INSPECTION_COMPLETE') {
      session.check();
      insist(!backendFailed, 'CONNECTION');
    }
    // Re-read exact persisted bytes: changed/deleted evidence cannot be certified.
    for (const entry of entries) {
      const file = path.join(session.package.evidenceDirectory, entry.file);
      inspectionNoLinks(file);
      insist(sha(fs.readFileSync(file)) === entry.sha256, 'EVIDENCE_INTEGRITY');
    }
    insist(
      fs.readdirSync(session.package.evidenceDirectory).sort().join('|') ===
        entries
          .map((entry) => entry.file)
          .sort()
          .join('|'),
      'EVIDENCE_INTEGRITY',
    );
    insist(reason !== 'FILESYSTEM', 'FILESYSTEM');
    const manifest = JSON.stringify({
      version: 1,
      grantId: session.grantId,
      grantDigest: session.grantDigest,
      issuedAt: session.issuedAt,
      expiresAt: session.expiresAt,
      authorizedAt: session.authorizedAt,
      connectionStarted,
      lastObserved: session.lastObservation(),
      packageDigest: session.packageDigest,
      contractDigest: session.package.contractDigest,
      status: 'UNCERTIFIED_EVIDENCE',
      reason,
      entries,
      backupEvidence: 'NOT_COLLECTED_REQUIRES_SEPARATE_PACKAGE',
      executionReadiness: false,
    });
    if (outcome === 'INSPECTION_COMPLETE') session.check();
    durableInspectionFile(path.join(session.package.evidenceDirectory, 'manifest.json'), manifest);
    // Publication itself must not turn late evidence into a valid success.
    if (outcome === 'INSPECTION_COMPLETE') session.check();
    return { outcome, reason, evidenceComplete: true, manifestSha256: sha(manifest) };
  } catch (error) {
    return {
      outcome: 'INCOMPLETE',
      reason: error instanceof InspectionError ? error.reason : 'FILESYSTEM',
      evidenceComplete: false,
      manifestSha256: null,
    };
  }
}
/** Caller must retain the returned manifest hash outside the mutable evidence directory. */
export function verifyInspectionEvidence(directory: string, manifestSha256: string): void {
  inspectionNoLinks(directory);
  const file = path.join(directory, 'manifest.json');
  inspectionNoLinks(file);
  const bytes = fs.readFileSync(file);
  insist(sha(bytes) === manifestSha256, 'EVIDENCE_INTEGRITY');
  const manifest = JSON.parse(bytes.toString()) as {
    entries: Entry[];
    status: string;
    grantId: string;
    grantDigest: string;
    packageDigest: string;
  };
  insist(
    Array.isArray(manifest.entries) && manifest.entries.length <= MAIN_IDS.length,
    'EVIDENCE_INTEGRITY',
  );
  let previous = '';
  for (const [index, entry] of manifest.entries.entries()) {
    insist(
      entry.file === String(index).padStart(3, '0') + '.json' && entry.id === MAIN_IDS[index],
      'EVIDENCE_INTEGRITY',
    );
    const item = path.join(directory, entry.file);
    inspectionNoLinks(item);
    const raw = fs.readFileSync(item);
    insist(raw.length <= MAX_RESULT_BYTES && sha(raw) === entry.sha256, 'EVIDENCE_INTEGRITY');
    const data = JSON.parse(raw.toString()) as Record<string, unknown>;
    insist(
      data.sequence === index &&
        data.id === entry.id &&
        data.previous === previous &&
        data.grantId === manifest.grantId &&
        data.grantDigest === manifest.grantDigest &&
        data.packageDigest === manifest.packageDigest &&
        data.querySha256 === sha(INSPECTION_QUERIES[entry.id]),
      'EVIDENCE_INTEGRITY',
    );
    previous = entry.sha256;
  }
  insist(manifest.status === 'UNCERTIFIED_EVIDENCE', 'EVIDENCE_INTEGRITY');
  insist(
    fs.readdirSync(directory).sort().join('|') ===
      ['manifest.json', ...manifest.entries.map((e) => e.file)].sort().join('|'),
    'EVIDENCE_INTEGRITY',
  );
}
