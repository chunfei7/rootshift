"""Map Node/Express case JSON to ROOTSHIFT Person 3's investigation schema.
Read-only. No case transitions or transaction changes.
"""
from decimal import Decimal, InvalidOperation


def _convert_record(record):
    if not isinstance(record, dict):
        return None
    value = record.get('amount_minor')
    try:
        amount = str(Decimal(str(value)) / 100) if value is not None else None
    except (InvalidOperation, ValueError):
        amount = None
    return {
        'reference': record.get('reference'),
        'amount': amount,
        'currency': record.get('currency'),
        'account_id': record.get('account_id'),
        'date': record.get('transaction_date'),
        'direction': record.get('direction'),
        'source_system': record.get('source_system'),
        'original_id': record.get('id'),
    }


def adapt_backend_case(case):
    if not isinstance(case, dict) or not case.get('case_id'):
        raise ValueError('case_id and an object body are required')
    settlements = case.get('related_settlements')
    if not isinstance(settlements, list):
        settlements = []
    if len(settlements) > 1:
        # Never arbitrarily select a candidate settlement.
        settlement = None
        ambiguous = True
    else:
        settlement = _convert_record(settlements[0]) if settlements else None
        ambiguous = False
    evidence = case.get('evidence') or {}
    logs = evidence.get('processing_logs', []) if isinstance(evidence, dict) else []
    if not isinstance(logs, list):
        logs = []
    return {
        'case_id': case['case_id'],
        'ledger': _convert_record(case.get('ledger')),
        'settlement': settlement,
        'logs': logs,
        '_ambiguous_settlements': ambiguous,
        '_candidate_count': len(settlements),
        '_backend_type': case.get('type'),
        '_backend_missing_information': case.get('missing_information') or [],
        '_backend_controls': case.get('controls') or {},
    }


def investigate_backend_case(case, use_qwen=True):
    try:
        from .ai_investigation import investigate_case_verified
    except ImportError:
        from ai_investigation import investigate_case_verified
    adapted = adapt_backend_case(case)
    if adapted['_ambiguous_settlements']:
        deterministic = {
            'case_id': adapted['case_id'],
            'root_cause': 'AMBIGUOUS_SETTLEMENT_CANDIDATES',
            'explanation': 'More than one settlement candidate was supplied. No candidate can be safely selected without independent matching.',
            'evidence': [f"{adapted['_candidate_count']} settlement candidates returned"],
            'missing_evidence': ['Unique one-to-one settlement match not established'],
            'proposed_action': 'ESCALATE_ANALYST',
            'requires_human_review': True,
            'execution_authorized': False,
        }
    else:
        deterministic = investigate_case_verified(adapted)
    missing = deterministic.get('missing_evidence', [])
    extra = adapted['_backend_missing_information']
    if isinstance(extra, list):
        missing = list(dict.fromkeys([*missing, *map(str, extra)]))
    deterministic['missing_evidence'] = missing
    deterministic['execution_authorized'] = False
    # Critical: backend controls are evidence only, never AI authorization.
    deterministic['backend_controls_observed'] = adapted['_backend_controls']
    # Orchestrator agent -> specialist agent (Qwen-Agent, Qwen models). Falls back to rules.
    try:
        from .orchestration import run_orchestration
    except ImportError:
        from orchestration import run_orchestration
    orchestrated = run_orchestration(case, deterministic, use_qwen=use_qwen)
    ai = orchestrated['ai_report']
    return {
        'case_id': adapted['case_id'],
        'root_cause': deterministic['root_cause'],
        'explanation': deterministic['explanation'],
        'evidence_used': deterministic.get('evidence', []),
        'missing_information': deterministic.get('missing_evidence', []),
        'proposed_action': deterministic['proposed_action'],
        'requires_human_review': deterministic.get('requires_human_review', True),
        'execution_authorized': False,
        'ai_report': ai,
        'orchestration': orchestrated['orchestration'],
        'backend_proposed_action': case.get('proposed_action'),
        'notice': 'Advisory only: backend validates eligibility and executes permitted actions independently.',
    }
