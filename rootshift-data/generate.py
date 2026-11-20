"""Generate deterministic, entirely fictional ROOTSHIFT demo fixtures (stdlib only)."""
import json
import random
from pathlib import Path
from collections import Counter

ROOT = Path(__file__).resolve().parent
RNG = random.Random(20261019)


def save(name, value):
    path = ROOT / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2) + '\n', encoding='utf-8')


ledger, settlements, events, logs, truth = [], [], [], [], []
groups = [('exact_match', 119), ('mixed_reference_amount', 1), ('prefix_mismatch', 40),
          ('delayed_settlement', 20), ('amount_mismatch', 15), ('ambiguous_match', 5)]
index = 0
for scenario, count in groups:
    for offset in range(count):
        index += 1
        ref = f'TRX{RNG.sample(range(10000000, 99999999), 1)[0]}'
        lid, sid = f'L{index:04}', f'S{index:04}'
        currency = RNG.choice(['SGD', 'USD', 'AUD'])
        source = 'SETTLEMENT_B' if scenario in ('prefix_mismatch', 'mixed_reference_amount') else 'SETTLEMENT_A'
        common = dict(reference=ref, amount_minor=RNG.randint(1000, 500000),
                      currency=currency, account_token=f'DEMO-ACCT-{RNG.randint(1, 25):03}',
                      business_date='2026-10-19', direction='OUTBOUND')
        ledger.append(dict(ledger_id=lid, source_system='LEDGER_A',
                           expected_settlement_system=source,
                           booked_at='2026-10-19T06:00:00+08:00', **common))
        settlement = dict(settlement_id=sid, source_system=source,
                          format_version='2' if source == 'SETTLEMENT_B' else '1',
                          received_at='2026-10-19T07:00:00+08:00', **common)
        candidates = [sid]
        action = 'MATCH'
        after_rule = 'MATCH'
        final = 'MATCH'
        if scenario == 'prefix_mismatch':
            settlement['reference'] = 'OCBC-' + ref
            action = 'REVIEW_RULE_PROPOSAL'
        elif scenario == 'mixed_reference_amount':
            # One existing clean case (L0120) becomes a two-problem exception.
            # The format-only correction must NEVER hide or resolve the amount gap.
            settlement['reference'] = 'OCBC-' + ref
            settlement['amount_minor'] += 5000
            action = after_rule = final = 'ESCALATE_MIXED'
        elif scenario == 'amount_mismatch':
            settlement['amount_minor'] += 5000
            action = after_rule = final = 'ESCALATE_AMOUNT'
        elif scenario == 'ambiguous_match':
            duplicate = dict(settlement, settlement_id=sid + '-ALT')
            settlements.append(duplicate)
            candidates.append(duplicate['settlement_id'])
            action = after_rule = final = 'ESCALATE_AMBIGUITY'
        elif scenario == 'delayed_settlement':
            action = after_rule = 'PENDING'
            arrives = offset < 16
            final = 'MATCH' if arrives else 'ESCALATE_OVERDUE'
            logs.append(dict(event_id=f'LOG-{lid}', timestamp='2026-10-19T07:20:00+08:00',
                             source_system=source, reference=ref, event_type='PROCESSING',
                             message='Settlement processing has not completed.',
                             deadline_at='2026-10-19T10:00:00+08:00'))
            if arrives:
                settlement['received_at'] = '2026-10-19T09:15:00+08:00'
                events.append(dict(event_id=f'ARRIVE-{lid}',
                                   available_at=settlement['received_at'],
                                   event_type='SETTLEMENT_ARRIVAL', record=settlement))
            else:
                candidates = []
        if scenario != 'delayed_settlement':
            settlements.append(settlement)
        truth.append(dict(ledger_id=lid, scenario=scenario, candidate_settlement_ids=candidates,
                          initial_expected_action=action, after_rule_expected_action=after_rule,
                          after_replay_expected_action=final,
                          expected_match_id=sid if final == 'MATCH' else None,
                          root_cause_group='EXPORT-B-V2-PREFIX' if scenario == 'prefix_mismatch' else None,
                          **({'expected_specialists': ['reference', 'amount'], 'expected_risk_level': 'high'}
                             if scenario == 'mixed_reference_amount' else {})))

