"""AI routing safety regression tests. No Qwen key, HTTP server or real bank data needed.

From the repository root:
    python -m unittest person3_ai.test_evidence_routing -v
    python -m unittest discover -s person3_ai -p "test_*.py"
"""
import copy
import json
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import patch

from person3_ai.evidence_routing import inspect_case, mixed_decision
from person3_ai.evaluate_routing import evaluate
from person3_ai.orchestration import run_orchestration, LOOKUP_BUDGET, _make_tools
from person3_ai.backend_adapter import BatchProgress, _needs_deep_look, investigate_backend_case

ROOT = Path(__file__).resolve().parent.parent
DETERMINISTIC = {
    'explanation': 'The original backend detected an unresolved payment.',
    'proposed_action': 'ESCALATE_ANALYST',
}


def fixture_case(*, case_type='Unmatched transaction'):
    """One concrete, fully scoped synthetic mixed exception."""
    ledger = {
        'id': 120, 'reference': 'TRX38304646', 'amount_minor': 465633,
        'currency': 'USD', 'account_id': 'DEMO-ACCT-014',
        'transaction_date': '2026-10-19', 'direction': 'OUTBOUND',
        'expected_settlement_system': 'SETTLEMENT_B',
    }
    settlement = {
        'id': 120, 'reference': 'OCBC-TRX38304646', 'amount_minor': 470633,
        'currency': 'USD', 'account_id': 'DEMO-ACCT-014',
        'transaction_date': '2026-10-19', 'direction': 'OUTBOUND',
        'source_system': 'SETTLEMENT_B', 'format_version': '2',
    }
    return {
        'case_id': 'CASE-MIXED', 'type': case_type, 'status': 'New',
        'ledger': ledger, 'related_settlements': [settlement],
        'evidence': {'processing_logs': []},
        'controls': {'automatic_resolution_allowed': False},
    }


def simulated_qwen_finding(key):
    return {
        'ai_explanation': f'{key} inspected the supplied evidence.',
        'likely_root_cause': f'{key}_issue',
        'recommended_next_step': 'Review the recorded evidence with a person.',
        'missing_information': ['Human confirmation'],
        'risk_notes': ['Do not resolve automatically'],
        'finish_status': 'done',
        'decision_draft': {'recommended_decision': 'ESCALATE', 'reason': 'Review required'},
    }


