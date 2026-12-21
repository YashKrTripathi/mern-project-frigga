import { createHash } from 'node:crypto';
import request from 'supertest';
import { Types } from 'mongoose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RepoDoc } from '../src/models/Repo.js';
import type { AgentAnswer } from '../src/services/agent.js';
import { queryDouble } from './queryDouble.js';

/**
 * The HTTP contract, tested from the socket in: real app, real middleware order, real
 * Zod schemas, real error handler. Only the two things that need the outside world are
 * replaced - the model call behind `runAgent` and the AuditLog write - and repository
 * reads are stubbed at the Mongoose static, because an in-memory MongoDB would add a
 * ~200 MB binary download to every `npm test` on a college laptop.
 */

// R5's limits are pinned low in vitest.config.ts (4/hour) so a wrong limiter shows up
// as a failure. This file sends dozens of requests, so they are raised here and the
// 429 behaviour gets its own file (tests/rateLimit.test.ts) with its own module registry.
process.env.CHAT_RATE_LIMIT_MAX = '100';
process.env.INGEST_RATE_LIMIT_MAX = '100';

const { createApp } = await import('../src/app.js');
const { Repo } = await import('../src/models/Repo.js');
// Imported after the process.env lines above on purpose: a static `import` of a value is
// hoisted, which would load config/env.js with the low vitest.config.ts limits still in
// place and every request in this file would come back 429. ANSWER_MODEL stays real (the
// mock below keeps it), so the model is checked against OPENAI_CHAT_MODEL, not a name
// frozen into this file.
const { runAgent, ANSWER_MODEL } = await import('../src/services/agent.js');
const { recordQuery } = await import('../src/services/auditor.js');
const { ingestRepo } = await import('../src/services/ingester.js');
const { CodeChunk } = await import('../src/models/CodeChunk.js');
const { AuditLog } = await import('../src/models/AuditLog.js');

const session = 'a'.repeat(64);
const workspace = 'guest:' + createHash('sha256').update(session).digest('hex');
const http = () => request.agent(createApp()).set('Cookie', 'reposense=' + session);
const id = new Types.ObjectId();

const readyRepo = {
  workspace,
  _id: id,
  name: 'octocat/Hello-World',
  url: 'https://github.com/octocat/Hello-World',
  status: 'ready',
  fileCount: 12,
  chunkCount: 84,
  save: vi.fn(async () => undefined),
  deleteOne: vi.fn(async () => ({ deletedCount: 1 }))
} as unknown as RepoDoc;

const answered: AgentAnswer = {
  answer: 'Auth is handled in `src/auth.ts`. [1]',
  sources: [{ filePath: 'src/auth.ts', startLine: 4, endLine: 16, snippet: 'export function signIn() {}', score: 0.913 }],
  toolsUsed: ['semantic_search'],
  iterations: 2,
  tokenCount: 1_240,
  outcome: 'answered'
};

vi.mock('../src/services/agent.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/agent.js')>();
  // ANSWER_MODEL and INSUFFICIENT_CONTEXT_MESSAGE stay real: the controller imports them
  // from here too, and a test that fakes its own expectations proves nothing.
  return { ...actual, runAgent: vi.fn() };
});

vi.mock('../src/services/auditor.js', () => ({
  recordQuery: vi.fn(async () => undefined),
  auditSummary: vi.fn(async () => ({ queries: 3, lastQuery: new Date('2026-12-20T10:00:00.000Z') }))
}));

// The ingest route answers 202 and hands the work to this service; the test must not
// download a repository, but it does check that the service was handed the record the
// handler just built.
vi.mock('../src/services/ingester.js', () => ({ ingestRepo: vi.fn(async () => undefined) }));

// removeScratchDirectory is a recursive delete: it must never be pointed at a directory
// by a test fixture id. The size constants stay real, because they are data, not I/O.
vi.mock('../src/services/fileReader.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/fileReader.js')>();
  return {
    ...actual,
    readRepoFile: vi.fn(),
    repoDirectory: vi.fn(() => '/tmp/reposense-test'),
    removeScratchDirectory: vi.fn(async () => undefined)
  };
});

