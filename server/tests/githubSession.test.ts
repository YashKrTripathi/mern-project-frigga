import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Types } from 'mongoose';
import { queryDouble } from './queryDouble.js';

process.env.GITHUB_CLIENT_ID = 'test';
process.env.GITHUB_APP_SLUG = 'test-app';
process.env.INGEST_RATE_LIMIT_MAX = '50';
process.env.CHAT_RATE_LIMIT_MAX = '50';
const { createApp } = await import('../src/app.js');
const { Repo } = await import('../src/models/Repo.js');
const { authorizedArchive } = await import('../src/routes/github.js');
const app = createApp();
const id = String(new Types.ObjectId());
const name = 'team/private';
const token = 'test-user-access';
const repo = { _id: id, name, workspace: 'github:42', githubId: 11, status: 'ready' };
const ask = { question: 'Where is the main function?', repoId: id };
const mockRepo = () =>
  vi.spyOn(Repo, 'findById').mockImplementation((() => queryDouble(repo)) as unknown as typeof Repo.findById);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('workspace isolation', () => {
  it('blocks guests from private status, chat, deletion and private indexing', async () => {
    mockRepo();
    const visitor = request.agent(app);
    await visitor.get('/api/repos/' + id).expect(404);
    await visitor.post('/api/chat').send(ask).expect(404);
    await visitor.delete('/api/repos/' + id).expect(404);
    await visitor
      .post('/api/repos/ingest')
      .send({ url: 'https://github.com/' + name, githubId: 11 })
      .expect(403);
    await visitor.get('/api/github/repositories').expect(403);
  });

  it('scopes the library to a different owner per browser', async () => {
    const find = vi
      .spyOn(Repo, 'find')
      .mockImplementation((() => queryDouble([])) as unknown as typeof Repo.find);
    const first = request.agent(app);
    await first.get('/api/repos').expect(200);
    await first.get('/api/repos').expect(200);
    await request(app).get('/api/repos').expect(200);
    expect(find.mock.calls[0]?.[0]).toEqual({ workspace: expect.stringMatching(/^guest:/) });
    expect(find.mock.calls[0]).toEqual(find.mock.calls[1]);
    expect(find.mock.calls[0]).not.toEqual(find.mock.calls[2]);
  });

  it('rejects cross-site writes', async () => {
    await request(app).post('/api/github/start').set('Origin', 'https://other.example').expect(403);
  });

  it('keeps device secrets server-side, lists installations, denies revoked access and logs out', async () => {
    const visitor = request.agent(app);
    mockRepo();
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const github = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ device_code: 'secret', user_code: 'ABCD', interval: 5, expires_in: 900 })
      )
      .mockResolvedValueOnce(Response.json({ access_token: token }))
      .mockResolvedValueOnce(Response.json({ id: 42, login: 'tester' }))
      .mockResolvedValueOnce(Response.json({ installations: [{ id: 77 }] }))
      .mockResolvedValueOnce(Response.json({ repositories: [{ id: 11, full_name: name, private: true }] }))
      .mockResolvedValueOnce(Response.json({ id: 11 }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    vi.stubGlobal('fetch', github);
    const start = await visitor.post('/api/github/start').expect(200);
    expect(start.body).toEqual({ code: 'ABCD', interval: 5000 });
    expect(start.headers['set-cookie'][0]).toContain('HttpOnly');
    await visitor.post('/api/github/poll').expect(200);
    expect(github).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(now + 6000);
    const poll = await visitor.post('/api/github/poll').expect(200);
    expect(poll.body).toEqual({ ok: true });
    expect(poll.headers['set-cookie'][0]).not.toBe(start.headers['set-cookie'][0]);
    await visitor.get('/api/github/session').expect(200, { login: 'tester', app: 'test-app' });
    const result = await visitor.get('/api/github/repositories').expect(200);
    expect(result.body.repos[0].full_name).toEqual(name);
    await visitor.post('/api/chat').send(ask).expect(403);
    expect(github).toHaveBeenCalledTimes(7);
    await visitor.post('/api/github/logout').expect(200);
    await visitor.get('/api/github/repositories').expect(403);
  });

  it('never forwards the user token to a signed download URL', async () => {
    const github = vi
      .fn()
      .mockResolvedValueOnce(Response.redirect('https://codeload.github.com/team/private/zip?token=test'))
      .mockResolvedValueOnce(new Response('archive'));
    vi.stubGlobal('fetch', github);
    await authorizedArchive(token, 11)('ignored');
    expect(github.mock.calls[0]?.[1].headers.Authorization).toBe('Bearer ' + token);
    expect(github.mock.calls[1]?.[1].headers).toBeUndefined();
  });

  it('rejects redirects outside the GitHub download host', async () => {
    const github = vi.fn().mockResolvedValue(Response.redirect('https://example.org/'));
    vi.stubGlobal('fetch', github);
    await expect(authorizedArchive(token, 11)('ignored')).rejects.toMatchObject({ statusCode: 403 });
    expect(github).toHaveBeenCalledTimes(1);
  });
});
