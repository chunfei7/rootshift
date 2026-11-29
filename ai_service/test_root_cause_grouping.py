
import unittest

from root_cause_grouping import (
    group_by_root_cause,
    generate_rule_proposals
)


def make_case(case_id, ledger_ref, settlement_ref):
    return {
        "case_id": case_id,
        "ledger": {
            "reference": ledger_ref,
            "amount": 100,
            "currency": "SGD",
            "account_id": "A100",
            "date": "2026-10-19"
        },
        "settlement": {
            "reference": settlement_ref,
            "amount": 100,
            "currency": "SGD",
            "account_id": "A100",
            "date": "2026-10-19"
        },
        "logs": []
    }


class GroupingTests(unittest.TestCase):

    def setUp(self):
        self.cases = [
            make_case("EX-001", "TRX001", "OCBC-TRX001"),
            make_case("EX-002", "TRX002", "OCBC-TRX002"),
            make_case("EX-003", "TRX003", "OCBC-TRX003")
        ]

    def test_groups_shared_pattern(self):
        groups = group_by_root_cause(self.cases)

        self.assertEqual(len(groups), 1)
        self.assertEqual(groups[0]["count"], 3)
        self.assertEqual(
            groups[0]["pattern"],
            "SETTLEMENT_ADDS_OCBC_PREFIX"
        )

    def test_proposes_rule(self):
        groups = group_by_root_cause(self.cases)
        proposals = generate_rule_proposals(groups)

        self.assertEqual(len(proposals), 1)
        self.assertFalse(proposals[0]["execution_authorized"])
        self.assertEqual(
            proposals[0]["status"],
            "PROPOSED_NOT_APPROVED"
        )

    def test_no_rule_for_one_case(self):
        groups = group_by_root_cause(self.cases[:1])
        proposals = generate_rule_proposals(groups)

        self.assertEqual(proposals, [])

    def test_opposite_prefix_direction_not_grouped(self):
        cases = [
            make_case("EX-001", "TRX001", "OCBC-TRX001"),
            make_case("EX-002", "OCBC-TRX002", "TRX002")
        ]

        groups = group_by_root_cause(cases)

        self.assertEqual(len(groups), 2)


if __name__ == "__main__":
    unittest.main()
