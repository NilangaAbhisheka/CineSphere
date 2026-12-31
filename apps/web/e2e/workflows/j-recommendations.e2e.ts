import { expect, test } from '@playwright/test';
import { createLibraryEntry, deleteLibraryEntry } from '../helpers/api';
import { anchor, candidate, seedRecommendationMovies } from '../helpers/recommendation-fixtures';

test('J1: Generate a ranked For You list and reopen the same saved batch', async ({ page }) => {
  await seedRecommendationMovies();
  const entry = await createLibraryEntry({
    mediaType: 'MOVIE',
    tmdbId: anchor.tmdbId,
    status: 'COMPLETED',
    personalRating: 9,
  });
  try {
    await page.goto('/recommendations');
    const generation = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/recommendations/generate',
    );
    await page.getByRole('button', { name: 'Generate recommendations' }).click();
    const response = await generation;
    expect(response.ok()).toBe(true);
    const batch = await response.json();
    expect(batch).toMatchObject({
      id: expect.any(String),
      status: 'READY',
      items: [{ rank: 1, title: candidate.title }],
    });
    const cards = page.getByRole('article');
    await expect(cards).toHaveCount(1);
    await expect(cards).toContainText(candidate.title);
    await expect(cards).toContainText('#1');
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        new URL(response.url()).pathname === '/api/recommendations' &&
        response.ok(),
    );
    await page.reload();
    expect(await (await saved).json()).toMatchObject({
      id: batch.id,
      items: [{ id: batch.items[0].id }],
    });
    await expect(cards).toHaveCount(1);
    await expect(cards).toContainText(candidate.title);
    await expect(cards).not.toContainText(anchor.title);
  } finally {
    await deleteLibraryEntry(entry.id);
  }
});
