import { defineConfig } from 'vitest/config';

/**
 * Test configuration.
 *
 * WHY the fake environment is declared here instead of in a .env.test file:
 * `src/config/env.ts` fails the process fast when MONGODB_URI or OPENAI_API_KEY is
 * missing (R5), and every test imports code that imports it. Setting the values in
 * the runner means (a) tests pass on a machine with no .env at all, (b) they cannot
 * accidentally read a real API key, and (c) a missing variable is a code bug, not a
 * CI mystery. dotenv never overwrites a variable that is already set, so a real
 * .env on the developer's laptop cannot leak into the suite either.
 *
 * WHY tiny rate-limit numbers: the 429 path (R5) has to be reachable in a test
 * without firing 31 requests.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // One process per file: the agent/retriever mocks and the rate-limiter counters
    // are module singletons, and isolation keeps them from bleeding across suites.
    pool: 'forks',
    poolOptions: { forks: { singleFork: false } },
    clearMocks: true,
    env: {
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/reposense_test_do_not_use',
      OPENAI_API_KEY: 'test-key-not-a-real-secret-0000000000',
      CLIENT_ORIGIN: 'http://localhost:5173',
      LOG_LEVEL: 'error',
      CHAT_RATE_LIMIT_MAX: '4',
      CHAT_RATE_LIMIT_WINDOW_MS: '60000',
      INGEST_RATE_LIMIT_MAX: '2',
      INGEST_RATE_LIMIT_WINDOW_MS: '3600000',
      INGEST_TMP_DIR: '.reposense-test-tmp',
      READ_FILE_MAX_BYTES: '163840'
    }
  }
});
