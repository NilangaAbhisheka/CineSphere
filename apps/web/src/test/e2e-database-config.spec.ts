/** @jest-environment node */
import { getE2eDatabaseUrl } from '../../e2e/config/database-config';

describe('E2E database configuration', () => {
  const key = 'CINESPHERE_E2E_DATABASE_URL';
  const previous = process.env[key];
  afterEach(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
  it.each([
    'private-marker',
    'postgresql://user:private-marker@localhost/',
    'private-marker://localhost/test',
    'postgresql://localhost/private-marker',
    'postgresql://user:private-marker@localhost/cinesphere',
  ])('rejects invalid configuration without echoing it (case %#)', (value) => {
    process.env[key] = value;
    expect(getE2eDatabaseUrl).toThrow(/CINESPHERE_E2E_DATABASE_URL/);
    expect(getE2eDatabaseUrl).not.toThrow(/private-marker/);
  });
  it('accepts the load test database', () => {
    const url = 'postgresql://localhost/cinesphere_test_load';
    process.env[key] = url;
    expect(getE2eDatabaseUrl()).toBe(url);
  });
});
