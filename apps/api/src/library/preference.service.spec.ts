import { execFile } from 'node:child_process';
import { SingleUserBootstrap } from '../database/single-user-bootstrap.js';
import { VectorRepository } from '../database/vector.repository.js';
import { PreferenceService } from './preference.service.js';

jest.mock('node:child_process', () => ({
  ...jest.requireActual('node:child_process'),
  execFile: jest.fn(),
}));

const vector = [1, ...Array<number>(767).fill(0)];
const movie = { mediaType: 'MOVIE', mediaId: 'movie', rating: 8, embedding: vector };
const show = { ...movie, mediaType: 'TV', mediaId: 'show', rating: 2 };
const positive = {
  positive: vector,
  negative: null,
  positive_count: 1,
  negative_count: 0,
  neutral_count: 0,
};
const negative = {
  positive: null,
  negative: vector,
  positive_count: 0,
  negative_count: 1,
  neutral_count: 0,
};

describe('PreferenceService', () => {
  const snapshot = jest.fn();
  const send = jest.fn();
  let service: PreferenceService;
  function respond(result: unknown): void {
    (execFile as unknown as jest.Mock).mockImplementationOnce((_cmd, _args, _options, done) => ({
      stdin: {
        on: jest.fn(),
        end: (input: string) => {
          send(input);
          done(result instanceof Error ? result : null, JSON.stringify(result));
        },
      },
    }));
  }
  beforeEach(() => {
    jest.resetAllMocks();
    service = new PreferenceService(
      { embeddings: { preferenceSnapshot: snapshot } } as unknown as VectorRepository,
      { getUserId: () => 'owner' } as SingleUserBootstrap,
    );
  });

  it('refreshes on addition, rating edit, removal and empty library without changing cached results', async () => {
    snapshot
      .mockResolvedValueOnce([movie])
      .mockResolvedValueOnce([movie])
      .mockResolvedValueOnce([movie, show])
      .mockResolvedValueOnce([{ ...movie, rating: 2 }, show])
      .mockResolvedValueOnce([show])
      .mockResolvedValueOnce([]);
    respond(positive);
    respond({ ...positive, negative: vector, negative_count: 1 });
    respond({ ...negative, negative_count: 2 });
    respond(negative);
    const first = await service.current();
    first.positive![0] = 0;
    expect((await service.current()).positive?.[0]).toBe(1);
    expect(await service.current()).toMatchObject({ positiveCount: 1, negativeCount: 1 });
    expect(await service.current()).toMatchObject({ positive: null, negativeCount: 2 });
    expect(await service.current()).toMatchObject({ negativeCount: 1 });
    expect(await service.current()).toMatchObject({
      negative: null,
      positive: null,
      negativeCount: 0,
    });
    expect(snapshot).toHaveBeenCalledWith('owner');
    expect(snapshot).toHaveBeenCalledTimes(6);
    expect(send).toHaveBeenCalledTimes(4);
    expect(send.mock.calls[1][0]).toBe(JSON.stringify(movie) + '\n' + JSON.stringify(show) + '\n');
    expect(execFile).toHaveBeenCalledWith(
      'python',
      [expect.stringMatching(/derive_preferences\.py$/)],
      expect.objectContaining({ timeout: 30000 }),
      expect.any(Function),
    );
  });

  it('refreshes a replaced vector and clears the signal on rating removal', async () => {
    const changed = { ...movie, embedding: vector.slice().reverse() };
    snapshot
      .mockResolvedValueOnce([movie])
      .mockResolvedValueOnce([changed])
      .mockResolvedValueOnce([{ ...changed, rating: null }]);
    respond(positive);
    respond({ ...positive, positive: changed.embedding });
    respond({ ...positive, positive: null, positive_count: 0, neutral_count: 1 });
    await service.current();
    expect((await service.current()).positive).toEqual(changed.embedding);
    expect(await service.current()).toMatchObject({
      positive: null,
      negative: null,
      neutralCount: 1,
    });
  });

  it.each([
    new Error('private data'),
    {},
    { ...positive, positive_count: 2 },
    { ...positive, positive: [1] },
    { ...positive, negative: vector },
  ])(
    'rejects failed or invalid responses without stale fallback or poisoning the next read %#',
    async (result) => {
      snapshot.mockResolvedValueOnce([movie]).mockResolvedValue([show]);
      respond(positive);
      respond(result);
      respond(negative);
      await service.current();
      await expect(service.current()).rejects.toThrow(/^PREFERENCE_DERIVATION_FAILED$/);
      expect(await service.current()).toMatchObject({ negativeCount: 1 });
    },
  );
});
