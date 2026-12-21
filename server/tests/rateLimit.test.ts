import { createHash } from 'node:crypto';
import request from 'supertest';
import { Types } from 'mongoose';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { RepoDoc } from '../src/models/Repo.js';
import { queryDouble } from './queryDouble.js';

/**
 * R5 as a contract, in its own file on purpose.
 *
 * WHY: an express-rate-limit counter lives inside the limiter that made it, so a file
 * that sends forty bodies for validation tests must not share a window with the test
 * that cares about the limit. This file lowers the limits, imports the app afterwards
 * (the limiters are built once, when the module is first loaded), and then tells one
 * short story per limiter - each test consumes the whole window, so they cannot leak
 * into each other.
 */

process.env.CHAT_RATE_LIMIT_MAX = '2';
process.env.INGEST_RATE_LIMIT_MAX = '1';

const { createApp } = await import('../src/app.js');
const { Repo } = await import('../src/models/Repo.js');
const { runAgent } = await import('../src/services/agent.js');

const id = new Types.ObjectId();
const key = 'c'.repeat(64);
const readyRepo = {
  workspace: 'guest:' + createHash('sha256').update(key).digest('hex'),
  _id: id,
  name: 'octocat/Hello-World',
  url: 'https://github.com/octocat/Hello-World',
  status: 'ready'
} as unknown as RepoDoc;

vi.mock('../src/services/agent.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/agent.js')>();
  return { ...actual, runAgent: vi.fn() };
});

vi.mock('../src/services/auditor.js', () => ({
  recordQuery: vi.fn(async () => undefined),
  auditSummary: vi.fn(async () => ({ queries: 0, lastQuery: null }))
}));

const question = { repoId: String(id), question: 'where is auth handled?' };

beforeAll(() => {
  vi.mocked(runAgent).mockResolvedValue({
    answer: 'In src/auth.ts [1]',
    sources: [{ filePath: 'src/auth.ts', startLine: 1, endLine: 10, snippet: 'x', score: 0.8 }],
    toolsUsed: ['semantic_search'],
    iterations: 1,
    tokenCount: 100,
    outcome: 'answered'
  });
  // queryDouble, not a bare async function: /api/repos/:id reads with .select('+lastError'),
  // and a plain promise has no .select - the route would 500 for the wrong reason.
  vi.spyOn(Repo, 'findById').mockImplementation((() => queryDouble(readyRepo)) as unknown as typeof Repo.findById);
});

describe('the chat budget (R5)', () => {
  it('sells two questions, then refuses the third with a retry hint', async () => {
    const app = createApp();

    // A malformed body costs budget too: the limiter runs before validation, which is
    // the only order that stops a spammer from hammering schemas for free.
    await request.agent(app).set('Cookie', 'reposense=' + key).post('/api/chat').send({ repoId: String(id), question: 'x' }).expect(400);
    await request.agent(app).set('Cookie', 'reposense=' + key).post('/api/chat').send(question).expect(200);

    const blocked = await request.agent(app).set('Cookie', 'reposense=' + key).post('/api/chat').send(question).expect(429);
    expect(blocked.body.code).toBe('RATE_LIMITED');
    expect(blocked.body.error).toContain('Chat limit reached (2 requests per 60s)');
    expect(blocked.body.retryAfterSeconds).toBe(60);
    // draft-7 headers, so a client can back off without reading the body.
    expect(blocked.headers.ratelimit).toBeDefined();
    expect(blocked.headers['ratelimit-policy']).toContain('w=60');

    // The refusal is a rate limit, not a broken app: the probe still answers, and the
    // probe never spends the question budget.
    await request.agent(app).set('Cookie', 'reposense=' + key).get('/api/health').expect(200);
    await request.agent(app).set('Cookie', 'reposense=' + key).get('/api/health').expect(200);
    await request.agent(app).set('Cookie', 'reposense=' + key).post('/api/chat').send(question).expect(429);
  });
});

describe('the ingestion budget (R5)', () => {
  it('allows one ingestion attempt per hour and refuses the next', async () => {
    const app = createApp();
    // An unsafe URL: the SSRF gate refuses it before anything touches the database or
    // GitHub, so the only thing being measured here is the limiter.
    await request.agent(app).set('Cookie', 'reposense=' + key).post('/api/repos/ingest').send({ url: 'https://evil.com/a/b' }).expect(400);

    const blocked = await request.agent(app).set('Cookie', 'reposense=' + key).post('/api/repos/ingest').send({ url: 'https://evil.com/a/b' }).expect(429);
    expect(blocked.body.code).toBe('RATE_LIMITED');
    expect(blocked.body.retryAfterSeconds).toBe(3600);
  });

  it('does not limit reading status, which the client polls while ingesting', async () => {
    const app = createApp();
    for (let poll = 0; poll < 6; poll += 1) await request.agent(app).set('Cookie', 'reposense=' + key).get(`/api/repos/${String(id)}`).expect(200);
  });
});
