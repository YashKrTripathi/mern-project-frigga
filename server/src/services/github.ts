import path from 'node:path';
import { promises as fs } from 'node:fs';
import AdmZip, { type IZipEntry } from 'adm-zip';
import { HttpError, payloadTooLarge, unsafeInput } from '../utils/httpError.js';
import { assertRelativePath, escapesDirectory, safeResolveInside } from '../utils/safePath.js';
import { logger } from '../utils/logger.js';

/**
 * GitHub download + safe extraction (R2 data poisoning, R10 data leakage).
 *
 * Everything below treats the archive as hostile input: an attacker controls the
 * file names inside a public repository, so entry names are validated before any
 * byte is written, and the decompressed budget is checked from the central
 * directory before anything is inflated.
 */

/** Exact-match allow: https://github.com/owner/repo - nothing else, no other host, no port, no path. */
export const GITHUB_URL_PATTERN = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/?$/;

/** 1MB per file, 2000 files, 50MB total after inflation (zip-bomb ceiling). */
export const MAX_FILE_BYTES = 1_048_576;
export const MAX_FILE_COUNT = 2_000;
export const MAX_TOTAL_UNCOMPRESSED_BYTES = 50 * 1_048_576;
export const MAX_ARCHIVE_BYTES = 25 * 1_048_576;
export const DOWNLOAD_TIMEOUT_MS = 90_000;

export const ALLOWED_EXTENSIONS: readonly string[] = [
  '.ts', '.tsx', '.js', '.jsx', '.py', '.md', '.json', '.yml', '.yaml', '.txt', '.css', '.html'
];

/** Dependency trees and build output carry no design signal but do carry lockfile churn. */
export const SKIP_DIRECTORY_SEGMENTS: readonly string[] = [
  'node_modules', 'dist', 'build', '.git', 'coverage', 'vendor', '.next', '.nuxt', '.venv', '__pycache__', '.cache', '.idea', '.yarn'
];

export const SKIP_FILE_NAMES: readonly string[] = [
  'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb',
  'composer.lock', 'poetry.lock', 'Pipfile.lock', 'requirements.txt.lock', 'Cargo.lock',
  'Gemfile.lock', 'go.sum', 'pubspec.lock', 'Podfile.lock', 'mix.lock', 'uv.lock', 'deno.lock'
];

/** Minified/bundled output and everything binary - minified JS is also the classic oversized-chunk source. */
const SKIP_NAME_PATTERN = /(\.min\.(js|css|mjs|cjs)$|\.map$|\.bundle\.js$|^\.DS_Store$)/i;
const BINARY_EXTENSION_PATTERN = /\.(wasm|class|so|dll|dylib|exe|bin|pdf|zip|gz|tgz|bz2|7z|jar|war|mp[34]|avi|mov|png|jpe?g|gif|bmp|ico|webp|svgz|woff2?|ttf|otf|eot|pyc)$/i;
const SYMLINK_MODE_MASK = 0xf000;
const SYMLINK_MODE = 0xa000;

export interface GitHubRef {
  readonly owner: string;
  readonly repo: string;
}

export interface ExtractedFile {
  readonly filePath: string;
  readonly absolutePath: string;
  readonly bytes: number;
  readonly language: string;
}

function isSafeSegment(segment: string): boolean {
  return segment !== '.' && segment !== '..' && !segment.startsWith('.') && !segment.endsWith('.git');
}

/** SSRF gate (R10): one exact shape, GitHub only, and nothing user-controlled reaches a host name. */
export function parseGitHubUrl(rawUrl: string): GitHubRef {
  const match = GITHUB_URL_PATTERN.exec(rawUrl.trim());
  if (!match) {
    throw unsafeInput('Repository URL must look exactly like https://github.com/owner/repo (https only, no port, path or query).');
  }
  const owner = match[1] ?? '';
  const repo = match[2] ?? '';
  if (!isSafeSegment(owner) || !isSafeSegment(repo)) {
    throw unsafeInput('Repository owner and name contain an unsafe segment.');
  }
  return { owner, repo };
}

/**
 * WHY codeload directly: github.com/.../zipball answers with a 301 to
 * codeload.github.com, and following redirects is exactly how an SSRF check gets
 * bypassed. Building the final URL ourselves means we never follow a redirect.
 */
