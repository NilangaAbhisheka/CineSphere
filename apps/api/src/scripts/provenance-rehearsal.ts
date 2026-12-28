import * as assert from 'assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import { Client } from 'pg';
import {
  ExecutionTarget,
  MigrationState,
  artifactDigest,
} from '../catalogue/provenance-authorization.js';

export interface CatalogueState {
  media: string;
  id: string;
  tmdbId: number;
  provenance: string;
  revision: number;
  stableHash: string;
  fullHash: string;
  updatedAt: string;
}
export interface DatabaseSnapshot {
  target: ExecutionTarget;
  version: string;
  timestamp: string;
  migrations: MigrationState;
  tables: Array<{ name: string; count: number; hash: string }>;
  schemaHash: string;
  rawSchemaHash: string;
  catalogue: CatalogueState[];
  fingerprint: string;
  rows: number;
}
/** pg_dump/reparse distributes an unbounded varchar[] -> text[] cast over literals.
 * Preserve all operators, values, bounded casts and non-literal expressions. */
export function canonicalConstraint(definition: string): string {
  const literal = "'(?:[^']|'')*'";
  const source = new RegExp(
    '\\(\\(ARRAY\\[((?:' +
      literal +
      '::character varying)(?:, ' +
      literal +
      '::character varying)*)\\]\\)::text\\[\\]\\)',
    'g',
  );
  const scalar = new RegExp('\\((' + literal + ')::character varying\\)::text', 'g');
  return definition
    .replace(
      source,
      (_match: string, items: string) =>
        '(ARRAY[' +
        items.replace(new RegExp('(' + literal + ')::character varying', 'g'), '$1::text') +
        '])',
    )
    .replace(scalar, '$1::text');
}
export function assertCatalogueTransitions(
  before: CatalogueState[],
  after: CatalogueState[],
  approved: ReadonlySet<string>,
  revisions: 1 | 2,
): void {
  assert.equal(after.length, before.length, 'Catalogue row count changed');
  const actual = new Map(after.map((r) => [`${r.media}:${r.id}`, r]));
  assert.equal(actual.size, after.length, 'Duplicate catalogue identity');
  for (const old of before) {
    const key = `${old.media}:${old.id}`,
      row = actual.get(key);
    assert.ok(row, `Missing catalogue identity ${key}`);
    if (approved.has(key)) {
      assert.equal(row.tmdbId, old.tmdbId, 'TMDB identity changed');
      assert.equal(row.stableHash, old.stableHash, 'Unrelated catalogue field changed');
      assert.equal(row.revision, old.revision + revisions, 'Unexpected revision count');
      assert.equal(row.provenance, revisions === 1 ? 'TMDB' : 'UNKNOWN', 'Unexpected provenance');
      assert.ok(
        Date.parse(row.updatedAt) >= Date.parse(old.updatedAt),
        'Update timestamp regressed',
      );
    } else assert.equal(row.fullHash, old.fullHash, `Excluded catalogue row changed: ${key}`);
  }
}
export function assertOtherTables(
  before: DatabaseSnapshot,
  after: DatabaseSnapshot,
  allowed: ReadonlySet<string>,
): void {
  assert.equal(after.schemaHash, before.schemaHash, 'Schema changed unexpectedly');
  assert.equal(after.tables.length, before.tables.length, 'Table set changed');
  for (const old of before.tables) {
    const current = after.tables.find((t) => t.name === old.name);
    assert.ok(current);
    if (!allowed.has(old.name)) assert.deepEqual(current, old, `Unexpected change to ${old.name}`);
  }
}
export function storeEvidence(directory: string, name: string, value: unknown): void {
  assert.match(name, /^[a-zA-Z0-9_.-]+$/);
  const file = path.join(directory, name),
    descriptor = fs.openSync(file, 'wx', 0o600);
  try {
    fs.writeFileSync(descriptor, JSON.stringify(value, null, 2));
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}
export function loadEvidence<T>(directory: string, name: string): T {
  assert.match(name, /^[a-zA-Z0-9_.-]+$/);
  return JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8')) as T;
}
export async function connect(url: string, readOnly = true): Promise<Client> {
  const client = new Client({
    connectionString: url,
    options: `-c timezone=UTC${readOnly ? ' -c default_transaction_read_only=on' : ''}`,
  });
  await client.connect();
  return client;
}
export async function identity(client: Client): Promise<ExecutionTarget> {
  return (
    await client.query<ExecutionTarget>(
      `SELECT current_database() AS "databaseName",current_user AS role,(SELECT system_identifier::text FROM pg_control_system()) AS "systemIdentifier",(SELECT oid::int FROM pg_database WHERE datname=current_database()) AS "databaseOid",inet_server_addr()::text AS "serverAddress",inet_server_port() AS port`,
    )
  ).rows[0];
}
export async function snapshot(client: Client): Promise<DatabaseSnapshot> {
  const target = await identity(client);
  const state = (
    await client.query<{ version: string; timestamp: string; ro: string; isolation: string }>(
      `SELECT version(),transaction_timestamp()::text AS timestamp,current_setting('transaction_read_only') AS ro,current_setting('transaction_isolation') AS isolation`,
    )
  ).rows[0];
  assert.equal(state.ro, 'on');
  assert.equal(state.isolation, 'repeatable read');
  const migrations = (
    await client.query<{ name: string; checksum: string; finished: boolean; rolledBack: boolean }>(
      `SELECT migration_name AS name,checksum,finished_at IS NOT NULL AS finished,rolled_back_at IS NOT NULL AS "rolledBack" FROM _prisma_migrations ORDER BY migration_name`,
    )
  ).rows;
  assert.ok(
    migrations.every((m) => m.finished && !m.rolledBack),
    'Unfinished migration history',
  );
  const names = (
    await client.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename",
    )
  ).rows;
  const tables = [];
  for (const { tablename } of names) {
    const quoted = '"' + tablename.replace(/"/g, '""') + '"';
    const result = (
      await client.query<{ count: number; hash: string }>(
        `SELECT count(*)::int AS count,encode(sha256(convert_to(coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE "C"),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS row_hash FROM ${quoted} t) rows`,
      )
    ).rows[0];
    tables.push({ name: tablename, ...result });
  }
  const schema = {
    columns: (
      await client.query(
        "SELECT table_name,column_name,data_type,udt_name,is_nullable,column_default FROM information_schema.columns WHERE table_schema='public' ORDER BY table_name,ordinal_position",
      )
    ).rows,
    constraints: (
      await client.query(
        "SELECT c.relname,p.conname,pg_get_constraintdef(p.oid) AS definition FROM pg_constraint p JOIN pg_class c ON c.oid=p.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' ORDER BY c.relname,p.conname",
      )
    ).rows,
    indexes: (
      await client.query(
        "SELECT tablename,indexname,indexdef FROM pg_indexes WHERE schemaname='public' ORDER BY tablename,indexname",
      )
    ).rows,
    triggers: (
      await client.query(
        "SELECT c.relname,t.tgname,t.tgenabled,pg_get_triggerdef(t.oid) AS definition FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal ORDER BY c.relname,t.tgname",
      )
    ).rows,
    functions: (
      await client.query(
        "SELECT p.proname,pg_get_function_identity_arguments(p.oid) AS arguments,pg_get_functiondef(p.oid) AS definition FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prokind='f' ORDER BY p.proname,pg_get_function_identity_arguments(p.oid)",
      )
    ).rows,
  };
  const catalogue: CatalogueState[] = [];
  for (const [media, table] of [
    ['MOVIE', 'movies'],
    ['TV', 'tv_shows'],
  ]) {
    const rows = (
      await client.query<Omit<CatalogueState, 'media'>>(
        `SELECT id,"tmdbId",provenance,metadata_revision AS revision,"updatedAt"::text AS "updatedAt",encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS "fullHash",encode(sha256(convert_to((to_jsonb(t)-ARRAY['provenance','metadata_revision','updatedAt'])::text,'UTF8')),'hex') AS "stableHash" FROM ${table} t ORDER BY id`,
      )
    ).rows;
    catalogue.push(...rows.map((r) => ({ ...r, media })));
  }
  const rawSchemaHash = artifactDigest(schema);
  const schemaHash = artifactDigest({
    ...schema,
    constraints: schema.constraints.map((constraint: Record<string, unknown>) => ({
      ...constraint,
      definition: canonicalConstraint(String(constraint.definition)),
    })),
  });
  return {
    target,
    version: state.version,
    timestamp: new Date(state.timestamp).toISOString(),
    migrations: migrations.map(({ name, checksum }) => ({ name, checksum })),
    tables,
    schemaHash,
    rawSchemaHash,
    catalogue,
    fingerprint: artifactDigest({ tables, schemaHash }),
    rows: tables.reduce((n, t) => n + t.count, 0),
  };
}
export async function capture(url: string): Promise<DatabaseSnapshot> {
  const client = await connect(url);
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const result = await snapshot(client);
    await client.query('ROLLBACK');
    return result;
  } finally {
    await client.end();
  }
}
/** Streams native PG16 tools through the existing local container; never prints raw stderr/data. */
export async function native(args: string[], input?: string, output?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const outputFd = output ? fs.openSync(output, 'wx', 0o600) : undefined;
    const child = spawn(
      'docker',
      ['exec', ...(input ? ['-i'] : []), 'cinesphere-postgres', ...args],
      { stdio: [input ? 'pipe' : 'ignore', outputFd ?? 'pipe', 'pipe'], windowsHide: true },
    );
    let result = '';
    let settled = false;
    child.stdout?.on('data', (chunk: Buffer) => {
      result += chunk.toString();
    });
    child.stderr?.resume();
    const stream = input ? fs.createReadStream(input) : undefined;
    stream?.on('error', () => {
      child.kill();
    });
    child.stdin?.on('error', () => {});
    if (stream && child.stdin) stream.pipe(child.stdin);
    child.on('error', () => {
      if (settled) return;
      settled = true;
      if (outputFd !== undefined) fs.closeSync(outputFd);
      reject(new Error('Native PostgreSQL tool could not start'));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      if (outputFd !== undefined) {
        fs.fsyncSync(outputFd);
        fs.closeSync(outputFd);
      }
      if (code !== 0)
        reject(new Error(`Native PostgreSQL ${args[0]} failed (${code}); raw output withheld`));
      else resolve(result.trim());
    });
  });
}
