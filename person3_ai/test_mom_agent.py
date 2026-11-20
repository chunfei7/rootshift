"""The Mom agent drafts the working instructions for a new read-only specialist.

Run from the repository root: python -m unittest person3_ai.test_mom_agent
"""
import unittest

from person3_ai.mom_agent import _clean_card, draft_specialist

PATTERN = {'suffix': '~BATCH', 'source_system': 'SETTLEMENT_B', 'format_version': '3'}
EXAMPLES = [{'case_id': f'CASE-{n}', 'ledger_reference': f'TRX{n}', 'settlement_reference': f'TRX{n}~BATCH'}
            for n in range(1, 6)]


class MomAgentTests(unittest.TestCase):
    def test_without_qwen_the_card_comes_from_the_rules_and_says_so(self):
        out = draft_specialist(PATTERN, EXAMPLES, use_qwen=False)
        self.assertEqual(out['mode'], 'rule-based')
        card = out['card']
        self.assertIn('~BATCH', card['covers'])
        self.assertIn('the card payment company', card['covers'])
        self.assertNotIn('SETTLEMENT_', ' '.join([card['covers'], card['job'], *card['check_first']]))
        self.assertGreaterEqual(len(card['check_first']), 3)

    def test_a_card_always_keeps_the_safety_lines_whatever_the_model_wrote(self):
        card = _clean_card({'covers': 'References with a suffix.', 'job': 'Explain the suffix.',
                            'check_first': ['Compare the references.', 'Check the amount.', 'Check the account.'],
                            'never': ['Guess.'], 'hand_to_person': ['Anything unclear.']})
        never = ' '.join(card['never']).lower()
        self.assertIn('match', never)
        self.assertIn('amount', never)

    def test_a_card_that_is_missing_parts_or_far_too_long_is_rejected(self):
        with self.assertRaises(ValueError):
            _clean_card({'covers': 'x', 'job': 'y', 'check_first': ['only one step'], 'never': [], 'hand_to_person': []})
        with self.assertRaises(ValueError):
            _clean_card({'covers': 'x' * 2000, 'job': 'y', 'check_first': ['a', 'b', 'c'], 'never': ['n'],
                         'hand_to_person': ['h']})
        with self.assertRaises(ValueError):
            _clean_card({'covers': 'x', 'job': 'y', 'check_first': 'not a list', 'never': ['n'], 'hand_to_person': ['h']})

    def test_at_most_five_steps_and_plain_company_names_are_kept(self):
        card = _clean_card({'covers': 'SETTLEMENT_B references ending ~BATCH.', 'job': 'Explain it.',
                            'check_first': [f'Step {n}.' for n in range(9)], 'never': ['Guess.'],
                            'hand_to_person': ['Anything unclear.']})
        self.assertEqual(len(card['check_first']), 5)
        self.assertIn('the card payment company', card['covers'])

    def test_a_company_is_named_once_even_when_the_model_also_wrote_its_code(self):
        card = _clean_card({'covers': 'Payments from the card payment company (SETTLEMENT_B), not SETTLEMENT_A, the bank transfer company.',
                            'job': 'Explain it.', 'check_first': ['Check it is SETTLEMENT_B, the card payment company.', 'b', 'c'],
                            'never': ['Guess.'], 'hand_to_person': ['Anything unclear.']})
        self.assertEqual(card['covers'].count('the card payment company'), 1)
        self.assertEqual(card['covers'].count('the bank transfer company'), 1)
        self.assertEqual(card['check_first'][0].count('the card payment company'), 1)
        self.assertNotIn('()', card['covers'])


if __name__ == '__main__':
    unittest.main()
