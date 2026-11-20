import { createHash } from "node:crypto";
import db from "../database.js";
import { cleanReference } from "./matchingRules.js";
import { novelReference, sameNovelScope } from "./novelReference.js";

export const MOM_THRESHOLD = 5;
const GENERALIST = "ROOTSHIFT-GENERALIST";
const MOM = "ROOTSHIFT-MOM";
const ORCHESTRATOR = "ROOTSHIFT-ORCHESTRATOR";
const MANAGER = "DEMO-APPROVER";

const idFor = scope => "MOM-" + createHash("sha256").update(JSON.stringify(scope)).digest("hex").slice(0, 24);
const specialistId = id => "SPECIALIST-" + id.slice(4);
const nameFor = scope => `${scope.suffix.slice(1)} reference suffix specialist`;
const parse = row => JSON.parse(row.scope_json);
const now = () => db.prepare('SELECT "current_time" AS time FROM simulation_state WHERE id = 1').get().time;
const readPattern = id => db.prepare("SELECT * FROM mom_patterns WHERE id = ?").get(id);
const observations = id => db.prepare("SELECT case_id, settlement_id, routed_to_specialist FROM mom_observations WHERE pattern_id = ? ORDER BY case_id").all(id);
const linkedSettlementIds = () => new Set(db.prepare("SELECT settlement_id FROM reconciliation_links").pluck().all().map(String));
const allLedgerReferences = () => new Set(db.prepare("SELECT reference FROM ledger_transactions").pluck().all().map(cleanReference));

function audit(caseId, actor, type, details) {
  db.prepare("INSERT INTO audit_events(case_id,event_time,actor,event_type,details) VALUES (?,?,?,?,?)")
    .run(caseId, now(), actor, type, details);
}

function explain(scope) {
  const source = scope.source_system === "SETTLEMENT_A" ? "The bank transfer company"
    : scope.source_system === "SETTLEMENT_B" ? "The card payment company" : scope.source_system;
  return `${source}, file version ${scope.format_version}, adds ${scope.suffix} to the end of the reference.`;
}

const companyName = source => source === "SETTLEMENT_A" ? "the bank transfer company"
  : source === "SETTLEMENT_B" ? "the card payment company" : source;

// The specialist's working instructions when Qwen has not written them.
function templateCard(scope) {
  return {
    covers: `Payments where ${companyName(scope.source_system)}, file version ${scope.format_version}, adds "${scope.suffix}" to the end of the reference.`,
    job: "Show that the two references differ only by that ending, and that everything else agrees.",
    check_first: [
      "Compare the two references and confirm the only difference is the ending.",
      "Check that amount, currency, account, date and direction are the same on both records.",
      "Check that no other record on either side could be the match."
    ],
    never: [
      "Treat a different ending, company or file version as the same pattern.",
      "Match, close or change a payment.",
      "Explain away a difference in amount, currency, account or date."
    ],
    hand_to_person: ["Every case: report the evidence and ask for human review."]
  };
}

function draftFor(row, scope) {
  const written = row.draft_json ? JSON.parse(row.draft_json) : null;
  return {
    id: specialistId(row.id),
    name: nameFor(scope),
    instructions: "Compare the original references and the five matching fields. Report the evidence and ask for human review. Do not match, close or change a payment.",
    knowledge: scope,
    // Who wrote the working instructions. The scope above always comes from the evidence rules.
    written_by: written ? "qwen" : "rules",
    card: written ?? templateCard(scope)
  };
}

function summary(row, cases = observations(row.id)) {
  const scope = parse(row);
  return {
    id: row.id,
    scope,
    finding: explain(scope),
    count: cases.length,
    case_ids: cases.map(c => c.case_id),
    routed_case_ids: cases.filter(c => c.routed_to_specialist === 1).map(c => c.case_id),
    status: row.status,
    draft: row.status === "OBSERVING" ? null : draftFor(row, scope),
    report: row.report_json ? JSON.parse(row.report_json) : null,
    approval: row.status === "APPROVED" ? { approver: MANAGER, reason: row.approval_reason, at: row.approved_at } : null
  };
}

export function getMomWorkspace() {
  return {
    threshold: MOM_THRESHOLD,
    patterns: db.prepare("SELECT * FROM mom_patterns ORDER BY rowid DESC").all().map(row => summary(row))
  };
}

