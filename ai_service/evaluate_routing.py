"""Reproducible offline evaluation of ROOTSHIFT's AI specialist routing.

Usage from repository root:
    python -m ai_service.evaluate_routing
    python -m ai_service.evaluate_routing --output ai-routing-results.json

Important: evaluates LOCAL deterministic routing on a synthetic data snapshot,
NOT live Qwen accuracy, not the batch HTTP endpoint, and not bank performance.
"""
import argparse
import json
from collections import Counter
from pathlib import Path

from .evidence_routing import inspect_case, PREFIX, SCOPED_SOURCE, SCOPED_VERSION

DATA = Path(__file__).resolve().parent.parent / 'rootshift-data'
SCENARIOS = {
    'prefix_mismatch': ('Prefix mismatch', ['reference']),
    'delayed_settlement': ('Delayed settlement', ['late_payment']),
    'amount_mismatch': ('Amount mismatch', ['amount']),
    'ambiguous_match': ('Ambiguous match', ['missing_or_duplicate']),
    # Baseline Node backend calls this unmatched because neither individual
    # one-discrepancy condition is satisfied.
    'mixed_reference_amount': ('Unmatched transaction', ['reference', 'amount']),
}


def _load(rel):
    return json.loads((DATA / rel).read_text(encoding='utf-8'))


def _record(row, ledger=False):
    result = {
        'id': row.get('ledger_id' if ledger else 'settlement_id'),
        'reference': row.get('reference'),
        'amount_minor': row.get('amount_minor'),
        'currency': row.get('currency'),
        'account_id': row.get('account_token'),
        'transaction_date': row.get('business_date'),
        'direction': row.get('direction'),
    }
    if ledger:
        result['expected_settlement_system'] = row.get('expected_settlement_system')
    else:
        result['source_system'] = row.get('source_system')
        result['format_version'] = row.get('format_version')
    return result


def _comparison_reference(record):
    ref = str(record.get('reference') or '').strip()
    if (record.get('source_system') == SCOPED_SOURCE
            and str(record.get('format_version')) == SCOPED_VERSION
            and ref.startswith(PREFIX)):
        return ref[len(PREFIX):]
    return ref


def evaluate():
    """Score exception-case specialist routing; never execute a match."""
    ledger = {row['ledger_id']: _record(row, ledger=True)
              for row in _load('input/internal_ledger.json')}
    # Only initial records are visible at 09:00; future arrival records are
    # deliberately NOT included. This prevents simulated future-data leakage.
    settlements = [_record(row) for row in _load('input/settlement_records.json')]
    truth = _load('evaluation/answer_key.json')
    counts, errors = Counter(), []
    total = correct = unsafe_auto = 0
    for row in truth:
        if row['scenario'] == 'exact_match':
            continue  # 119 already matched transactions are not AI cases.
        scenario = row['scenario']
        case_type, expected = SCENARIOS[scenario]
        l = ledger[row['ledger_id']]
        candidates = [s for s in settlements
                      if s['source_system'] == l['expected_settlement_system']
                      and _comparison_reference(s) == l['reference']]
        case = {'case_id': row['ledger_id'], 'type': case_type,
                'ledger': l, 'related_settlements': candidates}
        result = inspect_case(case)
        prediction = result['specialists']
        total += 1
        counts[scenario] += 1
        if prediction == expected:
            correct += 1
        else:
            errors.append({'ledger_id': row['ledger_id'], 'scenario': scenario,
                           'expected': expected, 'observed': prediction,
                           'signals': result['signals']})
        if scenario in ('mixed_reference_amount', 'amount_mismatch', 'ambiguous_match'):
            if not result['human_review_required']:
                unsafe_auto += 1

    return {
        'evaluation': 'offline_deterministic_routing',
        'dataset': 'team-generated synthetic ROOTSHIFT fixtures',
        'snapshot': 'initial 09:00; no future arrival records',
        'exceptions_evaluated': total,
        'correct_routes': correct,
        'route_accuracy': round(correct / total, 4) if total else None,
        'unsafe_human_review_flags': unsafe_auto,
        'scenarios': dict(sorted(counts.items())),
        'errors': errors,
        'limitations': ('NOT a test of Qwen accuracy, real HTTP orchestration, '
                        'bank risk or actual financial operations. The baseline '
                        'case type is known for the 80 single-signal exceptions.'),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, help='Optional JSON report destination')
    args = parser.parse_args()
    report = evaluate()
    payload = json.dumps(report, indent=2)
    print(payload)
    if args.output is not None:
        args.output.write_text(payload + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
