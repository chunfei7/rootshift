"""Two-way hand-offs, the orchestrator's review of each report, and the fix agent. Qwen is replaced by stand-ins.
Run from the repository root: python -m unittest person3_ai.test_handoffs
"""
import sys
import types
import unittest
from unittest import mock

from person3_ai import orchestration as o
from person3_ai.fix_agent import _clean, suggest_fix

DETERMINISTIC = {'explanation': 'rule-based', 'proposed_action': 'ESCALATE_ANALYST'}


def payment(reference='OCBC-TRX38304646', settlement_minor=470633):
    ledger = {'id': 120, 'reference': 'TRX38304646', 'amount_minor': 465633, 'currency': 'USD',
              'account_id': 'DEMO-ACCT-017', 'transaction_date': '2026-10-19', 'direction': 'OUTBOUND'}
    settlement = {**ledger, 'id': 7, 'reference': reference, 'amount_minor': settlement_minor,
                  'source_system': 'SETTLEMENT_B', 'format_version': 2}
    return {'case_id': 'CASE-1', 'type': 'Unmatched transaction', 'status': 'New', 'ledger': ledger,
            'related_settlements': [settlement], 'evidence': {'processing_logs': []}}


def finding(status='done', next_specialist=None, **extra):
    return {'status': status, 'next_specialist': next_specialist, 'ai_explanation': 'Found it.',
            'likely_root_cause': 'cause', 'recommended_next_step': 'ESCALATE', 'missing_information': [],
            'risk_notes': [], 'finish_status': 'done', **extra}


def run(case, pick, reports):
    """Run the orchestrator with stand-ins: `pick` is its choice, `reports` maps specialist -> report."""
    def specialist(case, key, llm, budget):
        report = reports[key]
        if isinstance(report, Exception):
            raise report
        return report
    # The test replaces the provider calls, but the readiness check still imports the package.
    with mock.patch.dict(sys.modules, {'qwen_agent': types.ModuleType('qwen_agent')}), \
         mock.patch.object(o, '_llm_cfg', return_value={'model': 'stand-in'}), \
         mock.patch.object(o, '_orchestrate_with_qwen', return_value={'specialist': pick, 'reason': 'Picked it.'}), \
         mock.patch.object(o, '_specialist_with_qwen', side_effect=specialist):
        return o.run_orchestration(case, DETERMINISTIC, use_qwen=True)['orchestration']


def backs(out):
    return [h for h in out['handoffs'] if h['to'] == 'orchestrator']


class TwoWayHandoffTests(unittest.TestCase):
    def test_specialist_asks_for_the_next_agent_and_the_rules_agree(self):
        out = run(payment(), 'reference', {'reference': finding('needs_other', 'amount'), 'amount': finding()})
        ref, amount = backs(out)
        self.assertEqual((ref['status'], ref['next_specialist']), ('needs_other', 'amount'))
        self.assertEqual(ref['review']['verdict'], 'accepted')
        call = [h for h in out['handoffs'] if h['from'] == 'orchestrator' and h['to'] == 'amount'][0]
        self.assertIn('asked for the Amount agent; the fixed rules agree', call['message'])
        self.assertEqual(out['mode'], 'qwen-agent')
        self.assertEqual(out['handoffs'][-1]['to'], 'person')

    def test_rules_still_require_the_second_agent_if_the_first_does_not_ask(self):
        out = run(payment(), 'reference', {'reference': finding('done'), 'amount': finding()})
        call = [h for h in out['handoffs'] if h['to'] == 'amount'][0]
        self.assertIn('did not ask for help, but the fixed rules require', call['message'])

    def test_orchestrator_declines_an_agent_the_evidence_does_not_need(self):
        amount_only = payment(reference='TRX38304646')
        out = run(amount_only, 'amount', {'amount': finding('needs_other', 'reference')})
        self.assertEqual([h['to'] for h in out['handoffs'] if h['from'] == 'orchestrator'], ['amount', 'person'])
        self.assertIn('declined', backs(out)[0]['review']['reason'])

    def test_orchestrator_rejects_a_report_that_claims_a_decision(self):
        out = run(payment(), 'reference', {'reference': finding(execution_authorized=True), 'amount': finding()})
        ref = backs(out)[0]
        self.assertEqual(ref['review']['verdict'], 'rejected')
        self.assertIn('only a person can make', ref['review']['reason'])
        self.assertEqual(out['mode'], 'partial-fallback')

    def test_never_more_than_two_specialists(self):
        out = run(payment(), 'reference', {'reference': finding('needs_other', 'amount'),
                                           'amount': finding('needs_other', 'missing_or_duplicate')})
        called = {h['to'] for h in out['handoffs'] if h['from'] == 'orchestrator' and h['to'] != 'person'}
        self.assertEqual(called, {'reference', 'amount'})


EXAMPLES = [{'ledger_reference': 'TRX1', 'settlement_reference': 'OCBC-TRX1', 'source_system': 'SETTLEMENT_B',
             'format_version': '2'}] * 3


class FixAgentTests(unittest.TestCase):
    def test_the_reason_uses_plain_company_names_but_the_fix_keeps_the_system_name(self):
        out = suggest_fix(EXAMPLES, use_qwen=False)
        self.assertEqual(out['rule']['source_system'], 'SETTLEMENT_B')
        self.assertNotIn('SETTLEMENT_', out['reason'])
        self.assertIn('the card payment company', out['reason'])

    def test_without_qwen_the_fix_is_as_narrow_as_the_evidence(self):
        out = suggest_fix(EXAMPLES, use_qwen=False)
        self.assertEqual(out['rule'], {'prefix': 'OCBC-', 'source_system': 'SETTLEMENT_B', 'format_version': '2'})

    def test_never_resubmits_a_fix_that_was_tried(self):
        tried = [{'rule': {'prefix': 'OCBC-', 'source_system': 'SETTLEMENT_B', 'format_version': '2'}}]
        with self.assertRaises(ValueError):
            suggest_fix(EXAMPLES, tried, use_qwen=False)

    def test_only_a_short_literal_prefix_and_known_scope_are_accepted(self):
        for bad in ({'prefix': ''}, {'prefix': 'DROP TABLE;'}, {'prefix': 'OCBC-', 'source_system': 'X'}):
            with self.assertRaises(ValueError):
                _clean(bad)


if __name__ == '__main__':
    unittest.main()
