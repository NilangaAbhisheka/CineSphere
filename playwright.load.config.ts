import base from './playwright.config';
import { getE2eDatabaseUrl } from './apps/web/e2e/config/database-config';

const db = new URL(getE2eDatabaseUrl());
if (!['localhost', '127.0.0.1'].includes(db.hostname) || db.pathname !== '/cinesphere_test_load') {
  throw new Error('Load tests require a disposable local cinesphere_test_load database.');
}
if (!Array.isArray(base.webServer)) throw new Error('Expected dedicated E2E servers.');
export default {
  ...base,
  testMatch: '**/*.load.ts',
  globalSetup: undefined,
  retries: 0,
  metadata: { apiPort: 4000 },
  webServer: base.webServer.map((server) => ({
    ...server,
    reuseExistingServer: false,
    command:
      server.url === 'http://localhost:3000'
        ? 'pnpm --filter @cinesphere/web start'
        : 'pnpm --filter @cinesphere/api start:prod',
    env: {
      ...server.env,
      NEXT_PUBLIC_API_URL: 'http://localhost:4000/api',
      TMDB_READ_ACCESS_TOKEN: '',
      CATALOGUE_SYNC_ENABLED: 'false',
      TASTE_SNAPSHOTS_ENABLED: 'false',
    },
  })),
};
