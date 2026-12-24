import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const start = (env) => spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./src/config.js'); console.log('started')"], {
  cwd: path.resolve(import.meta.dirname, '..'), env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, ...env }, encoding: 'utf8',
});

describe('edition of the installation', () => {
  it('refuses to start a public cloud installation as one for a single client', () => {
    const { status, stderr } = start({ EDITION: 'public-cloud' });
    expect(status).not.toBe(0);
    expect(stderr).toMatch(/compose\.override\.yml/);
  });

  it('starts it with the list of clients, and a private cloud installation without', () => {
    expect(start({ EDITION: 'public-cloud', DIRECTORY_URL: 'postgres://x@localhost/x' }).stdout).toContain('started');
    expect(start({}).stdout).toContain('started');
  });
});
