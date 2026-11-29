# Yunfei — Evidence-driven AI Routing & Safety Evaluation

This is a **reviewable contribution** designed against the team's PR #21 source snapshot. All records and policies here are **synthetic demonstration data**, **not OCBC rules**. No module here is allowed to change bank transactions, approve rules, or create reconciliation links.

## Why this change matters

Previously, `run_orchestration()` selected **one specialist from the backend case type**. The synthetic mixed case `L0120` combines:

- Ledger reference `TRX38304646` versus settlement `OCBC-TRX38304646` (scoped Settlement B v2 prefix)
- Ledger **USD 4,656.33** versus settlement **USD 4,706.33** (difference **USD 50.00**)

The current backend can classify that case as `Unmatched transaction`. A type-only route sends it to `missing_or_duplicate`, losing the opportunity to explicitly investigate **both** discrepancies. This change uses *transaction evidence*, not AI assertions, to select **reference → orchestrator → amount**, followed by a human handoff. The original case remains one case. It never automatically matches.

## Implemented changes

- `evidence_routing.py` — deterministic detection of a scoped literal reference prefix and minor-unit amount differences; rejects wrong source/version, multiple candidates, contradictory account/currency/date/direction, and incomplete fields as grounds for the *two-specialist* route. No change to the authoritative backend's matching rules.
- `orchestration.py` — preserves the existing `orchestration.specialist` field for backwards compatibility; adds `specialists`, `evidence_signals`, `handoffs`, `trace`, `findings`, and `human_review_required`. Supports sequential **up to two** Qwen specialists when configured; offline mode uses actual deterministic evidence observations and is explicitly labelled `rule-based` (it does not falsely claim Qwen was called).
- A **shared ten-lookup budget** for both specialists, read-only tool trace, fixed routing override when an LLM chooses the wrong specialist, and human escalation when a specialist fails or returns malformed/unsafe output. The decision draft and authoritative recommended next step do **not** come from untrusted model free-form output.
- `test_evidence_routing.py` — real-fixture, adversarial and mocked-Qwen tests covering mixed routing, handoffs, failure recovery, scope restrictions, false positives, tool limits, and execution authorisation attempts. No API credentials required.
- `evaluate_routing.py` — an offline, reproducible scorer over the **81 initial synthetic exception cases** at 09:00, excluding future settlement arrivals.
- `test_orchestration.py` — one existing fixture test updated: the old examples were contradictory (e.g., labelled *Prefix mismatch* with matching references and unequal amounts). It now uses consistent scenarios and still verifies each old route.

## Local verification (repo root)

```powershell
python -m unittest discover -s ai_service -p "test_*.py"
python -m ai_service.evaluate_routing
node --test validation/test/validation.test.mjs validation/test/backendConformance.test.mjs validation/test/mixedException.test.mjs validation/test/orchestratorContract.test.mjs backend/test/orchestrator.test.mjs
```

At development snapshot: **52/52 Python tests passed**; **61/61 active Node tests passed**, **1 Node integration test skipped**. The offline scorer recorded **81/81 correct planned specialist routes and zero missing human-review flags** for its targeted high-risk scenarios. This is *not* an LLM accuracy result. Most single-issue routes still use the backend's existing case type; routing improvement is especially meaningful for the mixed case.

To save a local report:

```powershell
python -m ai_service.evaluate_routing --output ai-routing-results.json
```

Do not commit the generated report unless the team wants it in the repo.

## Output example (offline mixed case)

```json
{
  "orchestration": {
    "mode": "rule-based",
    "specialists": ["reference", "amount"],
    "evidence_signals": ["scoped_reference_prefix", "amount_difference", "mixed_reference_amount"],
    "human_review_required": true,
    "decision_draft": {"recommended_decision": "ESCALATE"},
    "execution_authorized": false
  }
}
```

*Illustration:* Actual payload includes additional fields and a two-specialist handoff/trace. Deterministic offline handoffs must not be presented as Qwen Agent calls.

## Explicit integration boundaries

1. **No new `/api/orchestrator/run` endpoint** is included. That is separate backend/batch-API integration work, and the existing skipped live end-to-end test remains skipped until the endpoint lands.
2. The new `handoffs` data is in the **per-case** `/investigate` response's `orchestration` object. The planned batch endpoint can consume/map it, but must still supply stable `ledger_id`, normalized lowercase `risk` and the 200-payment summary to satisfy `validation/orchestratorContract.mjs`.
3. Real Qwen-Agent network requests were **not** exercised during local verification (no credentials). Mocked Qwen responses test routing, malformed results, failure recovery, and decision guardrails.
4. Evidence-based routing **does not replace** the backend's `executionDecision()` or `resolveCase()` gate. The backend must remain solely responsible for changing reconciliation state.
5. Scoped prefix recognition for investigation is **not the same as rule approval**. The AI may observe the prefix *before* a human approves the rule; it may never apply the rule.
6. This patch is based on the **exported PR #21 snapshot**, not guaranteed to match newer branch commits. Check `git apply --check` and run tests on a **separate worktree** before asking the team to review.

## Before a competition demo

- Run the combined Python suite in the team's Python environment and the Node suite in its installed backend environment.
- Verify actual Qwen tool invocation with **synthetic** case data and a properly configured provider, checking that agents report back and do not exceed tool limits.
- Verify the complete new Orchestrator Desk batch endpoint **only after** its code is merged; do not report the skipped test as a pass.
- Ask Chunfei to review the chosen output shapes and Peiling to confirm the backend contract. Keep the AI advisory-only.
