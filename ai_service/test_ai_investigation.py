import unittest
from ai_investigation import investigate_case, group_exceptions, propose_rule

BASE = {'reference':'TRX001','amount':1000,'currency':'SGD','account_id':'A100','date':'2026-10-19'}

class InvestigationTests(unittest.TestCase):
    def test_prefix(self):
        c={'case_id':'E1','ledger':BASE,'settlement':{**BASE,'reference':'OCBC-TRX001'}}
        r=investigate_case(c)
        self.assertEqual(r['root_cause'],'REFERENCE_FORMAT_MISMATCH')
        self.assertEqual(r['proposed_action'],'PROPOSE_REFERENCE_LINK')
        self.assertFalse(r['execution_authorized'])
        self.assertTrue(r['requires_human_review'])
    def test_delay(self):
        r=investigate_case({'case_id':'E2','ledger':BASE,'settlement':None,'logs':['Settlement processing pending']})
        self.assertEqual(r['root_cause'],'DELAYED_SETTLEMENT')
        self.assertEqual(r['proposed_action'],'RECHECK_LATER')
    def test_amount(self):
        r=investigate_case({'case_id':'E3','ledger':BASE,'settlement':{**BASE,'amount':1050}})
        self.assertEqual(r['root_cause'],'AMOUNT_MISMATCH')
        self.assertEqual(r['proposed_action'],'ESCALATE_ANALYST')
    def test_missing_not_auto(self):
        r=investigate_case({'case_id':'E4','ledger':BASE,'settlement':{'reference':'OCBC-TRX001'}})
        self.assertTrue(r['missing_evidence'])
        self.assertFalse(r['execution_authorized'])
    def test_group_and_proposal(self):
        c=[{'case_id':f'E{i}','ledger':{**BASE,'reference':f'TRX{i}'},'settlement':{**BASE,'reference':f'OCBC-TRX{i}'}} for i in range(3)]
        g=group_exceptions(c)[0]
        self.assertEqual(g['count'],3)
        self.assertEqual(propose_rule(g)['status'],'PROPOSED_NOT_APPROVED')

if __name__ == '__main__': unittest.main()