// Replay the route, not a proposed payment match. Every observed case must
// return to the same evidence and no other ledger in the batch may be captured.
function replay(scope, observed) {
  const ledgers = db.prepare("SELECT * FROM ledger_transactions ORDER BY id").all();
  const settlements = db.prepare("SELECT * FROM settlement_transactions WHERE available_at <= ?").all(now());
  const linkedIds = linkedSettlementIds(), ledgerReferences = new Set(ledgers.map(l => cleanReference(l.reference)));
  const byLedger = new Map(db.prepare("SELECT ledger_id,id,type,proposed_action FROM reconciliation_cases").all().map(c => [c.ledger_id, c]));
  const expected = new Map(observed.map(c => [c.case_id, c.settlement_id]));
  const misses = [], unexpected = [];
  let observationsPassed = 0;
  for (const ledger of ledgers) {
    const c = byLedger.get(ledger.id);
    const result = novelReference(ledger, settlements, linkedIds, ledgerReferences);
    const scoped = result && sameNovelScope(scope, result.scope);
    if (expected.has(c?.id)) {
      if (scoped && result.settlement.id === expected.get(c.id) &&
          c.type === "Unmatched transaction" && c.proposed_action === "HUMAN_REVIEW_REQUIRED") observationsPassed++;
      else misses.push(c.id);
    } else if (scoped) {
      unexpected.push(c?.id ?? ledger.reference);
    }
  }

  // Synthetic near misses supplement the actual replay batch.
  const example = ledgers.find(l => expected.has(byLedger.get(l.id)?.id));
  let checks = [];
  if (example) {
    const row = settlements.find(s => s.id === expected.get(byLedger.get(example.id).id));
    if (row) {
      const route = (rows, links = new Set(), references = new Set()) => {
        const result = novelReference(example, rows, links, references);
        return Boolean(result && sameNovelScope(scope, result.scope));
      };
      checks = [
        ["Amount differs", !route([{ ...row, amount_minor: row.amount_minor + 1 }])],
        ["Account differs", !route([{ ...row, account_id: row.account_id + "-OTHER" }])],
        ["Wrong source", !route([{ ...row, source_system: "OTHER_SOURCE" }])],
        ["Wrong file version", !route([{ ...row, format_version: scope.format_version === "1" ? "2" : "1" }])],
        ["Different suffix", !route([{ ...row, reference: example.reference + (scope.suffix === "~OTHER" ? "~ANOTHER" : "~OTHER") }])],
        ["Duplicate candidates", !route([row, { ...row, id: -1 }])],
        ["Known exact reference present", !route([row, { ...row, id: -1, reference: example.reference }])],
        ["Evidence already linked", !route([row], new Set([String(row.id)]))],
        ["Conflicts with another ledger reference", !route([row], new Set(), new Set([cleanReference(row.reference)]))]
      ];
    }
  }
  const passed = observed.length >= MOM_THRESHOLD && observationsPassed === observed.length &&
    unexpected.length === 0 && checks.length > 0 && checks.every(([, pass]) => pass);
  return {
    passed, clock: now(),
    observations_passed: observationsPassed, observations_total: observed.length,
    other_ledgers_checked: ledgers.length - observed.length, unexpected_routes: unexpected, missed_cases: misses,
    checks: checks.map(([name, passed]) => ({ name, passed }))
  };
}

function testAndSave(row, observed, caseId) {
  const report = replay(parse(row), observed);
  const status = report.passed ? "TESTED_PASS" : "TESTED_FAIL";
  db.prepare("UPDATE mom_patterns SET status = ?, report_json = ? WHERE id = ?").run(status, JSON.stringify(report), row.id);
  if (row.status !== status) audit(caseId, MOM, report.passed ? "MOM_REPLAY_PASSED" : "MOM_REPLAY_FAILED",
    `${nameFor(parse(row))}: ${report.observations_passed}/${report.observations_total} observed cases reproduced, ${report.unexpected_routes.length} unexpected routes across ${report.other_ledgers_checked} other ledger records. No payments matched.`);
  return report;
}

// Invoked only when regular reconciliation leaves a new unresolved case.
// The group is based on observed record structure, not the injection label.
export const observeUnexplainedCase = db.transaction((caseRecord, ledger, settlements) => {
  const finding = novelReference(ledger, settlements, linkedSettlementIds(), allLedgerReferences());
  if (!finding) return;
  const { scope, settlement } = finding;
  const id = idFor(scope);
  db.prepare("INSERT OR IGNORE INTO mom_patterns(id,scope_json,status) VALUES (?,?,'OBSERVING')")
    .run(id, JSON.stringify(scope));
  const row = readPattern(id);
  const learned = row.status === "APPROVED";
  const inserted = db.prepare("INSERT OR IGNORE INTO mom_observations(case_id,pattern_id,settlement_id,routed_to_specialist) VALUES (?,?,?,?)")
    .run(caseRecord.id, id, settlement.id, Number(learned));
  if (!inserted.changes) return;
  if (learned) {
    audit(caseRecord.id, ORCHESTRATOR, "MOM_SPECIALIST_ROUTED",
      `Orchestrator → ${nameFor(scope)} (${specialistId(id)}) → Orchestrator. ${explain(scope)} Financial fields agree. Human review still required.`);
    return;
  }
  const observed = observations(id);
  audit(caseRecord.id, GENERALIST, "MOM_PATTERN_OBSERVED",
    `${explain(scope)} ${observed.length} distinct case(s) observed. No payment matched.`);
  if (observed.length < MOM_THRESHOLD) return;
  if (row.status === "OBSERVING") audit(caseRecord.id, MOM, "MOM_SPECIALIST_DRAFTED",
    `Drafted ${nameFor(scope)} (${specialistId(id)}) from ${observed.length} distinct cases. The draft cannot route cases or match payments.`);
  testAndSave(row, observed, caseRecord.id);
});

