
import unittest
from evidence_tools import validate_record, collect_evidence


class TestEvidenceTools(unittest.TestCase):

    def test_valid_record(self):
        record = {
            "reference": "TRX001",
            "amount": 1000,
            "currency": "SGD",
            "account_id": "A100",
            "date": "2026-10-19",
        }
        self.assertTrue(validate_record(record)["valid"])

    def test_missing_amount(self):
        record = {
            "reference": "TRX001",
            "currency": "SGD",
            "account_id": "A100",
            "date": "2026-10-19",
        }
        result = validate_record(record)
        self.assertFalse(result["valid"])
        self.assertIn("amount", result["missing_fields"])

    def test_invalid_amount(self):
        record = {
            "reference": "TRX001",
            "amount": "not-a-number",
            "currency": "SGD",
            "account_id": "A100",
            "date": "2026-10-19",
        }
        result = validate_record(record)
        self.assertFalse(result["valid"])
        self.assertIn("amount", result["invalid_fields"])

    def test_amount_comparison(self):
        record = {
            "reference": "TRX001",
            "amount": 1000,
            "currency": "SGD",
            "account_id": "A100",
            "date": "2026-10-19",
        }
        case = {
            "case_id": "EX-001",
            "ledger": record,
            "settlement": {**record, "amount": "1000.00"},
            "logs": [],
        }
        result = collect_evidence(case)
        self.assertTrue(result["field_matches"]["amount"])

    def test_missing_settlement(self):
        case = {
            "case_id": "EX-002",
            "ledger": {
                "reference": "TRX002",
                "amount": 500,
                "currency": "SGD",
                "account_id": "A200",
                "date": "2026-10-19",
            },
            "settlement": None,
            "logs": ["Settlement processing pending"],
        }
        result = collect_evidence(case)
        self.assertFalse(result["settlement_present"])


if __name__ == "__main__":
    unittest.main()