logs.append(dict(event_id='LOG-EXPORT-B-CHANGE', timestamp='2026-10-19T07:30:00+08:00',
                 source_system='SETTLEMENT_B', event_type='EXPORT_CONFIG_CHANGE',
                 format_version='2', batch_id='B-20261019-01',
                 message='Export version 2 prepends literal OCBC- to outbound reference values. Amounts and account tokens are unchanged.'))
RNG.shuffle(ledger)
RNG.shuffle(settlements)

# Four more two-problem payments, added AFTER the shuffle and from their own random
# sequence, so the first 200 payments, their references and their case numbers stay
# exactly as they were. Each has the OCBC- prefix AND a different amount.
EXTRA_MIXED_GAPS = [5000, 12000, 2500, 80000]
EXTRA_RNG = random.Random(20261120)
used_refs = {l['reference'] for l in ledger}
for gap in EXTRA_MIXED_GAPS:
    index += 1
    ref = f'TRX{EXTRA_RNG.sample(range(10000000, 99999999), 1)[0]}'
    assert ref not in used_refs
    used_refs.add(ref)
    lid, sid = f'L{index:04}', f'S{index:04}'
    common = dict(reference=ref, amount_minor=EXTRA_RNG.randint(1000, 500000),
                  currency=EXTRA_RNG.choice(['SGD', 'USD', 'AUD']),
                  account_token=f'DEMO-ACCT-{EXTRA_RNG.randint(1, 25):03}',
                  business_date='2026-10-19', direction='OUTBOUND')
    ledger.append(dict(ledger_id=lid, source_system='LEDGER_A',
                       expected_settlement_system='SETTLEMENT_B',
                       booked_at='2026-10-19T06:00:00+08:00', **common))
    settlements.append(dict(settlement_id=sid, source_system='SETTLEMENT_B', format_version='2',
                            received_at='2026-10-19T07:00:00+08:00',
                            **dict(common, reference='OCBC-' + ref,
                                   amount_minor=common['amount_minor'] + gap)))
    truth.append(dict(ledger_id=lid, scenario='mixed_reference_amount', candidate_settlement_ids=[sid],
                      initial_expected_action='ESCALATE_MIXED', after_rule_expected_action='ESCALATE_MIXED',
                      after_replay_expected_action='ESCALATE_MIXED', expected_match_id=None,
                      root_cause_group=None, expected_specialists=['reference', 'amount'],
                      expected_risk_level='high'))
save('input/internal_ledger.json', ledger)
save('input/settlement_records.json', settlements)
save('input/processing_logs.json', logs)
save('simulation/arrival_events.json', sorted(events, key=lambda e: e['event_id']))
save('input/rules.json', dict(
    synthetic=True, snapshot_at='2026-10-19T09:00:00+08:00',
    baseline_rule=dict(id='EXACT-V1', status='APPROVED', reference_transform='NONE'),
    candidate_rule=dict(id='PREFIX-B-V2', status='PROPOSED_REQUIRES_HUMAN_APPROVAL',
                        source_system='SETTLEMENT_B', format_version='2',
                        reference_transform='REMOVE_ONE_LEADING_LITERAL_PREFIX', prefix='OCBC-'),
    controls=dict(equal_fields=['amount_minor', 'currency', 'account_token', 'business_date', 'direction'],
                  require_expected_source=True, require_unique_candidate=True,
                  require_unique_ledger_candidate=True, require_unlinked_records=True,
                  amount_tolerance_minor=0, date_window_days=0,
                  preserve_original_records=True),
    follow_up=dict(recheck_minutes=15, deadline_at='2026-10-19T10:00:00+08:00'),
    note='Illustrative demo policy, not OCBC policy. Rule approval is a runtime action.'))
save('evaluation/answer_key.json', truth)

# Challenge fixtures are isolated from the main batch; expected answers stay in evaluation.
base_l = dict(ledger_id='CL1', reference='TRX900', amount_minor=10000, currency='SGD',
              account_token='DEMO-ACCT-900', business_date='2026-10-19', direction='OUTBOUND',
              expected_settlement_system='SETTLEMENT_B')
