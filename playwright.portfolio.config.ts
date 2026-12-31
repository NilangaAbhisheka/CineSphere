import { defineConfig } from '@playwright/test';

// The personal application and its database setup are never started by this suite.
const baseURL = 'http://127.0.0.1:3410';
const env = {
  HOSTED_MODE: 'true',
  NEXT_PUBLIC_HOSTED_MODE: 'true',
  NEXT_PUBLIC_API_URL: 'http://127.0.0.1:4410/api',
  APP_URL: baseURL,
  DATABASE_URL: '',
  CINESPHERE_E2E_DATABASE_URL: '',
  TMDB_READ_ACCESS_TOKEN: '',
  CINESPHERE_SINGLE_USER_ID: '',
  CATALOGUE_SYNC_ENABLED: 'false',
  TASTE_SNAPSHOTS_ENABLED: 'false',
};

export default defineConfig({
  testDir: './apps/web/e2e',
  testMatch: '**/*.portfolio.ts',
  retries: 0,
  workers: 1,
  use: { baseURL },
  webServer: [
    {
      command: 'node apps/api/dist/main.js',
      env: { ...env, PORT: '4410' },
      url: env.NEXT_PUBLIC_API_URL + '/portfolio',
      reuseExistingServer: false,
    },
    {
      command: 'pnpm --filter @cinesphere/web exec next start -H 127.0.0.1 -p 3410',
      env,
      url: baseURL,
      reuseExistingServer: false,
    },
  ],
});
