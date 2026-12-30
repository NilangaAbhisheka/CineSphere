import { render, screen, fireEvent } from '@testing-library/react';
import { apiClient, ApiClientError } from '../../../lib/api-client';
import type { TasteProfile } from '@cinesphere/shared';
import TastePage from './page';

const empty = { positive: [], negative: [] };
const profile: TasteProfile = {
  algorithmVersion: 'taste-v1',
  generatedAt: new Date(0).toISOString(),
  positiveTitles: 1,
  negativeTitles: 1,
  neutralTitles: 0,
  classifiedTitles: 2,
  confidenceScore: 2 / 7,
  dimensions: {
    genres: {
      positive: [{ label: 'Drama', titles: 1, weight: 1, confidence: 1 / 6 }],
      negative: [{ label: 'Horror', titles: 1, weight: 1, confidence: 1 / 6 }],
    },
    themes: empty,
    storytellingStyles: empty,
    tones: empty,
    characterTypes: empty,
    narrativePreferences: empty,
  },
};
describe('Taste Profile', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });
  it('shows evidence and missing dimensions without inventing tags', async () => {
    jest.spyOn(apiClient, 'getTasteProfile').mockResolvedValue(profile);
    render(<TastePage />);
    expect(screen.getByRole('status')).toBeVisible();
    expect(await screen.findByText('Drama')).toBeVisible();
    expect(screen.getByText('Horror')).toBeVisible();
    expect(screen.getByText('29%')).toBeVisible();
    expect(screen.getAllByText('No matching evidence yet.')).toHaveLength(5);
    expect(screen.getByRole('link', { name: /For You/ })).toHaveAttribute(
      'href',
      '/recommendations',
    );
  });
  it('distinguishes sparse metadata from no taste signals', async () => {
    jest
      .spyOn(apiClient, 'getTasteProfile')
      .mockResolvedValue({ ...profile, classifiedTitles: 0, confidenceScore: 0 });
    render(<TastePage />);
    expect(await screen.findByText(/no matching genres/i)).toBeVisible();
  });
  it('retries only on request and handles a cold start', async () => {
    const read = jest
      .spyOn(apiClient, 'getTasteProfile')
      .mockRejectedValueOnce(new Error('private'))
      .mockResolvedValue({
        ...profile,
        positiveTitles: 0,
        negativeTitles: 0,
        classifiedTitles: 0,
        confidenceScore: 0,
      });
    render(<TastePage />);
    expect(await screen.findByRole('alert')).not.toHaveTextContent('private');
    expect(read).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('Retry'));
    expect(await screen.findByText(/Rate a few titles/)).toBeVisible();
  });
  it('does not expose hosted response details', async () => {
    jest.spyOn(apiClient, 'getTasteProfile').mockRejectedValue(new ApiClientError(403, 'private'));
    render(<TastePage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('local mode');
    expect(screen.queryByText(/private/)).toBeNull();
  });
});
