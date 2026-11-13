/**
 * ROOTSHIFT — Yun Fei: Orchestrator Desk integration acceptance tests.
 *
 * IMPORTANT:
 * 1. The offline dataset assertion runs now.
 * 2. The real HTTP/DB check is OPT-IN until Peiling's API is merged.
 * 3. Real checks launch an ISOLATED backend and throwaway SQLite database.
 * 4. Qwen is disabled via ?use_qwen=false, but the FastAPI service may still
 *    need to be running on port 8001 for the backend to request rule fallback.
 * 5. This file does NOT implement, mock or modify the orchestrator endpoint.
 *
 * Run from repository root (PowerShell):
 *   node --test backend/test/orchestrator.test.mjs
 *
 * After the API is integrated and Python AI service is running:
 *   $env:ROOTSHIFT_ORCHESTRATOR_E2E = '1'
 *   node --test backend/test/orchestrator.test.mjs
 *   Remove-Item Env:ROOTSHIFT_ORCHESTRATOR_E2E
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { validateOrchestratorRun } from '../../validation/orchestratorContract.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const fixture = rel => JSON.parse(readFileSync(join(root, rel), 'utf8'));
const MIXED_LEDGER_ID = 'L0120';
const E2E_ENABLED = process.env.ROOTSHIFT_ORCHESTRATOR_E2E === '1';

// A reliable, static preflight that does NOT call any API or modify a database.
test('preflight: synthetic ground truth contains one mixed exception out of 200', () => {
  const ledger = fixture('rootshift-data/input/internal_ledger.json');
  const settlements = fixture('rootshift-data/input/settlement_records.json');
  const answerKey = fixture('rootshift-data/evaluation/answer_key.json');
  const summary = fixture('rootshift-data/evaluation/validation_summary.json');

  assert.equal(ledger.length, 200);
  assert.equal(answerKey.length, 200);
  assert.equal(summary.scenarios.mixed_reference_amount, 1);
  assert.equal(summary.initial_exact_matches, 119);
  assert.equal(summary.final_unresolved, 25);

  const tagged = answerKey.filter(x => x.scenario === 'mixed_reference_amount');
  assert.equal(tagged.length, 1);
  assert.equal(tagged[0].ledger_id, MIXED_LEDGER_ID);
  assert.deepEqual([...tagged[0].expected_specialists].sort(), ['amount', 'reference']);
  assert.equal(tagged[0].expected_risk_level, 'high');
  assert.equal(tagged[0].expected_match_id, null);

  // A real mixed case changes both the reference AND the amount.
  const l = ledger.find(x => x.ledger_id === MIXED_LEDGER_ID);
  const s = settlements.find(x => x.settlement_id === 'S0120');
  assert.ok(l && s, 'both sides of the mixed transaction must exist');
  assert.equal(s.reference, 'OCBC-' + l.reference);
  assert.notEqual(s.amount_minor, l.amount_minor);
  assert.equal(s.currency, l.currency);
});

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
async function requestJson(url, { method = 'GET', body } = {}) {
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
async function startIsolatedBackend() {
  const tempDir = mkdtempSync(join(tmpdir(), 'rootshift-orchestrator-e2e-'));
  const port = await findFreePort();
  const base = `http://127.0.0.1:${port}`;
  const app = join(root, 'backend', 'app.js');
  const child = spawn(process.execPath, [app], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      ROOTSHIFT_DB_PATH: join(tempDir, 'demo-test.db'),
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
    return { base, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

/**
 * A TRUE end-to-end check. Skipping by default is intentional: the team has
 * not yet confirmed that Peiling's route is available on the shared branch.
 */