export function archiveUrlFor(ref: GitHubRef): string {
  return `https://codeload.github.com/${ref.owner}/${ref.repo}/legacy.zip/HEAD`;
}

export interface ArchiveResponse {
  readonly status: number;
  readonly location: string | null;
  readonly contentLength: number | null;
  readonly body: Buffer;
}

export type ArchiveFetcher = (url: string) => Promise<ArchiveResponse>;

export async function fetchArchive(url: string): Promise<ArchiveResponse> {
  const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  const location = response.headers.get('location');
  const rawLength = response.headers.get('content-length');
  const contentLength = rawLength === null ? null : Number.parseInt(rawLength, 10);
  if (typeof contentLength === 'number' && Number.isFinite(contentLength) && contentLength > MAX_ARCHIVE_BYTES) {
    throw payloadTooLarge(`Repository archive is larger than ${Math.round(MAX_ARCHIVE_BYTES / 1_048_576)}MB.`);
  }
  // Codeload can stream an archive without a Content-Length header.
  const parts: Buffer[] = [];
  let total = 0;
  const reader = response.body?.getReader();
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_ARCHIVE_BYTES) {
        await reader.cancel();
        throw payloadTooLarge('Repository archive exceeds the download limit.');
      }
      parts.push(Buffer.from(value));
    }
  }
  return { status: response.status, location, contentLength, body: Buffer.concat(parts, total) };
}

export const defaultArchiveFetcher: ArchiveFetcher = fetchArchive;

export async function downloadRepoArchive(ref: GitHubRef, fetchImpl: ArchiveFetcher = defaultArchiveFetcher): Promise<Buffer> {
  const response = await fetchImpl(archiveUrlFor(ref));
  if (response.status >= 300 && response.status < 400) {
    throw unsafeInput(`GitHub redirected the archive request (to ${response.location ?? 'unknown host'}); refusing to follow redirects.`);
  }
  if (response.status === 404) throw new HttpError(422, 'REPO_NOT_FOUND', 'URL indexing supports public repositories. Check the URL or use My GitHub for private code.');
  if (response.status === 403 || response.status === 429) throw new HttpError(429, 'GITHUB_THROTTLED', 'GitHub refused the download (rate limit). Try again later.');
  if (response.status >= 400) throw new HttpError(422, 'DOWNLOAD_FAILED', `GitHub returned status ${response.status} for that repository.`);
  if (response.body.byteLength > MAX_ARCHIVE_BYTES) throw payloadTooLarge(`Repository archive is larger than ${Math.round(MAX_ARCHIVE_BYTES / 1_048_576)}MB.`);
  logger.info({ bytes: response.body.byteLength }, 'repository archive downloaded');
  return response.body;
}

export function languageFor(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return ext.replace(/^\./, '') || 'text';
}

/** Extension allowlist + lockfile/build-output/binary exclusions (R2). */
export function shouldIndexFile(filePath: string): boolean {
  const segments = filePath.split(/[\\/]/);
  const name = segments.at(-1) ?? filePath;
  const lowered = name.toLowerCase();
  if (segments.some((segment) => SKIP_DIRECTORY_SEGMENTS.includes(segment))) return false;
  if (SKIP_FILE_NAMES.includes(lowered)) return false;
  if (SKIP_NAME_PATTERN.test(lowered)) return false;
  if (BINARY_EXTENSION_PATTERN.test(lowered)) return false;
  const ext = path.extname(lowered);
  return ALLOWED_EXTENSIONS.includes(ext) || lowered === 'dockerfile' || lowered === 'makefile' || lowered === 'readme';
}

/**
 * Central-directory gate, run before a single byte is inflated (R2 zip-bomb).
 *
 * WHY header.size: that is the *decompressed* size recorded by the archive
 * author. Judging a bomb by the .zip size misses a 20KB archive that inflates to
 * 5GB, which is the whole point of the attack.
 */
export interface ZipEntryBudget {
  readonly entryName: string;
  readonly size: number;
  readonly isDirectory: boolean;
}

export function enforceDecompressedBudget(entries: readonly ZipEntryBudget[]): void {
  let total = 0;
  let files = 0;
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    files += 1;
    total += entry.size;
    if (files > MAX_FILE_COUNT) {
      throw payloadTooLarge(`Repository has more than ${MAX_FILE_COUNT} files - too large for RepoSense indexing.`);
    }
    if (total > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      throw payloadTooLarge(`Repository would decompress to more than ${Math.round(MAX_TOTAL_UNCOMPRESSED_BYTES / 1_048_576)}MB.`);
    }
  }
}