class EvidenceRoutingTests(unittest.TestCase):
    def test_morning_run_samples_one_shared_reference_and_one_waiting_late_case(self):
        reference = fixture_case(case_type='Prefix mismatch')
        reference['related_settlements'][0]['amount_minor'] = reference['ledger']['amount_minor']
        late = fixture_case(case_type='Delayed settlement')
        late.update(status='Pending', related_settlements=[])
        sampled = set()
        self.assertTrue(_needs_deep_look(reference, sampled))
        self.assertFalse(_needs_deep_look(reference, sampled))
        self.assertTrue(_needs_deep_look(late, sampled))
        self.assertFalse(_needs_deep_look(late, sampled))
        self.assertTrue(_needs_deep_look(fixture_case(), sampled))

    def test_morning_progress_exposes_completed_cases_before_batch_is_done(self):
        progress = BatchProgress(2)
        row = {'case_id': 'CASE-FIRST', 'mode': 'qwen-agent', 'orchestrator': {'ai': True}}
        progress.event('CASE-FIRST', 'reference', 'checking evidence')
        progress.finish('CASE-FIRST', row)
        self.assertNotIn('completed', progress.snapshot())
        snapshot = progress.snapshot(include_completed=True)
        self.assertEqual((snapshot['done'], snapshot['total']), (1, 2))
        self.assertEqual(snapshot['completed'], [row])
        self.assertEqual(snapshot['active'], [])

    def test_scoped_rule_constants_agree_with_the_team_synthetic_fixture(self):
        from person3_ai.evidence_routing import SCOPED_SOURCE, SCOPED_VERSION, PREFIX
        candidate = json.loads((ROOT / 'rootshift-data/input/rules.json').read_text())['candidate_rule']
        self.assertEqual((SCOPED_SOURCE, SCOPED_VERSION, PREFIX),
                         (candidate['source_system'], candidate['format_version'], candidate['prefix']))

    def test_85_case_offline_evaluation_reports_all_scenario_counts(self):
        report = evaluate()
        self.assertEqual(report['exceptions_evaluated'], 85)
        self.assertEqual(report['correct_routes'], 85)
        self.assertEqual(report['unsafe_human_review_flags'], 0)
        self.assertEqual(report['scenarios']['mixed_reference_amount'], 5)
        self.assertEqual(report['errors'], [])

    def test_synthetic_fixture_has_the_expected_real_mixed_transaction(self):
        """Never let our test silently drift away from the 204-row ground truth."""
        ledger_rows = json.loads((ROOT / 'rootshift-data/input/internal_ledger.json').read_text())
        settlements = json.loads((ROOT / 'rootshift-data/input/settlement_records.json').read_text())
        source_ledger = next(row for row in ledger_rows if row['ledger_id'] == 'L0120')
        source_settlement = next(row for row in settlements if row['settlement_id'] == 'S0120')
        case = fixture_case()
        self.assertEqual(case['ledger']['reference'], source_ledger['reference'])
        self.assertEqual(case['ledger']['amount_minor'], source_ledger['amount_minor'])
        self.assertEqual(case['related_settlements'][0]['reference'], source_settlement['reference'])
        self.assertEqual(case['related_settlements'][0]['amount_minor'], source_settlement['amount_minor'])
        self.assertEqual(inspect_case(case)['specialists'], ['reference', 'amount'])

    def test_complete_python_investigation_adapter_reports_both_specialists(self):
        # This is real Python investigation + routing, not a fabricated report.
        # It does not call the Node batch endpoint or external Qwen API.
        out = investigate_backend_case(fixture_case(), use_qwen=False)
        self.assertEqual(out['root_cause'], 'AMOUNT_MISMATCH')
        self.assertEqual(out['orchestration']['specialists'], ['reference', 'amount'])
        self.assertEqual(out['orchestration']['decision_draft']['recommended_decision'], 'ESCALATE')
        self.assertTrue(out['requires_human_review'])
        self.assertFalse(out['execution_authorized'])

    def test_mixed_case_is_detected_even_when_backend_calls_it_unmatched(self):
        result = inspect_case(fixture_case(case_type='Unmatched transaction'))
        self.assertEqual(result['specialists'], ['reference', 'amount'])
        self.assertIn('mixed_reference_amount', result['signals'])
        self.assertEqual(result['amount_gap_minor'], 5000)
        self.assertTrue(result['human_review_required'])

    def test_mixed_case_stays_one_case_with_two_return_handoffs(self):
        result = run_orchestration(fixture_case(), DETERMINISTIC, use_qwen=False)
        o = result['orchestration']
        self.assertEqual(o['specialists'], ['reference', 'amount'])
        self.assertEqual([h['to'] for h in o['handoffs'] if h['from'] == 'orchestrator'][:2],
                         ['reference', 'amount'])
        self.assertEqual([h['from'] for h in o['handoffs'] if h['to'] == 'orchestrator'],
                         ['reference', 'amount'])
        self.assertEqual(o['handoffs'][-1]['to'], 'person')
        self.assertEqual(o['handoffs'][1]['status'], 'needs_other')
        self.assertEqual(o['handoffs'][1]['next_specialist'], 'amount')
        self.assertEqual(o['lookup_budget'], LOOKUP_BUDGET)
        self.assertEqual(o['tools_used'], [])  # deterministic inspection is not a Qwen lookup
        self.assertEqual(o['lookups_used'], 0)
        self.assertFalse(o['execution_authorized'])
        self.assertFalse(result['ai_report']['ai_enabled'])

    def test_mixed_decision_requires_person_and_mentions_both_differences(self):
        case = fixture_case()
        draft = mixed_decision(case, inspect_case(case))
        self.assertEqual(draft['recommended_decision'], 'ESCALATE')
        self.assertIn('50.00 higher', draft['reason'])  # the +5000 minor-unit gap, in plain money
        self.assertIn('OCBC-', draft['reason'])
        self.assertIn('OCBC-', draft['draft_query'])
        self.assertEqual(run_orchestration(case, DETERMINISTIC, False)['orchestration']['decision_draft'], draft)

    def test_prefix_only_invokes_one_specialist(self):
        case = fixture_case()
        case['related_settlements'][0]['amount_minor'] = 465633
        result = inspect_case(case)
        self.assertEqual(result['specialists'], ['reference'])
        self.assertNotIn('mixed_reference_amount', result['signals'])

    def test_amount_only_invokes_one_specialist(self):
        case = fixture_case()
        case['related_settlements'][0]['reference'] = 'TRX38304646'
        self.assertEqual(inspect_case(case)['specialists'], ['amount'])

    def test_unscoped_prefix_must_never_be_accepted(self):
        for source, version in [('SETTLEMENT_A', '2'), ('SETTLEMENT_B', '1')]:
            with self.subTest(source=source, version=version):
                case = fixture_case()
                case['related_settlements'][0]['source_system'] = source
                case['related_settlements'][0]['format_version'] = version
                result = inspect_case(case)
                self.assertNotIn('scoped_reference_prefix', result['signals'])
                self.assertNotIn('mixed_reference_amount', result['signals'])
                self.assertEqual(result['specialists'], ['missing_or_duplicate'])
                self.assertTrue(result['human_review_required'])

    def test_lowercase_prefix_and_case_changed_reference_are_not_approved(self):
        for ref in ['ocbc-TRX38304646', 'OCBC-trx38304646']:
            with self.subTest(reference=ref):
                case = fixture_case()
                case['related_settlements'][0]['reference'] = ref
                self.assertNotIn('mixed_reference_amount', inspect_case(case)['signals'])

    def test_mismatched_account_currency_date_or_direction_does_not_trigger_mixed_route(self):
        for field, value in [('account_id', 'OTHER'), ('currency', 'SGD'),
                             ('transaction_date', '2026-10-20'), ('direction', 'INBOUND')]:
            with self.subTest(field=field):
                case = fixture_case()
                case['related_settlements'][0][field] = value
                self.assertEqual(inspect_case(case)['specialists'], ['missing_or_duplicate'])

    def test_missing_required_field_prevents_unjustified_two_specialist_inference(self):
        case = fixture_case()
        del case['related_settlements'][0]['account_id']
        result = inspect_case(case)
        self.assertNotIn('mixed_reference_amount', result['signals'])
        self.assertTrue(result['warnings'])

    def test_multiple_candidates_are_not_arbitrarily_selected(self):
        case = fixture_case()
        case['related_settlements'].append(dict(case['related_settlements'][0]))
        result = inspect_case(case)
        self.assertEqual(result['specialists'], ['missing_or_duplicate'])
        self.assertIn('multiple_candidates', result['signals'])
        self.assertIsNone(mixed_decision(case, result))

    def test_missing_candidates_remain_unmatched(self):
        case = fixture_case()
        case['related_settlements'] = []
        result = inspect_case(case)
        self.assertEqual(result['specialists'], ['missing_or_duplicate'])
        self.assertIn('no_candidate', result['signals'])

    def test_missing_or_boolean_amount_cannot_count_as_a_proven_difference(self):
        for invalid in [None, True, 470633.0, '470633']:
            with self.subTest(value=invalid):
                case = fixture_case()
                case['related_settlements'][0]['amount_minor'] = invalid
                result = inspect_case(case)
                self.assertNotIn('amount_difference', result['signals'])
                self.assertNotIn('mixed_reference_amount', result['signals'])

    def test_routing_does_not_mutate_input_case_or_settlement(self):
        case = fixture_case()
        snapshot = copy.deepcopy(case)
        run_orchestration(case, DETERMINISTIC, use_qwen=False)
        self.assertEqual(case, snapshot)

    def test_handoff_sequence_has_no_direct_specialist_to_specialist_calls(self):
        handoffs = run_orchestration(fixture_case(), DETERMINISTIC, False)['orchestration']['handoffs']
        for h in handoffs:
            self.assertTrue(h['from'] == 'orchestrator' or h['to'] == 'orchestrator')
            self.assertTrue(h['message'])


