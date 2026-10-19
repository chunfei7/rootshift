// Before/after replay: run two rules over the same snapshot and compare the outcomes.
// Fewer exceptions alone is not success, so wrong matches and regressions are reported too.

import { decideLink, classifyException } from './matching.mjs';

const PHASE_COLUMN = {
  initial: 'initial_expected_action',
  after_rule: 'after_rule_expected_action',
  after_replay: 'after_replay_expected_action',
};

// Every ledger outcome under one rule. clock is an ISO timestamp for pending/overdue decisions.
export function replay(rule, { ledger, settlements, logs, controls, clock }) {
  const links = {};
  const outcomes = [];
  const now = Date.parse(clock);
  const sorted = [...ledger].sort((a, b) => a.ledger_id.localeCompare(b.ledger_id));
  for (const l of sorted) {
    const d = decideLink(l, ledger, settlements, links, rule, controls);
    if (d.action === 'MATCH') {
      links[l.ledger_id] = d.settlement_id;
      outcomes.push({ ledger_id: l.ledger_id, outcome: 'MATCH', settlement_id: d.settlement_id });
      continue;
    }
    const category = classifyException(l, settlements, rule, controls);
    const log = logs.find(e => e.reference === l.reference && e.event_type === 'PROCESSING');
    const pending = category === 'NO_SETTLEMENT' && log && Date.parse(log.deadline_at) > now;
    const overdue = category === 'NO_SETTLEMENT' && log && !pending;
    outcomes.push({
      ledger_id: l.ledger_id,
      outcome: pending ? 'PENDING' : 'EXCEPTION',
      category: overdue ? 'OVERDUE_SETTLEMENT' : category,
      reason: d.reason,
    });
  }
  return { rule_id: rule.id, clock, links, outcomes };
}

// Score a replay against the answer key for a given phase.
export function score(run, answerKey, phase) {
  const column = PHASE_COLUMN[phase];
  if (!column) throw new Error(`Unknown phase ${phase}`);
  const key = new Map(answerKey.map(a => [a.ledger_id, a]));
  const tally = { correct_matches: 0, wrong_matches: 0, missed_matches: 0, correct_non_matches: 0 };
  const errors = [];
  let unscored = 0;
  for (const o of run.outcomes) {
    const a = key.get(o.ledger_id);
    if (!a) { unscored++; continue; } // injected records have no answer-key entry
    const expectedId = a[column] === 'MATCH' ? a.expected_match_id : null;
    if (o.outcome === 'MATCH' && o.settlement_id === expectedId) tally.correct_matches++;
    else if (o.outcome === 'MATCH') { tally.wrong_matches++; errors.push({ ledger_id: o.ledger_id, kind: 'WRONG_MATCH', got: o.settlement_id, expected: expectedId }); }
    else if (expectedId) { tally.missed_matches++; errors.push({ ledger_id: o.ledger_id, kind: 'MISSED_MATCH', expected: expectedId }); }
    else tally.correct_non_matches++;
  }
  const decided = run.outcomes.length - unscored;
  const matches = tally.correct_matches + tally.wrong_matches;
  return {
    phase,
    ...tally,
    total: decided,
    unscored,
    accuracy: { value: (tally.correct_matches + tally.correct_non_matches) / decided, numerator: tally.correct_matches + tally.correct_non_matches, denominator: decided },
    match_precision: { value: matches ? tally.correct_matches / matches : 1, numerator: tally.correct_matches, denominator: matches },
    errors,
  };
}

function counts(run) {
  const c = { matched: 0, pending: 0, exceptions: 0, by_category: {} };
  for (const o of run.outcomes) {
    if (o.outcome === 'MATCH') c.matched++;
    else if (o.outcome === 'PENDING') c.pending++;
    else {
      c.exceptions++;
      c.by_category[o.category] = (c.by_category[o.category] ?? 0) + 1;
    }
  }
  return c;
}

// Run baseline and candidate on identical data and compare.
export function compareRules(baselineRule, candidateRule, snapshot, answerKey, phases = { before: 'initial', after: 'after_rule' }) {
  const before = replay(baselineRule, snapshot);
  const after = replay(candidateRule, snapshot);
  const beforeScore = score(before, answerKey, phases.before);
  const afterScore = score(after, answerKey, phases.after);
  const beforeMap = new Map(before.outcomes.map(o => [o.ledger_id, o]));
  const regressions = [], newlyMatched = [];
  for (const o of after.outcomes) {
    const b = beforeMap.get(o.ledger_id);
    if (b.outcome === 'MATCH' && (o.outcome !== 'MATCH' || o.settlement_id !== b.settlement_id)) regressions.push({ ledger_id: o.ledger_id, before: b.settlement_id, after: o.settlement_id ?? null });
    if (b.outcome !== 'MATCH' && o.outcome === 'MATCH') newlyMatched.push({ ledger_id: o.ledger_id, settlement_id: o.settlement_id });
  }
  const safe = afterScore.wrong_matches === 0 && regressions.length === 0;
  return {
    baseline: { rule_id: baselineRule.id, ...counts(before), score: beforeScore },
    candidate: { rule_id: candidateRule.id, ...counts(after), score: afterScore },
    newly_matched: newlyMatched.length,
    newly_matched_ids: newlyMatched,
    regressions,
    safe,
    verdict: safe ? 'Candidate rule adds matches with no wrong matches and no regressions.' : 'Candidate rule is unsafe: it creates wrong matches or breaks existing ones.',
  };
}
