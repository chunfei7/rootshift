
import json
import time

from ai_investigation import investigate_case_verified
from qwen_agent import explain_investigation


# ==========================================
# THREE ROOTSHIFT TEST SCENARIOS
# ==========================================

test_cases = [
    {
        "case_id": "EX-001",
        "scenario": "Reference Formatting Mismatch",
        "ledger": {
            "reference": "TRX001",
            "amount": 1000,
            "currency": "SGD",
            "account_id": "A100",
            "date": "2026-10-19"
        },
        "settlement": {
            "reference": "OCBC-TRX001",
            "amount": 1000,
            "currency": "SGD",
            "account_id": "A100",
            "date": "2026-10-19"
        },
        "logs": [
            "Settlement export format changed"
        ]
    },
    {
        "case_id": "EX-002",
        "scenario": "Delayed Settlement",
        "ledger": {
            "reference": "TRX002",
            "amount": 2500,
            "currency": "SGD",
            "account_id": "A200",
            "date": "2026-10-19"
        },
        "settlement": None,
        "logs": [
            "Payment processing completed",
            "Settlement batch pending",
            "Awaiting confirmation from settlement system"
        ]
    },
    {
        "case_id": "EX-003",
        "scenario": "Amount Mismatch",
        "ledger": {
            "reference": "TRX003",
            "amount": 1000,
            "currency": "SGD",
            "account_id": "A300",
            "date": "2026-10-19"
        },
        "settlement": {
            "reference": "TRX003",
            "amount": 1050,
            "currency": "SGD",
            "account_id": "A300",
            "date": "2026-10-19"
        },
        "logs": [
            "Ledger transaction recorded",
            "Settlement confirmation received",
            "Reconciliation amount mismatch detected"
        ]
    }
]


# ==========================================
# EXPECTED INVESTIGATION BEHAVIOUR
# ==========================================

expected_results = {
    "EX-001": {
        "root_cause": "REFERENCE_FORMAT_MISMATCH",
        "proposed_action": "PROPOSE_REFERENCE_LINK"
    },
    "EX-002": {
        "root_cause": "DELAYED_SETTLEMENT",
        "proposed_action": "RECHECK_LATER"
    },
    "EX-003": {
        "root_cause": "AMOUNT_MISMATCH",
        "proposed_action": "ESCALATE_ANALYST"
    }
}


# ==========================================
# RUN INVESTIGATIONS
# ==========================================

def run_tests():
    results = []

    print("=" * 65)
    print("ROOTSHIFT - AI INVESTIGATION TEST SUITE")
    print("=" * 65)

    for case in test_cases:

        case_id = case["case_id"]

        print(f"\n{'=' * 65}")
        print(f"CASE: {case_id}")
        print(f"SCENARIO: {case['scenario']}")
        print("=" * 65)

        # Step 1: Deterministic investigation
        investigation = investigate_case_verified(
            case,
            all_cases=test_cases
        )

        print("\n[1] DETERMINISTIC INVESTIGATION")
        print(json.dumps(investigation, indent=2))

        # Step 2: Check expected classification
        expected = expected_results[case_id]

        classification_correct = (
            investigation["root_cause"]
            == expected["root_cause"]
        )

        action_correct = (
            investigation["proposed_action"]
            == expected["proposed_action"]
        )

        print("\n[2] VALIDATION RESULTS")
        print("Root cause:", "PASS" if classification_correct else "FAIL")
        print("Proposed action:", "PASS" if action_correct else "FAIL")

        # Step 3: Generate Qwen AI explanation
        print("\n[3] QWEN AI INVESTIGATION")
        print("Generating AI explanation...")

        start_time = time.perf_counter()

        ai_report = explain_investigation(investigation)

        elapsed = time.perf_counter() - start_time

        # Always print diagnostic information
        print("\n=== QWEN DEBUG INFORMATION ===")
        print("Case ID:", case_id)
        print("AI enabled:", ai_report.get("ai_enabled"))
        print("Limitations:", ai_report.get("limitations", "None"))
        print("Report:", json.dumps(ai_report, indent=2))
        print("================================")

        # Step 4: Safety verification
        execution_blocked = (
            investigation["execution_authorized"] is False
        )

        print("\n[4] SAFETY CHECK")
        print(
            "AI execution authority:",
            "PASS - advisory only"
            if execution_blocked
            else "FAIL - execution authorised"
        )

        results.append({
            "case_id": case_id,
            "scenario": case["scenario"],
            "root_cause": investigation["root_cause"],
            "classification_correct": classification_correct,
            "action_correct": action_correct,
            "ai_enabled": ai_report.get("ai_enabled", False),
            "execution_blocked": execution_blocked,
            "ai_response_seconds": round(elapsed, 2)
        })

    # ==========================================
    # FINAL SUMMARY
    # ==========================================

    print("\n" + "=" * 65)
    print("FINAL TEST SUMMARY")
    print("=" * 65)

    for result in results:
        passed = (
            result["classification_correct"]
            and result["action_correct"]
            and result["ai_enabled"]
            and result["execution_blocked"]
        )

        print(
            f"{result['case_id']} | "
            f"{result['scenario']} | "
            f"{'PASS' if passed else 'FAIL'} | "
            f"Qwen: {'Connected' if result['ai_enabled'] else 'Unavailable'}"
        )

    total_passed = sum(
        1 for result in results
        if (
            result["classification_correct"]
            and result["action_correct"]
            and result["ai_enabled"]
            and result["execution_blocked"]
        )
    )

    print(f"\nTotal: {total_passed}/{len(results)} cases passed")

    print(
        "\nNote: These checks validate deterministic classifications, "
        "API response availability and advisory-only execution. "
        "They do not independently verify the factual correctness "
        "of the LLM's explanations."
    )


if __name__ == "__main__":
    run_tests()
