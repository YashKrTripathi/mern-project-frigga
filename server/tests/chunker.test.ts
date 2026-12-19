import { describe, expect, it } from 'vitest';
import {
  CHUNK_OVERLAP_CHARS,
  MAX_CHUNK_CHARS,
  buildLineIndex,
  chunkFile,
  lineAtOffset
} from '../src/services/chunker.js';

/**
 * The chunker is the reason a citation can point at real lines, so the tests are about
 * line numbers and about never losing or inventing text - not about prose quality.
 */

function fileWithLines(count: number): string {
  return Array.from({ length: count }, (_unused, index) => `export const value${index + 1} = ${index + 1};`).join('\n');
}

describe('lineAtOffset', () => {
  const text = 'alpha\nbeta\ngamma\n';
  const index = buildLineIndex(text);

  it('maps the first character to line 1', () => {
    expect(lineAtOffset(index, 0)).toBe(1);
  });

  it('maps the character right after the first newline to line 2', () => {
    expect(lineAtOffset(index, text.indexOf('beta'))).toBe(2);
    expect(lineAtOffset(index, text.indexOf('gamma'))).toBe(3);
  });

  it('clamps an offset past the end instead of inventing a line', () => {
    // The file ends with a newline, so the last addressable line is the empty one after it.
    expect(lineAtOffset(index, text.length + 500)).toBe(4);
    expect(lineAtOffset(index, -20)).toBe(1);
  });
});

describe('chunkFile', () => {
  it('returns nothing for empty or whitespace-only input', () => {
    expect(chunkFile('a.ts', '')).toEqual([]);
    expect(chunkFile('a.ts', '   \n\t \n')).toEqual([]);
  });

  it('covers a short file with one chunk holding its real line range', () => {
    const chunks = chunkFile('src/small.ts', 'one\ntwo\nthree', 'ts');
    expect(chunks).toHaveLength(1);
    const chunk = chunks[0];
    expect(chunk?.startLine).toBe(1);
    expect(chunk?.endLine).toBe(3);
    expect(chunk?.filePath).toBe('src/small.ts');
    expect(chunk?.language).toBe('ts');
  });

  it('never emits a chunk larger than the configured ceiling', () => {
    const chunks = chunkFile('big.ts', fileWithLines(600), 'ts');
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.content.length).toBeLessThanOrEqual(MAX_CHUNK_CHARS);
      expect(chunk.content.trim().length).toBeGreaterThan(0);
    }
  });

  it('emits only text that exists verbatim in the source (no invented code)', () => {
    const source = fileWithLines(600);
    for (const chunk of chunkFile('big.ts', source, 'ts')) {
      expect(source.includes(chunk.content)).toBe(true);
    }
  });

  it('reports line ranges that match the source lines it holds', () => {
    const source = fileWithLines(600);
    const lines = source.split('\n');
    for (const chunk of chunkFile('big.ts', source, 'ts')) {
      const first = chunk.content.split('\n')[0] ?? '';
      const last = chunk.content.split('\n').at(-1) ?? '';
      expect(lines[chunk.startLine - 1]).toBe(first);
      expect(lines[chunk.endLine - 1]).toBe(last);
      expect(chunk.endLine).toBeGreaterThanOrEqual(chunk.startLine);
    }
  });

  it('keeps startLine monotonic so citations stay in reading order', () => {
    const chunks = chunkFile('big.ts', fileWithLines(600), 'ts');
    for (let i = 1; i < chunks.length; i += 1) {
      expect((chunks[i]?.startLine ?? 0)).toBeGreaterThanOrEqual((chunks[i - 1]?.startLine ?? 0));
    }
  });

  it('overlaps neighbouring chunks so a straddling function stays retrievable', () => {
    const source = fileWithLines(600);
    const chunks = chunkFile('big.ts', source, 'ts');
    const second = chunks[1];
    const first = chunks[0];
    expect(second && first ? second.startLine : 0).toBeLessThanOrEqual(first ? first.endLine : 0);
    // Every boundary carries at least one shared line, and the chunker still honours
    // the ceiling while doing it - overlap may never push a chunk past MAX_CHUNK_CHARS.
    for (let i = 1; i < chunks.length; i += 1) {
      const previous = chunks[i - 1];
      const current = chunks[i];
      if (!previous || !current) continue;
      expect(current.startLine).toBeLessThanOrEqual(previous.endLine);
      expect(current.content.length).toBeLessThanOrEqual(MAX_CHUNK_CHARS);
    }
    expect(CHUNK_OVERLAP_CHARS).toBe(100);
  });

  it('hard-splits one unbreakable minified line instead of dropping it', () => {
    const minified = 'a=1;'.repeat(1000);
    const chunks = chunkFile('app.min.js', minified, 'js');
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.content.length).toBeLessThanOrEqual(MAX_CHUNK_CHARS);
      expect(minified.includes(chunk.content)).toBe(true);
    }
  });
});
