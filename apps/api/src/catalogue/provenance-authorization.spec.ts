import { randomUUID } from 'crypto';
import * as path from 'path';
import {
  artifactDigest,
  assertAuthorization,
  assertExecutionIntent,
  BackfillAuthorization,
} from './provenance-authorization.js';

describe('Gate C authorization contract', () => {
  it('refuses absent approval rather than accepting a plan digest as approval', () => {
    expect(() => assertAuthorization(undefined, 'a'.repeat(64))).toThrow(/authorization/i);
  });
  it('uses stable object ordering for operator digest review', () => {
    expect(artifactDigest({ a: 1, b: 2 })).toBe(artifactDigest({ b: 2, a: 1 }));
  });

  const valid = (): BackfillAuthorization => ({
    version: 1,
    scope: 'M1C_UNKNOWN_TO_TMDB',
    previousAuthorizationDigest: null,
    policy: 'DISPOSABLE_REHEARSAL_ONLY',
    runId: randomUUID(),
    planDigest: 'a'.repeat(64),
    target: {
      databaseName: 'cinesphere_test_fixture',
      databaseOid: 42,
      systemIdentifier: '123',
      port: 5432,
      serverAddress: '127.0.0.1',
      role: 'test_role',
    },
    migrationDigest: 'b'.repeat(64),
    evidenceDigest: 'c'.repeat(64),
    candidates: { total: 2, movies: 1, tv: 1, identityDigest: 'd'.repeat(64) },
    backupManifestDigest: 'e'.repeat(64),
    journalPath: path.resolve('test-journal.json'),
    approvedAt: new Date(Date.now() - 1000).toISOString(),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  });
  it('accepts an explicit pinned contract without producing an approval', () => {
    const approval = valid();
    expect(() => assertAuthorization(approval, artifactDigest(approval))).not.toThrow();
  });
  it('accepts the separate owner policy as a pinned artifact, without inferring approval from a hash', () => {
    const approval = { ...valid(), policy: 'OWNER_APPROVED_DEVELOPMENT_ONCE' };
    expect(() => assertAuthorization(approval, artifactDigest(approval))).not.toThrow();
  });
  it.each(['missing run', 'wrong run', 'wrong policy', 'no execute'])(
    'owner intent refuses %s',
    (kind) => {
      const approval: BackfillAuthorization = {
        ...valid(),
        policy: 'OWNER_APPROVED_DEVELOPMENT_ONCE',
      };
      expect(() =>
        assertExecutionIntent(
          approval,
          kind === 'wrong policy' ? 'DISPOSABLE_REHEARSAL_ONLY' : approval.policy,
          kind !== 'no execute',
          kind === 'missing run' ? undefined : kind === 'wrong run' ? randomUUID() : approval.runId,
        ),
      ).toThrow(/authorization/);
    },
  );
  it('requires the separately confirmed owner run while retaining the disposable default', () => {
    const approval: BackfillAuthorization = {
      ...valid(),
      policy: 'OWNER_APPROVED_DEVELOPMENT_ONCE',
    };
    expect(() =>
      assertExecutionIntent(approval, approval.policy, true, approval.runId),
    ).not.toThrow();
    const rehearsal = valid();
    expect(() =>
      assertExecutionIntent(rehearsal, rehearsal.policy, true, approval.runId),
    ).toThrow();
  });
  it.each([
    'missing field',
    'unknown field',
    'invalid UUID',
    'bad hash',
    'future approval',
    'overlong window',
    'negative count',
    'wrong scope',
  ])('rejects %s even with a recomputed digest', (kind) => {
    const approval = valid();
    const value = approval as unknown as Record<string, unknown>;
    if (kind === 'missing field') delete value.target;
    if (kind === 'unknown field') value.password = 'must not be accepted';
    if (kind === 'invalid UUID') value.runId = 'not-a-run';
    if (kind === 'bad hash') value.planDigest = 'oops';
    if (kind === 'future approval') value.approvedAt = new Date(Date.now() + 30000).toISOString();
    if (kind === 'overlong window') value.expiresAt = new Date(Date.now() + 7200000).toISOString();
    if (kind === 'negative count') approval.candidates.movies = -1;
    if (kind === 'wrong scope') value.scope = 'SYNTHETIC_TO_TMDB';
    expect(() => assertAuthorization(value, artifactDigest(value))).toThrow(/authorization/);
  });
});
