// Test helper: run the real backend on a throwaway database and a random port,
// and call it over HTTP the way the frontend does.

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function startBackend() {
  const port = 3000 + Math.floor(Math.random() * 900) + 100;
  const dir = mkdtempSync(join(tmpdir(), 'rootshift-test-'));
  const server = spawn(process.execPath, [fileURLToPath(new URL('../app.js', import.meta.url))], {
    env: { ...process.env, PORT: String(port), ROOTSHIFT_DB_PATH: join(dir, 'test.db') },
    stdio: 'ignore',
  });

  const api = async (path, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };

  const stop = async () => {
    server.kill();
    await new Promise(r => server.once('exit', r));
    rmSync(dir, { recursive: true, force: true });
  };

  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/`)).ok) {
        await api('/demo/reset', {});
        return { api, stop };
      }
    } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  await stop();
  throw new Error('Backend did not start');
}
