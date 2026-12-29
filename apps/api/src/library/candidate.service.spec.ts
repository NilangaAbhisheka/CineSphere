import { CandidateService } from './candidate.service.js';
import { PreferenceService } from './preference.service.js';
import { SingleUserBootstrap } from '../database/single-user-bootstrap.js';
import { VectorRepository } from '../database/vector.repository.js';
import { PrismaService } from '../database/prisma.service.js';

describe('CandidateService', () => {
  const current = jest.fn();
  const preferenceCandidates = jest.fn();
  const service = new CandidateService(
    { current } as unknown as PreferenceService,
    { preferenceCandidates } as unknown as VectorRepository,
    { getUserId: () => 'owner' } as SingleUserBootstrap,
  );
  beforeEach(() => jest.resetAllMocks());

  it('never substitutes negative preferences when positive evidence is absent', async () => {
    current.mockResolvedValue({ positive: null, negative: [1] });
    expect(await service.generate()).toEqual({ status: 'NO_POSITIVE_PROFILE', candidates: [] });
    expect(preferenceCandidates).not.toHaveBeenCalled();
  });

  it('uses the latest positive signal and distinguishes an exhausted catalogue', async () => {
    current
      .mockResolvedValueOnce({ positive: [1, 0], negative: [0, 1] })
      .mockResolvedValueOnce({ positive: [0, 1] });
    const rows = [{ title: { mediaId: 'show' }, cosineSimilarity: 0.9 }];
    preferenceCandidates.mockResolvedValueOnce(rows).mockResolvedValueOnce([]);
    expect(await service.generate()).toEqual({ status: 'READY', candidates: rows });
    expect(await service.generate(500)).toEqual({ status: 'READY', candidates: [] });
    expect(preferenceCandidates.mock.calls).toEqual([
      ['owner', [1, 0], 100],
      ['owner', [0, 1], 500],
    ]);
  });

  it.each([0, -1, 1.5, 501, NaN, Infinity])(
    'rejects pool size %s before reading personal data',
    async (size) => {
      await expect(service.generate(size)).rejects.toThrow('INVALID_CANDIDATE_REQUEST');
      expect(current).not.toHaveBeenCalled();
    },
  );

  it('propagates retrieval failure instead of returning an empty pool', async () => {
    current.mockResolvedValue({ positive: [1] });
    preferenceCandidates.mockRejectedValue(new Error('SIMILARITY_MODEL_UNAVAILABLE'));
    await expect(service.generate(1)).rejects.toThrow('SIMILARITY_MODEL_UNAVAILABLE');
  });

  it('rejects malformed, zero and non-finite profiles before opening a transaction', async () => {
    const $transaction = jest.fn();
    const repo = new VectorRepository({ $transaction } as unknown as PrismaService);
    const zero = Array<number>(768).fill(0);
    for (const vector of [[1], zero, [NaN, ...zero.slice(1)]]) {
      await expect(
        repo.preferenceCandidates('12345678-1234-4234-8234-123456789abc', vector, 1),
      ).rejects.toThrow('INVALID_POSITIVE_PROFILE');
    }
    expect($transaction).not.toHaveBeenCalled();
  });
});
