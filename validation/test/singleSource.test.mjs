// The prefix rule's scope has one source: rules.json (candidate_rule).
// The backend's matching helpers and the fix agent's rule ID must follow it, not their own copies.
// Run from the repository root: node --test validation/test/singleSource.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadCandidateRule } from '../data.mjs';
import { PREFIX_RULE, prefixRuleApplies, settlementComparisonReference } from '../../backend/services/matchingRules.js';

const rules = JSON.parse(readFileSync(fileURLToPath(new URL('../../rootshift-data/input/rules.json', import.meta.url)), 'utf8'));

test('PREFIX_RULE is the candidate rule in rules.json', () => {
  assert.deepEqual(loadCandidateRule(), rules.candidate_rule);
  assert.equal(PREFIX_RULE.id, rules.candidate_rule.id);
  assert.equal(PREFIX_RULE.source_system, rules.candidate_rule.source_system);
  assert.equal(PREFIX_RULE.format_version, String(rules.candidate_rule.format_version));
  assert.equal(PREFIX_RULE.prefix, rules.candidate_rule.prefix);
});

test('matching follows that scope and nothing broader', () => {
  const { source_system, format_version, prefix } = PREFIX_RULE;
  const inScope = { source_system, format_version, reference: `${prefix}TRX1` };
  assert.equal(prefixRuleApplies(inScope), true);
  assert.equal(settlementComparisonReference(inScope), 'TRX1');

  const otherVersion = { ...inScope, format_version: format_version === '1' ? '2' : '1' };
  assert.equal(prefixRuleApplies(otherVersion), false, 'another file version is out of scope');
  assert.equal(settlementComparisonReference(otherVersion), `${prefix}TRX1`);

  const otherSystem = { ...inScope, source_system: source_system === 'SETTLEMENT_A' ? 'SETTLEMENT_B' : 'SETTLEMENT_A' };
  assert.equal(prefixRuleApplies(otherSystem), false, 'another settlement system is out of scope');
});

test('the fix agent works on the same rule ID', () => {
  const source = readFileSync(fileURLToPath(new URL('../../backend/services/orchestratorService.js', import.meta.url)), 'utf8');
  assert.match(source, /const RULE_ID = PREFIX_RULE\.id;/, 'orchestratorService must not keep its own copy of the rule ID');
});
