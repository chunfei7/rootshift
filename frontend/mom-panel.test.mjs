// The "New kinds of problem" panel on Today: what the Generalist spotted and what the Mom agent drafted.
// Run: node --test frontend/mom-panel.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMomPanel } from './mom-panel.mjs';

const text = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const card = { covers: 'Payments ending ~BATCH.', job: 'Explain the ending.', check_first: ['Compare.', 'Check amount.', 'Check account.'], never: ['Match a payment.'], hand_to_person: ['Every case.'] };
const base = { id: 'MOM-1', finding: 'The card payment company, file version 3, adds ~BATCH to the end of the reference.', case_ids: ['CASE-0086'], routed_case_ids: [] };
const tested = (written_by) => ({ ...base, status: 'TESTED_PASS', count: 5,
  draft: { name: 'BATCH reference suffix specialist', instructions: 'x', written_by, card },
  report: { observations_passed: 5, observations_total: 5, unexpected_routes: [], other_ledgers_checked: 204, checks: [{ name: 'Amount differs', passed: true }], missed_cases: [] } });

test('while a pattern is still being collected there is nothing to approve and nothing to ask Qwen', () => {
  const html = renderMomPanel({ threshold: 5, patterns: [{ ...base, status: 'OBSERVING', count: 2, draft: null, report: null }] });
  assert.match(text(html), /2 of 5 seen/);
  assert.doesNotMatch(html, /Approve specialist/);
  assert.doesNotMatch(html, /data-mom-qwen/);
});

test('a tested draft shows its instructions, says who wrote them, and offers Qwen only when rules wrote them', () => {
  const rules = renderMomPanel({ patterns: [tested('rules')] });
  assert.match(rules, /Instructions from a template/);
  assert.match(rules, /data-mom-qwen="MOM-1"/);
  assert.match(rules, /Approve specialist/);
  assert.match(rules, /Check amount\./);
  assert.match(text(rules), /0 unexpected/);

  const qwen = renderMomPanel({ patterns: [tested('qwen')] });
  assert.match(qwen, /Qwen wrote its instructions/);
  assert.doesNotMatch(qwen, /data-mom-qwen/);
  assert.doesNotMatch(qwen, /Instructions from a template/);
});

test('an approved specialist cannot be approved again or rewritten, and shows what it has taken since', () => {
  const html = renderMomPanel({ patterns: [{ ...tested('qwen'), status: 'APPROVED', routed_case_ids: ['CASE-0091'], approval: { at: '09:00', reason: 'Replay passed.' } }] });
  assert.match(html, /1 later case routed/);
  assert.doesNotMatch(html, /Approve specialist/);
  assert.doesNotMatch(html, /data-mom-qwen/);
});

test('text from the records is escaped', () => {
  const html = renderMomPanel({ patterns: [{ ...base, finding: '<img onerror=x>', status: 'OBSERVING', count: 1, draft: null, report: null }] });
  assert.doesNotMatch(html, /<img/);
});