const agent = vi.mocked(runAgent);
const audited = vi.mocked(recordQuery);

function findRepo(returns: RepoDoc | null): void {
  // Cast: Mongoose types findById as a Query; queryDouble is the awaitable-and-chainable shape
  // a Query actually has, so a `.select('+lastError')` in the controller does not blow up here.
  vi.spyOn(Repo, 'findById').mockImplementation((() => queryDouble(returns)) as unknown as typeof Repo.findById);
}

function findRepos(returns: readonly Record<string, unknown>[]): void {
  vi.spyOn(Repo, 'find').mockImplementation((() => queryDouble(returns)) as unknown as typeof Repo.find);
}

function findNoPendingIngest(): void {
  vi.spyOn(Repo, 'findOne').mockImplementation((() => queryDouble(null)) as unknown as typeof Repo.findOne);
}

/** A document can be built without a database; only save() talks to the server. */
function savingRepo(): void {
  vi.spyOn(Repo.prototype, 'save').mockImplementation(function (this: RepoDoc) {
    return Promise.resolve(this);
  } as unknown as typeof Repo.prototype.save);
}

/**
 * Make `save()` fail the way MongoDB fails it. `code` is the only field the code reads
 * (`isDuplicateKeyError`), so the fixture carries a real 11000 and nothing invented.
 */
function saveRejects(error: unknown): void {
  vi.spyOn(Repo.prototype, 'save').mockImplementation(() => Promise.reject(error) as unknown as ReturnType<typeof Repo.prototype.save>);
}

