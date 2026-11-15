"""Mei Ling's case question, answered by the orchestrator with verified evidence."""
import json
import logging
import sys
from pathlib import Path
from typing import Literal

from .backend_adapter import investigate_backend_case
from .evidence_routing import inspect_case, mixed_decision

DeskIntent = Literal['prefix_fix']
TOOL_NAME = 'get_settlement_evidence'
SNAPSHOT_ENV = 'ROOTSHIFT_MCP_EVIDENCE'
RECORD_FIELDS = (
    'id', 'reference', 'amount_minor', 'currency', 'account_id',
    'transaction_date', 'direction', 'expected_settlement_system',
    'source_system', 'format_version', 'available_at',
)
logger = logging.getLogger(__name__)


def _project(record):
    return {key: record[key] for key in RECORD_FIELDS if key in record} if isinstance(record, dict) else None


async def _fetch_evidence(snapshot):
    # Keep the existing investigation usable without the optional demo transport.
    import anyio
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client

    data = json.dumps(snapshot, allow_nan=False)
    if len(data) > 24_000:
        raise ValueError('Case snapshot is too large for this evidence session')
    params = StdioServerParameters(
        command=sys.executable,
        args=['-m', 'person3_ai.settlement_mcp'],
        env={SNAPSHOT_ENV: data},
        cwd=str(Path(__file__).resolve().parent.parent),
    )
    with anyio.fail_after(8):
        async with stdio_client(params) as (reader, writer):
            async with ClientSession(reader, writer) as session:
                await session.initialize()
                response = await session.call_tool(TOOL_NAME, {'case_id': snapshot['case_id']})
                if response.isError or response.structuredContent != snapshot:
                    raise ValueError('MCP evidence failed the snapshot consistency check')
                return response.structuredContent


def answer_desk_question(case, use_qwen=True):
    import anyio

    snapshot = {
        'case_id': case['case_id'],
        'ledger': _project(case.get('ledger')),
        'related_settlements': [_project(record) for record in case['related_settlements']],
    }
    evidence_tool = {'tool': TOOL_NAME, 'transport': 'stdio', 'status': 'backend_fallback'}
    try:
        result = anyio.run(_fetch_evidence, snapshot)
        # Routing, verified findings and specialist lookups now use the returned records.
        case = {**case, **result}
        evidence_tool.update(status='read', candidate_count=len(result['related_settlements']))
    except Exception as error:
        # Do not log or expose the bank record, or represent a fallback as an MCP success.
        logger.warning('Desk MCP evidence lookup unavailable (%s)', type(error).__name__)

    report = investigate_backend_case(case, use_qwen=use_qwen)
    evidence = inspect_case(case)
    mixed = mixed_decision(case, evidence)
    if case.get('status') == 'Resolved':
        reply = 'This case has already been matched. No further action is needed.'
    elif mixed:
        reply = 'No. ' + mixed['reason'] + ' Keep the case open and send it for human review.'
    elif (evidence['specialists'] == ['reference'] and not evidence['warnings']
          and report['proposed_action'] == 'PROPOSE_REFERENCE_LINK'):
        reply = ('The scoped prefix is the only difference found. The fix may clear this case '
                 'after approval and the backend matching checks pass. I have not matched or closed it.')
    elif 'amount_difference' in evidence['signals']:
        reply = 'No. The amounts differ. Keep the case open and send it for human review.'
    else:
        reply = ('I can’t confirm that the prefix fix applies. It does not establish an eligible match '
                 'for this case. Check the evidence and follow the case’s review options.')

    report['desk_conversation'] = {
        'intent': 'prefix_fix',
        'question': f"Can I clear {case['case_id']} with the prefix fix?",
        'answer': reply,
        'evidence_tool': evidence_tool,
    }
    return report
