import { getBackdropPlaceholderUrl, getPosterPlaceholderUrl, getTmdbImageUrl } from './tmdb-image';

it('keeps image paths on the TMDB image host and handles missing artwork', () => {
  expect(getTmdbImageUrl('poster.jpg', 'w154')).toBe('https://image.tmdb.org/t/p/w154/poster.jpg');
  expect(getTmdbImageUrl('  ')).toBeNull();
  expect(getTmdbImageUrl(null)).toBeNull();
});

describe.each([getPosterPlaceholderUrl, getBackdropPlaceholderUrl])('%p', (build) => {
  it.each(['a'.repeat(39) + '& more', 'a'.repeat(39) + '🎬 film', '<title> & "quoted"'])(
    'keeps the first 40 code points as valid SVG text for %s',
    (title) => {
      const svg = decodeURIComponent(build(title).split(',')[1]);
      const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
      expect(doc.querySelector('parsererror')).toBeNull();
      expect(doc.querySelector('text')?.textContent?.trim()).toBe(
        Array.from(title).slice(0, 40).join(''),
      );
      expect(doc.querySelector('title')).toBeNull();
    },
  );
});
