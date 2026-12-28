import {
  assertDevelopmentMigrationALaunchAllowed,
  authorizeDevelopmentMigrationA,
  beginDevelopmentMigrationA,
  consumeDevelopmentMigrationA,
  validateDevelopmentMigrationACapability,
  DevelopmentMigrationACapability,
  DevelopmentMigrationARequest,
} from './migration-a-development-policy.js';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { spawn, SpawnOptions } from 'child_process';
import { performance } from 'perf_hooks';
import { Client } from 'pg';
import {
  ExecutionTarget,
  MigrationState,
  BackupManifest,
  RestoreReport,
  artifactDigest,
  validateBackup,
} from '../catalogue/provenance-authorization.js';
import { snapshot, identity, storeEvidence, DatabaseSnapshot } from './provenance-rehearsal.js';

export const MIGRATION_A = '20261204090000_m1d_taxonomy_rename_integrity';
export const MIGRATION_A_SHA256 =
  'ef1db4858d7130b942002c7b416cafba44c1fa074b4f57a27e9c739e36ac2296';
export const MIGRATION_A_PREDECESSORS: MigrationState = [
  [
    '20261105000000_init_pgvector',
    '9c09264cee1abff0b0eb52d2c3f7f66aa6cab4b85a3bbd779e876186ec343238',
  ],
  [
    '20261106000000_catalogue_foundation',
    'a1c24791ccfcf876cc4dfac823d0dc628bc2c4e9b70dd29dd4a911e6fbd26f95',
  ],
  [
    '20261106232000_catalogue_constraints_alignment',
    '60c7758ec97e1b7dc383190a26831e66172890dd969a0d993dba203f1c6b4cbc',
  ],
  [
    '20261107154129_phase3_models',
    '9e52968d2cc15e511fbc90fa60235706bc624f19a4f7c01605aef15008eaa220',
  ],
  [
    '20261107154249_phase3_integrity',
    'a335c301972b86f523654aaf85ef2827ea74c24c0fc02abcef1f889901e8a5d5',
  ],
  [
    '20261117223000_episode_progress_watched_at_nullable',
    '98d5e5709bbaa35b40e6a602bbb41ea3f229b16213070bf7d739780a5e49b03d',
  ],
  [
    '20261127055711_observability_pipeline_runs',
    'c1c123375cb92e8ad791058cafa46f372fc1d6e1c07ee60c853f232fbcfbb422',
  ],
  [
    '20261127055800_observability_pipeline_runs_integrity',
    'bec485b1c2f5e5f5b526097ec41313ddf8420a25e58ebb4e2f6af5046bba1fe3',
  ],
  [
    '20261127183000_stage5_1_m1a_schema',
    'd6e5ad1b8399a0a5510cd0949e8c1d6fcb7c34565b9cd2969065e1b1d0f58ecf',
  ],
  [
    '20261127183100_stage5_1_m1a_triggers_and_cutover',
    '81a05982c050d8e4a7a42c276523659d108ef796d4e7703a7d4ac82055c1245c',
  ],
  [
    '20261130140000_m1c_provenance_backfill_chunks',
    '9a8d65ffdda2a26f3fa230ab7d1727ab190f20335696d76d185be45f450309d3',
  ],
  [
    '20261130160000_m1c_atomic_recovery',
    '024fc367f18383a85d08c0032f3a9b16388fa363c6b2ac0e0c4603efc51c8c6a',
  ],
].map(([name, checksum]) => ({ name, checksum }));
const EXECUTION_PACKAGE = JSON.stringify({
  name: 'cinesphere-migration-a-isolated',
  private: true,
});
const EXPECTED_FILES: Record<string, string> = {
  'schema.prisma': 'd497b425c90529a32e748632a49e2ed0a4e3e1cebb7043c18d87850ca9d41453',
  'migrations/migration_lock.toml':
    '99836963713b4f5b269ad49af0ed3d7b0b2e336115c2f92dc9ac683d139d0900',
  ...Object.fromEntries(
    [...MIGRATION_A_PREDECESSORS, { name: MIGRATION_A, checksum: MIGRATION_A_SHA256 }].map((m) => [
      `migrations/${m.name}/migration.sql`,
      m.checksum,
    ]),
  ),
};
function requireGate(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Migration A refused: ${message}`);
}
function sha(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}
function noLinks(file: string): void {
  let current = path.resolve(file);
  for (;;) {
    requireGate(!fs.lstatSync(current).isSymbolicLink(), 'symbolic link forbidden');
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}
export function validateMigrationATarget(
  url: string,
  target: ExecutionTarget,
  policy: string,
  endpoint = { host: target.serverAddress, port: target.port },
): void {
  requireGate(policy === 'DISPOSABLE_ONLY', 'disposable-only policy required');
  requireGate(
    /^cinesphere_test_m1d_[a-f0-9]{32}$/.test(target.databaseName),
    'not a task disposable database',
  );
  requireGate(
    Number.isInteger(target.databaseOid) &&
      target.databaseOid > 0 &&
      /^\d+$/.test(target.systemIdentifier),
    'invalid target identity',
  );
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Migration A refused: explicit database URL required');
  }
  requireGate(
    ['postgresql:', 'postgres:'].includes(parsed.protocol) && !parsed.hash,
    'invalid URL',
  );
  requireGate(
    decodeURIComponent(parsed.pathname.slice(1)) === target.databaseName &&
      decodeURIComponent(parsed.username) === target.role,
    'URL database or role mismatch',
  );
  requireGate(
    parsed.hostname === endpoint.host && Number(parsed.port || 5432) === endpoint.port,
    'URL endpoint mismatch',
  );
  requireGate(
    [...parsed.searchParams].every(([key, value]) => key === 'schema' && value === 'public') &&
      parsed.searchParams.getAll('schema').length <= 1,
    'URL options forbidden',
  );
}
export function validateMigrationAHistory(history: MigrationState): void {
  requireGate(
    artifactDigest(history) === artifactDigest(MIGRATION_A_PREDECESSORS),
    'twelve pinned predecessor migrations required',
  );
}
/** Exact allowlist: no dotenv, Prisma config, alternate datasource, B, or extra files. */
export function validateMigrationABundle(
  directory: string,
  digest: string,
): Record<string, Buffer> {
  requireGate(
    path.isAbsolute(directory) && /^[a-f0-9]{64}$/.test(digest),
    'absolute bundle and manifest SHA required',
  );
  noLinks(directory);
  for (let ancestor = path.resolve(directory); ; ancestor = path.dirname(ancestor)) {
    requireGate(
      !fs
        .readdirSync(ancestor)
        .some(
          (name) =>
            /^prisma\.config\./i.test(name) ||
            (name === '.config' &&
              fs.readdirSync(path.join(ancestor, name)).some((child) => /^prisma\./i.test(child))),
        ),
      'ancestor Prisma configuration forbidden',
    );
    if (path.dirname(ancestor) === ancestor) break;
  }
  const directories = new Set([
    'migrations',
    ...[...MIGRATION_A_PREDECESSORS.map((m) => m.name), MIGRATION_A].map(
      (name) => 'migrations/' + name,
    ),
  ]);
  const files: Record<string, Buffer> = {};
  const walk = (folder: string, prefix: string): void => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      requireGate(!entry.isSymbolicLink(), 'bundle link forbidden');
      const relative = prefix + entry.name;
      if (entry.isDirectory()) {
        requireGate(directories.has(relative), 'unexpected bundle directory');
        walk(path.join(folder, entry.name), relative + '/');
      } else {
        requireGate(entry.isFile(), 'non-regular bundle entry');
        files[relative] = fs.readFileSync(path.join(folder, entry.name));
      }
    }
  };
  walk(directory, '');
  requireGate(
    Object.keys(files).sort().join('|') ===
      [...Object.keys(EXPECTED_FILES), 'manifest.json'].sort().join('|'),
    'bundle must contain exactly A prefix',
  );
  requireGate(sha(files['manifest.json']) === digest, 'manifest hash mismatch');
  const manifest = JSON.parse(files['manifest.json'].toString()) as {
    version?: unknown;
    files?: unknown;
  };
  requireGate(
    manifest.version === 1 && artifactDigest(manifest.files) === artifactDigest(EXPECTED_FILES),
    'manifest file hashes mismatch',
  );
  for (const [name, checksum] of Object.entries(EXPECTED_FILES))
    requireGate(sha(files[name]) === checksum, 'bundle file checksum mismatch');
  return files;
}

export interface MigrationAOptions {
  policy: 'DISPOSABLE_ONLY';
  databaseUrl: string;
  expectedTarget: ExecutionTarget;
  expectedEndpoint: { host: string; port: number };
  expectedPgVersion: string;
  timeouts: { lock: string; statement: string };
  bundleDirectory: string;
  manifestSha256: string;
  backupManifest: BackupManifest;
  /** Canonical artifactDigest of BackupManifest, not its JSON serialization. */
  backupManifestSha256: string;
  evidenceDirectory: string;
  confirm: (challenge: string) => Promise<string>;
}
type ExecutionOptions = Omit<MigrationAOptions, 'policy'> & {
  policy: 'DISPOSABLE_ONLY' | 'DEVELOPMENT_AUTHORIZED';
};
export interface MigrationAResult {
  outcome: 'CLI_ACKNOWLEDGED_REQUIRES_INSPECTION' | 'UNCERTAIN_REQUIRES_INSPECTION';
  exitCode: number | null;
  gateDigest: string;
}
export function validateMigrationAConfiguration(options: MigrationAOptions): void {
  validateMigrationATarget(
    options.databaseUrl,
    options.expectedTarget,
    options.policy,
    options.expectedEndpoint,
  );
  validateMigrationACommonConfiguration(options);
}
function validateMigrationACommonConfiguration(options: Omit<MigrationAOptions, 'policy'>): void {
  requireGate(options.expectedPgVersion === '160015', 'PostgreSQL 16.15 required');
  requireGate(
    options.timeouts?.lock === '5s' && options.timeouts?.statement === '120s',
    'fixed 5s/120s timeouts required',
  );
  requireGate(typeof options.confirm === 'function', 'explicit confirmation callback required');
  requireGate(Boolean(options.backupManifest), 'backup evidence required');
}
function effectiveUrl(options: ExecutionOptions): string {
  const url = new URL(options.databaseUrl);
  url.searchParams.set('options', '-c lock_timeout=5s -c statement_timeout=120s');
  return url.toString();
}
function assertConfirmationFresh(started: number): void {
  const now = performance.now();
  requireGate(
    Number.isFinite(started) && Number.isFinite(now) && now >= started && now - started < 60000,
    'confirmation expired or clock invalid',
  );
}
/** Same absolute Prisma CLI, datasource and sanitized environment for probe and deploy. */
async function prisma(
  options: ExecutionOptions,
  isolated: string,
  args: string[],
  logName: string,
  launch?: { capability?: DevelopmentMigrationACapability; confirmationStarted: number },
): Promise<number | null> {
  const environment: NodeJS.ProcessEnv = {
    DATABASE_URL: effectiveUrl(options),
    CHECKPOINT_DISABLE: '1',
    PRISMA_HIDE_UPDATE_MESSAGE: '1',
  };
  for (const key of [
    'SystemRoot',
    'SYSTEMROOT',
    'WINDIR',
    'PATH',
    'Path',
    'TEMP',
    'TMP',
    'HOME',
    'USERPROFILE',
  ])
    if (process.env[key]) environment[key] = process.env[key];
  // Resolve paths/options and open the log before the final no-I/O launch checks.
  const executable = process.execPath;
  const argv = [
    require.resolve('prisma/build/index.js'),
    ...args,
    '--schema',
    path.join(isolated, 'schema.prisma'),
  ];
  const spawnOptions: SpawnOptions = {
    cwd: isolated,
    env: environment,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  };
  const descriptor = fs.openSync(path.join(options.evidenceDirectory, logName), 'wx', 0o600);
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      requireGate(
        options.policy !== 'DEVELOPMENT_AUTHORIZED' || launch?.capability,
        'development launch capability required',
      );
      requireGate(args[0] !== 'migrate' || launch, 'deployment confirmation required');
      if (launch?.capability) assertDevelopmentMigrationALaunchAllowed(launch.capability);
      if (launch) assertConfirmationFresh(launch.confirmationStarted);
      // No await, callback or filesystem operation between the checks and spawn.
      child = spawn(executable, argv, spawnOptions);
    } catch (error) {
      try {
        fs.closeSync(descriptor);
      } catch {
        /* Retain receipt; fail closed. */
      }
      reject(error);
      return;
    }
    let completed = false;
    let output = '';
    const collect = (chunk: Buffer): void => {
      output += chunk.toString();
      if (output.length > 2_000_000) {
        output = output.slice(0, 2_000_000);
        child.kill();
      }
    };
    child.stdout!.on('data', collect);
    child.stderr!.on('data', collect);
    const done = (code: number | null): void => {
      if (completed) return;
      completed = true;
      let sanitized = output.replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, '[DATABASE_URL REDACTED]');
      const password = new URL(options.databaseUrl).password;
      for (const secret of [password, decodeURIComponent(password)])
        if (secret) sanitized = sanitized.split(secret).join('[REDACTED]');
      try {
        fs.writeSync(descriptor, sanitized);
        fs.fsyncSync(descriptor);
        fs.closeSync(descriptor);
        resolve(code);
      } catch {
        try {
          fs.closeSync(descriptor);
        } catch {
          /* Preserve uncertain process result. */
        }
        resolve(null);
      }
    };
    child.on('error', () => done(null));
    child.on('close', done);
  });
}
async function activity(guard: Client): Promise<void> {
  const result = await guard.query<{ clear: boolean }>(
    `SELECT NOT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datid=(SELECT oid FROM pg_database WHERE datname=current_database()) AND pid<>pg_backend_pid()) AND NOT EXISTS(SELECT 1 FROM pg_prepared_xacts WHERE database=current_database()) AND NOT EXISTS(SELECT 1 FROM job_leases WHERE status<>'AVAILABLE' OR owner_job_id IS NOT NULL OR expires_at IS NOT NULL) AND NOT EXISTS(SELECT 1 FROM embedding_coordination WHERE cutover_in_progress OR pending_model_name IS NOT NULL OR pending_model_version IS NOT NULL OR pending_dimensions IS NOT NULL OR cutover_started_at IS NOT NULL) AND NOT EXISTS(SELECT 1 FROM pipeline_runs WHERE status='RUNNING') AS clear`,
  );
  requireGate(
    result.rows[0].clear,
    'unexpected sessions, leases, cutover, prepared transactions or runs',
  );
}
async function freshGates(
  options: ExecutionOptions,
  guard: Client,
  isolated: string,
  capability?: DevelopmentMigrationACapability,
): Promise<DatabaseSnapshot> {
  validateExecutionConfiguration(options, capability);
  requireGate(
    fs.readFileSync(path.join(options.evidenceDirectory, 'package.json'), 'utf8') ===
      EXECUTION_PACKAGE &&
      !fs.existsSync(path.join(options.evidenceDirectory, '.env')) &&
      !fs.existsSync(path.join(options.evidenceDirectory, 'prisma')),
    'isolated execution boundary changed',
  );
  validateMigrationABundle(options.bundleDirectory, options.manifestSha256);
  validateMigrationABundle(isolated, options.manifestSha256);
  requireGate(
    artifactDigest(await identity(guard)) === artifactDigest(options.expectedTarget),
    'database identity mismatch',
  );
  const version = await guard.query<{ version: string }>(
    "SELECT current_setting('server_version_num') AS version",
  );
  requireGate(version.rows[0].version === options.expectedPgVersion, 'server version mismatch');
  await activity(guard);
  const reader = new Client({
    connectionString: options.databaseUrl,
    connectionTimeoutMillis: 10000,
    options:
      '-c timezone=UTC -c search_path=public -c default_transaction_read_only=on -c lock_timeout=5s -c statement_timeout=120s',
  });
  let state: DatabaseSnapshot;
  let readerFailed = false;
  reader.on('error', () => {
    readerFailed = true;
  });
  await reader.connect();
  try {
    await reader.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    requireGate(
      (
        await reader.query<{ version: string }>(
          "SELECT current_setting('server_version_num') AS version",
        )
      ).rows[0].version === options.expectedPgVersion,
      'snapshot version mismatch',
    );
    state = await snapshot(reader);
    requireGate(
      !readerFailed && artifactDigest(state.target) === artifactDigest(options.expectedTarget),
      'snapshot identity mismatch',
    );
    await reader.query('ROLLBACK');
  } finally {
    await reader.end();
  }
  validateMigrationAHistory(state.migrations);
  if (capability) validateDevelopmentMigrationACapability(capability, options, state);
  const now = new Date().toISOString();
  await validateBackup(options.backupManifest, {
    target: options.expectedTarget,
    migrationDigest: artifactDigest(state.migrations),
    backupManifestDigest: options.backupManifestSha256,
    approvedAt: now,
  });
  noLinks(options.backupManifest.archivePath);
  noLinks(options.backupManifest.restoreReportPath);
  const reportBytes = fs.readFileSync(options.backupManifest.restoreReportPath);
  requireGate(
    sha(reportBytes) === options.backupManifest.restoreReportSha256,
    'restore report changed',
  );
  const report = JSON.parse(reportBytes.toString('utf8')) as RestoreReport;
  requireGate(
    report.sourceFingerprint === state.fingerprint && report.sourceRows === state.rows,
    'backup fingerprint does not match fresh target',
  );
  await activity(guard);
  return state;
}
export function prepareMigrationAEvidenceDirectory(directory: string): void {
  requireGate(path.isAbsolute(directory), 'absolute evidence directory required');
  noLinks(directory);
  requireGate(fs.readdirSync(directory).length === 0, 'fresh empty evidence directory required');
  fs.writeFileSync(path.join(directory, 'package.json'), EXECUTION_PACKAGE, {
    flag: 'wx',
    mode: 0o400,
  });
}
function validateExecutionConfiguration(
  options: ExecutionOptions,
  capability?: DevelopmentMigrationACapability,
): void {
  if (capability) {
    requireGate(
      options.policy === 'DEVELOPMENT_AUTHORIZED',
      'development capability policy mismatch',
    );
    validateMigrationACommonConfiguration(options);
    validateDevelopmentMigrationACapability(capability, options);
  } else {
    requireGate(options.policy === 'DISPOSABLE_ONLY', 'disposable-only policy required');
    validateMigrationAConfiguration(options as MigrationAOptions);
  }
}
/** This public entry point remains strictly disposable-only. */
export async function executeMigrationA(input: MigrationAOptions): Promise<MigrationAResult> {
  validateMigrationAConfiguration(input);
  return executeMigrationAInternal(input);
}
/** Separate development policy; raw configuration is never a capability. */
export async function executeAuthorizedDevelopmentMigrationA(
  request: DevelopmentMigrationARequest,
): Promise<MigrationAResult> {
  const capability = await authorizeDevelopmentMigrationA(request);
  return executeMigrationAInternal(
    {
      ...request.package.options,
      policy: 'DEVELOPMENT_AUTHORIZED',
      databaseUrl: request.databaseUrl,
      evidenceDirectory: request.evidenceDirectory,
      confirm: request.confirm,
    },
    capability,
  );
}
/** A CLI acknowledgement never substitutes for separately authorized independent postchecks. */
async function executeMigrationAInternal(
  input: ExecutionOptions,
  capability?: DevelopmentMigrationACapability,
): Promise<MigrationAResult> {
  // The confirmation callback cannot replace any approved target/package option.
  const { confirm, ...serializable } = input;
  const options: ExecutionOptions = { ...structuredClone(serializable), confirm };
  validateExecutionConfiguration(options, capability);
  if (capability) beginDevelopmentMigrationA(capability, options);
  const files = validateMigrationABundle(options.bundleDirectory, options.manifestSha256);
  prepareMigrationAEvidenceDirectory(options.evidenceDirectory);
  const isolated = path.join(options.evidenceDirectory, 'isolated-prefix');
  fs.mkdirSync(isolated);
  for (const [relative, bytes] of Object.entries(files)) {
    const file = path.join(isolated, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o400 });
  }
  const guard = new Client({
    connectionString: options.databaseUrl,
    connectionTimeoutMillis: 10000,
    options:
      '-c search_path=public -c default_transaction_read_only=on -c lock_timeout=5s -c statement_timeout=120s',
  });
  let guardFailed = false;
  guard.on('error', () => {
    guardFailed = true;
  });
  let connected = false;
  let launched = false;
  try {
    await guard.connect();
    connected = true;
    requireGate(
      artifactDigest(await identity(guard)) === artifactDigest(options.expectedTarget),
      'database identity mismatch',
    );
    const lock = await guard.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock(20261204,90000) AS locked',
    );
    requireGate(lock.rows[0].locked, 'another Migration A operator holds the advisory lock');
    const before = await freshGates(options, guard, isolated, capability);
    // The probe runs through the very same Prisma schema engine as migrate deploy.
    const probe = path.join(options.evidenceDirectory, 'timeout-probe.sql');
    const expected = options.expectedTarget;
    const literal = (value: string): string => "'" + value.replace(/'/g, "''") + "'";
    const probeSql = `DO $$ BEGIN IF current_setting('lock_timeout') <> '5s' OR current_setting('statement_timeout') <> '2min' OR current_setting('server_version_num') <> '160015' OR current_database() <> ${literal(expected.databaseName)} OR current_user <> ${literal(expected.role)} OR (SELECT system_identifier::text FROM pg_control_system()) <> ${literal(expected.systemIdentifier)} OR (SELECT oid::int FROM pg_database WHERE datname=current_database()) <> ${expected.databaseOid} OR inet_server_addr()::text <> ${literal(expected.serverAddress)} OR inet_server_port() <> ${expected.port} THEN RAISE EXCEPTION 'Migration A engine configuration gate failed'; END IF; END $$;`;
    fs.writeFileSync(probe, probeSql, { flag: 'wx', mode: 0o400 });
    if (!capability) {
      requireGate(
        (await prisma(
          options,
          isolated,
          ['db', 'execute', '--file', probe],
          'timeout-probe.log',
        )) === 0,
        'Prisma engine timeout/datasource probe failed',
      );
    }
    const state = await freshGates(options, guard, isolated, capability);
    requireGate(state.fingerprint === before.fingerprint, 'state changed during preflight');
    const gateDigest = artifactDigest({
      target: expected,
      fingerprint: state.fingerprint,
      manifestSha256: options.manifestSha256,
      backup: options.backupManifestSha256,
      checkedAt: new Date().toISOString(),
    });
    const challenge = `EXECUTE ${MIGRATION_A} ON ${expected.databaseName} GATE ${gateDigest}`;
    storeEvidence(options.evidenceDirectory, 'gates.json', {
      gateDigest,
      target: expected,
      fingerprint: state.fingerprint,
      manifestSha256: options.manifestSha256,
    });
    const started = performance.now();
    requireGate((await options.confirm(challenge)) === challenge, 'explicit confirmation mismatch');
    assertConfirmationFresh(started);
    const rechecked = await freshGates(options, guard, isolated, capability);
    requireGate(rechecked.fingerprint === state.fingerprint, 'state changed after confirmation');
    assertConfirmationFresh(started);
    storeEvidence(options.evidenceDirectory, 'invocation.json', {
      gateDigest,
      at: new Date().toISOString(),
      outcome: 'INVOCATION_PENDING_REQUIRES_INSPECTION',
    });
    await activity(guard);
    requireGate(!guardFailed, 'guard connection failed');
    if (capability) {
      noLinks(probe);
      requireGate(fs.readFileSync(probe, 'utf8') === probeSql, 'timeout probe changed');
      consumeDevelopmentMigrationA(capability, options, gateDigest);
      // Every rejection gate and exact confirmation precedes even the Prisma probe.
      requireGate(
        (await prisma(options, isolated, ['db', 'execute', '--file', probe], 'timeout-probe.log', {
          capability,
          confirmationStarted: started,
        })) === 0,
        'Prisma engine timeout/datasource probe failed',
      );
      await activity(guard);
      validateExecutionConfiguration(options, capability);
      validateMigrationABundle(isolated, options.manifestSha256);
      requireGate(!guardFailed, 'guard connection failed after probe');
      assertConfirmationFresh(started);
    }
    launched = true;
    const exitCode = await prisma(options, isolated, ['migrate', 'deploy'], 'deploy.log', {
      capability,
      confirmationStarted: started,
    });
    const result: MigrationAResult = {
      exitCode,
      gateDigest,
      outcome:
        exitCode === 0 && !guardFailed
          ? 'CLI_ACKNOWLEDGED_REQUIRES_INSPECTION'
          : 'UNCERTAIN_REQUIRES_INSPECTION',
    };
    storeEvidence(options.evidenceDirectory, 'result.json', result);
    return result;
  } catch (error) {
    // Never retain connection errors: pg can include connection details in messages.
    const message =
      error instanceof Error && error.message.startsWith('Migration A refused:')
        ? error.message
        : 'Migration A refused: gate or process failed; inspect retained evidence';
    try {
      storeEvidence(options.evidenceDirectory, 'failure.json', {
        message,
        launched,
        outcome: launched ? 'UNCERTAIN_REQUIRES_INSPECTION' : 'NOT_INVOKED',
      });
    } catch {
      /* The pending invocation receipt remains authoritative when storage fails. */
    }
    throw new Error(message);
  } finally {
    if (connected) await guard.end();
  }
}
