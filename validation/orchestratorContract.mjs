/**
 * ROOTSHIFT: read-only validator for the proposed Orchestrator Desk response.
 *
 * This module validates a RESPONSE CONTRACT, not the live backend or Qwen.
 * It does not approve, match, mutate, or read evaluation answers.
 *
 * The shared plan allows `cases` to list only exceptions, while `summary`
 * accounts for all 200 ledger transactions. This deliberately does not
 * require cases.length === summary.total.
 */

const SUMMARY_BUCKETS = ['matched', 'known_fix', 'waiting', 'needs_person'];
export const VALID_OUTCOMES = new Set(SUMMARY_BUCKETS);
export const VALID_RISKS = new Set(['low', 'medium', 'high']);
export const SPECIALISTS = new Set([
  'reference', 'late_payment', 'amount', 'missing_or_duplicate', 'generalist', 'learned_specialist',
]);
export const RETURN_STATUSES = new Set(['done', 'not_mine', 'needs_other']);

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;

// Block ONLY potentially state-changing tool *names*. Reading candidate
// records or an approved rule is still permitted; changing them is not.
const MUTATION_VERBS = new Set([
  'apply', 'approve', 'insert', 'update', 'delete', 'write', 'close',
  'execute', 'commit', 'mutate', 'link', 'resolve', 'persist', 'reconcile',
]);

function mutatingStep(step) {
  const tokens = String(step).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return tokens.length > 0 && MUTATION_VERBS.has(tokens[0]);
}

/**
 * @param {unknown} payload The JSON returned by GET/POST /orchestrator/run.
 * @param {object} options Optional extra checks for final integration.
 * @param {number} options.expectedTotal Expected transaction total (default 200).
 * @param {number} options.expectedCaseCount Number of exception entries (if known).
 * @param {string|string[]} options.mixedLedgerId Require one two-specialist case per ledger ID.
 * @returns {{ok: boolean, errors: string[]}}
 */
