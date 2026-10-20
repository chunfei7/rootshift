// Rule approval and versioning.
// Lifecycle: PROPOSED -> TESTED_PASS | TESTED_FAIL -> APPROVED | REJECTED. APPROVED versions can be SUPERSEDED.
// An open proposal can be WITHDRAWN (e.g. to edit it as a new version); an APPROVED version can be REVOKED.
// A rule can only be approved after it passed counterexamples and a safe replay,
// and the approver must be a different actor from the proposer.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';

export class RuleError extends Error {}

export class RuleRegistry {
  constructor({ file = null, now = () => new Date().toISOString() } = {}) {
    this.file = file;
    this.now = now;
    this.versions = [];
    this.events = [];
    if (file && existsSync(file)) Object.assign(this, JSON.parse(readFileSync(file, 'utf8')));
  }

  save() {
    if (this.file) writeFileSync(this.file, JSON.stringify({ versions: this.versions, events: this.events }, null, 2));
  }

  log(ruleId, version, action, actor, detail) {
    this.events.push({ at: this.now(), rule_id: ruleId, version, action, actor, detail });
  }

  find(ruleId, version) {
    const matches = this.versions.filter(v => v.rule.id === ruleId);
    const v = version ? matches.find(m => m.version === Number(version)) : matches.at(-1);
    if (!v) throw new RuleError(`Rule ${ruleId}${version ? ' v' + version : ''} not found`);
    return v;
  }

  // Seed the approved baseline so there is always an active rule.
  registerBaseline(rule, actor = 'SYSTEM') {
    if (this.versions.some(v => v.rule.id === rule.id)) return this.find(rule.id);
    const entry = { rule, version: 1, status: 'APPROVED', proposed_by: actor, approved_by: actor, approval_reason: 'Pre-approved baseline', tests: null };
    this.versions.push(entry);
    this.log(rule.id, 1, 'BASELINE_REGISTERED', actor, 'Pre-approved baseline');
    this.save();
    return entry;
  }

  propose(rule, actor, evidence = null) {
    if (!rule?.id) throw new RuleError('Rule needs an id');
    if (!actor) throw new RuleError('Proposer is required');
    const version = this.versions.filter(v => v.rule.id === rule.id).length + 1;
    const entry = { rule: { ...rule, status: undefined }, version, status: 'PROPOSED', proposed_by: actor, evidence, tests: null };
    this.versions.push(entry);
    this.log(rule.id, version, 'PROPOSED', actor, evidence ?? '');
    this.save();
    return entry;
  }

  // tests: { challenges: runChallenges() report, replay: compareRules() report }
  recordTests(ruleId, tests, actor = 'VALIDATION') {
    const v = this.find(ruleId);
    if (!['PROPOSED', 'TESTED_PASS', 'TESTED_FAIL'].includes(v.status)) throw new RuleError(`Cannot test a rule in status ${v.status}`);
    const pass = Boolean(tests.challenges?.pass && tests.replay?.safe);
    v.tests = {
      at: this.now(),
      pass,
      challenges: { passed: tests.challenges?.passed, total: tests.challenges?.total, failed: tests.challenges?.failed ?? [] },
      replay: { safe: tests.replay?.safe, newly_matched: tests.replay?.newly_matched, regressions: tests.replay?.regressions?.length, wrong_matches: tests.replay?.candidate?.score?.wrong_matches },
    };
    v.status = pass ? 'TESTED_PASS' : 'TESTED_FAIL';
    this.log(ruleId, v.version, v.status, actor, pass ? 'All tests passed' : `Failed: ${v.tests.challenges.failed.join(', ') || 'unsafe replay'}`);
    this.save();
    return v;
  }

  approve(ruleId, { approver, reason }) {
    const v = this.find(ruleId);
    if (!approver) throw new RuleError('Approver is required');
    if (!reason?.trim()) throw new RuleError('Approval reason is required');
    if (v.status !== 'TESTED_PASS') throw new RuleError(`Rule must pass tests before approval (status ${v.status})`);
    if (approver === v.proposed_by) throw new RuleError('Approver must be different from the proposer');
    for (const other of this.versions) {
      if (other !== v && other.rule.id === ruleId && other.status === 'APPROVED') {
        other.status = 'SUPERSEDED';
        this.log(ruleId, other.version, 'SUPERSEDED', approver, `Replaced by v${v.version}`);
      }
    }
    Object.assign(v, { status: 'APPROVED', approved_by: approver, approval_reason: reason.trim(), approved_at: this.now() });
    this.log(ruleId, v.version, 'APPROVED', approver, reason.trim());
    this.save();
    return v;
  }

  reject(ruleId, { reviewer, reason }) {
    const v = this.find(ruleId);
    if (!reviewer || !reason?.trim()) throw new RuleError('Reviewer and reason are required');
    if (v.status === 'APPROVED') throw new RuleError('Approved rules are superseded, not rejected');
    v.status = 'REJECTED';
    this.log(ruleId, v.version, 'REJECTED', reviewer, reason.trim());
    this.save();
    return v;
  }

  // The proposer pulls back an open (not yet approved) version, e.g. to replace it with an edited one.
  withdraw(ruleId, { actor, reason } = {}) {
    const v = this.find(ruleId);
    if (!actor) throw new RuleError('Actor is required');
    if (!['PROPOSED', 'TESTED_PASS', 'TESTED_FAIL'].includes(v.status)) throw new RuleError(`Only open proposals can be withdrawn (status ${v.status})`);
    v.status = 'WITHDRAWN';
    this.log(ruleId, v.version, 'WITHDRAWN', actor, reason?.trim() || 'Withdrawn by proposer');
    this.save();
    return v;
  }

  // Undo an approval. Matching stops using this version; records already linked keep their audit trail.
  revoke(ruleId, { reviewer, reason } = {}) {
    const v = this.versions.filter(x => x.rule.id === ruleId && x.status === 'APPROVED').at(-1);
    if (!v) throw new RuleError(`Rule ${ruleId} has no approved version to revoke`);
    if (!reviewer || !reason?.trim()) throw new RuleError('Reviewer and reason are required');
    if (v.proposed_by === 'SYSTEM') throw new RuleError('The baseline rule cannot be revoked');
    Object.assign(v, { status: 'REVOKED', revoked_by: reviewer, revoke_reason: reason.trim(), revoked_at: this.now() });
    this.log(ruleId, v.version, 'REVOKED', reviewer, reason.trim());
    this.save();
    return v;
  }

  // Approved candidate rules that matching may use (baseline is always implied).
  approvedRules() {
    return this.versions.filter(v => v.status === 'APPROVED').map(v => ({ ...v.rule, version: v.version }));
  }

  list() {
    return this.versions.map(({ rule, version, status, proposed_by, approved_by, tests, evidence }) => ({ rule_id: rule.id, version, status, proposed_by, approved_by: approved_by ?? null, tests_passed: tests?.pass ?? null, rule, evidence: evidence ?? null }));
  }
}
