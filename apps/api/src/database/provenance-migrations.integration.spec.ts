import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import { capture, DatabaseSnapshot, identity } from '../scripts/provenance-rehearsal.js';

// Separate from the fixture regression URL: this suite verifies the faithful restore.
const url = process.env.CINESPHERE_MIGRATION_REHEARSAL_URL;
const oid = Number(process.env.CINESPHERE_MIGRATION_REHEARSAL_OID);
const system = process.env.CINESPHERE_MIGRATION_REHEARSAL_SYSTEM;
if (
  !url ||
  !/^cinesphere_test_gate_[df]_[a-z0-9_]+$/.test(new URL(url).pathname.slice(1)) ||
  !Number.isSafeInteger(oid) ||
  oid <= 0 ||
  !system
)
  throw new Error('Migration tests require an explicit isolated restore identity.');

describe('Gate F receipt migration contract on a faithful disposable restore', () => {
  let client: Client;
  let before: DatabaseSnapshot;
  const sql = (name: string): string =>
    fs.readFileSync(
      path.resolve(__dirname, '../../prisma/migrations', name, 'migration.sql'),
      'utf8',
    );
  const first = sql('20261130140000_m1c_provenance_backfill_chunks');
  const second = sql('20261130160000_m1c_atomic_recovery');
  const candidate = randomUUID(),
    unrelated = randomUUID(),
    run = randomUUID();

  beforeAll(async () => {
    client = new Client({ connectionString: url, connectionTimeoutMillis: 10000 });
    await client.connect();
    const actual = await identity(client);
    expect(actual.databaseName).toBe(new URL(url!).pathname.slice(1));
    expect(actual.databaseOid).toBe(oid);
    expect(actual.systemIdentifier).toBe(system);
    before = await capture(url!);
    expect(before.migrations).toHaveLength(12);
    expect(before.tables.find((t) => t.name === 'provenance_backfill_chunks')?.count).toBe(0);
  }, 60000);
  beforeEach(async () => {
    await client.query('BEGIN');
  });
  afterEach(async () => {
    await client.query('ROLLBACK');
  });
  afterAll(async () => {
    try {
      if (before) expect((await capture(url!)).fingerprint).toBe(before.fingerprint);
    } finally {
      await client?.end();
    }
  }, 60000);

  it('has the exact columns, default, primary key, validated subset check and index', async () => {
    const columns = (
      await client.query(`SELECT attname,format_type(atttypid,atttypmod) AS type,
      attnotnull FROM pg_attribute WHERE attrelid='provenance_backfill_chunks'::regclass
      AND attnum>0 AND NOT attisdropped ORDER BY attnum`)
    ).rows;
    expect(columns).toEqual([
      { attname: 'run_id', type: 'uuid', attnotnull: true },
      { attname: 'chunk_id', type: 'integer', attnotnull: true },
      { attname: 'plan_digest', type: 'character varying(64)', attnotnull: true },
      { attname: 'candidate_ids', type: 'uuid[]', attnotnull: true },
      { attname: 'committed_at', type: 'timestamp(6) with time zone', attnotnull: true },
      { attname: 'recovered_ids', type: 'uuid[]', attnotnull: true },
    ]);
    const constraints = (
      await client.query(`SELECT conname,convalidated,pg_get_constraintdef(oid) AS definition
      FROM pg_constraint WHERE conrelid='provenance_backfill_chunks'::regclass ORDER BY conname`)
    ).rows;
    expect(constraints).toEqual([
      {
        conname: 'backfill_recovered_ids_subset',
        convalidated: true,
        definition: 'CHECK ((recovered_ids <@ candidate_ids))',
      },
      {
        conname: 'provenance_backfill_chunks_pkey',
        convalidated: true,
        definition: 'PRIMARY KEY (run_id, chunk_id)',
      },
    ]);
    const indexes = (
      await client.query(`SELECT indisunique,indisprimary FROM pg_index
      WHERE indrelid='provenance_backfill_chunks'::regclass`)
    ).rows;
    expect(indexes).toEqual([{ indisunique: true, indisprimary: true }]);
  });

  it('preserves an existing promotion receipt when the recovery migration adds its empty default', async () => {
    // All DDL and test receipts roll back; neither tracked migration file is edited.
    await client.query('DROP TABLE provenance_backfill_chunks');
    await client.query(first);
    await client.query(
      `INSERT INTO provenance_backfill_chunks(run_id,chunk_id,plan_digest,candidate_ids)
      VALUES($1,0,$2,$3::uuid[])`,
      [run, 'a'.repeat(64), [candidate]],
    );
    const original = (await client.query('SELECT * FROM provenance_backfill_chunks')).rows[0];
    await client.query(second);
    expect((await client.query('SELECT * FROM provenance_backfill_chunks')).rows[0]).toEqual({
      ...original,
      recovered_ids: [],
    });
  });

  it('accepts only owned recovery IDs and supports distinct chunk keys', async () => {
    await client.query(
      `INSERT INTO provenance_backfill_chunks(run_id,chunk_id,plan_digest,candidate_ids)
      VALUES($1,0,$2,$3::uuid[]),($1,1,$2,$3::uuid[])`,
      [run, 'a'.repeat(64), [candidate]],
    );
    await client.query(
      'UPDATE provenance_backfill_chunks SET recovered_ids=$1::uuid[] WHERE chunk_id=0',
      [[candidate]],
    );
    const rows = (
      await client.query(
        'SELECT chunk_id,recovered_ids FROM provenance_backfill_chunks ORDER BY chunk_id',
      )
    ).rows;
    expect(rows).toEqual([
      { chunk_id: 0, recovered_ids: [candidate] },
      { chunk_id: 1, recovered_ids: [] },
    ]);
  });

  it.each([
    ['outside candidate set', '23514'],
    ['null recovery array', '23502'],
    ['null candidate array', '23502'],
    ['duplicate primary key', '23505'],
    ['oversized digest', '22001'],
  ])('rejects %s at the database boundary', async (kind, code) => {
    await client.query(
      `INSERT INTO provenance_backfill_chunks(run_id,chunk_id,plan_digest,candidate_ids)
      VALUES($1,0,$2,$3::uuid[])`,
      [run, 'a'.repeat(64), [candidate]],
    );
    let operation: Promise<unknown>;
    if (kind === 'outside candidate set')
      operation = client.query('UPDATE provenance_backfill_chunks SET recovered_ids=$1::uuid[]', [
        [unrelated],
      ]);
    else if (kind === 'null recovery array')
      operation = client.query('UPDATE provenance_backfill_chunks SET recovered_ids=NULL');
    else if (kind === 'null candidate array')
      operation = client.query('UPDATE provenance_backfill_chunks SET candidate_ids=NULL');
    else if (kind === 'oversized digest')
      operation = client.query('UPDATE provenance_backfill_chunks SET plan_digest=$1', [
        'a'.repeat(65),
      ]);
    else
      operation = client.query(
        `INSERT INTO provenance_backfill_chunks(run_id,chunk_id,plan_digest,candidate_ids)
      VALUES($1,0,$2,$3::uuid[])`,
        [run, 'a'.repeat(64), [candidate]],
      );
    await expect(operation).rejects.toMatchObject({ code });
  });

  it.each([
    [first, '42P07'],
    [second, '42701'],
  ])(
    'SQL replay refuses existing objects; history-aware deploy owns idempotency',
    async (migration, code) => {
      await expect(client.query(migration)).rejects.toMatchObject({ code });
    },
  );
});
