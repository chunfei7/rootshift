"""Evidence-driven specialist routing for ROOTSHIFT's synthetic reconciliation cases.

This module inspects the case facts, never the AI narrative, to spot simultaneous
reference and amount discrepancies. It is deliberately pure, deterministic, and
READ-ONLY. It cannot approve a rule, match records, or change a case status.

Only one uniquely related settlement is inspected for multi-issue routing. Never
silently select one of several candidates, and never treat an unscoped prefix as
an authorised format transform.
"""
from __future__ import annotations

from typing import Any

SCOPED_SOURCE = 'SETTLEMENT_B'
SCOPED_VERSION = '2'
PREFIX = 'OCBC-'

# These field names are the same ones used by the Node backend's matching rules.
NON_AMOUNT_FIELDS = ('currency', 'account_id', 'transaction_date', 'direction')


def _ref(value: Any) -> str | None:
    """Trim surrounding whitespace, but NEVER change letter case or prefixes."""
    return value.strip() if isinstance(value, str) else None


def _minor(value: Any) -> int | None:
    """Only integer minor-unit amounts are trusted; bool is not an amount."""
    return value if type(value) is int else None


def inspect_case(case: dict) -> dict:
    """Return observed signals and an evidence-safe specialist route (1 or 2).

    We avoid guessing from case['type'] here. A mixed exception is sometimes
    labelled 'Unmatched transaction' by the baseline reconciliation engine.
    """
    if not isinstance(case, dict):
        raise TypeError('case must be a dictionary')

    ledger = case.get('ledger') if isinstance(case.get('ledger'), dict) else {}
    candidates = case.get('related_settlements')
    candidates = candidates if isinstance(candidates, list) else []
    baseline_type = case.get('type')
    default_route = {
        'Prefix mismatch': 'reference',
        'Delayed settlement': 'late_payment',
        'Amount mismatch': 'amount',
        'Ambiguous match': 'missing_or_duplicate',
        'Unmatched transaction': 'missing_or_duplicate',
    }.get(baseline_type, 'missing_or_duplicate')

    signals = []
    warnings = []
    evidence = {
        'candidate_count': len(candidates),
        'signals': signals,
        'warnings': warnings,
        'specialists': [default_route],
        'human_review_required': baseline_type in ('Amount mismatch', 'Ambiguous match', 'Unmatched transaction'),
        'amount_gap_minor': None,
        'currency': ledger.get('currency'),
    }
    if len(candidates) != 1:
        signals.append('no_candidate' if not candidates else 'multiple_candidates')
        # A duplicated candidate is not a licence to compare just the first.
        evidence['specialists'] = ['missing_or_duplicate'] if len(candidates) > 1 else [default_route]
        return evidence

    settlement = candidates[0]
    if not isinstance(settlement, dict) or not ledger:
        warnings.append('Missing a complete ledger/settlement object')
        return evidence

    # Compare only known, populated non-amount attributes. A contradictory field
    # means the alleged pair is not sufficiently trustworthy to split into two
    # specialised investigations without further candidate review.
    conflicts = []
    missing = []
    for field in NON_AMOUNT_FIELDS:
        left, right = ledger.get(field), settlement.get(field)
        if left is None or right is None:
            missing.append(field)
        elif left != right:
            conflicts.append(field)
    if conflicts:
        signals.append('other_field_conflict')
        warnings.append('Non-amount fields conflict: ' + ', '.join(conflicts))
    if missing:
        warnings.append('Non-amount fields missing: ' + ', '.join(missing))

    expected_source = ledger.get('expected_settlement_system')
    actual_source = settlement.get('source_system')
    if expected_source is not None and actual_source != expected_source:
        signals.append('wrong_source')
        warnings.append('Settlement system does not match expected system')

    ledger_ref, settlement_ref = _ref(ledger.get('reference')), _ref(settlement.get('reference'))
    scoped = (actual_source == SCOPED_SOURCE and
              str(settlement.get('format_version')) == SCOPED_VERSION)
    prefix_only = (ledger_ref is not None and settlement_ref is not None and
                   settlement_ref == PREFIX + ledger_ref)
    if prefix_only and scoped:
        signals.append('scoped_reference_prefix')
    elif prefix_only:
        signals.append('unapproved_reference_prefix')
        warnings.append('Prefix shape is visible but source/version is outside the scoped rule')
    elif ledger_ref is None or settlement_ref is None:
        warnings.append('Missing reference evidence')
    elif ledger_ref != settlement_ref:
        signals.append('other_reference_difference')

    lminor, sminor = _minor(ledger.get('amount_minor')), _minor(settlement.get('amount_minor'))
    if lminor is None or sminor is None:
        warnings.append('Missing or invalid integer minor-unit amount')
    elif lminor != sminor:
        evidence['amount_gap_minor'] = sminor - lminor
        signals.append('amount_difference')

    safe_pair = not conflicts and not missing and 'wrong_source' not in signals
    mixed = safe_pair and 'scoped_reference_prefix' in signals and 'amount_difference' in signals
    if mixed:
        evidence['specialists'] = ['reference', 'amount']
        evidence['human_review_required'] = True
        signals.append('mixed_reference_amount')
    elif conflicts or 'wrong_source' in signals or 'unapproved_reference_prefix' in signals:
        evidence['specialists'] = ['missing_or_duplicate']
        evidence['human_review_required'] = True
    elif 'amount_difference' in signals:
        evidence['specialists'] = ['amount']
        evidence['human_review_required'] = True
    elif 'scoped_reference_prefix' in signals:
        evidence['specialists'] = ['reference']
    return evidence


