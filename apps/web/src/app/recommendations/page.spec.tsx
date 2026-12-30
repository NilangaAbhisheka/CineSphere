import { render, screen, fireEvent } from '@testing-library/react';
import { apiClient, ApiClientError } from '../../lib/api-client';
import RecommendationsPage from './page';

describe('For You', () => {
  beforeEach(() => {
    jest
      .spyOn(apiClient, 'getRecommendationPreference')
      .mockResolvedValue({ diversityMode: 'balanced' });
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });
  it('loads saved ranks and displays server explanations without rescoring', async () => {
    const item = {
      id: 'item',
      mediaId: 'id',
      rank: 1,
      mediaType: 'movie' as const,
      title: 'Orbit',
      posterPath: null,
      reason: 'Earlier reason',
      diversityMode: 'balanced' as const,
      feedbackType: null,
      score: {
        semanticSimilarity: 1,
        preferenceMatch: 0,
        moodMatch: 0,
        qualitySignal: 0,
        noveltyScore: 0,
        totalScore: 0.35,
      },
    };
    const read = jest.spyOn(apiClient, 'getRecommendations').mockResolvedValue({
      id: 'batch',
      category: null,
      status: 'READY',
      algorithmVersion: 'fixture',
      diversityMode: 'balanced',
      generatedAt: new Date(0).toISOString(),
      items: [
        {
          ...item,
          explanation: {
            summary: 'Similarity led the score.',
            factors: [{ label: 'Similarity to your favourites', contribution: 0.35 }],
          },
        },
        { ...item, id: 'other', rank: 2, mediaType: 'tv', title: 'Lights', explanation: null },
      ],
    });
    render(<RecommendationsPage />);
    expect(screen.getByRole('status')).toBeVisible();
    expect(await screen.findByText('Similarity led the score.')).toBeVisible();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Orbit',
      'Lights',
    ]);
    expect(screen.getByText('Earlier reason')).toBeVisible();
    fireEvent.click(screen.getByText('Score breakdown'));
    expect(screen.getByText('35.0 pts')).toBeVisible();
    expect(read).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['NOT_GENERATED', 'No saved recommendations yet.'],
    ['NO_POSITIVE_PROFILE', 'Rate a few favourites to help CineSphere learn what you like.'],
    ['READY', 'No eligible titles matched this list.'],
  ] as const)('handles %s without generating', async (status, message) => {
    jest.spyOn(apiClient, 'getRecommendations').mockResolvedValue({
      status,
      id: 'batch',
      category: null,
      diversityMode: 'safe',
      generatedAt: new Date(0).toISOString(),
      algorithmVersion: 'fixture',
      items: [],
    });
    render(<RecommendationsPage />);
    expect(await screen.findByText(message)).toBeVisible();
  });
  it('keeps hosted errors private and retries only after a click', async () => {
    const read = jest
      .spyOn(apiClient, 'getRecommendations')
      .mockRejectedValueOnce(new ApiClientError(403, 'private detail'))
      .mockResolvedValue({ status: 'NOT_GENERATED', items: [] });
    render(<RecommendationsPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('local mode only');
    expect(screen.queryByText(/private detail/)).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No saved recommendations yet.')).toBeVisible();
  });
});
