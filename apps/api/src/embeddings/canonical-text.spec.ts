import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { EmbeddingInput } from '@cinesphere/shared';
import { canonicalText, contentHash, hasUsableMetadata } from './canonical-text';

const fixtures = JSON.parse(
  readFileSync(
    resolve(__dirname, '../../../../ml/tests/fixtures/embedding-canonical.json'),
    'utf8',
  ),
) as { input: EmbeddingInput; text: string; usable: boolean }[];

describe('canonical embedding text', () => {
  it.each(fixtures)('serializes $input.mediaId with exact UTF-8 text', ({ input, text }) => {
    expect(canonicalText(input)).toBe(text);
    expect(contentHash(input)).toBe(createHash('sha256').update(text, 'utf8').digest('hex'));
  });

  it.each(fixtures)('matches SQL metadata eligibility for $input.mediaId', ({ input, usable }) => {
    expect(hasUsableMetadata(input)).toBe(usable);
  });
});
