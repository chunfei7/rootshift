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


def investigate_backend_case(case, use_qwen=True, deep=True, on_event=None, route_with_qwen=True):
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
    orchestrated = run_orchestration(case, deterministic, use_qwen=use_qwen, deep=deep, on_event=on_event, route_with_qwen=route_with_qwen)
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



def investigate_single_case(case, use_qwen=True):
    """Qwen investigator for one selected case; evidence rules choose the specialists."""
    return investigate_backend_case(case, use_qwen=use_qwen, route_with_qwen=False)


class BatchProgress:
    """Live progress of a morning run, read by the desk while it works. Thread-safe."""

    def __init__(self, total=0):
        import threading
        from collections import deque
        self.lock = threading.Lock()
        self.total, self.done = total, 0
        self.active = {}
        self.events = deque(maxlen=14)
        self.qwen_routed = self.qwen_investigated = 0

    def event(self, case_id, agent, text):
        with self.lock:
            self.active[case_id] = {'agent': agent, 'text': text}
            self.events.append({'case_id': case_id, 'agent': agent, 'text': text})

    def finish(self, case_id, row):
        with self.lock:
            self.active.pop(case_id, None)
            self.done += 1
            self.qwen_routed += bool((row.get('orchestrator') or {}).get('ai'))
            self.qwen_investigated += row.get('mode') == 'qwen-agent'

    def snapshot(self):
        with self.lock:
            return {'total': self.total, 'done': self.done,
                    'active': [{'case_id': k, **v} for k, v in self.active.items()],
                    'events': list(self.events), 'qwen_routed': self.qwen_routed,
                    'qwen_investigated': self.qwen_investigated}


def _needs_deep_look(case, seen_reference):
    """Qwen specialists investigate every case a person must decide, plus ONE of the shared-cause
    reference cases (they share one cause, so one investigation covers them)."""
    try:
        from .evidence_routing import inspect_case
    except ImportError:
        from evidence_routing import inspect_case
    evidence = inspect_case(case)
    if evidence['human_review_required']:
        return True
    if evidence['specialists'] == ['reference'] and not seen_reference:
        seen_reference.append(case.get('case_id'))
        return True
    return False


def _batch_row(full):
    o, ai = full['orchestration'], full['ai_report']
    return {
        'case_id': full['case_id'],
        'explanation': full['explanation'],
        'ai_explanation': ai.get('ai_explanation') if ai.get('ai_enabled') else None,
        'mode': o['mode'],
        'orchestrator': o['orchestrator'],
        'specialists': o['specialists'],
        'handoffs': o['handoffs'],
        'trace': o['trace'],
        'instructions': o['instructions'],
        'knowledge': o['knowledge'],
        'decision_draft': o['decision_draft'],
        'human_review_required': o['human_review_required'],
        'execution_authorized': False,
    }


def investigate_batch(cases, use_qwen=False, progress=None, workers=8, full=False):
    """The orchestrator's morning run over every mismatch. Advisory only.

    With Qwen, the Qwen orchestrator routes every case and Qwen specialists investigate
    the cases a person must decide (those start first). Cases run in parallel.
    One bad case never stops the batch.
    """
    from concurrent.futures import ThreadPoolExecutor
    cases = list(cases) if isinstance(cases, list) else []
    progress = progress or BatchProgress()
    progress.total = len(cases)
    seen_reference = []
    plan = []
    for case in cases:
        try:
            deep = bool(use_qwen) and (full or _needs_deep_look(case, seen_reference))
        except Exception:
            deep = False
        plan.append((case, deep))
    order = sorted(range(len(plan)), key=lambda i: not plan[i][1])
    results = [None] * len(plan)

    def work(i):
        case, deep = plan[i]
        case_id = case.get('case_id') if isinstance(case, dict) else None
        try:
            full = investigate_backend_case(
                case, use_qwen=use_qwen, deep=deep,
                on_event=lambda agent, text: progress.event(case_id, agent, text))
            row = _batch_row(full)
        except Exception as error:  # reported; the backend sends the case to a person
            row = {'case_id': case_id, 'error': f'{type(error).__name__}: {error}'}
        results[i] = row
        progress.finish(case_id, row)

    with ThreadPoolExecutor(max_workers=workers if use_qwen else 1) as pool:
        list(pool.map(work, order))
    snap = progress.snapshot()
    return {'cases': results, 'qwen_routed': snap['qwen_routed'],
            'qwen_investigated': snap['qwen_investigated']}
