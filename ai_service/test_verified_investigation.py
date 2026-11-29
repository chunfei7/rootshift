
import unittest

from ai_investigation import investigate_case_verified


class TestVerifiedInvestigation(unittest.TestCase):

    def setUp(self):
        self.base_record = {
            "reference": "TRX001",
            "amount": 1000,
            "currency": "SGD",
            "account_id": "A100",
            "date": "2026-10-19"
        }

    def test_valid_prefix_mismatch(self):
        case = {
            "case_id": "EX-101",
            "ledger": self.base_record,
            "settlement": {
                **self.base_record,
                "reference": "OCBC-TRX001"
            },
            "logs": []
        }

        result = investigate_case_verified(case)

        self.assertEqual(
            result["root_cause"],
            "REFERENCE_FORMAT_MISMATCH"
        )
        self.assertTrue(
            result["evidence_validation"]["ledger_validation"]["valid"]
        )
        self.assertFalse(result["execution_authorized"])

    def test_invalid_amount_escalates(self):
        case = {
            "case_id": "EX-102",
            "ledger": {
                **self.base_record,
                "amount": "INVALID"
            },
            "settlement": self.base_record,
            "logs": []
        }

        result = investigate_case_verified(case)

        self.assertEqual(
            result["proposed_action"],
            "ESCALATE_ANALYST"
        )
        self.assertTrue(result["requires_human_review"])
        self.assertFalse(result["execution_authorized"])

    def test_missing_ledger_field_escalates(self):
        ledger = dict(self.base_record)
        del ledger["currency"]

        case = {
            "case_id": "EX-103",
            "ledger": ledger,
            "settlement": self.base_record,
            "logs": []
        }

        result = investigate_case_verified(case)

        self.assertEqual(
            result["proposed_action"],
            "ESCALATE_ANALYST"
        )
        self.assertTrue(result["requires_human_review"])


if __name__ == "__main__":
    unittest.main()
