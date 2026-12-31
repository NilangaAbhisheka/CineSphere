import { expect, test } from '@playwright/test';
import { E2E_TV_TITLE, E2E_TV_EPISODE_COUNT } from '../global-setup';
import { deleteLibraryEntry } from '../helpers/api';
import {
  navigateTo,
  stubDiscoveryFeeds,
  switchToLocalCatalogueTab,
  selectAddModalStatus,
  confirmAddToLibrary,
  getDetailModal,
} from '../helpers/pages';

test('I1: Search local TV, add the result and inspect its season details', async ({ page }) => {
  await stubDiscoveryFeeds(page);
  await navigateTo(page, '/discover');
  await switchToLocalCatalogueTab(page);
  await page.getByRole('button', { name: 'TV Shows', exact: true }).click();
  const query = 'Breaking Test';
  const search = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/catalogue/tv' && url.searchParams.get('query') === query;
  });
  await page.getByTestId('catalogue-search-input').fill(query);
  expect((await search).ok()).toBe(true);
  const card = page.getByTestId('media-card').filter({ hasText: E2E_TV_TITLE });
  await card.getByRole('button', { name: 'Add to Library' }).click();
  await selectAddModalStatus(page, 'Watching');
  const created = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/library',
  );
  await confirmAddToLibrary(page);
  const response = await created;
  expect(response.ok()).toBe(true);
  const { id } = await response.json();
  try {
    await navigateTo(page, '/library');
    await page
      .getByTestId('library-card')
      .filter({ hasText: E2E_TV_TITLE })
      .getByRole('button', { name: 'Manage Tracking' })
      .click();
    const modal = getDetailModal(page);
    await expect(modal).toContainText(E2E_TV_TITLE);
    await expect(modal).toContainText('Season 1');
    await expect(modal.locator('[data-testid^="episode-row-"]')).toHaveCount(E2E_TV_EPISODE_COUNT);
  } finally {
    await deleteLibraryEntry(id);
  }
});