beforeEach(() => {
  // restoreAllMocks, not clearAllMocks: a leftover findById implementation from an
  // earlier test would answer the next test's lookup before it could set its own.
  vi.restoreAllMocks();
  agent.mockResolvedValue(answered);
  audited.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the app answers without the outside world', () => {
  it('reports liveness and the real database state', async () => {
    const response = await http().get('/api/health').expect('x-request-id', /.+/).expect(200);
    expect(response.body).toMatchObject({ status: 'ok', service: 'reposense-server', database: 'disconnected' });
  });

  it('answers readiness with 503 while the database is down, liveness still 200', async () => {
    // The two probes must disagree here: /health must stay 200 (restarting the process
    // cannot fix Atlas), /readyz must go red so a load balancer stops sending users to an
    // instance that can only produce 500s. 503, not 500 - a 500 reads as a bug and can
    // trigger a restart loop instead of a traffic pause.
    const ready = await http().get('/api/readyz').expect(503);
    expect(ready.body).toEqual({ ready: false, database: 'disconnected' });
    await http().get('/api/health').expect(200);
  });

  it('sets security headers and never advertises the framework (R10, R12)', async () => {
    const response = await http().get('/api/health');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-security-policy']).toContain('default-src');
    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('answers the dev client origin and refuses every other origin (R10)', async () => {
    const allowed = await http().get('/api/health').set('Origin', 'http://localhost:5173');
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:5173');

    const refused = await http().get('/api/health').set('Origin', 'https://evil.com');
    expect(refused.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('refuses an unknown API route with a generic 404', async () => {
    const response = await http().get('/api/repos-inner').expect(404);
    expect(response.body).toEqual({ error: 'Resource not found.', code: 'NOT_FOUND' });
  });
});

describe('request validation at the boundary (R12)', () => {
  it.each([
    ['nothing', {}],
    ['only a question', { question: 'where is auth handled?' }],
    ['a non-hex repoId', { repoId: 'not-an-object-id', question: 'where is auth handled?' }],
    ['a 23-character repoId', { repoId: 'a'.repeat(23), question: 'where is auth handled?' }],
    ['a question that is not a question', { repoId: String(id), question: 'hi' }],
    ['a 1001-character question', { repoId: String(id), question: 'q'.repeat(1_001) }]
  ])('rejects a body with %s', async (_label, body) => {
    const response = await http().post('/api/chat').send(body).expect(400);
    expect(response.body.code).toBe('INVALID_REQUEST');
    expect(response.body.details?.length).toBeGreaterThan(0);
  });

  it('names the offending field so the client can fix it', async () => {
    const response = await http().post('/api/chat').send({ repoId: String(id) }).expect(400);
    expect(JSON.stringify(response.body.details)).toContain('body.question');
  });

  it('rejects a malformed JSON body instead of echoing the parser error', async () => {
    const response = await http().post('/api/chat').set('Content-Type', 'application/json').send('{"repoId": ').expect(400);
    expect(response.body).toEqual({ error: 'Request body must be valid JSON.', code: 'INVALID_JSON' });
  });

  it('refuses a body over the 1 MB cap with 413, not 400 (R12)', async () => {
    const response = await http()
      .post('/api/chat')
      .send({ repoId: String(id), question: 'q'.repeat(1_100_000) })
      .expect(413);
    expect(response.body.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('turns a Mongo operator key into an ordinary key, so it cannot inject a query (R12)', async () => {
    const response = await http()
      .post('/api/chat')
      .set('Content-Type', 'application/json')
      .send('{"repoId":{"$ne":null},"question":{"$gt":""}}')
      .expect(400);
    expect(response.body.code).toBe('INVALID_REQUEST');
    expect(JSON.stringify(response.body.details)).toContain('body.repoId');
  });

  it('validates the :id parameter before touching the database', async () => {
    const response = await http().delete('/api/repos/not-an-objectid').expect(400);
    expect(response.body.code).toBe('INVALID_REQUEST');
  });

  it('refuses a repository URL that is not exactly github.com/owner/repo (R10)', async () => {
    const response = await http().post('/api/repos/ingest').send({ url: 'https://github.com.evil.com/a/b' }).expect(400);
    expect(response.body.code).toBe('UNSAFE_INPUT');
  });
});

describe('POST /api/chat (R5, R6, R7, R9)', () => {
  it('returns the answer with its citations, tools and meta (R6)', async () => {
    findRepo(readyRepo);
    const response = await http().post('/api/chat').send({ repoId: String(id), question: 'where is auth handled?' }).expect(200);

    expect(response.body).toMatchObject({
      answer: answered.answer,
      sources: [{ filePath: 'src/auth.ts', startLine: 4, endLine: 16, snippet: answered.sources[0]?.snippet, score: 0.913 }],
      toolsUsed: ['semantic_search'],
      meta: { model: ANSWER_MODEL, outcome: 'answered', iterations: 2, tokenCount: 1_240, aiGenerated: true }
    });
    expect(response.body.meta.aiGeneratedLabel).toMatch(/AI-generated/);
    expect(response.body.meta.responseTimeMs).toBeGreaterThanOrEqual(0);
  });

  it('never returns an embedding vector, whatever the agent looked at (R4)', async () => {
    findRepo(readyRepo);
    agent.mockResolvedValueOnce({ ...answered, sources: [{ ...answered.sources[0]!, filePath: 'a.ts' }] });
    const response = await http().post('/api/chat').send({ repoId: String(id), question: 'what is in a.ts?' });
    const body = JSON.stringify(response.body);
    expect(body).not.toContain('embedding');
    expect(Object.keys(response.body.sources[0]).sort()).toEqual(['endLine', 'filePath', 'score', 'snippet', 'startLine']);
  });

  it('passes the refusal through word for word and drops the citations (R9)', async () => {
    findRepo(readyRepo);
    const { refusalText } = await import('../src/controllers/chatController.js');
    agent.mockResolvedValueOnce({ answer: refusalText, sources: [], toolsUsed: ['semantic_search'], iterations: 1, tokenCount: 500, outcome: 'insufficient_context' });

    const response = await http().post('/api/chat').send({ repoId: String(id), question: 'does it support graphql?' }).expect(200);
    expect(response.body.answer).toBe("I don't have enough context in this repository to answer that.");
    expect(response.body.sources).toEqual([]);
    expect(response.body.meta.outcome).toBe('insufficient_context');
  });

  it('audits the successful query with the agent’s numbers (R7)', async () => {
    findRepo(readyRepo);
    await http().post('/api/chat').send({ repoId: String(id), question: 'where is auth handled?' });
    expect(audited).toHaveBeenCalledWith(
      expect.objectContaining({ repoId: id, repoName: 'octocat/Hello-World', toolsUsed: ['semantic_search'], tokenCount: 1_240, outcome: 'answered' })
    );
  });

  it('404s an unknown repository without saying whether it exists at all', async () => {
    findRepo(null);
    const response = await http().post('/api/chat').send({ repoId: String(id), question: 'where is auth handled?' }).expect(404);
    expect(response.body.code).toBe('REPO_NOT_FOUND');
    expect(agent).not.toHaveBeenCalled();
  });

  it('400s a repository that is still being indexed', async () => {
    findRepo({ ...readyRepo, status: 'indexing' } as unknown as RepoDoc);
    const response = await http().post('/api/chat').send({ repoId: String(id), question: 'where is auth handled?' }).expect(400);
    expect(response.body.code).toBe('REPO_NOT_READY');
    expect(response.body.error).toContain('indexing');
  });

  it('answers a model failure with a generic 500 and no internals (R10)', async () => {
    findRepo(readyRepo);
    agent.mockRejectedValueOnce(new Error('MongoServerSelectionError: connect EHOSTUNREACH 52.10.1.1:27017 at Object.<anonymous>'));

    const response = await http().post('/api/chat').send({ repoId: String(id), question: 'where is auth handled?' }).expect(500);
    const body = JSON.stringify(response.body);
    expect(response.body).toEqual({ error: 'Internal server error.', code: 'INTERNAL_ERROR' });
    for (const leak of ['EHOSTUNREACH', 'Mongo', 'at Object', '52.10']) expect(body).not.toContain(leak);
  });

  it('still audits a query that failed', async () => {
    findRepo(readyRepo);
    agent.mockRejectedValueOnce(new Error('provider exploded'));
    await http().post('/api/chat').send({ repoId: String(id), question: 'where is auth handled?' }).expect(500);
    expect(audited).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'error', tokenCount: 0, toolsUsed: [] }));
  });
});

describe('the repository endpoints', () => {
  it('lists repositories by id so the client never guesses a _id field', async () => {
    findRepos([{ _id: id, name: 'octocat/Hello-World', status: 'ready' }]);
    const response = await http().get('/api/repos').expect(200);
    expect(response.body.repos[0]).toMatchObject({ id: String(id), status: 'ready' });
  });

  it('reports status together with the audit summary', async () => {
    findRepo(readyRepo);
    const response = await http().get(`/api/repos/${String(id)}`).expect(200);
    expect(response.body.repo).toMatchObject({ id: String(id), name: 'octocat/Hello-World', status: 'ready', chunkCount: 84 });
    expect(response.body.audit.queries).toBe(3);
    expect(response.body.repo.lastError).toBeUndefined(); // never a field we send, only `error`
  });

  it('sends the stored failure reason instead of a generic one', async () => {
    // Regression for the `select: false` bug: `lastError` is hidden from every query unless
    // asked for, so without `.select('+lastError')` this route showed every failure as the
    // placeholder "Ingestion failed." and nobody could tell 429 from a bad model name.
    findRepo({ workspace, _id: id, name: 'octocat/Hello-World', status: 'failed', lastError: 'Embedding failed while indexing: the provider answered HTTP 502' } as unknown as RepoDoc);
    const response = await http().get(`/api/repos/${String(id)}`).expect(200);
    expect(response.body.repo.error).toContain('HTTP 502');
    expect(response.body.repo.lastError).toBeUndefined();
  });

  it('404s a repository id that matches nothing', async () => {
    findRepo(null);
    await http().get(`/api/repos/${String(id)}`).expect(404);
  });

  it('refuses to ingest a URL that is not a public GitHub repository (R10)', async () => {
    findRepos([]);
    const response = await http().post('/api/repos/ingest').send({ url: 'https://evil.com/octocat/Hello-World' }).expect(400);
    expect(response.body.code).toBe('UNSAFE_INPUT');
  });

  it('answers the duplicate-key race with the same 400 as its own pre-check, not a 500', async () => {
    // The handler checks for a pending ingest and *then* saves; two requests for one URL
    // can both pass the check, and the unique index on {url, status:'pending'} is what
    // actually stops the second. So the loser arrives here as E11000. The point of the
    // index is to protect users, which only holds if it returns the documented answer
    // instead of a 500 the user cannot act on - and no second pipeline may start.
    findNoPendingIngest();
    saveRejects(Object.assign(new Error('E11000: duplicate key error'), { code: 11000, keyPattern: { url: 1, status: 1 } }));

    const response = await http().post('/api/repos/ingest').send({ url: 'https://github.com/octocat/Hello-World' }).expect(400);
    expect(response.body.code).toBe('ALREADY_INGESTING');
    expect(response.body.error).toContain('already being ingested');
    expect(vi.mocked(ingestRepo)).not.toHaveBeenCalled();
  });

  it('does not stretch the duplicate-key rule over a different save failure', async () => {
    // The pair of the test above: a catch that swallows everything would tell the user
    // "already ingesting" when the database is down, and the status would never change.
    findNoPendingIngest();
    saveRejects(Object.assign(new Error('not authorized on reposense'), { code: 13 }));

    const response = await http().post('/api/repos/ingest').send({ url: 'https://github.com/octocat/Hello-World' }).expect(500);
    expect(response.body.code).not.toBe('ALREADY_INGESTING');
    expect(vi.mocked(ingestRepo)).not.toHaveBeenCalled();
  });
});

/**
 * Regression guard for a bug the stubs hid: the validation middleware stores body, params
 * and query as three separate parts, so a controller that destructures the whole map reads
 * `undefined` - and `findById(undefined)` answers "not found" instead of crashing. Checking
 * the status code alone passed; checking *what was looked up* cannot.
 */
describe('handlers query with the values the client named', () => {
  function deletes(chunks: number, auditRows: number): void {
    const result = (deletedCount: number) => async () => ({ acknowledged: true, deletedCount });
    vi.spyOn(CodeChunk, 'deleteMany').mockImplementation(result(chunks) as unknown as typeof CodeChunk.deleteMany);
    vi.spyOn(AuditLog, 'deleteMany').mockImplementation(result(auditRows) as unknown as typeof AuditLog.deleteMany);
  }

  it('looks up the chat repository by the id from the body', async () => {
    findRepo(readyRepo);
    await http().post('/api/chat').send({ repoId: String(id), question: 'where is auth handled?' }).expect(200);
    expect(vi.mocked(Repo.findById)).toHaveBeenCalledWith(String(id));
  });

  it('looks up the status by the :id from the path', async () => {
    findRepo(readyRepo);
    await http().get(`/api/repos/${String(id)}`).expect(200);
    expect(vi.mocked(Repo.findById)).toHaveBeenCalledWith(String(id));
  });

  it('deletes the repository named in the path, with its chunks and audit rows (R11)', async () => {
    findRepo(readyRepo);
    deletes(84, 3);

    const response = await http().delete(`/api/repos/${String(id)}`).expect(200);
    expect(vi.mocked(Repo.findById)).toHaveBeenCalledWith(String(id));
    expect(response.body).toEqual({ deleted: true, chunksRemoved: 84, auditQueriesRemoved: 3 });
  });

  it('ingests a public GitHub URL and hands the saved record to the worker', async () => {
    findNoPendingIngest();
    savingRepo();
    const url = 'https://github.com/octocat/Hello-World';

    const response = await http().post('/api/repos/ingest').send({ url }).expect(202);
    expect(vi.mocked(Repo.findOne)).toHaveBeenCalledWith({ workspace, url, status: 'pending' });
    expect(response.body.repo).toMatchObject({ name: 'octocat/Hello-World', url, status: 'pending' });
    expect(response.body.statusUrl).toBe(`/api/repos/${String(response.body.repo.id)}`);
    expect(vi.mocked(ingestRepo)).toHaveBeenCalledWith(expect.objectContaining({ url, name: 'octocat/Hello-World' }));
  });
});
