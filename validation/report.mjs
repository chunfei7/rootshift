// Terminal walkthrough of the full validation story. Run: node validation/report.mjs

import { ValidationService } from './service.mjs';

const s = new ValidationService();
const pct = r => (r.value === null ? 'n/a' : `${(r.value * 100).toFixed(1)}% (${r.numerator}/${r.denominator})`);
const line = t => console.log(`\n=== ${t} ${'='.repeat(Math.max(0, 60 - t.length))}`);

line('1. Dataset validation');
const v = s.validateDataset();
for (const r of v.results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.check}${r.pass ? '' : ' -> ' + r.detail}`);
console.log(`${v.passed}/${v.total} checks passed`);

line('2. Counterexample engine');
for (const step of s.challengeStory().steps) {
  console.log(`Step ${step.step}: ${step.rule.id} -> ${step.verdict}. ${step.summary}`);
  for (const r of step.report.results.filter(r => !r.pass)) console.log(`   x ${r.challenge_id}: expected ${r.expected}, got ${r.actual} (${r.reason})`);
}

line('3. Before/after replay (09:00 snapshot)');
const c = s.compare();
for (const side of ['baseline', 'candidate']) {
  const x = c[side];
  console.log(`${x.rule_id.padEnd(12)} matched ${x.matched}, pending ${x.pending}, exceptions ${x.exceptions}, wrong matches ${x.score.wrong_matches}, accuracy ${pct(x.score.accuracy)}`);
}
console.log(`Newly matched: ${c.newly_matched} | Regressions: ${c.regressions.length} | ${c.verdict}`);

line('4. Rule approval');
s.propose(undefined, 'ROOTSHIFT-AGENT', 'EXPORT-B-V2 config change adds OCBC- prefix (40 cases)');
try { s.approve('PREFIX-B-V2', { approver: 'analyst.tan', reason: 'Looks fine' }); } catch (e) { console.log(`Blocked as expected: ${e.message}`); }
const t = s.testRule('PREFIX-B-V2');
console.log(`Tests recorded: ${t.rule.status}`);
try { s.approve('PREFIX-B-V2', { approver: 'ROOTSHIFT-AGENT', reason: 'Self approval' }); } catch (e) { console.log(`Blocked as expected: ${e.message}`); }
s.approve('PREFIX-B-V2', { approver: 'analyst.tan', reason: 'Scoped to Settlement B v2; all counterexamples and replay passed' });
console.log(`Active rule: ${s.activeRule().id}`);

line('5. Delayed settlements');
const r1 = s.currentReplay();
console.log(`09:00 matched ${r1.score.correct_matches}, pending ${r1.outcomes.filter(o => o.outcome === 'PENDING').length}`);
console.log(`Advance to 09:15: released ${s.advance('2026-10-19T09:15:00+08:00').released.length} arrivals`);
s.advance('2026-10-19T10:00:00+08:00');
const r2 = s.currentReplay();
const cats = {};
for (const o of r2.outcomes.filter(o => o.outcome !== 'MATCH')) cats[o.category] = (cats[o.category] ?? 0) + 1;
console.log(`10:00 matched ${r2.score.correct_matches}, wrong ${r2.score.wrong_matches}, unresolved ${JSON.stringify(cats)}`);

line('6. Live exception injection');
for (const type of Object.keys(s.injectionTypes())) {
  const inj = s.inject(type);
  console.log(`${type.padEnd(19)} -> ${inj.outcome_now.outcome}${inj.outcome_now.category ? ' / ' + inj.outcome_now.category : ''}`);
}

line('7. Metrics');
const m = s.metrics();
console.log(`Cases needing attention: ${m.cases_needing_attention.before} -> ${m.cases_needing_attention.after} (avoided ${m.cases_needing_attention.avoided})`);
console.log(`Match accuracy: ${pct(m.match_accuracy_after)} | Counterexamples: ${pct(m.counterexamples)} | Regressions: ${m.regressions}`);
for (const r of s.compare().regressions) console.log(`   ! Regression ${r.ledger_id}: matched ${r.before} under EXACT-V1, blocked under the prefix rule (injected collision). Review before keeping the rule.`);
console.log(m.note);
