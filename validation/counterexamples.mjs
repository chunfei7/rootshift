// Counterexample engine: tries to break a proposed rule before anyone approves it.
// Fixtures can come from the dataset, from generateMutations(), or from the AI agent (Person 3).
// The AI may suggest fixtures, but only these executable checks decide pass/fail.

import { decideLink, BROAD_PREFIX_RULE } from './matching.mjs';

export function runFixture(fixture, rule, controls) {
  const links = Object.fromEntries((fixture.existing_links ?? []).map(l => [l.ledger_id, l.settlement_id]));
  const target = fixture.ledger[0];
  return decideLink(target, fixture.ledger, fixture.settlements, links, rule, controls);
}

// expected: { challenge_id: 'MATCH' | 'BLOCK' | 'NO_OP' }
export function runChallenges(rule, controls, fixtures, expected) {
  const results = fixtures.map(f => {
    const want = f.expected ?? expected[f.challenge_id];
    const got = runFixture(f, rule, controls);
    return { challenge_id: f.challenge_id, expected: want, actual: got.action, pass: got.action === want, reason: got.reason };
  });
  const failed = results.filter(r => !r.pass);
  return { rule_id: rule.id, pass: failed.length === 0, passed: results.length - failed.length, total: results.length, failed: failed.map(r => r.challenge_id), results };
}

export function answersToMap(challengeAnswers) {
  return Object.fromEntries(challengeAnswers.map(a => [a.challenge_id, a.expected]));
}

// Extra adversarial fixtures derived from the valid one, so the rule is tested beyond the 9 given cases.
export function generateMutations(validFixture, rule) {
  const base = structuredClone(validFixture);
  const ledger = base.ledger[0], settlement = base.settlements[0];
  const make = (id, change, expected) => {
    const f = structuredClone(base);
    change(f.ledger, f.settlements, f);
    return { challenge_id: id, expected, ledger: f.ledger, settlements: f.settlements, existing_links: f.existing_links ?? [], generated: true };
  };
  return [
    make('gen_double_prefix', (_, s) => { s[0].reference = rule.prefix + rule.prefix + ledger.reference; }, 'BLOCK'),
    make('gen_prefix_case_change', (_, s) => { s[0].reference = rule.prefix.toLowerCase() + ledger.reference; }, 'BLOCK'),
    make('gen_prefix_in_middle', (_, s) => { s[0].reference = ledger.reference + rule.prefix; }, 'BLOCK'),
    make('gen_direction_flip', (_, s) => { s[0].direction = settlement.direction === 'OUTBOUND' ? 'INBOUND' : 'OUTBOUND'; }, 'BLOCK'),
    make('gen_two_ledgers_one_settlement', l => { l.push({ ...ledger, ledger_id: 'CL2' }); }, 'BLOCK'),
    make('gen_settlement_linked_elsewhere', (_, __, f) => { f.existing_links = [{ ledger_id: 'OTHER', settlement_id: settlement.settlement_id }]; }, 'BLOCK'),
  ];
}

// The demo story: the broad fix is tried first, fails, and the scoped fix passes.
export function challengeRuleProposal(scopedRule, controls, fixtures, expected) {
  const valid = fixtures.find(f => f.challenge_id === 'valid_scoped_prefix');
  const all = valid ? [...fixtures, ...generateMutations(valid, scopedRule)] : fixtures;
  const broad = runChallenges(BROAD_PREFIX_RULE, controls, all, expected);
  const scoped = runChallenges(scopedRule, controls, all, expected);
  return {
    steps: [
      { step: 1, rule: BROAD_PREFIX_RULE, verdict: broad.pass ? 'PASS' : 'REJECTED', summary: summarise(broad), report: broad },
      { step: 2, rule: scopedRule, verdict: scoped.pass ? 'PASS' : 'REJECTED', summary: summarise(scoped), report: scoped },
    ],
    recommended_rule_id: scoped.pass ? scopedRule.id : null,
  };
}

function summarise(report) {
  if (report.pass) return `Passed all ${report.total} counterexamples.`;
  return `Failed ${report.failed.length} of ${report.total}: ${report.failed.join(', ')}.`;
}
