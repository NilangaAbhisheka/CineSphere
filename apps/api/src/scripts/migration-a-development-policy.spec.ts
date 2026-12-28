import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { artifactDigest } from '../catalogue/provenance-authorization.js';
import {
  validateDevelopmentMigrationATarget,
  validateMigrationAOwnerGrant,
  claimMigrationAGrant,
} from './migration-a-development-policy.js';

const target = {
  databaseName: 'cinesphere',
  databaseOid: 16384,
  systemIdentifier: '7000000000000000001',
  serverAddress: '192.0.2.10/32',
  port: 5432,
  role: 'cinesphere_user',
};
const endpoint = { host: 'localhost', port: 5432 };
const url = (name: string): string => `postgresql://cinesphere_user@localhost:5432/${name}`;
describe('separate Migration A development authorization policy', () => {
  it('keeps development and rehearsal classifications disjoint', () => {
    expect(() =>
      validateDevelopmentMigrationATarget(url('cinesphere'), target, 'DEVELOPMENT', endpoint),
    ).not.toThrow();
    expect(() =>
      validateDevelopmentMigrationATarget(
        url('cinesphere'),
        target,
        'DEVELOPMENT_REHEARSAL',
        endpoint,
      ),
    ).toThrow();
    const t = { ...target, databaseName: 'cinesphere_test_m1d_' + 'a'.repeat(32), databaseOid: 99 };
    expect(() =>
      validateDevelopmentMigrationATarget(url(t.databaseName), t, 'DEVELOPMENT', endpoint),
    ).toThrow();
    expect(() =>
      validateDevelopmentMigrationATarget(
        url(t.databaseName),
        t,
        'DEVELOPMENT_REHEARSAL',
        endpoint,
      ),
    ).not.toThrow();
  });
  it('rejects datasource endpoint, role, options and identity shape mismatches', () => {
    for (const value of [
      url('other'),
      url('cinesphere').replace('localhost', 'elsewhere'),
      url('cinesphere').replace('cinesphere_user', 'wrong'),
      url('cinesphere') + '?options=-cstatement_timeout=0',
    ])
      expect(() =>
        validateDevelopmentMigrationATarget(value, target, 'DEVELOPMENT', endpoint),
      ).toThrow();
    expect(() =>
      validateDevelopmentMigrationATarget(
        url('cinesphere'),
        { ...target, databaseOid: NaN },
        'DEVELOPMENT',
        endpoint,
      ),
    ).toThrow();
  });
  it('requires an explicit exact operation, package, classification and finite expiry', () => {
    const now = Date.now(),
      digest = 'a'.repeat(64),
      operation = 'MIGRATION_A_EXECUTION' as const;
    const grant = {
      version: 1,
      id: randomUUID(),
      operation,
      classification: 'DEVELOPMENT_REHEARSAL',
      packageDigest: digest,
      issuedAt: new Date(now - 1000).toISOString(),
      expiresAt: new Date(now + 60000).toISOString(),
      approval: `APPROVE ${operation} DEVELOPMENT_REHEARSAL ${digest}`,
    };
    const check = (g: unknown): void =>
      validateMigrationAOwnerGrant(
        g,
        artifactDigest(g),
        operation,
        digest,
        'DEVELOPMENT_REHEARSAL',
        now,
      );
    expect(() => check(grant)).not.toThrow();
    for (const change of [
      { operation: 'READ_ONLY_PREFLIGHT' },
      { approval: '' },
      { packageDigest: 'b'.repeat(64) },
      { classification: 'DEVELOPMENT' },
      { expiresAt: new Date(now - 1).toISOString() },
      { expiresAt: 'invalid' },
      { issuedAt: new Date(now + 1).toISOString() },
      { expiresAt: new Date(now + 3600000).toISOString() },
    ])
      expect(() => check({ ...grant, ...change })).toThrow();
    expect(() =>
      validateMigrationAOwnerGrant(
        grant,
        '0'.repeat(64),
        operation,
        digest,
        'DEVELOPMENT_REHEARSAL',
        now,
      ),
    ).toThrow();
  });
  it('durably consumes a grant once even across caller evidence directories', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'm1d-grant-'));
    try {
      const id = randomUUID();
      claimMigrationAGrant(directory, id, { packageDigest: 'a'.repeat(64) });
      expect(() =>
        claimMigrationAGrant(directory, id, { packageDigest: 'a'.repeat(64) }),
      ).toThrow();
      expect(fs.readdirSync(directory)).toEqual([id + '.spent.json']);
      expect(() => claimMigrationAGrant(directory, '../escape', {})).toThrow();
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
