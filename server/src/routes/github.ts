import { randomBytes, createHash } from 'node:crypto';
import { Router, type RequestHandler, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { isProduction } from '../config/env.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { HttpError } from '../utils/httpError.js';
import { fetchArchive, type ArchiveFetcher } from '../services/github.js';

type Account = { login: string; token: string; owner: string; expires: number };
type Pending = { device: string; next: number; interval: number; expires: number };
const accounts = new Map<string, Account>();
const pending = new Map<string, Pending>();
const clientId = process.env.GITHUB_CLIENT_ID?.trim();
const slug = process.env.GITHUB_APP_SLUG?.trim();
const cookie = isProduction ? '__Host-reposense' : 'reposense';
const opaque = () => randomBytes(32).toString('hex');
const failed = () =>
  new HttpError(403, 'GITHUB_ACCESS', 'Check repository access in GitHub or sign in again.');
const clean = setInterval(() => {
  for (const store of [accounts, pending]) {
    for (const [key, value] of store) if (value.expires <= Date.now()) store.delete(key);
  }
}, 60000);
clean.unref();

function issue(res: Response) {
  const id = opaque();
  res.cookie(cookie, id, {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'lax',
    path: '/',
    maxAge: 7 * 86400000
  });
  return id;
}

declare global {
  namespace Express {
    interface Request {
      workspace: string;
      sessionKey: string;
      github?: Account;
    }
  }
}

export const workspace: RequestHandler = (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  if (
    req.method !== 'GET' &&
    req.headers.origin &&
    req.headers.origin !== (isProduction ? 'https://' : 'http://') + req.headers.host
  ) {
    next(new HttpError(403, 'ORIGIN', 'Use the same site to submit this request.'));
    return;
  }
  const key = req.headers.cookie
    ?.split(/;\s*/)
    .find((v) => v.startsWith(cookie + '='))
    ?.slice(cookie.length + 1);
  req.sessionKey = key && /^[a-f0-9]{64}$/.test(key) ? key : issue(res);
  const account = accounts.get(req.sessionKey);
  if (account && account.expires > Date.now()) req.github = account;
  req.workspace = req.github?.owner ?? 'guest:' + createHash('sha256').update(req.sessionKey).digest('hex');
  next();
};

async function oauth(path: string, params: Record<string, string>) {
  if (!clientId || !slug)
    throw new HttpError(503, 'CONFIG', 'The server needs a GitHub App client ID and slug.');
  const result = await fetch('https://github.com/login/' + path, {
    method: 'POST',
    body: new URLSearchParams({ client_id: clientId, ...params }),
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(12000)
  });
  if (!result.ok) throw failed();
  return result.json() as Promise<Record<string, string | number>>;
}

async function api(token: string, path: string) {
  const result = await fetch('https://api.github.com' + path, {
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' },
    redirect: 'manual',
    signal: AbortSignal.timeout(12000)
  });
  if (!result.ok && result.status !== 302) throw failed();
  return result;
}

export const githubRouter = Router();
githubRouter.get('/session', (req, res) => {
  res.json({ login: req.github?.login ?? null, app: clientId && slug ? slug : null });
});
githubRouter.post('/logout', (req, res) => {
  accounts.delete(req.sessionKey);
  pending.delete(req.sessionKey);
  issue(res);
  res.json({ ok: true });
});
githubRouter.post(
  '/start',
  rateLimit({ limit: 10, windowMs: 600000 }),
  asyncHandler(async (req, res) => {
    const data = await oauth('device/code', {});
    if (!data.device_code || !data.user_code || pending.size >= 2000) throw failed();
    const interval = (Number(data.interval) || 5) * 1000;
    pending.set(req.sessionKey, {
      device: String(data.device_code),
      next: Date.now() + interval,
      interval,
      expires: Date.now() + Number(data.expires_in) * 1000
    });
    res.json({ code: data.user_code, interval });
  })
);
githubRouter.post(
  '/poll',
  asyncHandler(async (req, res) => {
    const state = pending.get(req.sessionKey);
    if (!state || state.expires <= Date.now()) throw failed();
    if (state.next > Date.now()) {
      res.json({ interval: state.next - Date.now() });
      return;
    }
    state.next = Date.now() + state.interval;
    const data = await oauth('oauth/access_token', {
      device_code: state.device,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
    });
    if (data.error === 'authorization_pending' || data.error === 'slow_down') {
      if (data.error === 'slow_down') state.interval += 5000;
      res.json({ interval: state.interval });
      return;
    }
    if (typeof data.access_token !== 'string') throw failed();
    const token = data.access_token;
    const user = (await (await api(token, '/user')).json()) as { id: number; login: string };
    if (!Number.isSafeInteger(user.id) || pending.get(req.sessionKey) !== state) throw failed();
    pending.delete(req.sessionKey);
    accounts.delete(req.sessionKey);
    accounts.set(issue(res), {
      token,
      login: user.login,
      owner: 'github:' + user.id,
      expires: Date.now() + Math.min(28800, Number(data.expires_in) || 28800) * 1000
    });
    res.json({ ok: true });
  })
);

type Entry = { id: number; full_name: string; private: boolean };
githubRouter.get(
  '/repositories',
  asyncHandler(async (req, res) => {
    if (!req.github) throw failed();
    const { token } = req.github;
    const repos: Entry[] = [];
    for (let page = 1; page <= 10; page++) {
      const { installations } = (await (
        await api(token, '/user/installations?per_page=100&page=' + page)
      ).json()) as { installations: { id: number }[] };
      for (const installation of installations) {
        for (let n = 1; n <= 10; n++) {
          const path = '/user/installations/' + installation.id + '/repositories?per_page=100&page=' + n;
          const { repositories } = (await (await api(token, path)).json()) as { repositories: Entry[] };
          repos.push(
            ...repositories.map(({ id, full_name, private: hidden }) => ({ id, full_name, private: hidden }))
          );
          if (repositories.length < 100) break;
        }
      }
      if (installations.length < 100) break;
    }
    res.json({ repos });
  })
);

// Verify both the immutable repository ID and current Contents permission on each read.
export async function checkAccess(account: Account | undefined, name: string, id: number) {
  if (!account) throw failed();
  const metadata = (await (await api(account.token, '/repos/' + name)).json()) as Entry;
  if (metadata.id !== id) throw failed();
  const check = await api(account.token, '/repositories/' + id + '/branches?per_page=1');
  if (!check.ok) throw failed();
  await check.body?.cancel();
}

export function authorizedArchive(token: string, id: number): ArchiveFetcher {
  return async () => {
    const result = await api(token, '/repositories/' + id + '/zipball');
    const url = new URL(result.headers.get('location') ?? 'about:blank');
    if (result.status !== 302 || url.origin !== 'https://codeload.github.com' || url.username || url.password)
      throw failed();
    // A network error may contain the temporary signed URL. Keep it out of logs.
    const archive = await fetchArchive(url.href).catch((error: unknown) => {
      if (error instanceof HttpError) throw error;
      throw failed();
    });
    if (archive.status !== 200) throw failed();
    return archive;
  };
}
