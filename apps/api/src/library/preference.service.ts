import { Injectable } from '@nestjs/common';
import { EMBEDDING_DIMENSIONS } from '@cinesphere/shared';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { SingleUserBootstrap } from '../database/single-user-bootstrap.js';
import { VectorRepository } from '../database/vector.repository.js';

export interface PreferenceSignals {
  positive: number[] | null;
  negative: number[] | null;
  positiveCount: number;
  negativeCount: number;
  neutralCount: number;
}

function parseSignals(output: string, size: number): PreferenceSignals {
  const result = JSON.parse(output) as Record<string, unknown>;
  const count = (n: unknown): number => {
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw new Error();
    return n;
  };
  const positiveCount = count(result.positive_count);
  const negativeCount = count(result.negative_count);
  const neutralCount = count(result.neutral_count);
  if (positiveCount + negativeCount + neutralCount !== size) throw new Error();
  const vector = (v: unknown, n: number): number[] | null => {
    if (v === null) return null; // Opposing vectors can cancel exactly.
    if (
      !n ||
      !Array.isArray(v) ||
      v.length !== EMBEDDING_DIMENSIONS ||
      !v.every(Number.isFinite) ||
      Math.hypot(...v) > 1.001 ||
      !v.some(Boolean)
    )
      throw new Error();
    return v;
  };
  return {
    positive: vector(result.positive, positiveCount),
    negative: vector(result.negative, negativeCount),
    positiveCount,
    negativeCount,
    neutralCount,
  };
}

@Injectable()
export class PreferenceService {
  private cached?: { key: string; signals: PreferenceSignals };

  constructor(
    private readonly vectors: VectorRepository,
    private readonly user: SingleUserBootstrap,
  ) {}

  /** Compare committed inputs on every read, including imports and embedding replacement. */
  public async current(): Promise<PreferenceSignals> {
    const records = await this.vectors.embeddings.preferenceSnapshot(this.user.getUserId());
    if (!records.length) {
      this.cached = undefined;
      return {
        positive: null,
        negative: null,
        positiveCount: 0,
        negativeCount: 0,
        neutralCount: 0,
      };
    }
    const input = records.map((record) => JSON.stringify(record)).join('\n') + '\n';
    const key = createHash('sha256').update(input).digest('hex');
    if (this.cached?.key === key) return structuredClone(this.cached.signals);
    const signals = await this.derive(input, records.length);
    this.cached = { key, signals };
    return structuredClone(signals);
  }

  private derive(input: string, size: number): Promise<PreferenceSignals> {
    const env: NodeJS.ProcessEnv = { PYTHONDONTWRITEBYTECODE: '1' };
    for (const name of [
      'SystemRoot',
      'WINDIR',
      'PATH',
      'TEMP',
      'TMP',
      'USERPROFILE',
      'HOME',
      'LOCALAPPDATA',
      'APPDATA',
    ]) {
      if (process.env[name]) env[name] = process.env[name];
    }
    const script = resolve(__dirname, '../../../../ml/scripts/derive_preferences.py');
    return new Promise((accept, reject) => {
      const fail = (): void => reject(new Error('PREFERENCE_DERIVATION_FAILED'));
      const child = execFile(
        'python',
        [script],
        { env, windowsHide: true, timeout: 30000, maxBuffer: 128 * 1024 },
        (error, stdout) => {
          if (error) return fail();
          try {
            accept(parseSignals(stdout, size));
          } catch {
            fail();
          }
        },
      );
      if (!child.stdin) return fail();
      child.stdin.on('error', fail);
      child.stdin.end(input);
    });
  }
}