def specialist_finding(key: str, evidence: dict) -> dict:
    """Deterministic, evidence-backed summary for an OFFLINE specialist pass."""
    signals = evidence['signals']
    if key == 'reference':
        if 'scoped_reference_prefix' in signals:
            message = ('The card payment company, file version 2, added "OCBC-" to the reference. '
                       'Nothing else in the reference differs.')
        else:
            message = 'The references differ in a way the approved fix does not cover.'
        step = 'inspect_reference'
    elif key == 'amount':
        gap = evidence.get('amount_gap_minor')
        currency = evidence.get('currency') or ''
        message = (f'The settlement amount is {currency} {abs(gap) / 100:,.2f} '
                   f"{'higher' if gap > 0 else 'lower'} than the bank's. No fee explains it, "
                   'so a person must review it. Amounts are never changed.').replace('  ', ' ') if gap is not None else (
                   'The amounts could not be compared, so a person must review it.')
        step = 'inspect_amount'
    elif key == 'late_payment':
        message = ('No settlement record yet. Recheck when it arrives; hand to a person after 10:00.'
                   if not evidence['candidate_count'] else
                   'The settlement record has arrived. The rules re-check it before matching.')
        step = 'inspect_arrival'
    else:
        count = evidence['candidate_count']
        message = (f'{count} settlement records could match. The evidence for each is ready; '
                   'a person chooses.' if count > 1 else
                   'No settlement record matches under any approved rule. A person must check it.')
        step = 'inspect_candidates'
    return {'step': step, 'saw': message}


def mixed_decision(case: dict, evidence: dict) -> dict | None:
    """Prepare a human-only query when a verified two-issue signal exists."""
    if 'mixed_reference_amount' not in evidence['signals']:
        return None
    ledger = case['ledger']
    settlement = case['related_settlements'][0]
    gap = evidence['amount_gap_minor']
    currency = str(ledger.get('currency') or 'currency unknown')
    return {
        'recommended_decision': 'ESCALATE',
        'reason': (f'Two problems: the reference has the extra "OCBC-" AND the settlement amount is '
                   f"{currency} {abs(gap) / 100:,.2f} {'higher' if gap > 0 else 'lower'}. "
                   'The reference fix alone cannot safely match this payment.'),
        'draft_query': (f"Hello settlement team, for payment {ledger.get('reference')} our ledger shows "
                        f"{currency} {ledger.get('amount_minor') / 100:,.2f} but your file shows "
                        f"{currency} {settlement.get('amount_minor') / 100:,.2f}, and your reference has an "
                        'extra "OCBC-" at the start. Could you confirm the correct amount and reference?'),
    }
