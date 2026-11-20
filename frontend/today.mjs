// The Today screen: the morning's payments as a short to-do list, one row per kind of problem.
// Pure grouping only. The backend decides every outcome; this just sorts what it reports.

const GROUPS = [
  { id: 'cause', title: 'Same cause', hint: 'One fix clears all of them', tag: 'One fix' },
  { id: 'two', title: 'Two problems at once', hint: 'Reference and amount both differ', tag: 'Human review' },
  { id: 'amount', title: 'Amounts differ', hint: 'The money is not the same', tag: 'Human review' },
  { id: 'unclear', title: 'No clear match', hint: 'More than one record fits, or none does', tag: 'Human review' },
  { id: 'novel', title: 'New kind of problem', hint: 'A pattern no specialist knew', tag: 'Human review', optional: true },
  { id: 'overdue', title: 'Still missing after the deadline', hint: 'The record never arrived', tag: 'Human review', optional: true },
  { id: 'review', title: 'Under review', hint: 'Their fix is suspended until a manager decides', tag: 'Human review', optional: true },
  { id: 'waiting', title: 'Waiting for a record', hint: 'The other side has not sent it yet', tag: 'Wait' },
  { id: 'check', title: 'Double-check', hint: 'One in ten automatic fixes', tag: 'Check', optional: true },
];

// Which group a payment belongs to, whatever its current state.
function kindOf(c) {
  if (c.type === 'Prefix mismatch') return 'cause';
  if (c.type === 'Amount mismatch') return 'amount';
  if (c.type === 'Delayed settlement') return 'late';
  if (c.type === 'Unmatched transaction' && c.raw?.proposed_action === 'ESCALATE_MIXED') return 'two';
  if (c.raw?.novel_pattern) return 'novel';
  return 'unclear';
}

/*
  cases:   the desk's cases ({id, type, status, raw})
  outcome: id -> 'needs_person' | 'waiting' | 'matched' | 'known_fix' (from the backend's run)
  underReview: id -> true while the fix that matched this payment is suspended (a recall)
  checksPaused: true while the fix is suspended, so its double-checks are not waiting for her
  Returns every group in a fixed order. items are the payments still open in that group;
  total is how many it ever held; done means it had some and none are left.
*/
export function todayGroups({ cases, outcome, underReview = () => false, checksPaused = false }) {
  const decided = (c) => Boolean(c.raw?.reviewer?.decision);
  const open = { cause: [], two: [], amount: [], unclear: [], novel: [], overdue: [], review: [], waiting: [], check: [] };
  const total = { cause: 0, two: 0, amount: 0, unclear: 0, novel: 0, overdue: 0, review: 0, waiting: 0, check: 0 };

  for (const c of cases) {
    const kind = kindOf(c);
    const state = outcome(c.id);

    if (c.raw?.spot_check) {
      total.check += 1;
      if (c.raw.spot_check.status === 'pending' && !checksPaused) open.check.push(c);
    }

    if (kind === 'late') {
      // Every late payment counts here, so the row reads Done once none is still waiting.
      total.waiting += 1;
      if (state === 'waiting') open.waiting.push(c);
      else if (state === 'needs_person') { total.overdue += 1; if (!decided(c)) open.overdue.push(c); }
      continue;
    }

    total[kind] += 1;
    if (kind === 'cause') {
      // A match that was undone is with a reviewer: sentForReview counts it, so it is not on her list.
      if (c.status === 'Escalated') continue;
      // Matched, but the fix is suspended: it is not handled until a manager decides.
      if (underReview(c.id)) { total.review += 1; open.review.push(c); }
      else if (c.status !== 'Resolved' && !decided(c)) open.cause.push(c);
    } else if (state === 'needs_person' && !decided(c)) {
      open[kind].push(c);
    }
  }

  return GROUPS
    .filter((g) => !g.optional || total[g.id] > 0)
    .map(({ optional, ...g }) => ({
      ...g,
      items: open[g.id],
      total: total[g.id],
      done: total[g.id] > 0 && open[g.id].length === 0,
    }));
}

// Payments a person has handed to a reviewer and that are not matched yet. They are no longer
// on her list, but they are still part of the batch, so the tiles must show them.
export function sentForReview(cases) {
  return cases.filter((c) => c.status !== 'Resolved' &&
    (c.raw?.reviewer?.decision || (c.type === 'Prefix mismatch' && c.status === 'Escalated'))).length;
}

