import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import AdmZip, { type IZipEntry } from 'adm-zip';
import { afterAll, describe, expect, it } from 'vitest';
import { HttpError } from '../src/utils/httpError.js';
import {
  ALLOWED_EXTENSIONS,
  MAX_ARCHIVE_BYTES,
  MAX_FILE_COUNT,
  MAX_TOTAL_UNCOMPRESSED_BYTES,
  archiveUrlFor,
  assertEntriesSafe,
  downloadRepoArchive,
  enforceDecompressedBudget,
  extractArchiveToDirectory,
  isSymlinkEntry,
  looksBinary,
  normalizeEntryName,
  parseGitHubUrl,
  shouldIndexFile,
  stripArchiveRoot,
  type ArchiveResponse
} from '../src/services/github.js';

/**
 * R2 + R10 attack surface. The repository author controls the archive, so the
 * tests hand the code exactly the archives an attacker would send.
 */

function httpErrorFrom(call: () => unknown | Promise<unknown>): HttpError | undefined {
  try {
    const result = call();
    if (result instanceof Promise) throw new Error('use expect(...).rejects for async calls');
    return undefined;
  } catch (error) {
    return error instanceof HttpError ? error : undefined;
  }
}

function fakeResponse(overrides: Partial<ArchiveResponse> = {}): ArchiveResponse {
  return { status: 200, location: null, contentLength: 1024, body: Buffer.from('zip bytes'), ...overrides };
}

function entry(name: string, options: { attr?: number; isDirectory?: boolean } = {}): IZipEntry {
  // 0x81a40000 = regular file, 0644. 0xa1ed0000 = symlink, the mode adm-zip stores.
  return { entryName: name, attr: options.attr ?? 0x81a40000, isDirectory: options.isDirectory ?? false } as unknown as IZipEntry;
}

describe('parseGitHubUrl (SSRF gate)', () => {
  it('accepts the exact allowlisted shape', () => {
    expect(parseGitHubUrl('https://github.com/octocat/Hello-World')).toEqual({ owner: 'octocat', repo: 'Hello-World' });
    expect(parseGitHubUrl('  https://github.com/octocat/Hello-World/  ')).toEqual({ owner: 'octocat', repo: 'Hello-World' });
  });

  it.each([
    ['lookalike host', 'https://github.com.evil.com/octocat/Hello-World'],
    ['attacker host', 'https://evil.com/octocat/Hello-World'],
    ['no https', 'http://github.com/octocat/Hello-World'],
    ['port', 'https://github.com:8080/octocat/Hello-World'],
    ['branch path', 'https://github.com/octocat/Hello-World/tree/main'],
    ['query', 'https://github.com/octocat/Hello-World?token=abc'],
    ['ssh form', 'git@github.com:octocat/Hello-World.git'],
    ['empty repo', 'https://github.com/octocat/'],
    ['subdomain lookalike', 'https://github.com.attacker.test/octocat/Hello-World']
  ])('rejects %s', (_label, raw) => {
    const error = httpErrorFrom(() => parseGitHubUrl(raw));
    expect(error?.code).toBe('UNSAFE_INPUT');
  });

  it('never lets repository text change the host that is contacted', () => {
    // The owner/repo are path segments only: the host is a constant, so a hostile
    // name cannot turn ingestion into a request to an internal service.
    for (const owner of ['127.0.0.1', 'localhost', 'evil.com']) {
      expect(archiveUrlFor({ owner, repo: 'x' })).toBe(`https://codeload.github.com/${owner}/x/legacy.zip/HEAD`);
    }
  });

  it('refuses dot-segment owners before any request is made', () => {
    expect(httpErrorFrom(() => parseGitHubUrl('https://github.com/../x'))?.code).toBe('UNSAFE_INPUT');
    expect(httpErrorFrom(() => parseGitHubUrl('https://github.com/octocat/.git'))?.code).toBe('UNSAFE_INPUT');
  });

  it('builds the codeload URL directly so no redirect is ever followed', () => {
    expect(archiveUrlFor({ owner: 'octocat', repo: 'Hello-World' })).toBe('https://codeload.github.com/octocat/Hello-World/legacy.zip/HEAD');
  });
});

