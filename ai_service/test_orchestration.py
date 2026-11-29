"""Orchestration without Qwen: the rule route, the agent limits and the prepared decision.
Run from the repository root: python -m unittest ai_service.test_orchestration
"""
import unittest

from ai_service.backend_adapter import investigate_batch
from ai_service.orchestration import (LOOKUP_BUDGET, ROUTE_BY_TYPE, SPECIALISTS, load_instructions,
                                      load_knowledge, run_orchestration)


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


class InstructionsAndKnowledgeTests(unittest.TestCase):
    def test_instructions_and_knowledge_come_from_separate_files(self):
        for key in SPECIALISTS:
            ins, kn = load_instructions(key), load_knowledge(key)
            self.assertEqual(set(ins), {'name', 'job', 'never', 'finish'})
            self.assertTrue(kn['title'] and kn['facts'])
            # No limit is hidden inside the knowledge, and no bank fact inside the instructions.
            self.assertNotIn('never', kn)
            self.assertNotIn('facts', ins)

    def test_each_case_reports_instructions_and_knowledge_as_two_fields(self):
        out = run_orchestration(case('Amount mismatch'), DETERMINISTIC, use_qwen=False)['orchestration']
        self.assertEqual(set(out['instructions']), {'orchestrator', 'amount'})
        self.assertEqual(set(out['knowledge']), {'amount'})
        self.assertIn('never', out['instructions']['amount'])
        self.assertTrue(out['knowledge']['amount']['facts'])


class BatchTests(unittest.TestCase):
    def test_batch_routes_every_case_and_never_authorises(self):
        mixed = case('Unmatched transaction')
        mixed['related_settlements'][0].update(reference='OCBC-TRX30803247', source_system='SETTLEMENT_B',
                                               format_version=2)
        for row in (mixed['ledger'], mixed['related_settlements'][0]):
            row.update(direction='OUTBOUND')
        batch = investigate_batch([case('Amount mismatch'), mixed, {'not': 'a case'}])['cases']
        self.assertEqual(len(batch), 3)
        amount, two, bad = batch
        self.assertEqual(amount['specialists'], ['amount'])
        self.assertFalse(amount['execution_authorized'])
        # The two-problem payment goes to two specialists, and each reports back.
        self.assertEqual(two['specialists'], ['reference', 'amount'])
        back = [h['from'] for h in two['handoffs'] if h['to'] == 'orchestrator']
        self.assertEqual(back, ['reference', 'amount'])
        self.assertEqual(two['handoffs'][-1]['to'], 'person')
        # One bad case is reported, not fatal.
        self.assertIn('error', bad)


if __name__ == '__main__':
    unittest.main()