export function validateOrchestratorRun(payload, options = {}) {
  const { expectedTotal = 200, expectedCaseCount, mixedLedgerId } = options;
  const errors = [];
  const issue = (path, detail) => errors.push(`${path}: ${detail}`);

  if (!isObject(payload)) {
    return { ok: false, errors: ['response: expected a JSON object'] };
  }

  const summary = payload.summary;
  if (!isObject(summary)) {
    issue('summary', 'expected an object');
  } else {
    for (const field of ['total', ...SUMMARY_BUCKETS]) {
      if (!Number.isSafeInteger(summary[field]) || summary[field] < 0) {
        issue(`summary.${field}`, 'expected a non-negative integer');
      }
    }
    if (Number.isSafeInteger(summary.total) && summary.total !== expectedTotal) {
      issue('summary.total', `expected ${expectedTotal} transactions`);
    }
    if (SUMMARY_BUCKETS.every(key => Number.isSafeInteger(summary[key]) && summary[key] >= 0)
        && Number.isSafeInteger(summary.total)) {
      const counted = SUMMARY_BUCKETS.reduce((sum, key) => sum + summary[key], 0);
      if (counted !== summary.total) {
        issue('summary', `outcome buckets total ${counted}, not ${summary.total}`);
      }
    }
  }

  if (!Array.isArray(payload.cases)) {
    issue('cases', 'expected an array');
    return { ok: errors.length === 0, errors };
  }
  if (expectedCaseCount !== undefined && payload.cases.length !== expectedCaseCount) {
    issue('cases', `expected ${expectedCaseCount} case entries, got ${payload.cases.length}`);
  }

  const seenCases = new Set();
  const seenLedger = new Set();
  // One ledger ID, or a list of them: each must be exactly one mixed case.
  const mixedIds = new Set([].concat(mixedLedgerId ?? []));
  let mixedCases = 0;
  for (const [index, entry] of payload.cases.entries()) {
    const path = `cases[${index}]`;
    if (!isObject(entry)) {
      issue(path, 'expected an object');
      continue;
    }
    if (!nonempty(entry.case_id)) {
      issue(`${path}.case_id`, 'expected a non-empty case ID');
    } else if (seenCases.has(entry.case_id)) {
      issue(`${path}.case_id`, 'duplicate case ID');
    } else {
      seenCases.add(entry.case_id);
    }
    if (entry.ledger_id !== undefined) {
      if (!nonempty(entry.ledger_id)) {
        issue(`${path}.ledger_id`, 'expected a non-empty ledger ID');
      } else if (seenLedger.has(entry.ledger_id)) {
        issue(`${path}.ledger_id`, 'one ledger transaction must not appear as two cases');
      } else {
        seenLedger.add(entry.ledger_id);
      }
    }
    if (!isObject(entry.risk)) {
      issue(`${path}.risk`, 'expected an object with level and reason');
    } else {
      if (!VALID_RISKS.has(entry.risk.level)) {
        issue(`${path}.risk.level`, 'must be low, medium or high');
      }
      if (!nonempty(entry.risk.reason)) {
        issue(`${path}.risk.reason`, 'expected an explanation');
      }
    }
    if (!VALID_OUTCOMES.has(entry.outcome)) {
      issue(`${path}.outcome`, 'invalid case outcome');
    }
    // A high-risk case cannot be presented as automatically matched by the
    // initial desk workflow. A future approved action requires its own audit.
    if (entry.risk?.level === 'high' && ['matched', 'known_fix'].includes(entry.outcome)) {
      issue(`${path}.outcome`, 'high-risk case needs an auditable human decision');
    }

    let chosen = new Set();
    if (!Array.isArray(entry.handoffs)) {
      issue(`${path}.handoffs`, 'expected an array');
    } else {
      const active = new Set();
      for (const [stepIndex, handoff] of entry.handoffs.entries()) {
        const hp = `${path}.handoffs[${stepIndex}]`;
        if (!isObject(handoff)) {
          issue(hp, 'expected an object');
          continue;
        }
        if (!nonempty(handoff.message)) issue(`${hp}.message`, 'expected a reason or finding');
        if (handoff.from === 'orchestrator' && SPECIALISTS.has(handoff.to)) {
          if (active.size !== 0) {
            issue(hp, 'a specialist must report back before another is called');
          }
          chosen.add(handoff.to);
          active.add(handoff.to);
        } else if (SPECIALISTS.has(handoff.from) && handoff.to === 'orchestrator') {
          if (!active.has(handoff.from)) issue(hp, 'specialist returned without being called');
          else active.delete(handoff.from);
          if (!RETURN_STATUSES.has(handoff.status)) {
            issue(`${hp}.status`, 'specialist return must be done, not_mine or needs_other');
          }
          if (handoff.status === 'needs_other'
              && handoff.next_specialist !== undefined
              && !SPECIALISTS.has(handoff.next_specialist)) {
            issue(`${hp}.next_specialist`, 'unknown next specialist');
          }
        } else if (handoff.from === 'orchestrator'
                   && ['person', 'analyst', 'mei_ling'].includes(handoff.to)) {
          if (active.size !== 0) issue(hp, 'cannot hand over while a specialist is still active');
        } else {
          issue(hp, 'invalid hand-off direction; specialists must report via orchestrator');
        }
      }
      if (active.size > 0) issue(`${path}.handoffs`, 'specialist has not reported back');
      if (chosen.size > 2) issue(`${path}.handoffs`, 'more than two specialists were called');
    }

    if (!Array.isArray(entry.trace)) {
      issue(`${path}.trace`, 'expected an array');
    } else {
      for (const [stepIndex, trace] of entry.trace.entries()) {
        const tp = `${path}.trace[${stepIndex}]`;
        if (!isObject(trace)) {
          issue(tp, 'expected an object');
          continue;
        }
        if (!(SPECIALISTS.has(trace.agent) || trace.agent === 'orchestrator')) {
          issue(`${tp}.agent`, 'unknown agent');
        }
        if (!nonempty(trace.step)) issue(`${tp}.step`, 'expected a tool/step name');
        else if (mutatingStep(trace.step)) issue(`${tp}.step`, 'agent trace must be read-only');
        if (!nonempty(trace.saw)) issue(`${tp}.saw`, 'expected a short evidence result');
      }
    }

    if (mixedIds.has(entry.ledger_id)) {
      mixedCases += 1;
      if (entry.risk?.level !== 'high') issue(`${path}.risk.level`, 'mixed discrepancy must be high risk');
      if (entry.outcome !== 'needs_person') issue(`${path}.outcome`, 'mixed discrepancy must reach a person');
      if (!chosen.has('reference') || !chosen.has('amount') || chosen.size !== 2) {
        issue(`${path}.handoffs`, 'mixed discrepancy must visit reference and amount specialists');
      }
      if (entry.handoffs?.filter(h => h?.from === 'reference' && h?.to === 'orchestrator').length !== 1
          || entry.handoffs?.filter(h => h?.from === 'amount' && h?.to === 'orchestrator').length !== 1) {
        issue(`${path}.handoffs`, 'both specialists must report back to the orchestrator');
      }
    }
    if (entry.decision_draft !== null && entry.decision_draft !== undefined
        && !isObject(entry.decision_draft)) {
      issue(`${path}.decision_draft`, 'must be null or a structured object');
    }
  }
  if (mixedIds.size === 1 && mixedCases !== 1) {
    issue('cases', `expected exactly one ${[...mixedIds][0]} mixed exception; found ${mixedCases}`);
  } else if (mixedIds.size > 1 && mixedCases !== mixedIds.size) {
    issue('cases', `expected one mixed exception for each of ${[...mixedIds].join(', ')}; found ${mixedCases}`);
  }
  return { ok: errors.length === 0, errors };
}

export function assertOrchestratorRun(payload, options = {}) {
  const result = validateOrchestratorRun(payload, options);
  if (!result.ok) {
    throw new Error(`Orchestrator contract violation:\n${result.errors.join('\n')}`);
  }
  return payload;
}
