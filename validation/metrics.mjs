// Evaluation metrics for the demo. Every rate carries its numerator and denominator.

const rate = (numerator, denominator) => ({ value: denominator ? numerator / denominator : null, numerator, denominator });

// comparison: compareRules() output. challengeReport: runChallenges() output for the candidate.
export function evaluationMetrics({ comparison, challengeReport, registry = null }) {
  const b = comparison.baseline, c = comparison.candidate;
  const manualBefore = b.exceptions + b.pending;
  const manualAfter = c.exceptions + c.pending;
  return {
    transactions: b.score.total,
    matched: { before: b.matched, after: c.matched },
    cases_needing_attention: { before: manualBefore, after: manualAfter, avoided: manualBefore - manualAfter },
    exceptions_by_category_after: c.by_category,
    match_accuracy_after: c.score.match_precision,
    decision_accuracy_after: c.score.accuracy,
    wrong_matches_after: c.score.wrong_matches,
    regressions: comparison.regressions.length,
    counterexamples: rate(challengeReport.passed, challengeReport.total),
    rule_events: registry ? registry.events.length : null,
    note: 'Measured on synthetic data against the answer key; not production accuracy or time saved.',
  };
}

export { rate };
