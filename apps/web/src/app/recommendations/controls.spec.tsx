import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import RecommendationsPage from './page';
import { randomUUID } from 'node:crypto';

const list = {
  id: 'batch',
  category: null,
  status: 'READY',
  algorithmVersion: 'fixture',
  diversityMode: 'balanced',
  generatedAt: new Date(0).toISOString(),
  items: [
    {
      id: 'record',
      mediaId: 'media',
      rank: 1,
      mediaType: 'movie',
      title: 'Orbit',
      posterPath: null,
      reason: 'Original',
      explanation: null,
      feedbackType: null,
      score: { totalScore: 0.42 },
    },
  ],
};
const response = (data: unknown, status = 200) => ({
  ok: status < 400,
  status,
  json: async () => data,
});
const next = () => screen.getByRole('button', { name: 'Generate recommendations' });
const choose = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
describe('Recommendation controls with a fake HTTP transport', () => {
  const original = global.fetch;
  const request = jest.fn();
  beforeEach(() => {
    global.fetch = request
      .mockReset()
      .mockResolvedValueOnce(response(list))
      .mockResolvedValueOnce(response({ diversityMode: 'safe' }));
  });
  afterEach(() => {
    global.fetch = original;
    jest.restoreAllMocks();
  });
  it('saves just the default and generates only on an explicit request with a one-list override', async () => {
    render(<RecommendationsPage />);
    expect(await screen.findByLabelText('Diversity')).toHaveValue('safe');
    expect(request.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      '/api/recommendations',
      '/api/recommendations/preference',
    ]);
    choose('Diversity', 'balanced');
    request.mockResolvedValueOnce(response({ diversityMode: 'balanced' }));
    fireEvent.click(screen.getByText('Save diversity default'));
    expect(await screen.findByText('Default saved.')).toBeVisible();
    expect(request).toHaveBeenLastCalledWith(
      expect.stringMatching(/recommendations\/preference$/),
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ diversityMode: 'balanced' }),
      }),
    );
    choose('Diversity', 'experimental');
    choose('Discovery', 'hidden_gems');
    choose('Mood', 'tense');
    for (const value of ['0', '51', '1.5', '']) {
      choose('Max picks', value);
      expect(next()).toBeDisabled();
    }
    choose('Max picks', '7');
    expect(request).toHaveBeenCalledTimes(3);
    request.mockResolvedValueOnce(
      response({
        ...list,
        id: 'new',
        items: [],
        category: 'hidden_gems',
        diversityMode: 'experimental',
      }),
    );
    fireEvent.click(next());
    expect(next()).toBeDisabled();
    expect(await screen.findByText('No eligible titles matched this list.')).toBeVisible();
    expect(screen.getByText('Default: Balanced')).toBeVisible();
    expect(request.mock.calls[3][0]).toMatch(/recommendations\/generate$/);
    expect(request.mock.calls[3][1].method).toBe('POST');
    expect(JSON.parse(request.mock.calls[3][1].body)).toEqual({
      diversityMode: 'experimental',
      category: 'hidden_gems',
      mood: 'tense',
      limit: 7,
    });
    expect(request).toHaveBeenCalledTimes(4);
  });
  it('keeps cards available when preference loading fails and retries only the read', async () => {
    request
      .mockReset()
      .mockResolvedValueOnce(response(list))
      .mockResolvedValueOnce(response({}, 503))
      .mockResolvedValueOnce(response({ diversityMode: 'balanced' }));
    render(<RecommendationsPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load your saved diversity preference',
    );
    expect(screen.getByText('Orbit')).toBeVisible();
    fireEvent.click(screen.getByText('Retry preference'));
    expect(await screen.findByLabelText('Diversity')).toHaveValue('balanced');
    expect(request.mock.calls.map(([, options]) => options.method)).toEqual(['GET', 'GET', 'GET']);
  });
  it('reports conflicts without retrying or replacing the saved list', async () => {
    render(<RecommendationsPage />);
    await screen.findByLabelText('Diversity');
    request.mockResolvedValueOnce(response({ message: 'private' }, 409));
    fireEvent.click(next());
    expect(await screen.findByRole('alert')).toHaveTextContent('Generation conflicted');
    expect(screen.getByText('Orbit')).toBeVisible();
    expect(screen.queryByText('private')).toBeNull();
    expect(request).toHaveBeenCalledTimes(3);
  });
  it('leaves saved cards visible after uncertain generation and omits unset filters', async () => {
    render(<RecommendationsPage />);
    await screen.findByLabelText('Diversity');
    expect(screen.getByLabelText('Discovery').querySelectorAll('option')).toHaveLength(4);
    request.mockRejectedValueOnce(new Error('private'));
    fireEvent.click(next());
    expect(await screen.findByRole('alert')).toHaveTextContent('Check History');
    expect(screen.getByText('Orbit')).toBeVisible();
    expect(next()).toBeDisabled();
    expect(JSON.parse(request.mock.calls[2][1].body)).toEqual({ limit: 10, diversityMode: 'safe' });
    expect(request).toHaveBeenCalledTimes(3);
  });
  it('uses the record ID and the same UUID on explicit retry, then a fresh one for a new decision', async () => {
    jest.spyOn(crypto, 'randomUUID').mockImplementation(() => randomUUID());
    render(<RecommendationsPage />);
    await screen.findByLabelText('Diversity');
    expect(screen.getByLabelText('Feedback for Orbit').querySelectorAll('option')).toHaveLength(7);
    choose('Feedback for Orbit', 'already_watched');
    request.mockRejectedValueOnce(new Error('private')).mockResolvedValue(response(null, 204));
    fireEvent.click(screen.getByText('Save feedback'));
    fireEvent.click(await screen.findByText('Retry feedback'));
    expect(await screen.findByText('Saved: Already watched')).toBeVisible();
    expect(request.mock.calls[2][0]).toMatch(/recommendations\/record\/feedback$/);
    expect(request.mock.calls[2][1].body).toEqual(request.mock.calls[3][1].body);
    const first = JSON.parse(request.mock.calls[2][1].body);
    expect(first).toEqual({ eventId: expect.any(String), feedbackType: 'already_watched' });
    choose('Feedback for Orbit', 'watched_and_loved');
    fireEvent.click(screen.getByText('Save feedback'));
    await waitFor(() => expect(screen.getByText('Saved: Watched and loved')).toBeVisible());
    expect(JSON.parse(request.mock.calls[4][1].body).eventId).not.toEqual(first.eventId);
    expect(request).toHaveBeenCalledTimes(5);
  });
});
