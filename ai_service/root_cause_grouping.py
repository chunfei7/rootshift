
from collections import defaultdict

try:
    from .ai_investigation import investigate_case_verified
except ImportError:
    from ai_investigation import investigate_case_verified


def _reference_pattern(case):
    """Identify the exact OCBC- prefix mismatch pattern."""
    ledger = case.get("ledger")
    settlement = case.get("settlement")

    if not isinstance(ledger, dict) or not isinstance(settlement, dict):
        return None

    left = ledger.get("reference")
    right = settlement.get("reference")

    if not isinstance(left, str) or not isinstance(right, str):
        return None

    if right == "OCBC-" + left:
        return "SETTLEMENT_ADDS_OCBC_PREFIX"

    if left == "OCBC-" + right:
        return "LEDGER_ADDS_OCBC_PREFIX"

    return None


def group_by_root_cause(cases):
    """
    Group exceptions using specific observed patterns.

    Shared patterns are hypotheses, not proof of a
    common upstream system defect.
    """
    groups = defaultdict(list)

    for case in cases:
        result = investigate_case_verified(case)
        cause = result["root_cause"]

        if cause == "REFERENCE_FORMAT_MISMATCH":
            pattern = _reference_pattern(case)

            # Do not group uncertain patterns together.
            if pattern is None:
                pattern = f"UNKNOWN_{case.get('case_id', id(case))}"

        elif cause == "DELAYED_SETTLEMENT":
            pattern = "SETTLEMENT_PENDING"

        elif cause == "AMOUNT_MISMATCH":
            pattern = "AMOUNT_DISCREPANCY"

        else:
            pattern = f"UNCLASSIFIED_{case.get('case_id', id(case))}"

        groups[(cause, pattern)].append({
            "case_id": case.get("case_id"),
            "investigation": result,
            "case": case
        })

    output = []

    for (cause, pattern), members in groups.items():
        output.append({
            "root_cause": cause,
            "pattern": pattern,
            "count": len(members),
            "case_ids": [m["case_id"] for m in members],
            "shared_cause_confirmed": False,
            "evidence": (
                "Records exhibit the same observed exception pattern. "
                "A common upstream cause requires further confirmation."
            )
        })

    return sorted(
        output,
        key=lambda group: (-group["count"], group["pattern"])
    )


def generate_rule_proposals(groups):
    """
    Generate narrowly scoped advisory rule proposals.

    Proposals are never approved or executed here.
    """
    proposals = []

    for group in groups:
        if (
            group["pattern"] != "SETTLEMENT_ADDS_OCBC_PREFIX"
            or group["count"] < 2
        ):
            continue

        proposals.append({
            "rule_id": "NORMALIZE_OCBC_SETTLEMENT_PREFIX",
            "root_cause": group["root_cause"],
            "description": (
                "Propose removing the exact OCBC- prefix "
                "during settlement reference comparison."
            ),
            "scope": {
                "system": "synthetic settlement import",
                "field": "reference",
                "prefix": "OCBC-"
            },
            "affected_case_ids": group["case_ids"],
            "required_checks": [
                "Unique one-to-one transaction matching",
                "Matching amount and currency",
                "Matching account and transaction date",
                "No reference collisions",
                "Historical replay and counterexample testing",
                "Human approval before rule activation"
            ],
            "status": "PROPOSED_NOT_APPROVED",
            "execution_authorized": False
        })

    return proposals
