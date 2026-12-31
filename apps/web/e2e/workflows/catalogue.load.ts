import { test, expect } from '@playwright/test';
import { Client } from 'pg';
import { getE2eDatabaseUrl } from '../config/database-config';
import { seedRecommendationMovies } from '../helpers/recommendation-fixtures';

test('Phase 9.6: import 1,000, load My Library and generate a Balanced batch', async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const api = new URL('/api', test.info().project.use.baseURL);
  api.port = String(test.info().config.metadata.apiPort);
  const db = new Client({ connectionString: getE2eDatabaseUrl() });
  await db.connect();
  try {
    const {
      rows: [identity],
    } = await db.query(`SELECT current_database() AS "databaseName",
      (SELECT system_identifier::text FROM pg_control_system()) AS "systemIdentifier",
      (SELECT oid::int FROM pg_database WHERE datname=current_database()) AS "databaseOid"`);
    expect(identity.databaseName).toBe('cinesphere_test_load');
    const health = await request.get(api.href + '/health');
    expect(await health.json()).toMatchObject({ status: 'ok', database: identity });
    const {
      rows: [counts],
    } = await db.query(`SELECT (SELECT count(*)::int FROM movies) movies,
      (SELECT count(*)::int FROM tv_shows) shows, (SELECT count(*)::int FROM user_library_entries) entries`);
    expect(counts).toEqual({ movies: 0, shows: 0, entries: 0 });
    const movies = Array.from({ length: 2000 }, (_, i) => {
      const angle = i * 2.4;
      return {
        tmdbId: 9200000 + i,
        title: '[Load] Movie ' + i,
        x: Math.cos(angle),
        y: Math.sin(angle),
      };
    });
    await seedRecommendationMovies(movies);
    const entries = movies.slice(0, 1000).map(({ tmdbId }, i) => ({
      tmdbId,
      mediaType: 'MOVIE',
      ...(i < 100 ? { status: 'COMPLETED', personalRating: 9 } : { status: 'PLAN_TO_WATCH' }),
    }));
    const start = performance.now();
    const imported = await request.post(api.href + '/import/json', {
      multipart: {
        file: {
          name: 'load.json',
          mimeType: 'application/json',
          buffer: Buffer.from(JSON.stringify({ version: '1.0', entries })),
        },
      },
    });
    const result = await imported.json();
    const importMs = Math.round(performance.now() - start);
    console.log({ importMs, status: imported.status() });
    expect(result).toMatchObject({
      success: true,
      total: 1000,
      imported: 1000,
      skipped: 0,
      errors: [],
    });
    // Measure browser navigation through visible cards and the server-reported total.
    const loads: number[] = [];
    for (let i = 0; i < 3; i++) {
      await page.goto('/library', { waitUntil: 'domcontentloaded' });
      const ready = await page.waitForFunction(() => {
        const cards = document.querySelectorAll('[data-testid="library-card"]');
        return (
          cards.length === 20 &&
          Array.from(cards).every((card) => card.getBoundingClientRect().height > 0) &&
          document.body.innerText.includes('Showing 20 of 1000 titles') &&
          performance.now()
        );
      });
      loads.push(Math.round(Number(await ready.jsonValue())));
      await expect(page.getByTestId('library-card')).toHaveCount(20);
      await expect(page.getByText('Showing 20 of 1000 titles')).toBeVisible();
    }
    const begin = performance.now();
    const generated = await request.post(api.href + '/recommendations/generate', {
      data: { limit: 10, diversityMode: 'balanced' },
    });
    const batch = await generated.json();
    const generationMs = Math.round(performance.now() - begin);
    console.log({ loads, generationMs, status: generated.status() });
    expect(batch.status).toBe('READY');
    expect(batch.items).toHaveLength(10);
    expect(Math.max(...loads)).toBeLessThanOrEqual(2000);
    expect(generationMs).toBeLessThanOrEqual(10000);
  } finally {
    await db.end();
  }
});
