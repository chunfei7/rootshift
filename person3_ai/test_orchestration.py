"""Orchestration without Qwen: the rule route, the agent limits and the prepared decision.
Run from the repository root: python -m unittest person3_ai.test_orchestration
"""
import unittest

from person3_ai.orchestration import LOOKUP_BUDGET, ROUTE_BY_TYPE, SPECIALISTS, run_orchestration


def case(ctype, ledger_minor=194782, settlement_minor=199782, settlements=1):
    ledger = {'id': 1, 'reference': 'TRX30803247', 'amount_minor': ledger_minor, 'currency': 'USD',
              'account_id': 'DEMO-ACCT-017', 'transaction_date': '2026-10-19'}
    rows = [{**ledger, 'id': i + 1, 'amount_minor': settlement_minor} for i in range(settlements)]
    return {'case_id': 'CASE-1', 'type': ctype, 'status': 'New', 'ledger': ledger,
            'related_settlements': rows, 'evidence': {'processing_logs': []}}


DETERMINISTIC = {'explanation': 'rule-based', 'proposed_action': 'ESCALATE_ANALYST'}


class RuleRouteTests(unittest.TestCase):
    def test_every_case_type_has_one_specialist(self):
        # Construct a coherent example for each label. A new evidence-aware
        # router correctly overrides a *contradictory* case label (e.g. a
        # "Prefix mismatch" case whose only real discrepancy is the amount).
        for ctype, key in ROUTE_BY_TYPE.items():
            count = 0 if ctype in ('Delayed settlement', 'Unmatched transaction') else (2 if ctype == 'Ambiguous match' else 1)
            amount = 194782 if ctype == 'Prefix mismatch' else 199782
            out = run_orchestration(case(ctype, settlement_minor=amount, settlements=count),
                                    DETERMINISTIC, use_qwen=False)['orchestration']
            self.assertEqual(out['specialist']['key'], key)
            self.assertEqual(out['lookup_budget'], LOOKUP_BUDGET)
            self.assertFalse(out['execution_authorized'])

    def test_each_specialist_has_limits_and_tools(self):
        for spec in SPECIALISTS.values():
            for field in ('job', 'never', 'finish', 'knowledge'):
                self.assertTrue(spec[field])
            self.assertTrue(spec['tools'])

    def test_amount_case_gets_a_prepared_decision_with_the_gap(self):
        draft = run_orchestration(case('Amount mismatch'), DETERMINISTIC, use_qwen=False)['orchestration']['decision_draft']
        self.assertEqual(draft['recommended_decision'], 'ESCALATE')
        self.assertIn('50.00', draft['reason'])
        self.assertIn('1,947.82', draft['draft_query'])

    def test_ambiguous_case_never_picks_a_match(self):
        draft = run_orchestration(case('Ambiguous match', settlements=2), DETERMINISTIC, use_qwen=False)['orchestration']['decision_draft']
        self.assertEqual(draft['recommended_decision'], 'ESCALATE')
        self.assertIn('2 settlement records', draft['reason'])

    def test_low_risk_cases_get_no_person_decision(self):
        out = run_orchestration(case('Delayed settlement', settlements=0), DETERMINISTIC, use_qwen=False)['orchestration']
        self.assertIsNone(out['decision_draft'])


if __name__ == '__main__':
    unittest.main()
