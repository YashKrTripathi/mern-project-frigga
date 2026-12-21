import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const config = parseEnv(readFileSync('server/.env', 'utf8'));
for (const key of ['MONGODB_URI', 'OPENAI_API_KEY', 'GITHUB_CLIENT_ID', 'GITHUB_APP_SLUG']) {
  if (!config[key]) throw new Error('Missing ' + key + ' in server/.env');
}

const files = [
  '.dockerignore',
  'docker-compose.yml',
  'compose.tunnel.yaml',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'client/Dockerfile',
  'client/package.json',
  'client/tsconfig.json',
  'client/vite.config.ts',
  'client/index.html',
  'client/postcss.config.js',
  'client/tailwind.config.js',
  'client/nginx.conf',
  'client/src',
  'server/Dockerfile',
  'server/package.json',
  'server/tsconfig.json',
  'server/src',
  'server/.env'
];
const pack = spawnSync('tar', ['-czf', '-', ...files], { maxBuffer: 16 * 1024 * 1024 });
if (pack.status !== 0) throw pack.error || new Error(pack.stderr.toString());
const inspect = spawnSync('tar', ['-tzf', '-'], { input: pack.stdout, encoding: 'utf8' });
if (
  inspect.status !== 0 ||
  inspect.stdout
    .split('\n')
    .some(
      (name) =>
        name.trim() !== 'server/.env' &&
        /(?:^|\/)(?:\.env|\.git|node_modules)|\.(pem|key)$/i.test(name.trim())
    )
)
  throw new Error('Unexpected archive contents. Check source directories.');

const resume = process.argv.includes('--resume');
const command = String.raw`
set -eu
umask 077
command -v docker >/dev/null || { echo "Docker is missing on CRM."; exit 1; }
docker compose version >&2
docker info >/dev/null || { echo "CRM login needs access to the Docker daemon."; exit 1; }
mkdir -p "$HOME/reposense-demo"
cd "$HOME/reposense-demo"
chmod 700 .
${resume ? 'test -s server/.env && test -s compose.tunnel.yaml || exit 1' : 'tar -xzf -'}
chmod 600 server/.env
compose() {
  docker compose -p reposense-demo --env-file server/.env -f docker-compose.yml -f compose.tunnel.yaml "$@"
}
compose config --quiet
compose up -d ${resume ? '--no-build' : '--build'} --wait --wait-timeout 180 client >&2 || {
  compose ps
  compose logs --no-color --tail 30 server 2>&1 | grep -Eo 'MongooseServerSelectionError|MongoDB connected|MongoDB connection attempt failed|Invalid environment configuration|ERR_MODULE_NOT_FOUND|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|Authentication failed|startup failed' | sort | uniq -c
  echo "Check Atlas access for the outbound IPv4 address of the CRM server."
  exit 1
}
compose exec -T client wget -qO- http://127.0.0.1/api/readyz
echo
compose up -d --no-deps tunnel
for n in $(seq 1 45); do
  url=$(compose logs --no-color tunnel 2>&1 | grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' | tail -1)
  if [ -n "$url" ]; then
    echo "RepoSense demo $url"
    exit 0
  fi
  sleep 2
done
echo "Cloudflare did not issue a URL. Check tunnel logs."
exit 1
`.replaceAll('\r', '');

if (process.argv.includes('--check')) {
  const result = spawnSync(
    'docker',
    [
      'compose',
      '--env-file',
      'server/.env',
      '-f',
      'docker-compose.yml',
      '-f',
      'compose.tunnel.yaml',
      'config',
      '--format',
      'json'
    ],
    { encoding: 'utf8' }
  );
  if (result.status !== 0) throw new Error('Docker Compose validation failed');
  const { services } = JSON.parse(result.stdout);
  if (Object.values(services).some((service) => service.ports?.length))
    throw new Error('Unexpected host port');
  for (const key of ['MONGODB_URI', 'OPENAI_API_KEY', 'GITHUB_CLIENT_ID', 'GITHUB_APP_SLUG']) {
    if (services.server.environment[key] !== config[key]) throw new Error('Compose value differs for ' + key);
  }
  console.log('Package, environment and private Docker network checked. No upload.');
} else {
  const host = process.env.CRM_SSH_TARGET || config.CRM_SSH_TARGET;
  if (!host || !/^[a-zA-Z0-9_][\w.-]*@[a-zA-Z0-9][\w.-]*$/.test(host)) {
    throw new Error('Set CRM_SSH_TARGET to user@host before deploying.');
  }
  console.log(
    resume
      ? 'Resuming the CRM deployment without uploading or rebuilding.'
      : 'Deploying RepoSense and server/.env to the configured CRM host over SSH.'
  );
  const result = spawnSync(
    'ssh',
    ['-T', '-o', 'StrictHostKeyChecking=yes', '-o', 'ServerAliveInterval=20', host, command],
    {
      input: resume ? Buffer.alloc(0) : pack.stdout,
      stdio: ['pipe', 'pipe', 'inherit'],
      maxBuffer: 8 * 1024 * 1024
    }
  );
  if (result.error) throw result.error;
  const output = result.stdout.toString();
  console.log(output);
  if (result.status !== 0) process.exit(result.status || 1);
  const url = output.match(/RepoSense demo (https:\/\/[a-z0-9-]+\.trycloudflare\.com)/)?.[1];
  if (!url) throw new Error('Missing tunnel address');
  for (let n = 0; n < 30; n++) {
    try {
      const response = await fetch(url + '/api/readyz', {
        redirect: 'error',
        signal: AbortSignal.timeout(5000)
      });
      if (response.ok && (await response.json()).ready === true) {
        console.log('Public API ready. Open ' + url);
        process.exit(0);
      }
    } catch {
      /* DNS propagation can take several seconds. */
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  throw new Error('The tunnel URL was issued but external readiness could not be verified.');
}
