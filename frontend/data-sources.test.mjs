import test from 'node:test';
import assert from 'node:assert/strict';
import {dataSourcesUsed, STEP_SOURCES, SOURCES} from './data-sources.mjs';

const keys = list => list.map(s => s.key);

test('the two-problem payment shows every source its two agents read, in a fixed order', () => {
  const trace = [
    {agent: 'reference', step: 'look_up_records'},
    {agent: 'reference', step: 'read_export_logs'},
    {agent: 'amount', step: 'look_up_records'},
    {agent: 'amount', step: 'read_fee_schedule'},
    {agent: 'amount', step: 'draft_query'},
  ];
  const knowledge = {reference: {title: 'Settlement file layouts'}, amount: {title: 'Fee schedule'}};
  const found = dataSourcesUsed(trace, knowledge);
  assert.deepEqual(keys(found), ['ledger', 'settlement', 'exportlogs', 'fees', 'knowledge']);
  const ledger = found.find(s => s.key === 'ledger');
  assert.deepEqual(ledger.readBy, ['reference', 'amount']);
  assert.equal(ledger.lookups, 2);
  assert.deepEqual(found.find(s => s.key === 'knowledge').readBy, ['reference', 'amount']);
  // Knowledge is handed to the agent; everything else is a lookup the agent ran.
  assert.equal(found.find(s => s.key === 'knowledge').by, 'Provided to');
  assert.deepEqual([...new Set(found.filter(s => s.key !== 'knowledge').map(s => s.by))], ['Read by']);
  assert.match(found.find(s => s.key === 'knowledge').detail, /Settlement file layouts, Fee schedule/);
});

test('a step that only drafts text reads no source', () => {
  assert.deepEqual(dataSourcesUsed([{agent: 'amount', step: 'draft_query'}], {}), []);
});

test('unknown steps, missing trace and missing knowledge are ignored', () => {
  assert.deepEqual(dataSourcesUsed([{agent: 'x', step: 'something_new'}, null, {}], null), []);
  assert.deepEqual(dataSourcesUsed(undefined, undefined), []);
  assert.deepEqual(dataSourcesUsed('nope', 'nope'), []);
});

test('late-payment and past-decision tools map to their own sources', () => {
  const found = dataSourcesUsed([
    {agent: 'late_payment', step: 'check_arrivals'},
    {agent: 'late_payment', step: 'read_processing_logs'},
    {agent: 'missing_or_duplicate', step: 'read_past_decisions'},
  ], {});
  assert.deepEqual(keys(found), ['arrivals', 'processing', 'past']);
});

test('every mapped source is defined and no tool maps to a mutating source', () => {
  for (const [step, list] of Object.entries(STEP_SOURCES)) {
    assert.ok(/^(look|read|check|search|inspect)_/.test(step), `${step} must be a read step`);
    for (const key of list) assert.ok(SOURCES[key], `${step} -> unknown source ${key}`);
  }
});
