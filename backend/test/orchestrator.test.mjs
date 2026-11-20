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
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requestJson, startIsolatedBackend } from './orchestratorHarness.mjs';
import { validateOrchestratorRun } from '../../validation/orchestratorContract.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const fixture = rel => JSON.parse(readFileSync(join(root, rel), 'utf8'));
const MIXED_LEDGER_ID = 'L0120';
// The original mixed case plus the four added at the end of the batch.
const ALL_MIXED_LEDGER_IDS = [MIXED_LEDGER_ID, 'L0201', 'L0202', 'L0203', 'L0204'];
const E2E_ENABLED = process.env.ROOTSHIFT_ORCHESTRATOR_E2E === '1';

// A reliable, static preflight that does NOT call any API or modify a database.
test('preflight: synthetic ground truth contains five mixed exceptions out of 204', () => {
  const ledger = fixture('rootshift-data/input/internal_ledger.json');
  const settlements = fixture('rootshift-data/input/settlement_records.json');
  const answerKey = fixture('rootshift-data/evaluation/answer_key.json');
  const summary = fixture('rootshift-data/evaluation/validation_summary.json');

  assert.equal(ledger.length, 204);
  assert.equal(answerKey.length, 204);
  assert.equal(summary.scenarios.mixed_reference_amount, 5);
  assert.equal(summary.initial_exact_matches, 119);
  assert.equal(summary.final_unresolved, 29);

  const tagged = answerKey.filter(x => x.scenario === 'mixed_reference_amount');
  // The original mixed case, plus four added at the end of the batch.
  assert.deepEqual(tagged.map(x => x.ledger_id), [MIXED_LEDGER_ID, 'L0201', 'L0202', 'L0203', 'L0204']);
  for (const one of tagged) {
    assert.deepEqual([...one.expected_specialists].sort(), ['amount', 'reference']);
    assert.equal(one.expected_risk_level, 'high');
    assert.equal(one.expected_match_id, null);
  }

  // A real mixed case changes both the reference AND the amount.
  const l = ledger.find(x => x.ledger_id === MIXED_LEDGER_ID);
  const s = settlements.find(x => x.settlement_id === 'S0120');
  assert.ok(l && s, 'both sides of the mixed transaction must exist');
  assert.equal(s.reference, 'OCBC-' + l.reference);
  assert.notEqual(s.amount_minor, l.amount_minor);
  assert.equal(s.currency, l.currency);
});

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
      assert.equal(before.body.total_ledger_transactions, 204);
      assert.equal(before.body.exact_matches_reconciled, 119);
      assert.equal(before.body.exceptions_detected, 85);

      const casesBefore = await api('/api/cases');
      assert.equal(casesBefore.status, 200);
      assert.ok(Array.isArray(casesBefore.body.cases));
      assert.equal(casesBefore.body.cases.length, 85);
      const mixedBefore = casesBefore.body.cases.filter(c => c.ledger_reference === 'TRX38304646');
      assert.equal(mixedBefore.length, 1, 'mixed transaction must create exactly ONE case');
      const mixedCaseId = mixedBefore[0].case_id;

      // POST deliberately starts an isolated synthetic morning run.
      // `use_qwen=false` exercises rule-based fallback without Qwen credentials.
      const runPath = process.env.ROOTSHIFT_ORCHESTRATOR_PATH || '/api/orchestrator/run';
      const post = await api(runPath + '?use_qwen=false', { method: 'POST', body: {} });
      assert.equal(post.status, 200,
        `POST ${runPath} unavailable or failed; endpoint may not have landed. Response: ${JSON.stringify(post.body)}`);

      await t.test('POST response matches the complete 204-payment contract', () => {
        const result = validateOrchestratorRun(post.body, {
          expectedTotal: 204,
          expectedCaseCount: 85,
          mixedLedgerId: ALL_MIXED_LEDGER_IDS,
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
          expectedTotal: 204,
          expectedCaseCount: 85,
          mixedLedgerId: ALL_MIXED_LEDGER_IDS,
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