describe('downloadRepoArchive', () => {
  it('refuses to follow a redirect (the classic SSRF bypass)', async () => {
    const fetcher = async () => fakeResponse({ status: 302, location: 'http://169.254.169.254/latest/meta-data/' });
    await expect(downloadRepoArchive({ owner: 'a', repo: 'b' }, fetcher)).rejects.toThrow(/refusing to follow redirects/);
  });

  it('maps a private repository to 422 REPO_NOT_FOUND', async () => {
    await expect(downloadRepoArchive({ owner: 'a', repo: 'b' }, async () => fakeResponse({ status: 404 }))).rejects.toThrow(/public repositories/);
  });

  it('maps GitHub throttling to 429 GITHUB_THROTTLED', async () => {
    await expect(downloadRepoArchive({ owner: 'a', repo: 'b' }, async () => fakeResponse({ status: 403 }))).rejects.toThrow(/rate limit/);
  });

  it('refuses an archive larger than the download budget', async () => {
    const fat = async () => fakeResponse({ body: Buffer.alloc(MAX_ARCHIVE_BYTES + 1, 0x61) });
    const error = await downloadRepoArchive({ owner: 'a', repo: 'b' }, fat).catch((err: unknown) => err);
    expect((error as HttpError).code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('asks for exactly the URL it computed', async () => {
    const asked: string[] = [];
    await downloadRepoArchive({ owner: 'o', repo: 'r' }, async (url) => {
      asked.push(url);
      return fakeResponse();
    });
    expect(asked).toEqual([archiveUrlFor({ owner: 'o', repo: 'r' })]);
  });
});

describe('shouldIndexFile (data poisoning surface)', () => {
  it.each(ALLOWED_EXTENSIONS)('indexes a %s file', (ext) => {
    expect(shouldIndexFile(`src/module${ext}`)).toBe(true);
  });

  it.each([
    ['lockfile', 'package-lock.json'],
    ['dependency tree', 'node_modules/left-pad/index.js'],
    ['build output', 'dist/bundle.js'],
    ['minified bundle', 'assets/app.min.js'],
    ['source map', 'assets/app.js.map'],
    ['image', 'docs/logo.png'],
    ['compiled binary', 'out/app.exe'],
    ['unknown extension', 'data/thing.parquet'],
    ['VCS data', '.git/config']
  ])('skips a %s', (_label, filePath) => {
    expect(shouldIndexFile(filePath)).toBe(false);
  });

  it('indexes untracked build files by name', () => {
    expect(shouldIndexFile('Dockerfile')).toBe(true);
    expect(shouldIndexFile('Makefile')).toBe(true);
  });
});

describe('enforceDecompressedBudget (zip bomb)', () => {
  const file = (size: number, name = 'a.ts'): { entryName: string; size: number; isDirectory: boolean } => ({ entryName: name, size, isDirectory: false });

  it('uses the decompressed size, so a small archive with huge content is refused', () => {
    // A real bomb is ~20KB of zip holding gigabytes; header.size is the only honest number.
    const bomb = [file(30 * 1_048_576, 'one.txt'), file(30 * 1_048_576, 'two.txt')];
    expect(() => enforceDecompressedBudget(bomb)).toThrow(/decompress/);
  });

  it('refuses more files than the index budget allows', () => {
    const many = Array.from({ length: MAX_FILE_COUNT + 1 }, (_unused, index) => file(10, `f${index}.ts`));
    expect(() => enforceDecompressedBudget(many)).toThrow(new RegExp(String(MAX_FILE_COUNT)));
  });

  it('ignores directory entries and passes a normal repository', () => {
    const normal = [{ entryName: 'repo/', size: 0, isDirectory: true }, file(50_000, 'src/app.ts')];
    expect(() => enforceDecompressedBudget(normal)).not.toThrow();
  });
});

describe('entry-name safety (Zip-Slip)', () => {
  it('normalises separators before the safety test', () => {
    expect(normalizeEntryName('..\\..\\evil.ts')).toBe('../../evil.ts');
    expect(normalizeEntryName('repo//src//app.ts')).toBe('repo/src/app.ts');
  });

  it('detects symlinks from the stored unix mode', () => {
    expect(isSymlinkEntry({ attr: 0xa1ed0000 })).toBe(true);
    expect(isSymlinkEntry({ attr: 0x81a40000 })).toBe(false);
    expect(isSymlinkEntry({ attr: 0x40000000 })).toBe(false); // directory mode
  });

  it.each([
    ['parent traversal', '../outside.ts'],
    ['nested traversal', 'repo/../../outside.ts'],
    ['windows traversal', '..\\..\\outside.ts'],
    ['absolute path', '/etc/passwd'],
    ['windows absolute', 'C:\\Windows\\win.ini'],
    ['null byte', 'src/app\0.ts']
  ])('refuses an archive containing %s', (_label, name) => {
    expect(() => assertEntriesSafe([entry('repo/src/app.ts'), entry(name)])).toThrow(HttpError);
  });

  it('refuses a symlink entry even when its name is harmless', () => {
    expect(() => assertEntriesSafe([entry('repo/link', { attr: 0xa1ed0000 })])).toThrow(/symbolic link/);
  });

  it('accepts a clean archive', () => {
    expect(() => assertEntriesSafe([entry('repo/'), entry('repo/src/app.ts')])).not.toThrow();
  });

  it('strips the archive root that GitHub adds', () => {
    expect(stripArchiveRoot('octocat-Hello-World-1a2b3c/src/app.ts')).toBe('src/app.ts');
    expect(stripArchiveRoot('README.md')).toBe('README.md');
  });
});

describe('looksBinary', () => {
  it('treats a NUL byte as binary', () => {
    expect(looksBinary(Buffer.from([0x61, 0x00, 0x62]))).toBe(true);
  });

  it('treats mostly-control-byte content as binary', () => {
    expect(looksBinary(Buffer.from(new Array(200).fill(0x01)))).toBe(true);
  });

  it('keeps ordinary source text (and utf-8)', () => {
    expect(looksBinary(Buffer.from('export const x = 1;\n// café\n'))).toBe(false);
    expect(looksBinary(Buffer.alloc(0))).toBe(false);
  });
});

describe('extractArchiveToDirectory (real archives)', () => {
  const tmpRoots: string[] = [];

  afterAll(async () => {
    for (const dir of tmpRoots) await fs.rm(dir, { recursive: true, force: true });
  });

  async function workspace(): Promise<string> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reposense-test-'));
    tmpRoots.push(root);
    return root;
  }

  function zipWith(entries: ReadonlyArray<readonly [string, string | Buffer]>): Buffer {
    const zip = new AdmZip();
    for (const [name, content] of entries) {
      zip.addFile(name, Buffer.isBuffer(content) ? content : Buffer.from(content));
    }
    return zip.toBuffer();
  }

  it('extracts only indexable files and reports repo-relative paths', async () => {
    const target = path.join(await workspace(), 'repo');
    const archive = zipWith([
      ['octocat-Hello-World-abc/README.md', '# Hello\n'],
      ['octocat-Hello-World-abc/src/app.ts', 'export const a = 1;\n'],
      ['octocat-Hello-World-abc/node_modules/left-pad/index.js', 'module.exports = 1;\n'],
      ['octocat-Hello-World-abc/package-lock.json', '{}\n'],
      ['octocat-Hello-World-abc/docs/logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00])],
      ['octocat-Hello-World-abc/config.json', '{"a":1}\n']
    ]);

    const files = await extractArchiveToDirectory(archive, target);
    const paths = files.map((f) => f.filePath).sort();
    expect(paths).toEqual(['README.md', 'config.json', 'src/app.ts']);
    expect(files.find((f) => f.filePath === 'src/app.ts')?.language).toBe('ts');

    const written = await fs.readdir(path.join(target, 'src'));
    expect(written).toEqual(['app.ts']);
    await expect(fs.access(path.join(target, 'node_modules'))).rejects.toThrow();
  });

  it('refuses a real archive whose entry name escapes the target directory', async () => {
    const workspaceDir = await workspace();
    const target = path.join(workspaceDir, 'repo');
    // adm-zip sanitises names on WRITE, so a traversal name cannot be authored with
    // addFile. Patching the bytes of a harmless name of the same length keeps every
    // zip length field valid and gives us the archive an attacker would send.
    const hostile = `repo/${'../'.repeat(9)}x.ts`;
    const benign = `repo/${'A'.repeat(hostile.length - 'repo/'.length - 'x.ts'.length)}x.ts`;
    expect(benign.length).toBe(hostile.length);

    const archive = zipWith([
      ['repo/src/app.ts', 'export const a = 1;\n'],
      [benign, 'export const pwned = 1;\n']
    ]);
    const patched = Buffer.from(archive.toString('binary').split(benign).join(hostile), 'binary');
    expect(new AdmZip(patched).getEntries().map((e) => e.entryName)).toContain(hostile);

    const error = await extractArchiveToDirectory(patched, target).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).code).toBe('UNSAFE_INPUT');
    // Nothing was written anywhere - the guard runs before the first extract.
    await expect(fs.stat(target)).rejects.toThrow();
    await expect(fs.readFile(path.join(workspaceDir, 'x.ts'), 'utf8')).rejects.toThrow();
    await expect(fs.readFile(path.join(os.tmpdir(), 'x.ts'), 'utf8')).rejects.toThrow();
  });

  it('refuses a bomb that inflates past the budget, judged by decompressed size', async () => {
    const target = path.join(await workspace(), 'repo');
    // Highly repetitive bytes: the .zip stays tiny, the inflated size is 51MB - which
    // is exactly why the gate reads header.size and not the archive size.
    const archive = zipWith([['repo/bomb.txt', Buffer.alloc(MAX_TOTAL_UNCOMPRESSED_BYTES + 1_048_576, 0x61)]]);
    expect(archive.byteLength).toBeLessThan(2_000_000);
    await expect(extractArchiveToDirectory(archive, target)).rejects.toThrow(/decompress/);
  });

  it('fails with NO_INDEXABLE_FILES instead of creating an empty index', async () => {
    const target = path.join(await workspace(), 'repo');
    const archive = zipWith([['octocat-repo/dist/app.min.js', 'var a=1;']]);
    const error = await extractArchiveToDirectory(archive, target).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).code).toBe('NO_INDEXABLE_FILES');
  });
});