/**
 * Normalise separators only - never "repair" a name. Backslashes become slashes
 * BEFORE the safety test, otherwise "..\\..\\evil" slips past a check that only
 * looks for "../".
 */
export function normalizeEntryName(rawName: string): string {
  return rawName.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
}

/** A symlink inside the archive is never needed for indexing, and is the classic escape route. */
export function isSymlinkEntry(entry: Pick<IZipEntry, 'attr'>): boolean {
  const unixMode = (entry.attr >>> 16) & 0xffff;
  return (unixMode & SYMLINK_MODE_MASK) === SYMLINK_MODE;
}

/** Zip-Slip gate (R10): every entry name is confined before a byte is written. */
export function assertEntriesSafe(entries: readonly IZipEntry[]): readonly IZipEntry[] {
  for (const entry of entries) {
    if (isSymlinkEntry(entry)) {
      throw unsafeInput(`Archive entry "${entry.entryName}" is a symbolic link - archive refused.`);
    }
    if (entry.isDirectory) continue;
    const name = normalizeEntryName(entry.entryName);
    assertRelativePath(name, `Archive entry "${entry.entryName}"`);
    if (escapesDirectory(SAFE_BASE, name)) {
      throw unsafeInput(`Archive entry "${entry.entryName}" would be written outside the repository directory.`);
    }
  }
  return entries;
}

/** Placeholder base used only for the shape test in assertEntriesSafe. */
const SAFE_BASE = process.cwd();

/** GitHub wraps everything in one "owner-repo-<sha>/" directory - drop that prefix. */
export function stripArchiveRoot(name: string): string {
  const index = name.indexOf('/');
  return index === -1 ? name : name.slice(index + 1);
}

/** NUL bytes or a high control-character ratio mean this is not source text. */
export function looksBinary(data: Buffer): boolean {
  if (data.byteLength === 0) return false;
  if (data.includes(0)) return true;
  const window = Math.min(data.byteLength, 4096);
  let suspicious = 0;
  for (let i = 0; i < window; i += 1) {
    const byte = data[i] ?? 0;
    const isText = byte === 9 || byte === 10 || byte === 13 || (byte >= 32 && byte <= 126) || byte >= 128;
    if (!isText) suspicious += 1;
  }
  return suspicious / window > 0.05;
}

/**
 * Extract only the files we intend to index, after both zip gates have passed.
 * Files are written with writeFile (never adm-zip's extractTo) so a symlink or a
 * device node can never be created by this process.
 */
export async function extractArchiveToDirectory(archive: Buffer, targetDir: string): Promise<readonly ExtractedFile[]> {
  const zip = new AdmZip(archive);
  const entries = assertEntriesSafe(zip.getEntries());
  enforceDecompressedBudget(
    entries.map((entry) => ({ entryName: entry.entryName, size: entry.header.size, isDirectory: entry.isDirectory }))
  );

  const files: ExtractedFile[] = [];
  let totalBytes = 0;
  let skipped = 0;

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const filePath = stripArchiveRoot(normalizeEntryName(entry.entryName));
    if (filePath.length === 0 || !shouldIndexFile(filePath)) {
      skipped += 1;
      continue;
    }
    const data = entry.getData();
    if (data.byteLength > MAX_FILE_BYTES || looksBinary(data)) {
      skipped += 1;
      continue;
    }
    totalBytes += data.byteLength;
    // WHY re-check: the central directory can lie about its own sizes.
    if (totalBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) throw payloadTooLarge('Repository decompresses beyond the indexing budget.');
    const absolutePath = safeResolveInside(targetDir, filePath, `Archive entry "${entry.entryName}"`);
    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    await fs.writeFile(absolutePath, data);
    files.push({ filePath, absolutePath, bytes: data.byteLength, language: languageFor(filePath) });
  }

  if (files.length === 0) {
    throw new HttpError(422, 'NO_INDEXABLE_FILES', 'No indexable source files found - the repository holds only unsupported, binary or generated files.');
  }
  logger.info({ files: files.length, skipped, bytes: totalBytes }, 'archive extracted');
  return files;
}
