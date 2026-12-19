/**
 * Code-aware recursive chunker with exact line tracking (quality + R6).
 *
 * WHY 800 chars with 100 overlap: text-embedding-3-small is trained on passages
 * of roughly this size. Smaller chunks lose the surrounding function context and
 * retrieve noise; larger chunks average several functions into one vector and
 * citations become vague. The 100-character overlap keeps a function that straddles
 * a boundary retrievable from either side.
 *
 * WHY startLine/endLine: they are what turns "the model said something plausible"
 * into "the model means this file at these lines" - the citation is the product.
 */

export const MAX_CHUNK_CHARS = 800;
export const CHUNK_OVERLAP_CHARS = 100;

/** Paragraph → line → sentence → word, then a hard cut. Order matters for code. */
export const SEPARATORS: readonly string[] = ['\n\n', '\n', '. ', ' '];

export interface ChunkDraft {
  readonly filePath: string;
  readonly content: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly language: string;
}

interface Piece {
  readonly text: string;
  readonly offset: number;
}

interface LineIndex {
  readonly newlineOffsets: readonly number[];
}

/** 1-based line number for a character offset. Binary search keeps big files cheap. */
export function lineAtOffset(index: LineIndex, offset: number): number {
  const clamped = Math.max(0, Math.min(offset, Number.MAX_SAFE_INTEGER));
  let low = 0;
  let high = index.newlineOffsets.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const newline = index.newlineOffsets[mid] ?? -1;
    if (newline <= clamped) low = mid + 1;
    else high = mid - 1;
  }
  return low + 1;
}

export function buildLineIndex(text: string): LineIndex {
  const newlineOffsets: number[] = [];
  let cursor = text.indexOf('\n');
  while (cursor !== -1) {
    newlineOffsets.push(cursor);
    cursor = text.indexOf('\n', cursor + 1);
  }
  return { newlineOffsets };
}

/** Split on a separator, keeping the separator attached so no character is lost. */
function splitWithOffsets(text: string, offset: number, separator: string): Piece[] {
  const parts: Piece[] = [];
  let cursor = 0;
  let index = text.indexOf(separator, cursor);
  while (index !== -1) {
    const end = index + separator.length;
    parts.push({ text: text.slice(cursor, end), offset: offset + cursor });
    cursor = end;
    index = text.indexOf(separator, cursor);
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), offset: offset + cursor });
  return parts;
}

/** Last resort for a single unbreakable line (minified JS): cut at the limit. */
function hardSplit(text: string, offset: number, pieces: Piece[]): void {
  for (let cursor = 0; cursor < text.length; cursor += MAX_CHUNK_CHARS) {
    const slice = text.slice(cursor, cursor + MAX_CHUNK_CHARS);
    pieces.push({ text: slice, offset: offset + cursor });
  }
}

function flatten(text: string, offset: number, separators: readonly string[], pieces: Piece[]): void {
  if (text.length <= MAX_CHUNK_CHARS) {
    pieces.push({ text, offset });
    return;
  }
  const [separator, ...rest] = separators;
  if (separator === undefined) {
    hardSplit(text, offset, pieces);
    return;
  }
  const parts = splitWithOffsets(text, offset, separator);
  if (parts.length <= 1) {
    flatten(text, offset, rest, pieces);
    return;
  }
  for (const part of parts) {
    if (part.text.length <= MAX_CHUNK_CHARS) pieces.push(part);
    else flatten(part.text, part.offset, rest, pieces);
  }
}

/** Overlap seed = tail of the previous chunk, snapped forward to the next line start. */
function overlapTail(content: string, endOffset: number): Piece {
  const start = Math.max(0, content.length - CHUNK_OVERLAP_CHARS);
  let text = content.slice(start);
  const newline = text.indexOf('\n');
  if (newline !== -1 && newline < text.length - 1) {
    const skipped = newline + 1;
    text = text.slice(skipped);
  }
  return { text, offset: endOffset - text.length };
}

interface RawChunk {
  readonly content: string;
  readonly startOffset: number;
  readonly endOffset: number;
}

function assemble(pieces: readonly Piece[]): RawChunk[] {
  const chunks: RawChunk[] = [];
  let buffer = '';
  let bufferStart = 0;
  let bufferEnd = 0;

  for (const piece of pieces) {
    const overflows = buffer.length > 0 && buffer.length + piece.text.length > MAX_CHUNK_CHARS;
    if (overflows) {
      chunks.push({ content: buffer, startOffset: bufferStart, endOffset: bufferEnd });
      const seed = overlapTail(buffer, bufferEnd);
      // WHY the seed is trimmed to the room that is left: overlap is an optimisation,
      // the 800-character ceiling is a contract with the embedding model. Carrying a
      // full 100 characters over a chunk that already holds 800 would silently produce
      // 900-character chunks.
      const room = Math.max(0, MAX_CHUNK_CHARS - piece.text.length);
      const skipped = Math.max(0, seed.text.length - room);
      buffer = seed.text.slice(skipped);
      bufferStart = seed.offset + skipped;
      bufferEnd = seed.offset + seed.text.length;
    }
    if (buffer.length === 0) bufferStart = piece.offset;
    buffer += piece.text;
    bufferEnd = piece.offset + piece.text.length;
  }

  if (buffer.trim().length > 0) chunks.push({ content: buffer, startOffset: bufferStart, endOffset: bufferEnd });
  return chunks;
}

/** Chunk one file body. Returns an empty array for empty or whitespace-only input. */
export function chunkFile(filePath: string, content: string, language = 'text'): ChunkDraft[] {
  if (content.trim().length === 0) return [];
  const index = buildLineIndex(content);
  const pieces: Piece[] = [];
  flatten(content, 0, SEPARATORS, pieces);

  const drafts: ChunkDraft[] = [];
  for (const chunk of assemble(pieces)) {
    // WHY trim both ends: pieces keep their separators, so a chunk usually ends with
    // "\n". Left in place, that newline is counted as a line and every citation would
    // claim one line more than it actually holds.
    const trimmed = chunk.content.trim();
    if (trimmed.length === 0) continue;
    const leading = chunk.content.length - chunk.content.trimStart().length;
    const trailing = chunk.content.length - chunk.content.trimEnd().length;
    const startOffset = chunk.startOffset + leading;
    const endOffset = Math.max(startOffset + 1, chunk.endOffset - trailing);
    const startLine = lineAtOffset(index, startOffset);
    const endLine = Math.max(startLine, lineAtOffset(index, endOffset - 1));
    drafts.push({ filePath, content: trimmed, startLine, endLine, language });
  }
  return drafts;
}

/** Chunk every file of a repository; used by the ingestion pipeline. */
export function chunkRepository(files: ReadonlyArray<{ filePath: string; content: string; language: string }>): ChunkDraft[] {
  return files.flatMap((file) => chunkFile(file.filePath, file.content, file.language));
}
