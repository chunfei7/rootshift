import unittest
from backend_adapter import adapt_backend_case, investigate_backend_case

BASE = {
    'case_id':'CASE-0001', 'type':'Prefix mismatch',
    'ledger':{'id':721,'reference':'PFX-0001','amount_minor':50137,'currency':'SGD','account_id':'ACC-0201','transaction_date':'2026-10-19','direction':'OUT'},
    'related_settlements':[{'id':739,'reference':'OCBC-PFX-0001','amount_minor':50137,'currency':'SGD','account_id':'ACC-0201','transaction_date':'2026-10-19','direction':'OUT'}],
    'evidence':{'processing_logs':[]}, 'controls':{'automatic_resolution_allowed': True},
}
class AdapterTests(unittest.TestCase):
    def test_minor_currency_conversion(self):
        self.assertEqual(adapt_backend_case(BASE)['ledger']['amount'], '501.37')
    def test_prefix(self):
        report=investigate_backend_case(BASE, use_qwen=False)
        self.assertEqual(report['root_cause'], 'REFERENCE_FORMAT_MISMATCH')
        self.assertFalse(report['execution_authorized'])
    def test_delay(self):
        case={**BASE, 'related_settlements':[], 'evidence':{'processing_logs':['settlement batch pending']}}
        self.assertEqual(investigate_backend_case(case,False)['root_cause'],'DELAYED_SETTLEMENT')
    def test_amount_mismatch(self):
        case={**BASE, 'related_settlements':[{**BASE['related_settlements'][0], 'amount_minor':50237, 'reference':'PFX-0001'}]}
        self.assertEqual(investigate_backend_case(case,False)['root_cause'],'AMOUNT_MISMATCH')
    def test_ambiguous(self):
        case={**BASE,'related_settlements':BASE['related_settlements']*2}
        report=investigate_backend_case(case,False)
        self.assertEqual(report['root_cause'],'AMBIGUOUS_SETTLEMENT_CANDIDATES')
        self.assertTrue(report['requires_human_review'])
if __name__=='__main__': unittest.main()