// Payments that need a decision or a fix from a person right now.
export function needsYou(groups) {
  return groups
    .filter((g) => g.tag === 'One fix' || g.tag === 'Human review')
    .reduce((sum, g) => sum + g.items.length, 0);
}

// The row to open first: the first one with something she can act on.
export function defaultGroup(groups) {
  const actionable = groups.find((g) => g.items.length && g.tag !== 'Wait');
  return (actionable || groups[0]).id;
}

/*
  How far a fix is trusted, in plain words. It starts untrusted, is on probation once a
  manager approves it, is trusted when every double-check has come back clean, and is
  suspended the moment a double-check reports a problem.
  checks: how many of its automatic fixes are flagged for a double-check, by result.
*/
export function trustStatus({ approved, suspended, checks, carriedTrusted = false }) {
  const flagged = checks.pending + checks.confirmed + checks.problem;
  if (suspended) {
    return { level: 'Suspended', tone: 'warn', detail: 'A double-check reported a problem. A manager must review it before it can work again.' };
  }
  if (!approved) {
    return { level: 'Not trusted yet', tone: '', detail: 'It cannot change anything until a manager approves it.' };
  }
  if (carriedTrusted && !checks.problem) {
    return { level: 'Trusted', tone: 'ok', detail: 'It earned trust on an earlier day. One in ten of its fixes is still checked.' };
  }
  if (flagged && !checks.pending && !checks.problem) {
    return { level: 'Trusted', tone: 'ok', detail: `All ${flagged} double-checks came back clean. One in ten is still checked.` };
  }
  return { level: 'On probation', tone: 'note', detail: flagged ? `On probation until its double-checks pass: ${checks.confirmed} of ${flagged} done so far.` : 'New fix: on probation until its double-checks pass, one in ten.' };
}

/*
  What the lead agent sent to each specialist, and how many of those Qwen has reviewed so far.
  runCases: the backend run's cases ({case_id, specialists, morning_ai?}).
  prevented: id -> true when a fix approved before the run matched the payment, so it never opened.
*/
export function agentBoard(runCases, { prevented = () => false } = {}) {
  const keys = ['reference', 'amount', 'late_payment', 'missing_or_duplicate'];
  const routed = runCases.filter((r) => r.specialists?.length);
  const sent = routed.filter((r) => !prevented(r.case_id));
  return {
    sent: sent.length,
    byFix: routed.length - sent.length,
    reviewed: sent.filter((r) => r.morning_ai).length,
    toTwo: sent.filter((r) => r.specialists.length > 1).length,
    specialists: keys.map((key) => {
      const mine = sent.filter((r) => r.specialists.includes(key));
      return { key, assigned: mine.length, reviewed: mine.filter((r) => r.morning_ai).length };
    }),
  };
}

/*
  Who did what on a fix: who proposed it, whether the rules tested it, and where approval stands.
  Qwen is named only when Qwen wrote that version (proposed_by ROOTSHIFT-AGENT).
*/
export function fixTrail({ proposedBy, status } = {}) {
  if (!status) return [];
  const who = proposedBy === 'ROOTSHIFT-AGENT' ? 'Qwen'
    : proposedBy === 'ROOTSHIFT-RULES' || proposedBy === 'SYSTEM' ? 'Rules' : 'A person';
  const proposed = { label: `${who} proposed`, state: 'done' };
  if (status === 'PROPOSED') return [proposed, { label: 'Not tested yet', state: 'now' }, { label: 'Manager approves', state: 'todo' }];
  if (status === 'TESTED_FAIL') return [proposed, { label: 'Failed its tests', state: 'bad' }, { label: 'Cannot be approved', state: 'todo' }];
  const last = status === 'APPROVED' ? { label: 'Manager approved', state: 'done' }
    : status === 'REVOKED' ? { label: 'Suspended', state: 'bad' }
    : status === 'TESTED_PASS' ? { label: 'Waiting for a manager', state: 'now' }
    : { label: 'Withdrawn', state: 'todo' };
  return [proposed, { label: 'Rules tested', state: 'done' }, last];
}