export function getMomCaseEvidence(caseRecord, ledger, settlements, context) {
  const row = db.prepare(`SELECT p.*, o.settlement_id, o.routed_to_specialist
    FROM mom_observations o JOIN mom_patterns p ON p.id = o.pattern_id WHERE o.case_id = ?`).get(caseRecord.id);
  if (!row) return null;
  const links = context ? (context.momLinkedIds ??= new Set(Object.values(context.links).map(String))) : linkedSettlementIds();
  const refs = context ? (context.momLedgerReferences ??= new Set(context.ledgers.map(l => cleanReference(l.reference)))) : allLedgerReferences();
  const found = novelReference(ledger, settlements, links, refs);
  if (!found || found.settlement.id !== row.settlement_id || !sameNovelScope(parse(row), found.scope)) return null;
  const learned = row.status === "APPROVED" && row.routed_to_specialist === 1;
  return {
    settlement: found.settlement,
    pattern: {
      id: row.id, finding: explain(found.scope),
      route: learned ? "learned_specialist" : "generalist",
      specialist: learned ? { id: specialistId(row.id), name: nameFor(found.scope) } : null
    }
  };
}

const fail = (status, text) => Object.assign(new Error(text), { status });

// What the Mom agent may show Qwen: the tested scope and the references of the observed cases.
export function momDraftRequest(id) {
  const row = readPattern(id);
  if (!row) throw fail(404, "Pattern not found.");
  if (row.status === "APPROVED") throw fail(409, "This specialist is already approved and is not rewritten.");
  if (row.status !== "TESTED_PASS") throw fail(409, "There is no tested specialist to write instructions for yet.");
  const examples = db.prepare(`SELECT o.case_id, l.reference AS ledger_reference, s.reference AS settlement_reference
    FROM mom_observations o
    JOIN reconciliation_cases c ON c.id = o.case_id
    JOIN ledger_transactions l ON l.id = c.ledger_id
    JOIN settlement_transactions s ON s.id = o.settlement_id
    WHERE o.pattern_id = ? ORDER BY o.case_id`).all(id);
  return { pattern: parse(row), examples };
}

const textList = (value, least, most) => Array.isArray(value) && value.length >= least && value.length <= most + 2 &&
  value.every(line => typeof line === "string" && line.trim() && line.length <= 300);

// Save instructions Qwen wrote. They are text only: the scope, the replay and the approval are untouched.
export function saveQwenDraft(id, card) {
  if (!card || typeof card.covers !== "string" || typeof card.job !== "string" ||
      !card.covers.trim() || !card.job.trim() || card.covers.length > 400 || card.job.length > 400 ||
      !textList(card.check_first, 3, 5) || !textList(card.never, 1, 4) || !textList(card.hand_to_person, 1, 3))
    throw fail(422, "Qwen's instructions were not in the expected shape, so the rules draft stays.");
  return db.transaction(() => {
    const row = readPattern(id);
    if (!row) throw fail(404, "Pattern not found.");
    if (row.status !== "TESTED_PASS") throw fail(409, "Only a tested, unapproved specialist can be rewritten.");
    const saved = {
      covers: card.covers.trim(), job: card.job.trim(),
      check_first: card.check_first.map(x => x.trim()), never: card.never.map(x => x.trim()),
      hand_to_person: card.hand_to_person.map(x => x.trim())
    };
    db.prepare("UPDATE mom_patterns SET draft_json = ? WHERE id = ?").run(JSON.stringify(saved), id);
    const observed = observations(id);
    audit(observed.at(-1).case_id, MOM, "MOM_SPECIALIST_WRITTEN",
      `Qwen wrote the working instructions for ${nameFor(parse(row))} (${specialistId(id)}). Its scope and replay are unchanged, and it is not active until a manager approves it.`);
    return summary(readPattern(id), observed);
  })();
}
export function approveMomSpecialist(id, reason) {
  if (typeof reason !== "string" || !reason.trim() || reason.trim().length > 500)
    throw fail(400, "Enter an approval reason of 1 to 500 characters.");
  const result = db.transaction(() => {
    const row = readPattern(id);
    if (!row) throw fail(404, "Pattern not found.");
    if (row.status === "APPROVED") throw fail(409, "This specialist was already approved.");
    if (row.status === "OBSERVING") throw fail(409, "There is no tested specialist to approve yet.");
    const observed = observations(id);
    const caseId = observed.at(-1).case_id;
    // Recheck the actual evidence at approval time, even if the saved report passed.
    const report = testAndSave(row, observed, caseId);
    if (!report.passed) return null;
    db.prepare("UPDATE mom_patterns SET status = 'APPROVED', approval_reason = ?, approved_at = ? WHERE id = ?")
      .run(reason.trim(), now(), id);
    audit(caseId, MANAGER, "MOM_SPECIALIST_APPROVED",
      `Approved ${nameFor(parse(row))} (${specialistId(id)}) for read-only case routing. Reason: ${reason.trim()}`);
    return summary(readPattern(id), observed);
  })();
  if (!result) throw fail(409, "The current replay did not pass. The specialist is not active.");
  return result;
}
