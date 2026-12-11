import { createHash } from 'node:crypto';

/** Stable, URL-safe SHA-256 digest used for feed de-duplication. */
export function hashText(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

/** Normalise free text for hashing (case, whitespace, punctuation noise). */
export function normaliseText(input: string): string {
  return input
    .replace(/\s+/g, ' ')
    .replace(/[\u2018\u2019\u201C\u201D]/g, '"')
    .trim()
    .toLowerCase();
}
