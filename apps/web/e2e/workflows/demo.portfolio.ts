import { expect, test } from '@playwright/test';
import type { Portfolio, UniversePage, UniverseNeighbours } from '@cinesphere/shared';

const api = 'http://127.0.0.1:4410/api';

test('only the curated display fields and map are public', async ({ request }) => {
  const data: Portfolio = await (await request.get(api + '/portfolio')).json();
  expect(Object.keys(data).sort()).toEqual(['favourites', 'picks', 'titles']);
  expect(data.titles).toHaveLength(96);
  expect(data.titles.filter((t) => t.mediaType === 'tv')).toHaveLength(36);
  for (const title of data.titles)
    expect(Object.keys(title).sort()).toEqual([
      'genres',
      'id',
      'mediaType',
      'overview',
      'title',
      'year',
    ]);
  const map: UniversePage = await (await request.get(api + '/universe/items')).json();
  expect(map.items).toHaveLength(96);
  for (const point of map.items)
    expect(Object.keys(point).sort()).toEqual([
      'cluster',
      'genres',
      'id',
      'mediaId',
      'mediaType',
      'posterPath',
      'title',
      'x',
      'y',
    ]);
  const source = data.favourites[0];
  const links: UniverseNeighbours = await (
    await request.get(api + '/universe/item/' + source + '/neighbours')
  ).json();
  expect(links.neighbours).toHaveLength(20);
  expect(links.neighbours[0].id).toBe(data.picks[0].id);
  expect(JSON.stringify(links)).not.toContain('libraryStatus');
  for (const route of [
    'library',
    'recommendations',
    'recommendations/history',
    'recommendations/feedback',
    'export/json',
    'export/csv',
    'stats/overview',
    'dashboard/overview',
    'health',
    'docs',
    'discover/tmdb/movie',
    'profile/taste',
    'profile/taste/evolution',
    'recommendations/preference',
    'recommendations/evaluation',
  ]) {
    expect((await request.get(api + '/' + route)).status()).toBe(404);
  }
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    for (const route of [
      'portfolio',
      'recommendations/generate',
      'library',
      'import/json',
      'import/csv',
      'recommendations/' + source + '/impressions',
      'recommendations/' + source + '/feedback',
      'universe/items',
    ]) {
      expect((await request.fetch(api + '/' + route, { method })).status()).toBe(404);
    }
  }
});

test('browsing stays on the read-only API including direct personal links', async ({ page }) => {
  const unexpected: string[] = [];
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const allowed =
      url.origin === 'http://127.0.0.1:3410' ||
      (req.url().startsWith(api + '/') && /^\/api\/(portfolio$|universe\/)/.test(url.pathname));
    if (allowed && ['GET', 'OPTIONS'].includes(req.method())) return route.continue();
    unexpected.push(url.pathname);
    return route.abort();
  });
  await page.goto('/');
  await expect(page.getByText('96 of 96 titles')).toBeVisible();
  await page.getByRole('searchbox').fill('interstellar');
  await expect(page.getByRole('article')).toHaveCount(1);
  await page.getByRole('link', { name: 'Demo library' }).click();
  await expect(page.getByRole('article')).toHaveCount(5);
  await page.getByRole('link', { name: 'Similar picks' }).click();
  await expect(page.getByRole('article')).toHaveCount(10);
  await expect(page.getByText('Better Call Saul', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Statistics' }).click();
  await expect(page.getByText('60', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Universe' }).click();
  await expect(page.getByText(/96 titles . 8 clusters/)).toBeVisible();
  await expect(page.getByText('My library')).toHaveCount(0);
  for (const route of ['/import', '/export', '/profile/taste', '/recommendations/history']) {
    await page.goto(route);
    await expect(page.getByText('This page is unavailable in the public demo.')).toBeVisible();
    await expect(page.getByRole('button')).toHaveCount(0);
  }
  expect(unexpected).toEqual([]);
});
