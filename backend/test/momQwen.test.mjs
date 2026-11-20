// "Ask Qwen to write this specialist": Qwen may write a new read-only specialist's instructions.
// The scope and the replay stay rule-based, a manager still approves, and no payment is matched.
// Run from the repository root: node --test backend/test/momQwen.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { startBackend } from './server.mjs';

const CARD = {
  covers: 'Payments where the card payment company adds "~BATCH" to the end of the reference.',
  job: 'Show that the references differ only by that ending.',
  check_first: ['Compare the references.', 'Check the amount and currency.', 'Check the account and date.'],
  never: ['Guess.', 'Match, close or change a payment.'],
  hand_to_person: ['Every case.'],
};

async function fakeAi(reply) {
  const calls = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', part => { raw += part; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (!req.url.startsWith('/draft-specialist')) { res.statusCode = 404; res.end('{"detail":"not found"}'); return; }
      calls.push(JSON.parse(raw || '{}'));
      res.end(JSON.stringify(reply()));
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

const pattern = async api => (await api('/orchestrator/workspace')).body.mom.patterns[0];
async function observe(api, n) {
  await api('/orchestrator/prepare', {});
  for (let i = 0; i < n; i++) assert.equal((await api('/simulation/inject', { type: 'NOVEL_REFERENCE_SUFFIX' })).status, 200);
  return pattern(api);
}
const links = async api => (await api('/cases?limit=500')).body.cases.filter(c => c.status === 'Resolved').length;

test('Qwen writes the new specialist\'s instructions; scope, replay and approval are unchanged', async () => {
  const ai = await fakeAi(() => ({ card: CARD, mode: 'qwen-agent' }));
  const { api, stop } = await backendWith(ai.url);
  try {
    const before = await observe(api, 5);
    assert.equal(before.status, 'TESTED_PASS');
    assert.equal(before.draft.written_by, 'rules');
    const resolvedBefore = await links(api);

    const r = await api(`/orchestrator/mom/${before.id}/ask-qwen`, {});
    assert.equal(r.status, 200);
    assert.equal(r.body.used, true);
    // Qwen saw the pattern and real example references, nothing else.
    assert.equal(ai.calls[0].pattern.suffix, '~BATCH');
    assert.equal(ai.calls[0].examples.length, 5);
    assert.ok(ai.calls[0].examples.every(e => e.settlement_reference.endsWith('~BATCH')));

    const after = await pattern(api);
    assert.equal(after.draft.written_by, 'qwen');
    assert.deepEqual(after.draft.card.check_first, CARD.check_first);
    assert.equal(after.status, 'TESTED_PASS');
    assert.deepEqual(after.scope, before.scope);
    assert.deepEqual(after.report, before.report);
    assert.equal(await links(api), resolvedBefore);

    const approved = await api(`/orchestrator/mom/${before.id}/approve`, { reason: 'Replay passed.' });
    assert.equal(approved.status, 200);
    assert.equal((await pattern(api)).draft.written_by, 'qwen');
    // An approved specialist is not rewritten.
    assert.equal((await api(`/orchestrator/mom/${before.id}/ask-qwen`, {})).status, 409);
  } finally { await stop(); await ai.close(); }
});

test('when Qwen is down or did not write the answer, the rules draft stays and is never called Qwen\'s', async () => {
  const { api, stop } = await backendWith('http://127.0.0.1:9');
  try {
    const before = await observe(api, 5);
    const r = await api(`/orchestrator/mom/${before.id}/ask-qwen`, {});
    assert.equal(r.status, 200);
    assert.equal(r.body.used, false);
    assert.ok(r.body.reason);
    assert.equal((await pattern(api)).draft.written_by, 'rules');
  } finally { await stop(); }

  const ai = await fakeAi(() => ({ card: CARD, mode: 'rule-based' }));
  const second = await backendWith(ai.url);
  try {
    const before = await observe(second.api, 5);
    const r = await second.api(`/orchestrator/mom/${before.id}/ask-qwen`, {});
    assert.equal(r.body.used, false);
    assert.equal((await pattern(second.api)).draft.written_by, 'rules');
  } finally { await second.stop(); await ai.close(); }
});

test('there is nothing for Qwen to write before the pattern has been seen often enough', async () => {
  const ai = await fakeAi(() => ({ card: CARD, mode: 'qwen-agent' }));
  const { api, stop } = await backendWith(ai.url);
  try {
    const p = await observe(api, 2);
    assert.equal(p.status, 'OBSERVING');
    assert.equal((await api(`/orchestrator/mom/${p.id}/ask-qwen`, {})).status, 409);
    assert.equal(ai.calls.length, 0);
    assert.equal((await api('/orchestrator/mom/NOPE/ask-qwen', {})).status, 404);
  } finally { await stop(); await ai.close(); }
});