test('live: Orchestrator Desk API, two-way handoffs and high-risk safety',
  { skip: !E2E_ENABLED && 'Waiting for /api/orchestrator/run integration; set ROOTSHIFT_ORCHESTRATOR_E2E=1' },
  async t => {
    const { base, stop } = await startIsolatedBackend();
    const api = (path, options) => requestJson(base + path, options);
    try {
      const before = await api('/api/metrics');
      assert.equal(before.status, 200);
      assert.equal(before.body.total_ledger_transactions, 200);
      assert.equal(before.body.exact_matches_reconciled, 119);
      assert.equal(before.body.exceptions_detected, 81);

      const casesBefore = await api('/api/cases');
      assert.equal(casesBefore.status, 200);
      assert.ok(Array.isArray(casesBefore.body.cases));
      assert.equal(casesBefore.body.cases.length, 81);
      const mixedBefore = casesBefore.body.cases.filter(c => c.ledger_reference === 'TRX38304646');
      assert.equal(mixedBefore.length, 1, 'mixed transaction must create exactly ONE case');
      const mixedCaseId = mixedBefore[0].case_id;

      // POST deliberately starts an isolated synthetic morning run.
      // `use_qwen=false` exercises rule-based fallback without Qwen credentials.
      const runPath = process.env.ROOTSHIFT_ORCHESTRATOR_PATH || '/api/orchestrator/run';
      const post = await api(runPath + '?use_qwen=false', { method: 'POST', body: {} });
      assert.equal(post.status, 200,
        `POST ${runPath} unavailable or failed; endpoint may not have landed. Response: ${JSON.stringify(post.body)}`);

      await t.test('POST response matches the complete 200-payment contract', () => {
        const result = validateOrchestratorRun(post.body, {
          expectedTotal: 200,
          expectedCaseCount: 81,
          mixedLedgerId: MIXED_LEDGER_ID,
        });
        assert.equal(result.ok, true, result.errors.join('\n'));
      });

      await t.test('mixed transaction has two returning specialists, one case', () => {
        const mixed = post.body.cases.filter(c => c.ledger_id === MIXED_LEDGER_ID);
        assert.equal(mixed.length, 1);
        const handoffs = mixed[0].handoffs;
        const outgoing = handoffs.filter(h => h.from === 'orchestrator' && ['reference', 'amount'].includes(h.to));
        const returning = handoffs.filter(h => ['reference', 'amount'].includes(h.from) && h.to === 'orchestrator');
        assert.deepEqual(outgoing.map(h => h.to).sort(), ['amount', 'reference']);
        assert.deepEqual(returning.map(h => h.from).sort(), ['amount', 'reference']);
        assert.equal(mixed[0].risk.level, 'high');
        assert.equal(mixed[0].outcome, 'needs_person');
      });

      await t.test('GET re-reads the same run rather than generating a new one', async () => {
        const get = await api(runPath);
        assert.equal(get.status, 200, JSON.stringify(get.body));
        const valid = validateOrchestratorRun(get.body, {
          expectedTotal: 200,
          expectedCaseCount: 81,
          mixedLedgerId: MIXED_LEDGER_ID,
        });
        assert.equal(valid.ok, true, valid.errors.join('\n'));
        assert.deepEqual(get.body.summary, post.body.summary);
        assert.deepEqual(
          get.body.cases.map(c => c.case_id).sort(),
          post.body.cases.map(c => c.case_id).sort(),
        );
      });

      await t.test('agent findings do not silently resolve the high-risk payment', async () => {
        const after = await api('/api/cases/' + encodeURIComponent(mixedCaseId));
        assert.equal(after.status, 200, JSON.stringify(after.body));
        assert.notEqual(after.body.status, 'Resolved');
        assert.equal(after.body.ledger?.reference, 'TRX38304646');
        assert.equal(after.body.ledger?.amount_minor, 465633);
        const candidates = after.body.related_settlements || [];
        const mixedSettlement = candidates.find(s => s.reference === 'OCBC-TRX38304646');
        assert.ok(mixedSettlement, 'expected original settlement evidence to remain visible');
        assert.equal(mixedSettlement.amount_minor, 470633);
      });

      await t.test('mixed case audit remains accessible', async () => {
        const audit = await api('/api/cases/' + encodeURIComponent(mixedCaseId) + '/audit');
        assert.equal(audit.status, 200);
        assert.ok(Array.isArray(audit.body.audit_events));
        assert.ok(audit.body.audit_events.length >= 1);
      });
    } finally {
      await stop();
    }
  });
