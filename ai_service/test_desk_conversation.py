"""The parent reply is verified against case evidence even without live Qwen."""
import copy
import importlib.util
import unittest
from unittest.mock import AsyncMock, patch

from ai_service.desk_conversation import answer_desk_question
from ai_service.test_evidence_routing import fixture_case


class DeskConversationTests(unittest.TestCase):
    @unittest.skipUnless(importlib.util.find_spec('mcp'), 'Install MCP from ai_service/requirements.txt')
    def test_real_mcp_mixed_case_keeps_human_review(self):
        case = fixture_case()
        original = copy.deepcopy(case)
        report = answer_desk_question(case, use_qwen=False)
        self.assertEqual(case, original)
        self.assertEqual(report['desk_conversation']['evidence_tool'], {
            'tool': 'get_settlement_evidence', 'transport': 'stdio',
            'status': 'read', 'candidate_count': 1,
        })
        self.assertIn('USD 50.00 higher', report['desk_conversation']['answer'])
        self.assertIn('human review', report['desk_conversation']['answer'])
        self.assertTrue(report['requires_human_review'])
        self.assertFalse(report['execution_authorized'])
        self.assertEqual(
            [h['from'] for h in report['orchestration']['handoffs'] if h['to'] == 'orchestrator'],
            ['reference', 'amount'],
        )

    @unittest.skipUnless(importlib.util.find_spec('mcp'), 'Install MCP from ai_service/requirements.txt')
    def test_real_mcp_prefix_only_needs_reference_agent_and_cannot_match(self):
        case = fixture_case(case_type='Prefix mismatch')
        case['related_settlements'][0]['amount_minor'] = case['ledger']['amount_minor']
        report = answer_desk_question(case, use_qwen=False)
        self.assertEqual(report['desk_conversation']['evidence_tool']['status'], 'read')
        self.assertEqual(report['orchestration']['specialists'], ['reference'])
        self.assertIn('after approval', report['desk_conversation']['answer'])
        self.assertFalse(report['execution_authorized'])

    @unittest.skipUnless(importlib.util.find_spec('mcp'), 'Install MCP from ai_service/requirements.txt')
    def test_mcp_server_lists_one_read_only_tool_and_denies_other_cases(self):
        import anyio
        from ai_service.settlement_mcp import build_server

        async def check():
            server = build_server({'case_id': 'CASE-TEST', 'ledger': None, 'related_settlements': []})
            tools = await server.list_tools()
            self.assertEqual([tool.name for tool in tools], ['get_settlement_evidence'])
            self.assertTrue(tools[0].annotations.readOnlyHint)
            with self.assertRaisesRegex(Exception, 'outside the scope'):
                await server.call_tool('get_settlement_evidence', {'case_id': 'CASE-OTHER'})

        anyio.run(check)

    @unittest.skipUnless(importlib.util.find_spec('anyio'), 'Install API dependencies for the desk test')
    def test_mcp_failure_does_not_fake_tool_use_or_weaken_advice(self):
        with patch('ai_service.desk_conversation._fetch_evidence',
                   new=AsyncMock(side_effect=TimeoutError)), self.assertLogs(
                       'ai_service.desk_conversation', level='WARNING'):
            report = answer_desk_question(fixture_case(), use_qwen=False)
        self.assertEqual(report['desk_conversation']['evidence_tool']['status'], 'backend_fallback')
        self.assertIn('USD 50.00 higher', report['desk_conversation']['answer'])
        self.assertEqual(report['orchestration']['specialists'], ['reference', 'amount'])
        self.assertFalse(report['execution_authorized'])
