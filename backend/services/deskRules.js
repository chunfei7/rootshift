// Immediate, read-only advice from recorded evidence. The model is not needed
// to classify obvious exceptions or prepare a safe, narrowly scoped proposal.
const SYSTEMS = new Set(["SETTLEMENT_A", "SETTLEMENT_B"]);
const VERSIONS = new Set(["1", "2"]);
const SCOPE_ID = "PREFIX-B-V2";
const equal = ["amount_minor", "currency", "account_id", "transaction_date", "direction"];
const exactlyOne = c => c.related_settlements?.length === 1 ? c.related_settlements[0] : null;
const money = n => (n / 100).toLocaleString("en-US", {minimumFractionDigits: 2, maximumFractionDigits: 2});

export function sharedPrefixScope(cases) {
  let common = null;
  for (const c of cases) {
    const l = c.ledger, s = exactlyOne(c);
    if (!l?.reference || !s?.reference?.endsWith(l.reference) ||
        s.source_system !== l.expected_settlement_system ||
        !equal.every(f => l[f] != null && l[f] === s[f])) return null;
    const prefix = s.reference.slice(0, -l.reference.length);
    const version = String(s.format_version);
    if (!/^[A-Z0-9][A-Z0-9-]{0,9}$/.test(prefix) ||
        !SYSTEMS.has(s.source_system) || !VERSIONS.has(version)) return null;
    if (common && (prefix !== common.prefix || s.source_system !== common.source_system ||
        version !== common.format_version)) return null;
    common = {id: SCOPE_ID, reference_transform: "REMOVE_ONE_LEADING_LITERAL_PREFIX",
      prefix, source_system: s.source_system, format_version: version};
  }
  return common;
}

export function describeDeskCase(c) {
  const l = c.ledger, s = exactlyOne(c), type = c.type;
  const specialists = [];
  let referenceFinding;
  let reason, draft = null;
  const amountGap = s && Number.isInteger(s.amount_minor) && Number.isInteger(l?.amount_minor) &&
    l.currency === s.currency && s.amount_minor !== l.amount_minor;
  const scopedPrefix = s && s.source_system === "SETTLEMENT_B" && String(s.format_version) === "2" &&
    l.expected_settlement_system === s.source_system && s.reference === "OCBC-" + l.reference;
  if (c.novel_pattern) {
    specialists.push(c.novel_pattern.route);
    reason = `${c.novel_pattern.finding} The amount, currency, account, date and direction agree. The observed pattern is evidence for review, not permission to match.`;
    draft = `Hello settlement team, could you confirm the export reference format for ${l.reference}? The settlement file shows ${s.reference}.`;
  } else if (type === "Prefix mismatch") {
    specialists.push("reference");
    reason = "The recorded references differ by a leading prefix. The fix still needs its normal checks and approval.";
  } else if (type === "Delayed settlement") {
    specialists.push("late_payment");
    reason = s ? "A settlement record is available. The backend checks whether it can be matched." :
      "The settlement record has not arrived. The backend checks arrivals and the cutoff.";
  } else if (amountGap && (scopedPrefix || type === "Amount mismatch")) {
    if (scopedPrefix) {
      specialists.push("reference");
      referenceFinding = "The references differ by an OCBC- prefix.";
    }
    specialists.push("amount");
    reason = `The settlement amount is ${l.currency} ${money(Math.abs(s.amount_minor - l.amount_minor))} ${s.amount_minor > l.amount_minor ? "higher" : "lower"}. A reference fix cannot resolve an amount difference.`;
    draft = `Hello settlement team, could you confirm the amount and reference for ${l.reference} on ${l.transaction_date}? Our ledger shows ${l.currency} ${money(l.amount_minor)}. Your record ${s.reference} shows ${s.currency} ${money(s.amount_minor)}.`;
  } else {
    specialists.push("missing_or_duplicate");
    reason = type === "Ambiguous match"
      ? "More than one settlement record could match. A person must check which is correct."
      : "No unique, eligible settlement match was confirmed. A person must check the evidence.";
    draft = `Hello settlement team, could you confirm the correct settlement record for ${l.reference} on ${l.transaction_date}?`;
  }
  return {
    case_id: c.case_id, specialists,
    // Preserve the two-way hand-off contract, explicitly attributed to rules.
    handoffs: specialists.flatMap((key, index) => {
      const next = specialists[index + 1];
      return [
        {from:"orchestrator", to:key, message:"Routed by the recorded evidence."},
        {from:key, to:"orchestrator", status:next ? "needs_other" : "done",
          ...(next ? {next_specialist:next} : {}),
          message:key === "reference" && referenceFinding ? referenceFinding : reason}
      ];
    }),
    trace: [], instructions: {}, knowledge: {},
    explanation: [referenceFinding, reason].filter(Boolean).join(" "),
    decision_draft: draft ? {recommended_decision: "ESCALATE", reason: [referenceFinding, reason].filter(Boolean).join(" "), draft_query: draft} : null,
    mode: "rule-based"
  };
}
