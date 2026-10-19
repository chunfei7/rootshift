// One demo session for Person 4: holds the snapshot, simulated clock, injected records and rule registry.

import { loadAll } from './data.mjs';
import { BASELINE_RULE } from './matching.mjs';
import { validateDataset } from './datasetValidation.mjs';
import { runChallenges, challengeRuleProposal, answersToMap, generateMutations } from './counterexamples.mjs';
import { compareRules, replay, score } from './replay.mjs';
import { RuleRegistry, RuleError } from './ruleRegistry.mjs';
import { Injector, INJECTION_TYPES } from './injection.mjs';
import { evaluationMetrics } from './metrics.mjs';

export { RuleError };

export class ValidationService {
  constructor({ dataDir, registryFile = null } = {}) {
    this.data = loadAll(dataDir);
    this.registryFile = registryFile;
    this.reset();
  }

  reset() {
    const d = this.data;
    this.clock = d.rules.snapshot_at;
    this.settlements = [...d.settlements];
    this.ledger = [...d.ledger];
    this.logs = [...d.logs];
    this.pendingArrivals = [...d.arrivals];
    this.answerKey = [...d.answerKey];
    this.injections = [];
    this.registry = new RuleRegistry({ file: this.registryFile, now: () => this.clock });
    this.registry.registerBaseline(BASELINE_RULE);
    this.injector = new Injector({ existingReferences: d.ledger.map(l => l.reference) });
    return this.status();
  }

  get controls() { return this.data.rules.controls; }

  snapshot() {
    return { ledger: this.ledger, settlements: this.settlements, logs: this.logs, controls: this.controls, clock: this.clock };
  }

  activeRule() {
    return this.registry.approvedRules().filter(r => r.id !== BASELINE_RULE.id).at(-1) ?? BASELINE_RULE;
  }

  // The latest registered version of a rule (so edited versions are what gets tested),
  // falling back to the dataset's candidate before anything is registered.
  candidateRule(ruleId) {
    const id = ruleId || this.data.rules.candidate_rule.id;
    const registered = this.registry.versions.filter(v => v.rule.id === id).at(-1);
    if (registered) return registered.rule;
    if (id === this.data.rules.candidate_rule.id) return this.data.rules.candidate_rule;
    return this.registry.find(id).rule;
  }

  phase() {
    const arrived = this.pendingArrivals.length < this.data.arrivals.length;
    if (arrived) return 'after_replay';
    return this.activeRule().id === BASELINE_RULE.id ? 'initial' : 'after_rule';
  }

  status() {
    return {
      clock: this.clock,
      active_rule: this.activeRule().id,
      phase: this.phase(),
      ledger_records: this.ledger.length,
      visible_settlements: this.settlements.length,
      future_arrivals: this.pendingArrivals.length,
      injections: this.injections.map(i => ({ injection_id: i.injection_id, type: i.type })),
      rules: this.registry.list(),
    };
  }

  validateDataset() {
    return validateDataset(this.data);
  }

  // Counterexamples for one rule (dataset fixtures + generated mutations).
  counterexamples(ruleId) {
    const rule = this.candidateRule(ruleId);
    const fixtures = this.data.challenges;
    const valid = fixtures.find(f => f.challenge_id === 'valid_scoped_prefix');
    const all = valid ? [...fixtures, ...generateMutations(valid, rule)] : fixtures;
    return runChallenges(rule, this.controls, all, answersToMap(this.data.challengeAnswers));
  }

  // Broad rule rejected, scoped rule passes: the demo story.
  challengeStory() {
    return challengeRuleProposal(this.data.rules.candidate_rule, this.controls, this.data.challenges, answersToMap(this.data.challengeAnswers));
  }

  compare(ruleId) {
    return compareRules(BASELINE_RULE, this.candidateRule(ruleId), this.snapshot(), this.answerKey, { before: this.phaseFor(BASELINE_RULE), after: this.phaseFor(this.candidateRule(ruleId)) });
  }

  phaseFor(rule) {
    if (this.pendingArrivals.length < this.data.arrivals.length) return 'after_replay';
    return rule.id === BASELINE_RULE.id ? 'initial' : 'after_rule';
  }

  propose(rule, actor, evidence) {
    return this.registry.propose(rule ?? this.data.rules.candidate_rule, actor, evidence);
  }

  // Run counterexamples + replay and store the result on the latest version of the rule.
  testRule(ruleId) {
    const challenges = this.counterexamples(ruleId);
    const comparison = this.compare(ruleId);
    const entry = this.registry.recordTests(ruleId, { challenges, replay: comparison });
    return { rule: entry, challenges, replay: summariseComparison(comparison) };
  }

  approve(ruleId, body) { return this.registry.approve(ruleId, body); }
  reject(ruleId, body) { return this.registry.reject(ruleId, body); }
  withdraw(ruleId, body) { return this.registry.withdraw(ruleId, body); }
  revoke(ruleId, body) { return this.registry.revoke(ruleId, body); }

  currentReplay() {
    const run = replay(this.activeRule(), this.snapshot());
    return { ...run, score: score(run, this.answerKey, this.phase()) };
  }

  inject(type) {
    const inj = this.injector.inject(type, this.clock);
    this.ledger.push(...inj.ledger);
    this.settlements.push(...inj.settlements);
    this.logs.push(...inj.logs);
    this.pendingArrivals.push(...inj.arrivals);
    this.injections.push(inj);
    const rule = this.activeRule();
    const outcome = replay(rule, this.snapshot()).outcomes.find(o => o.ledger_id === inj.ledger[0].ledger_id);
    return { ...inj, active_rule: rule.id, outcome_now: outcome };
  }

  // Move the simulated clock forward and release arrivals whose time has come (deduplicated by event_id).
  advance(to) {
    const target = Date.parse(to);
    if (Number.isNaN(target)) throw new RuleError(`Invalid time ${to}`);
    if (target < Date.parse(this.clock)) throw new RuleError('Clock cannot move backwards');
    const seen = new Set(this.settlements.map(s => s.settlement_id));
    const due = this.pendingArrivals.filter(a => Date.parse(a.available_at) <= target);
    this.pendingArrivals = this.pendingArrivals.filter(a => Date.parse(a.available_at) > target);
    const released = due.filter(a => !seen.has(a.record.settlement_id));
    this.settlements.push(...released.map(a => a.record));
    this.clock = to;
    return { clock: this.clock, released: released.map(a => a.event_id), remaining_future_arrivals: this.pendingArrivals.length };
  }

  metrics(ruleId) {
    return evaluationMetrics({ comparison: this.compare(ruleId), challengeReport: this.counterexamples(ruleId), registry: this.registry });
  }

  injectionTypes() { return INJECTION_TYPES; }
}

export function summariseComparison(c) {
  const strip = ({ score, ...rest }) => ({ ...rest, wrong_matches: score.wrong_matches, missed_matches: score.missed_matches, accuracy: score.accuracy });
  return { baseline: strip(c.baseline), candidate: strip(c.candidate), newly_matched: c.newly_matched, regressions: c.regressions, safe: c.safe, verdict: c.verdict };
}
