import { createHash } from 'node:crypto';
import type { EmbeddingInput } from '@cinesphere/shared';

// Explicit Unicode White_Space set shared with ml/embeddings/canonical.py.
const WHITESPACE =
  '\t\n\v\f\r \u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005' +
  '\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000';

function trim(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && WHITESPACE.includes(value.charAt(start))) start++;
  while (end > start && WHITESPACE.includes(value.charAt(end - 1))) end--;
  return value.slice(start, end);
}

function trimList(values: string[]): string {
  return values.map(trim).filter(Boolean).join(', ');
}

export function canonicalText(input: EmbeddingInput): string {
  const fields: [string, string | null][] = [
    ['TITLE', input.title],
    ['ORIGINAL_TITLE', input.originalTitle],
    [input.mediaType === 'TV' ? 'FIRST_AIR_YEAR' : 'YEAR', input.year?.toString() ?? null],
    ['GENRES', trimList(input.genres)],
    ['CAST', trimList(input.cast)],
    ['KEYWORDS', trimList(input.keywords)],
    ['OVERVIEW', input.overview],
    ['TAGLINE', input.tagline],
  ];
  return fields
    .flatMap(([label, value]) => {
      const trimmed = value === null ? '' : trim(value);
      return trimmed ? [`[${label}] ${trimmed}`] : [];
    })
    .join(' ');
}

export function contentHash(input: EmbeddingInput): string {
  return createHash('sha256').update(canonicalText(input), 'utf8').digest('hex');
}

export function hasUsableMetadata(input: EmbeddingInput): boolean {
  // PostgreSQL btrim(text) removes only U+0020.
  return /[^ ]/.test(input.title) && input.overview !== null && /[^ ]/.test(input.overview);
}
