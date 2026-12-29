import type { DiversityMode } from '@cinesphere/shared';
import { scoringWeights } from './baseline-scoring.js';

// Version these experimental settings with the stored batch algorithm.
export const diversityModes = {
  safe: { take: 50, semantic: 1.5, novelty: 0.5, relevance: 0.95 },
  balanced: { take: 100, semantic: 1, novelty: 1, relevance: 0.8 },
  experimental: { take: 200, semantic: 0.75, novelty: 2, relevance: 0.65 },
} as const satisfies Record<DiversityMode, object>;

export function modeWeights(
  raw: string | undefined,
  mode: DiversityMode,
): ReturnType<typeof scoringWeights> {
  const base = scoringWeights(raw);
  if (mode === 'balanced') return base;
  const policy = diversityModes[mode];
  const S = base.S * policy.semantic;
  const N = base.N * policy.novelty;
  const sum = S + base.P + base.M + base.Q + N;
  return { S: S / sum, P: base.P / sum, M: base.M / sum, Q: base.Q / sum, N: N / sum };
}

/** Greedy maximal marginal relevance. Only the requested prefix is diversified.
 * Keep the rest in baseline order for pool accounting. Never rewrite scores. */
export function diversify<
  T extends { title: { embeddingId: string }; score: { totalScore: number } },
>(ranked: T[], vectors: ReadonlyMap<string, number[]>, mode: DiversityMode, limit: number): T[] {
  if (ranked.length < 2 || limit < 2) return ranked;
  const lambda = diversityModes[mode].relevance;
  const remaining = ranked.map((item) => {
    const vector = vectors.get(item.title.embeddingId);
    if (!vector) throw new Error('STALE_CANDIDATE_POOL');
    const norm = Math.hypot(...vector);
    if (!Number.isFinite(norm) || !norm) throw new Error('INVALID_CANDIDATE_VECTOR');
    return { item, vector, norm, redundancy: 0 };
  });
  const selected: T[] = [];
  let next = 0;
  while (remaining.length && selected.length < limit) {
    const [chosen] = remaining.splice(next, 1);
    selected.push(chosen.item);
    if (selected.length === limit) break;
    let best = -Infinity;
    for (const [i, candidate] of remaining.entries()) {
      let dot = 0;
      for (let j = 0; j < chosen.vector.length; j++) {
        dot += chosen.vector[j] * candidate.vector[j];
      }
      const cosine = dot / (chosen.norm * candidate.norm);
      candidate.redundancy = Math.max(candidate.redundancy, Math.min(1, cosine));
      const value = lambda * candidate.item.score.totalScore - (1 - lambda) * candidate.redundancy;
      if (value > best) {
        best = value;
        next = i;
      }
    }
  }
  return selected.concat(remaining.map((row) => row.item));
}
