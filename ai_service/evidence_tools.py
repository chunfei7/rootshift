
from decimal import Decimal, InvalidOperation


REQUIRED_FIELDS = (
    "reference",
    "amount",
    "currency",
    "account_id",
    "date",
)


def validate_record(record):
    """Check whether a transaction record has usable evidence."""
    if not isinstance(record, dict):
        return {
            "valid": False,
            "missing_fields": list(REQUIRED_FIELDS),
            "invalid_fields": [],
        }

    missing = [
        field for field in REQUIRED_FIELDS
        if record.get(field) is None
        or str(record.get(field)).strip() == ""
    ]

    invalid = []

    if "amount" not in missing:
        try:
            value = Decimal(str(record["amount"]))
            if not value.is_finite() or value < 0:
                invalid.append("amount")
        except (InvalidOperation, ValueError):
            invalid.append("amount")

    return {
        "valid": not missing and not invalid,
        "missing_fields": missing,
        "invalid_fields": invalid,
    }


def collect_evidence(case):
    """Collect and compare evidence without modifying any records."""
    ledger = case.get("ledger")
    settlement = case.get("settlement")

    ledger_check = validate_record(ledger)

    if settlement is None:
        settlement_check = {
            "valid": False,
            "missing_fields": list(REQUIRED_FIELDS),
            "invalid_fields": [],
        }
    else:
        settlement_check = validate_record(settlement)

    comparisons = {}

    if isinstance(ledger, dict) and isinstance(settlement, dict):
        for field in REQUIRED_FIELDS:
            if (
                field in ledger_check["missing_fields"]
                or field in settlement_check["missing_fields"]
                or field in ledger_check["invalid_fields"]
                or field in settlement_check["invalid_fields"]
            ):
                comparisons[field] = None
            elif field == "amount":
                comparisons[field] = (
                    Decimal(str(ledger[field]))
                    == Decimal(str(settlement[field]))
                )
            else:
                comparisons[field] = ledger[field] == settlement[field]

    return {
        "case_id": case.get("case_id"),
        "ledger_validation": ledger_check,
        "settlement_validation": settlement_check,
        "settlement_present": settlement is not None,
        "field_matches": comparisons,
        "processing_logs": case.get("logs", []),
    }
