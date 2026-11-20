// "Ask Qwen to propose a fix": Qwen may suggest a fix, the tests decide, and a tested fix that
// was already available is never lost to a failed or unreachable Qwen call.
// Run from the repository root: node --test backend/test/qwenFix.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { startBackend } from './server.mjs';

const RULE = 'PREFIX-B-V2';
const NARROW = { prefix: 'OCBC-', source_system: 'SETTLEMENT_B', format_version: '2' };
const BROAD = { prefix: 'OCBC-', source_system: null, format_version: null };

// A stand-in for the Python AI service. reply(body) returns the /suggest-fix answer.
async function fakeAi(reply) {
  const calls = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', part => { raw += part; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (!req.url.startsWith('/suggest-fix')) { res.statusCode = 404; res.end('{"detail":"not found"}'); return; }
      const body = JSON.parse(raw || '{}');
      calls.push(body);
      res.end(JSON.stringify(reply(body, calls.length)));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, close: () => new Promise(r => server.close(r)) };
}

async function backendWith(aiUrl) {
  process.env.AI_SERVICE_URL = aiUrl;
  process.env.ROOTSHIFT_MORNING_AI = 'off';
  return startBackend();
}

const latest = async api => (await api('/orchestrator/workspace')).body.ruleEntries.filter(r => r.rule_id === RULE).at(-1);

test('a fix Qwen suggests replaces the rules fix only after it passes the tests', async () => {
  const ai = await fakeAi(() => ({ rule: NARROW, mode: 'qwen-agent', reason: 'Every example has one extra OCBC-.' }));
  const { api, stop } = await backendWith(ai.url);
  try {
    await api('/orchestrator/prepare', {});
    const before = await latest(api);
    assert.equal(before.proposed_by, 'ROOTSHIFT-RULES');
    assert.equal(before.status, 'TESTED_PASS');

    const r = (await api('/orchestrator/fix', {})).body;
    assert.equal(r.passed, true);
    assert.equal(r.attempts.length, 1);
    assert.equal(r.attempts[0].mode, 'qwen-agent');
    assert.ok(ai.calls[0].examples.length > 0);

    const after = await latest(api);
    assert.equal(after.proposed_by, 'ROOTSHIFT-AGENT');
    assert.equal(after.status, 'TESTED_PASS');
    assert.equal(r.current.version, after.version);
  } finally { await stop(); await ai.close(); }
});

test('when Qwen\'s fix fails its tests, the tested rules fix is kept and can still be approved', async () => {
  const ai = await fakeAi(() => ({ rule: BROAD, mode: 'qwen-agent', reason: 'Ignore OCBC- everywhere.' }));
  const { api, stop } = await backendWith(ai.url);
  try {
    await api('/orchestrator/prepare', {});
    const r = (await api('/orchestrator/fix', {})).body;
    assert.equal(r.passed, false);
    assert.equal(r.kept, true);
    assert.ok(r.attempts.length >= 1);
    assert.equal(r.attempts[0].passed, false);
    assert.ok(r.attempts[0].challenges.failed.length > 0);

    const after = await latest(api);
    assert.equal(after.proposed_by, 'ROOTSHIFT-RULES');
    assert.equal(after.status, 'TESTED_PASS');
    assert.equal(after.rule.source_system, 'SETTLEMENT_B');

    const approved = await api(`/validation/rules/${RULE}/approve`, { approver: 'DEMO-APPROVER', reason: 'Tests passed.' });
    assert.equal(approved.status, 200);
  } finally { await stop(); await ai.close(); }
});

test('when the AI service cannot be reached, the tested rules fix is left exactly as it was', async () => {
  const { api, stop } = await backendWith('http://127.0.0.1:9');
  try {
    await api('/orchestrator/prepare', {});
    const before = await latest(api);
    const r = (await api('/orchestrator/fix', {})).body;
    assert.equal(r.passed, false);
    assert.equal(r.kept, true);
    assert.ok(r.attempts[0].error);
    const after = await latest(api);
    assert.equal(after.version, before.version);
    assert.equal(after.status, 'TESTED_PASS');
    assert.equal(after.proposed_by, 'ROOTSHIFT-RULES');
  } finally { await stop(); }
});

test('an answer that did not come from Qwen is never recorded as Qwen\'s fix', async () => {
  const ai = await fakeAi(() => ({ rule: NARROW, mode: 'rule-based', reason: 'Rules only.' }));
  const { api, stop } = await backendWith(ai.url);
  try {
    await api('/orchestrator/prepare', {});
    const before = await latest(api);
    const r = (await api('/orchestrator/fix', {})).body;
    assert.equal(r.passed, false);
    assert.equal(r.kept, true);
    assert.ok(r.attempts[0].error);
    const after = await latest(api);
    assert.equal(after.version, before.version);
    assert.equal(after.proposed_by, 'ROOTSHIFT-RULES');
  } finally { await stop(); await ai.close(); }
});

test('before the 9:00 run: Qwen can propose the fix from the incoming file, and rules cover for it when it is down', async () => {
  const ai = await fakeAi(() => ({ rule: NARROW, mode: 'qwen-agent', reason: 'The new file adds OCBC-.' }));
  let { api, stop } = await backendWith(ai.url);
  try {
    await api('/forecast/start', {});
    const r = (await api('/forecast/ask-qwen', {})).body;
    assert.equal(r.passed, true);
    assert.equal((await latest(api)).proposed_by, 'ROOTSHIFT-AGENT');
    assert.ok(ai.calls[0].examples.every(e => e.settlement_reference.startsWith('OCBC-') && e.source_system === 'SETTLEMENT_B'));
  } finally { await stop(); await ai.close(); }

  ({ api, stop } = await backendWith('http://127.0.0.1:9'));
  try {
    await api('/forecast/start', {});
    const r = (await api('/forecast/ask-qwen', {})).body;
    assert.equal(r.passed, false);
    assert.equal(r.kept, true);
    const after = await latest(api);
    assert.equal(after.proposed_by, 'ROOTSHIFT-RULES');
    assert.equal(after.status, 'TESTED_PASS');
  } finally { await stop(); }
});
