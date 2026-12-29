import { Injectable } from '@nestjs/common';
import { SingleUserBootstrap } from '../database/single-user-bootstrap.js';
import {
  MAX_CANDIDATES,
  PreferenceCandidate,
  VectorRepository,
} from '../database/vector.repository.js';
import { PreferenceService } from './preference.service.js';

export type CandidatePool =
  | { status: 'NO_POSITIVE_PROFILE'; candidates: [] }
  | { status: 'READY'; candidates: PreferenceCandidate[] };

@Injectable()
export class CandidateService {
  constructor(
    private readonly preferences: PreferenceService,
    private readonly vectors: VectorRepository,
    private readonly user: SingleUserBootstrap,
  ) {}

  public async generate(take = 100): Promise<CandidatePool> {
    if (!Number.isInteger(take) || take < 1 || take > MAX_CANDIDATES)
      throw new RangeError('INVALID_CANDIDATE_REQUEST');
    const { positive } = await this.preferences.current();
    if (!positive) return { status: 'NO_POSITIVE_PROFILE', candidates: [] };
    const candidates = await this.vectors.preferenceCandidates(
      this.user.getUserId(),
      positive,
      take,
    );
    return { status: 'READY', candidates };
  }
}
