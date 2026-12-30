import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { UniverseItem } from '@cinesphere/shared';
import { apiClient } from '../../lib/api-client';
import { fit, zoom, nearest, loadLayout } from './map';
import UniversePage from './page';

jest.mock('./renderer', () => ({
  mountMap: async () => ({
    dispose: jest.fn(),
    update: jest.fn(),
    reset: jest.fn(),
    zoomBy: jest.fn(),
  }),
}));
jest.mock('../../lib/api-client', () => ({
  apiClient: { universeLegend: jest.fn(), universePage: jest.fn(), universeNeighbours: jest.fn() },
}));
const api = jest.mocked(apiClient);
const version = 'published';
const movie: UniverseItem = {
  id: 'a',
  mediaId: '1',
  title: 'Northern sky',
  genres: ['Drama'],
  mediaType: 'movie',
  posterPath: null,
  x: -5,
  y: -1,
  cluster: 1,
  libraryStatus: 'COMPLETED',
};
const tv: UniverseItem = {
  ...movie,
  id: 'b',
  mediaId: '2',
  title: 'Sunrise',
  genres: ['Comedy'],
  mediaType: 'tv',
  x: 5,
  cluster: null,
  libraryStatus: null,
};
const page = { version, limit: 500, page: 1, total: 2, items: [movie, tv] };
beforeEach(() => {
  jest.clearAllMocks();
  api.universeLegend.mockResolvedValue({
    version,
    clusters: [{ label: 'Sky', description: 'Flight', colour: '#fff', size: 1, number: 1 }],
    noise: { size: 1, colour: '#aaa' },
  });
  api.universePage.mockResolvedValue(page);
  api.universeNeighbours.mockResolvedValue({
    version,
    source: movie,
    neighbours: [{ ...tv, rank: 3, cosineSimilarity: 0.81 }],
  });
});
it('anchors zoom at the pointer and picks the closest visible point', () => {
  const start = fit(page.items, 600, 300);
  const x = start.x + movie.x * start.scale,
    y = start.y + movie.y * start.scale;
  const view = zoom(start, x, y, 4, start.scale);
  expect(view.scale).toBe(4 * start.scale);
  expect(nearest(page.items, view, x, y, 1)).toBe(movie);
  expect(nearest([tv], view, x, y, 1)).toBeUndefined();
});
it('pins pagination and refuses inconsistent layouts', async () => {
  const signal = new AbortController().signal;
  const items = Array.from({ length: 500 }, (_, i) => ({ ...movie, id: String(i) }));
  api.universePage
    .mockResolvedValueOnce({ ...page, total: 501, items })
    .mockResolvedValueOnce({ ...page, total: 501, page: 2, items: [tv] });
  expect((await loadLayout(signal)).items).toHaveLength(501);
  expect(api.universePage).toHaveBeenLastCalledWith(version, 2, signal);
  for (const invalid of [
    { items: [tv, tv] },
    { items: [tv] },
    { version: 'changed' },
    { items: [movie, { ...tv, x: NaN }] },
  ]) {
    api.universePage.mockResolvedValueOnce({ ...page, ...invalid });
    await expect(loadLayout(signal)).rejects.toThrow();
  }
});
it('filters media, genre, cluster and search, opens neighbours and toggles the overlay', async () => {
  render(<UniversePage />);
  await screen.findByText('2 titles');
  fireEvent.click(screen.getByRole('checkbox'));
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  fireEvent.change(screen.getByLabelText('Media type'), { target: { value: 'tv' } });
  expect(screen.queryByText(movie.title)).toBeNull();
  fireEvent.change(screen.getByLabelText('Genre'), { target: { value: 'Drama' } });
  expect(screen.getByText(/No matches/)).toBeInTheDocument();
  fireEvent.click(screen.getByText('Reset'));
  fireEvent.change(screen.getByLabelText('Cluster'), { target: { value: '0' } });
  expect(screen.queryByText(movie.title)).toBeNull();
  fireEvent.click(screen.getByText('Reset'));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'NORTHERN' } });
  expect(screen.queryByText(tv.title)).toBeNull();
  fireEvent.click(screen.getByText(movie.title));
  expect(await screen.findByText('0.810')).toBeInTheDocument();
  expect(api.universeNeighbours).toHaveBeenCalledWith(movie.id, version, expect.any(AbortSignal));
  expect(screen.getByText('3')).toBeInTheDocument();
  fireEvent.click(screen.getByText(/Back to results/));
  expect(screen.getByRole('searchbox')).toHaveValue('NORTHERN');
});
it('reports failure and permits a fresh load with no visible inventory', async () => {
  api.universePage
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce({ ...page, total: 0, items: [] });
  render(<UniversePage />);
  fireEvent.click(await screen.findByText('Retry'));
  await waitFor(() => expect(screen.getByText(/No titles available/)).toBeInTheDocument());
});
