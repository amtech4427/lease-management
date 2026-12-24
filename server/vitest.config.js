import { existsSync } from 'node:fs';

// Tests create and drop their own databases on the development server (compose.dev.yml).
if (!process.env.TEST_DATABASE_URL && existsSync('../.env')) {
  process.loadEnvFile('../.env');
  process.env.TEST_DATABASE_URL = `postgres://lease:${process.env.DB_PASSWORD}@127.0.0.1:5433/lease`;
}

export default { test: { include: ['test/**/*.test.js', 'src/**/*.test.js'], hookTimeout: 60_000 } };
