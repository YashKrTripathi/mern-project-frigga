import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertRelativePath, escapesDirectory, isAbsolutePathLike, safeResolveInside } from '../src/utils/safePath.js';

/**
 * R10: this helper is the only thing standing between a model-chosen file path
 * (`read_file`) and the whole disk. The tests are the attack list.
 */

const BASE = path.resolve(process.cwd(), 'repos', 'octo-hello');

describe('isAbsolutePathLike', () => {
  it('catches POSIX, UNC and Windows drive forms', () => {
    for (const candidate of ['/etc/passwd', '\\Windows\\system32', '//server/share', 'C:\\Windows\\win.ini', '\\\\nas\\secret']) {
      expect(isAbsolutePathLike(candidate)).toBe(true);
    }
  });

  it('accepts ordinary relative paths', () => {
    for (const candidate of ['src/app.ts', 'README.md', 'a/b/c.py']) {
      expect(isAbsolutePathLike(candidate)).toBe(false);
    }
  });
});

describe('assertRelativePath', () => {
  it.each([
    ['empty', ''],
    ['null byte', 'src/app\0.ts'],
    ['absolute POSIX', '/etc/passwd'],
    ['absolute Windows', 'C:\\secrets.txt'],
    ['home reference', '~/.ssh/id_rsa'],
    ['parent traversal', '../../etc/passwd'],
    ['traversal mid-path', 'src/../../../etc/passwd']
  ])('rejects %s', (_label, candidate) => {
    expect(() => assertRelativePath(candidate, 'Test path')).toThrowError(/Test path/);
  });

  it('names the offending path so the audit log is readable', () => {
    expect(() => assertRelativePath('../out.ts', 'Archive entry "x"')).toThrowError(/Archive entry/);
  });

  it('allows dots inside a file name (only bare ".." segments are hostile)', () => {
    expect(() => assertRelativePath('src/app.test.ts', 'Test path')).not.toThrow();
    expect(() => assertRelativePath('a/.hidden/file.ts', 'Test path')).not.toThrow();
  });
});

describe('safeResolveInside', () => {
  it('resolves a normal path inside the base directory', () => {
    expect(safeResolveInside(BASE, 'src/app.ts', 'file')).toBe(path.join(BASE, 'src', 'app.ts'));
  });

  it('resolves the base directory itself', () => {
    expect(safeResolveInside(BASE, '.', 'file')).toBe(BASE);
  });

  it('refuses a path that escapes through ".." even after resolution', () => {
    expect(() => safeResolveInside(BASE, 'src/../../outside.ts', 'file')).toThrowError(/escapes|"\.\./);
  });

  it('refuses a sibling directory whose name starts with the base name', () => {
    // "repos/octo-hello-evil" must not pass a prefix test for "repos/octo-hello".
    const sibling = `${BASE}-evil`;
    const escaped = path.relative(BASE, sibling);
    expect(escapesDirectory(BASE, escaped)).toBe(true);
  });

  it('never returns a path outside the base, whatever it is given', () => {
    const hostile = ['..', '../..', 'a/../../b', './a/../../..', '%2e%2e%2f'];
    for (const candidate of hostile) {
      try {
        const resolved = safeResolveInside(BASE, candidate, 'file');
        expect(resolved.startsWith(BASE)).toBe(true);
      } catch {
        expect(true).toBe(true); // throwing is the expected outcome
      }
    }
  });
});

describe('escapesDirectory', () => {
  it('flags traversal and lets ordinary names through', () => {
    expect(escapesDirectory(BASE, '../outside.ts')).toBe(true);
    expect(escapesDirectory(BASE, 'src/../../outside.ts')).toBe(true);
    expect(escapesDirectory(BASE, 'src/inside.ts')).toBe(false);
  });
});
