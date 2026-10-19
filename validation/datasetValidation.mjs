// Checks the synthetic dataset is well-formed before any demo or scoring run.

const LEDGER_FIELDS = ['ledger_id', 'reference', 'amount_minor', 'currency', 'account_token', 'business_date', 'direction', 'expected_settlement_system'];
const SETTLEMENT_FIELDS = ['settlement_id', 'reference', 'amount_minor', 'currency', 'account_token', 'business_date', 'direction', 'source_system', 'format_version'];
const CURRENCIES = new Set(['SGD', 'USD', 'AUD']);
const DIRECTIONS = new Set(['INBOUND', 'OUTBOUND']);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function check(results, name, ok, detail) {
  results.push({ check: name, pass: Boolean(ok), detail });
}

function duplicates(values) {
  const seen = new Set(), dups = new Set();
  for (const v of values) (seen.has(v) ? dups : seen).add(v);
  return [...dups];
}

function fieldProblems(records, fields, idField) {
  const problems = [];
  for (const r of records) {
    const missing = fields.filter(f => r[f] === undefined || r[f] === null || r[f] === '');
    if (missing.length) problems.push(`${r[idField] ?? '?'} missing ${missing.join(', ')}`);
    if (r.amount_minor !== undefined && (!Number.isInteger(r.amount_minor) || r.amount_minor <= 0)) problems.push(`${r[idField]} amount_minor must be a positive integer`);
    if (r.currency && !CURRENCIES.has(r.currency)) problems.push(`${r[idField]} unknown currency ${r.currency}`);
    if (r.direction && !DIRECTIONS.has(r.direction)) problems.push(`${r[idField]} unknown direction ${r.direction}`);
    if (r.business_date && !DATE.test(r.business_date)) problems.push(`${r[idField]} bad business_date ${r.business_date}`);
  }
  return problems;
}

export function validateDataset({ ledger, settlements, logs, rules, arrivals, challenges, answerKey, summary }) {
  const results = [];

  check(results, 'Ledger has 200 records', ledger.length === 200, `${ledger.length} records`);
  check(results, 'Initial settlements has 185 records', settlements.length === 185, `${settlements.length} records`);
  check(results, '16 delayed arrivals', arrivals.length === 16, `${arrivals.length} events`);
  check(results, '9 challenge fixtures', challenges.length === 9, `${challenges.length} fixtures`);

  const ledgerProblems = fieldProblems(ledger, LEDGER_FIELDS, 'ledger_id');
  check(results, 'Ledger fields complete and valid', !ledgerProblems.length, ledgerProblems.slice(0, 5).join('; ') || 'OK');
  const allSettlements = [...settlements, ...arrivals.map(a => a.record)];
  const settlementProblems = fieldProblems(allSettlements, SETTLEMENT_FIELDS, 'settlement_id');
  check(results, 'Settlement fields complete and valid', !settlementProblems.length, settlementProblems.slice(0, 5).join('; ') || 'OK');

  const dupLedger = duplicates(ledger.map(l => l.ledger_id));
  check(results, 'Ledger IDs unique', !dupLedger.length, dupLedger.join(', ') || 'OK');
  const dupRefs = duplicates(ledger.map(l => l.reference));
  check(results, 'Ledger references unique', !dupRefs.length, dupRefs.join(', ') || 'OK');
  const dupSettle = duplicates(allSettlements.map(s => s.settlement_id));
  check(results, 'Settlement IDs unique (including arrivals)', !dupSettle.length, dupSettle.join(', ') || 'OK');
  const dupEvents = duplicates([...logs.map(e => e.event_id), ...arrivals.map(e => e.event_id)]);
  check(results, 'Event IDs unique', !dupEvents.length, dupEvents.join(', ') || 'OK');

  const snapshot = Date.parse(rules.snapshot_at);
  const early = arrivals.filter(a => Date.parse(a.available_at) <= snapshot);
  check(results, 'Arrivals are in the future of the snapshot', !early.length, early.map(a => a.event_id).join(', ') || 'OK');

  const ledgerIds = new Set(ledger.map(l => l.ledger_id));
  const keyIds = new Set(answerKey.map(a => a.ledger_id));
  check(results, 'Answer key covers every ledger record exactly once',
    answerKey.length === ledger.length && [...ledgerIds].every(id => keyIds.has(id)), `${answerKey.length} entries`);

  const counts = {};
  for (const a of answerKey) counts[a.scenario] = (counts[a.scenario] ?? 0) + 1;
  const expected = summary.scenarios;
  const countOk = Object.keys(expected).every(k => counts[k] === expected[k]);
  check(results, 'Scenario counts match summary', countOk, JSON.stringify(counts));

  const settlementIds = new Set(allSettlements.map(s => s.settlement_id));
  const badTargets = answerKey.filter(a => a.expected_match_id && !settlementIds.has(a.expected_match_id));
  check(results, 'Expected match targets exist', !badTargets.length, badTargets.map(a => a.ledger_id).join(', ') || 'OK');

  const rule = rules.candidate_rule;
  check(results, 'Candidate rule starts unapproved', rule.status !== 'APPROVED', rule.status);
  check(results, 'Candidate rule is scoped to a source and version', Boolean(rule.source_system && rule.format_version), `${rule.source_system} v${rule.format_version}`);
  check(results, 'Zero tolerance controls', rules.controls.amount_tolerance_minor === 0 && rules.controls.date_window_days === 0, 'amount 0, date 0');

  const passed = results.filter(r => r.pass).length;
  return { pass: passed === results.length, passed, total: results.length, results };
}
