import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import {
  prepareMigrationAEvidenceDirectory,
  validateMigrationATarget,
  validateMigrationAHistory,
  validateMigrationABundle,
  validateMigrationAConfiguration,
  MigrationAOptions,
  MIGRATION_A_PREDECESSORS,
} from './migration-a-execution.js';

describe('Migration A fail-closed authorization', () => {
  const target = {
    databaseName: 'cinesphere_test_m1d_12345678123412341234123456789abc',
    databaseOid: 42,
    systemIdentifier: '123',
    serverAddress: '127.0.0.1',
    port: 5432,
    role: 'postgres',
  };
  it('creates an isolated package boundary and rejects inherited evidence files', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-a-boundary-'));
    try {
      fs.writeFileSync(path.join(directory, '.env'), 'DATABASE_URL=forbidden');
      expect(() => prepareMigrationAEvidenceDirectory(directory)).toThrow();
      fs.unlinkSync(path.join(directory, '.env'));
      prepareMigrationAEvidenceDirectory(directory);
      expect(JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'))).toEqual({
        name: 'cinesphere-migration-a-isolated',
        private: true,
      });
      expect(() => prepareMigrationAEvidenceDirectory(directory)).toThrow();
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  it('rejects development before any connection', () => {
    expect(() =>
      validateMigrationATarget(
        'postgresql://postgres:secret@127.0.0.1:5432/cinesphere',
        target,
        'DISPOSABLE_ONLY',
      ),
    ).toThrow();
  });
  it('rejects datasource overrides and missing explicit URLs', () => {
    for (const url of [
      '',
      `postgresql://postgres@127.0.0.1:5432/${target.databaseName}?options=-csearch_path=evil`,
      `postgresql://postgres@127.0.0.1:5432/${target.databaseName}?schema=evil`,
    ])
      expect(() => validateMigrationATarget(url, target, 'DISPOSABLE_ONLY')).toThrow();
  });
  it('accepts only the exact disposable endpoint', () => {
    expect(() =>
      validateMigrationATarget(
        `postgresql://postgres@127.0.0.1:5432/${target.databaseName}`,
        target,
        'DISPOSABLE_ONLY',
      ),
    ).not.toThrow();
    expect(() =>
      validateMigrationATarget(
        `postgresql://postgres@127.0.0.2:5432/${target.databaseName}`,
        target,
        'DISPOSABLE_ONLY',
      ),
    ).toThrow();
  });
  it('requires all twelve pinned predecessor checksums with no additional history', () => {
    expect(() => validateMigrationAHistory(MIGRATION_A_PREDECESSORS)).not.toThrow();
    for (const history of [
      MIGRATION_A_PREDECESSORS.slice(1),
      [...MIGRATION_A_PREDECESSORS, { name: 'unexpected', checksum: 'a'.repeat(64) }],
      MIGRATION_A_PREDECESSORS.map((row, i) => (i ? row : { ...row, checksum: '' })),
    ])
      expect(() => validateMigrationAHistory(history)).toThrow();
  });
  it('rejects bundle path traversal even with a correctly pinned manifest hash', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-a-unit-'));
    try {
      const bytes = JSON.stringify({ version: 1, files: { '../outside.sql': 'a'.repeat(64) } });
      fs.writeFileSync(path.join(directory, 'manifest.json'), bytes);
      expect(() =>
        validateMigrationABundle(directory, createHash('sha256').update(bytes).digest('hex')),
      ).toThrow();
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  it('rejects timeout relaxation, absent confirmation, version drift and missing backup before connecting', () => {
    const base = {
      policy: 'DISPOSABLE_ONLY',
      databaseUrl: `postgresql://postgres@127.0.0.1:5432/${target.databaseName}`,
      expectedTarget: target,
      expectedEndpoint: { host: '127.0.0.1', port: 5432 },
      expectedPgVersion: '160015',
      timeouts: { lock: '5s', statement: '120s' },
      confirm: async (challenge: string) => challenge,
      backupManifest: {},
    } as MigrationAOptions;
    expect(() => validateMigrationAConfiguration(base)).not.toThrow();
    for (const change of [
      { timeouts: { lock: '6s', statement: '120s' } },
      { timeouts: { lock: '5s', statement: '0' } },
      { confirm: undefined },
      { backupManifest: undefined },
      { expectedPgVersion: '160014' },
    ])
      expect(() =>
        validateMigrationAConfiguration({ ...base, ...change } as MigrationAOptions),
      ).toThrow();
  });
  it('accepts the pinned A-only package and rejects ancestor Prisma config, B and modified SQL', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-a-package-'));
    const bundle = path.join(directory, 'prefix');
    fs.mkdirSync(bundle);
    try {
      const source = path.resolve(__dirname, '../../prisma');
      const files: Record<string, string> = {};
      for (const name of [
        'schema.prisma',
        'migrations/migration_lock.toml',
        ...[
          ...MIGRATION_A_PREDECESSORS.map((m) => m.name),
          '20261204090000_m1d_taxonomy_rename_integrity',
        ].map((m) => `migrations/${m}/migration.sql`),
      ]) {
        // Migration A pins the pre-similarity Prisma schema.
        const bytes = fs.readFileSync(
          name === 'schema.prisma'
            ? path.join(__dirname, 'fixtures/migration-a.prisma')
            : path.join(source, name),
        );
        files[name] = createHash('sha256').update(bytes).digest('hex');
        fs.mkdirSync(path.dirname(path.join(bundle, name)), { recursive: true });
        fs.writeFileSync(path.join(bundle, name), bytes);
      }
      const manifest = JSON.stringify({ version: 1, files });
      const digest = createHash('sha256').update(manifest).digest('hex');
      fs.writeFileSync(path.join(bundle, 'manifest.json'), manifest);
      expect(Object.keys(validateMigrationABundle(bundle, digest))).toHaveLength(16);
      fs.writeFileSync(path.join(directory, 'prisma.config.ts'), 'throw new Error("redirect")');
      expect(() => validateMigrationABundle(bundle, digest)).toThrow();
      fs.unlinkSync(path.join(directory, 'prisma.config.ts'));
      const extra = path.join(bundle, 'migrations/20261209090000_m1d_generation_attribution');
      fs.mkdirSync(extra);
      expect(() => validateMigrationABundle(bundle, digest)).toThrow();
      fs.writeFileSync(path.join(extra, 'migration.sql'), 'SELECT 1');
      expect(() => validateMigrationABundle(bundle, digest)).toThrow();
      fs.rmSync(extra, { recursive: true });
      fs.appendFileSync(
        path.join(bundle, `migrations/${MIGRATION_A_PREDECESSORS[0].name}/migration.sql`),
        '-- tampered',
      );
      expect(() => validateMigrationABundle(bundle, digest)).toThrow();
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