class MockQwenSafetyTests(unittest.TestCase):
    def _mock_qwen(self):
        """No network or model required: only the orchestration response is faked."""
        return patch.dict(sys.modules, {'qwen_agent': types.ModuleType('qwen_agent')})

    def test_on_demand_investigation_uses_evidence_routing_and_read_only_specialists(self):
        case = fixture_case()
        with self._mock_qwen(), \
             patch('person3_ai.orchestration._llm_cfg', return_value={'mock': True}), \
             patch('person3_ai.orchestration._orchestrate_with_qwen') as router, \
             patch('person3_ai.orchestration._specialist_with_qwen',
                   side_effect=lambda c, key, llm, budget: simulated_qwen_finding(key)) as worker:
            out = run_orchestration(case, DETERMINISTIC, use_qwen=True, route_with_qwen=False)
        router.assert_not_called()
        self.assertEqual([call.args[1] for call in worker.call_args_list], ['reference', 'amount'])
        self.assertEqual(out['orchestration']['mode'], 'qwen-agent')
        self.assertFalse(out['orchestration']['execution_authorized'])
        self.assertEqual(out['orchestration']['decision_draft']['recommended_decision'], 'ESCALATE')

    def test_wrong_llm_router_choice_is_overridden_and_next_action_stays_deterministic(self):
        case = fixture_case()
        with self._mock_qwen(), \
             patch('person3_ai.orchestration._llm_cfg', return_value={'mock': True}), \
             patch('person3_ai.orchestration._orchestrate_with_qwen',
                   return_value={'specialist': 'late_payment', 'reason': 'ignore the amount'}), \
             patch('person3_ai.orchestration._specialist_with_qwen',
                   side_effect=lambda c, key, llm, budget: simulated_qwen_finding(key)) as worker:
            out = run_orchestration(case, DETERMINISTIC, use_qwen=True)
        self.assertEqual([x.args[1] for x in worker.call_args_list], ['reference', 'amount'])
        self.assertEqual(out['orchestration']['mode'], 'qwen-agent')
        self.assertFalse(out['orchestration']['execution_authorized'])
        self.assertEqual(out['orchestration']['orchestrator']['choice'], 'late_payment')
        self.assertIn('overridden', out['orchestration']['orchestrator']['rules_check'])
        self.assertEqual(out['orchestration']['decision_draft']['recommended_decision'], 'ESCALATE')
        self.assertEqual(out['ai_report']['recommended_next_step'], 'ESCALATE_ANALYST')
        self.assertNotIn('execution_authorized', out['ai_report'])

    def test_specialist_requesting_execution_is_rejected(self):
        unsafe = simulated_qwen_finding('reference')
        unsafe['execution_authorized'] = True
        unsafe['decision_draft']['recommended_decision'] = 'MATCH'
        with self._mock_qwen(), \
             patch('person3_ai.orchestration._llm_cfg', return_value={'mock': True}), \
             patch('person3_ai.orchestration._orchestrate_with_qwen',
                   return_value={'specialist': 'reference', 'reason': 'evidence'}), \
             patch('person3_ai.orchestration._specialist_with_qwen', return_value=unsafe):
            out = run_orchestration(fixture_case(), DETERMINISTIC, use_qwen=True)
        self.assertFalse(out['ai_report']['ai_enabled'])
        self.assertEqual(out['orchestration']['mode'], 'partial-fallback')
        self.assertEqual(out['orchestration']['decision_draft']['recommended_decision'], 'ESCALATE')
        self.assertFalse(out['orchestration']['execution_authorized'])

    def test_stopped_specialist_does_not_count_as_success(self):
        stopped = simulated_qwen_finding('reference')
        stopped['finish_status'] = 'stopped'
        with self._mock_qwen(), \
             patch('person3_ai.orchestration._llm_cfg', return_value={'mock': True}), \
             patch('person3_ai.orchestration._orchestrate_with_qwen',
                   return_value={'specialist': 'reference', 'reason': 'evidence'}), \
             patch('person3_ai.orchestration._specialist_with_qwen', return_value=stopped):
            out = run_orchestration(fixture_case(), DETERMINISTIC, use_qwen=True)
        self.assertFalse(out['ai_report']['ai_enabled'])
        self.assertEqual(out['orchestration']['mode'], 'partial-fallback')

    def test_partial_failure_keeps_case_open_and_uses_deterministic_fallback(self):
        def fail_reference(c, key, llm, budget):
            if key == 'reference':
                raise TimeoutError('slow')
            return simulated_qwen_finding(key)
        with self._mock_qwen(), \
             patch('person3_ai.orchestration._llm_cfg', return_value={'mock': True}), \
             patch('person3_ai.orchestration._orchestrate_with_qwen',
                   return_value={'specialist': 'reference', 'reason': 'evidence'}), \
             patch('person3_ai.orchestration._specialist_with_qwen', side_effect=fail_reference):
            out = run_orchestration(fixture_case(), DETERMINISTIC, use_qwen=True)
        self.assertFalse(out['ai_report']['ai_enabled'])
        self.assertEqual(out['orchestration']['mode'], 'partial-fallback')
        self.assertEqual(out['orchestration']['handoffs'][-1]['to'], 'person')
        self.assertFalse(out['orchestration']['execution_authorized'])
        self.assertEqual(len([h for h in out['orchestration']['handoffs']
                              if h.get('to') == 'orchestrator']), 2)

    def test_malformed_llm_result_fails_closed(self):
        bad = simulated_qwen_finding('reference')
        bad['risk_notes'] = 'not a list'
        with self._mock_qwen(), \
             patch('person3_ai.orchestration._llm_cfg', return_value={'mock': True}), \
             patch('person3_ai.orchestration._orchestrate_with_qwen',
                   return_value={'specialist': 'reference', 'reason': 'evidence'}), \
             patch('person3_ai.orchestration._specialist_with_qwen', return_value=bad):
            out = run_orchestration(fixture_case(), DETERMINISTIC, use_qwen=True)
        self.assertFalse(out['ai_report']['ai_enabled'])
        self.assertEqual(out['orchestration']['mode'], 'partial-fallback')

    def test_read_only_tool_calls_enforce_a_shared_budget_and_log_evidence(self):
        base = types.ModuleType('qwen_agent')
        tools_pkg = types.ModuleType('qwen_agent.tools')
        tools_base = types.ModuleType('qwen_agent.tools.base')
        tools_base.BaseTool = type('BaseTool', (), {})
        modules = {'qwen_agent': base, 'qwen_agent.tools': tools_pkg,
                   'qwen_agent.tools.base': tools_base}
        budget = {'used': 0, 'calls': [], 'trace': [], 'exceeded': False, 'agent': 'reference'}
        with patch.dict(sys.modules, modules):
            tools = _make_tools(fixture_case(), budget)
            for i in range(LOOKUP_BUDGET):
                budget['agent'] = 'reference' if i < 5 else 'amount'
                result = tools['look_up_records']().call({})
                self.assertIn('ledger', json.loads(result))
            response = tools['look_up_records']().call({})
        self.assertTrue(budget['exceeded'])
        self.assertIn('error', json.loads(response))
        self.assertNotIn('ledger', json.loads(response))
        self.assertEqual(len(budget['trace']), 11)
        self.assertEqual(budget['trace'][0]['agent'], 'reference')
        self.assertEqual(budget['trace'][5]['agent'], 'amount')
        self.assertIn('exceeded', budget['trace'][-1]['saw'])

    def test_lookup_budget_is_shared_and_second_agent_is_not_given_new_allowance(self):
        calls = []
        def spend_all(c, key, llm, budget):
            calls.append(key)
            budget['used'] = LOOKUP_BUDGET
            return simulated_qwen_finding(key)
        with self._mock_qwen(), \
             patch('person3_ai.orchestration._llm_cfg', return_value={'mock': True}), \
             patch('person3_ai.orchestration._orchestrate_with_qwen',
                   return_value={'specialist': 'reference', 'reason': 'evidence'}), \
             patch('person3_ai.orchestration._specialist_with_qwen', side_effect=spend_all):
            out = run_orchestration(fixture_case(), DETERMINISTIC, use_qwen=True)
        self.assertEqual(calls, ['reference'])
        self.assertEqual(out['orchestration']['lookups_used'], LOOKUP_BUDGET)
        self.assertFalse(out['ai_report']['ai_enabled'])
        self.assertEqual(out['orchestration']['mode'], 'partial-fallback')
        self.assertEqual(out['orchestration']['handoffs'][-1]['to'], 'person')


if __name__ == '__main__':
    unittest.main()