base_s = dict(base_l)
base_s.pop('ledger_id')
base_s.pop('expected_settlement_system')
base_s.update(settlement_id='CS1', reference='OCBC-TRX900', source_system='SETTLEMENT_B', format_version='2')
challenges, challenge_truth = [], []
for name, patch, expected in [
    ('valid_scoped_prefix', {}, 'MATCH'),
    ('wrong_currency', {'currency': 'USD'}, 'BLOCK'),
    ('wrong_amount', {'amount_minor': 10001}, 'BLOCK'),
    ('wrong_account', {'account_token': 'DEMO-ACCT-901'}, 'BLOCK'),
    ('wrong_date', {'business_date': '2026-10-18'}, 'BLOCK'),
    ('wrong_source', {'source_system': 'SETTLEMENT_C'}, 'BLOCK'),
    ('wrong_version', {'format_version': '1'}, 'BLOCK'),
    ('prefix_collision', {}, 'BLOCK'),
    ('already_linked', {}, 'NO_OP'),
]:
    records = [dict(base_s, **patch)]
    if name == 'prefix_collision':
        records.append(dict(base_s, settlement_id='CS2', reference='TRX900'))
    challenges.append(dict(challenge_id=name, ledger=[base_l], settlements=records,
                           existing_links=[dict(ledger_id='CL1', settlement_id='CS1')] if name == 'already_linked' else []))
    challenge_truth.append(dict(challenge_id=name, expected=expected))
save('simulation/challenges.json', challenges)
save('evaluation/challenge_answers.json', challenge_truth)

# Independent fixture checks: exact/scoped matching must recover the declared outcomes.
fields = ['amount_minor', 'currency', 'account_token', 'business_date', 'direction']
def matches(l, pool, scoped):
    result = []
    for s in pool:
        ref = s['reference']
        if scoped and s['source_system'] == 'SETTLEMENT_B' and s['format_version'] == '2' and ref.startswith('OCBC-'):
            ref = ref[5:]
        if (l['reference'] == ref and l['expected_settlement_system'] == s['source_system']
                and all(l[f] == s[f] for f in fields)):
            result.append(s['settlement_id'])
    return result

assert len({l['reference'] for l in ledger}) == 200 + len(EXTRA_MIXED_GAPS)
assert sum(t['scenario'] == 'mixed_reference_amount' for t in truth) == 1 + len(EXTRA_MIXED_GAPS)
for t in truth:
    if t['scenario'] == 'mixed_reference_amount':
        assert t['initial_expected_action'] == t['after_rule_expected_action'] == t['after_replay_expected_action'] == 'ESCALATE_MIXED'
        assert t['expected_match_id'] is None
mixed = next(t for t in truth if t['scenario'] == 'mixed_reference_amount')
assert mixed['ledger_id'] == 'L0120'
assert mixed['initial_expected_action'] == mixed['after_rule_expected_action'] == mixed['after_replay_expected_action'] == 'ESCALATE_MIXED'
assert mixed['expected_match_id'] is None
assert len({s['settlement_id'] for s in settlements}) == len(settlements)
assert len(settlements) == 185 + len(EXTRA_MIXED_GAPS) and len(events) == 16
lookup = {t['ledger_id']: t for t in truth}
for l in ledger:
    t = lookup[l['ledger_id']]
    before, after = matches(l, settlements, False), matches(l, settlements, True)
    assert (len(before) == 1) == (t['scenario'] == 'exact_match')
    assert (len(after) == 1) == (t['scenario'] in ['exact_match', 'prefix_mismatch'])
    final_pool = settlements + [e['record'] for e in events]
    final_matches = matches(l, final_pool, True)
    assert (len(final_matches) == 1) == (t['after_replay_expected_action'] == 'MATCH')
    if len(final_matches) == 1:
        assert final_matches[0] == t['expected_match_id']
for c, answer in zip(challenges, challenge_truth):
    found = matches(c['ledger'][0], c['settlements'], True)
    outcome = 'NO_OP' if c['existing_links'] else ('MATCH' if len(found) == 1 else 'BLOCK')
    assert outcome == answer['expected'], c['challenge_id']
summary = dict(synthetic=True, seed=20261019, ledger_records=len(ledger),
               initial_settlement_records=len(settlements), delayed_arrivals=len(events),
               scenarios=dict(Counter(t['scenario'] for t in truth)), initial_exact_matches=119,
               matches_after_approved_prefix_rule=159, matches_after_all_arrivals=175,
               final_unresolved=25 + len(EXTRA_MIXED_GAPS), challenge_cases=len(challenges), validation='PASS')
save('evaluation/validation_summary.json', summary)
print(json.dumps(summary, indent=2))
