import path from 'node:path';
import { unsafeInput } from './httpError.js';

/**
 * Path confinement helper (R10 - Zip-Slip and read_file traversal).
 *
 * WHY: both places where a name that came from outside the process (a zip entry
 * name, or a filePath the model asked to read) is turned into a filesystem path
 * need the same rule: resolve it, then require that it still lives inside the
 * permitted directory. Comparing text prefixes alone is wrong, so both sides are
 * resolved and a separator is appended before the test (a directory named
 * "repo-evil" must not satisfy "repo").
 */

const SEPARATORS = /[\\/]/;

export function isAbsolutePathLike(candidate: string): boolean {
  return (
    candidate.startsWith('/') ||
    candidate.startsWith('\\') ||
    candidate.startsWith('//') ||
    /^[a-zA-Z]:[\\/]/.test(candidate) ||
    candidate.startsWith('\\\\')
  );
}

/** Reject anything that could escape a directory before it is ever resolved. */
export function assertRelativePath(candidate: string, label: string): void {
  if (candidate.length === 0) throw unsafeInput(`${label} is empty.`);
  if (candidate.includes('\0')) throw unsafeInput(`${label} contains a null byte.`);
  if (isAbsolutePathLike(candidate)) throw unsafeInput(`${label} must not be an absolute path.`);
  if (candidate.startsWith('~')) throw unsafeInput(`${label} must not reference a home directory.`);
  const segments = candidate.split(SEPARATORS);
  if (segments.some((segment) => segment === '..')) throw unsafeInput(`${label} must not contain ".." segments.`);
}

/** Resolve `candidate` inside `baseDir` or throw - the returned path is guaranteed inside. */
export function safeResolveInside(baseDir: string, candidate: string, label: string): string {
  assertRelativePath(candidate, label);
  const base = path.resolve(baseDir);
  const target = path.resolve(base, candidate);
  const basePrefix = base.endsWith(path.sep) ? base : `${base}${path.sep}`;
  if (target !== base && !target.startsWith(basePrefix)) {
    throw unsafeInput(`${label} escapes the permitted directory.`);
  }
  return target;
}

/** True when the raw candidate would have escaped - used by the ingestion guard. */
export function escapesDirectory(baseDir: string, candidate: string): boolean {
  try {
    const base = path.resolve(baseDir);
    const target = path.resolve(base, candidate);
    const basePrefix = base.endsWith(path.sep) ? base : `${base}${path.sep}`;
    return target !== base && !target.startsWith(basePrefix);
  } catch {
    return true;
  }
}
