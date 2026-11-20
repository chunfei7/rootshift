import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';

const root = fileURLToPath(new URL('../../', import.meta.url));

/** Let Windows / the OS assign an available port instead of guessing one. */
function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address.port;
      server.close(err => err ? reject(err) : resolve(port));
    });
  });
}

/** Fetch JSON with a timeout and a useful error if the route doesn't exist. */
export async function requestJson(url, { method = 'GET', body } = {}) {
  const options = {
    method,
    signal: AbortSignal.timeout(25000),
    headers: { Accept: 'application/json' },
  };
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const response = await fetch(url, options);
  const raw = await response.text();
  let data;
  try { data = JSON.parse(raw); }
  catch { throw new Error(`${method} ${url} returned non-JSON (${response.status}): ${raw.slice(0, 200)}`); }
  return { status: response.status, body: data };
}

/**
 * Start the ACTUAL Node.js backend with a throwaway database.
 * Unlike an ordinary demo run, this will not reset or overwrite backend/rootshift.db.
 */
export async function startIsolatedBackend({ aiServiceUrl, env = {} } = {}) {
  const tempDir = mkdtempSync(join(tmpdir(), 'rootshift-orchestrator-e2e-'));
  const port = await findFreePort();
  const base = `http://127.0.0.1:${port}`;
  const app = join(root, 'backend', 'app.js');
  const dbPath = join(tempDir, 'demo-test.db');
  const child = spawn(process.execPath, [app], {
    cwd: root,
    env: {
      ...process.env,
      ROOTSHIFT_MORNING_AI: 'off',
      ...env,
      PORT: String(port),
      ROOTSHIFT_DB_PATH: dbPath,
      ...(aiServiceUrl ? { AI_SERVICE_URL: aiServiceUrl } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  let exitCode = null;
  child.stdout.on('data', part => { logs = (logs + part.toString()).slice(-10000); });
  child.stderr.on('data', part => { logs = (logs + part.toString()).slice(-10000); });
  child.on('exit', code => { exitCode = code; });
  child.on('error', err => { logs += `\nServer process error: ${err.message}`; });

  async function stop() {
    // Attach the exit listener BEFORE killing to avoid an event-loop race.
    if (exitCode === null && child.exitCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve));
      child.kill();
      await Promise.race([exited, pause(3000)]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    rmSync(tempDir, { force: true, recursive: true });
  }

  try {
    let started = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      if (exitCode !== null) break;
      try {
        const health = await fetch(base + '/', { signal: AbortSignal.timeout(400) });
        if (health.ok) { started = true; break; }
      } catch { /* backend may not be listening yet */ }
      await pause(100);
    }
    if (!started) throw new Error(`Backend could not start. Logs:\n${logs}`);

    const reset = await requestJson(base + '/api/demo/reset', { method: 'POST', body: {} });
    assert.equal(reset.status, 200, `Demo reset failed: ${JSON.stringify(reset.body)}`);
    return { base, stop, dbPath };
  } catch (error) {
    await stop();
    throw error;
  }
}
