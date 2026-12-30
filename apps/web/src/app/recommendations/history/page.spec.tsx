import { render, screen, fireEvent } from '@testing-library/react';
import { apiClient } from '../../../lib/api-client';
import HistoryPage from './page';

describe('Recommendation History', () => {
  afterEach(() => jest.restoreAllMocks());
  it('renders saved evidence alongside current outcomes without recording impressions', async () => {
    jest.spyOn(apiClient, 'getRecommendationHistory').mockResolvedValue([
      {
        id: 'b',
        category: null,
        diversityMode: 'balanced',
        source: 'content_based',
        status: 'READY',
        algorithmVersion: 'v1',
        generatedAt: new Date(0).toISOString(),
        items: [
          {
            id: 'r',
            mediaId: 'm',
            mediaType: 'tv',
            rank: 1,
            title: 'Orbit',
            posterPath: null,
            explanation: null,
            reason: 'Saved reason',
            feedbackType: 'watched_and_loved',
            diversityMode: 'balanced',
            firstShownAt: null,
            libraryAddedAt: new Date(500).toISOString(),
            watched: true,
            personalRating: 9,
            score: {
              semanticSimilarity: 1,
              preferenceMatch: 0,
              moodMatch: 0,
              qualitySignal: 0,
              noveltyScore: 0,
              totalScore: 0.35,
            },
          },
        ],
      },
    ]);
    render(<HistoryPage />);
    expect(await screen.findByText('#1 Orbit · TV')).toBeVisible();
    for (const label of [
      'Watched',
      'Rated 9/10',
      '35.0 / 100',
      'Saved reason',
      'watched and loved',
    ])
      expect(screen.getByText(label)).toBeVisible();
    fireEvent.click(screen.getByText('Saved scores and display'));
    expect(screen.getByText('No display recorded')).toBeVisible();
  });
  it('recovers from a failed read and distinguishes an empty history', async () => {
    jest
      .spyOn(apiClient, 'getRecommendationHistory')
      .mockRejectedValueOnce(new Error('private'))
      .mockResolvedValueOnce([]);
    render(<HistoryPage />);
    expect(await screen.findByRole('alert')).not.toHaveTextContent('private');
    fireEvent.click(screen.getByText('Retry'));
    expect(await screen.findByText('No saved lists yet.')).toBeVisible();
  });
});
