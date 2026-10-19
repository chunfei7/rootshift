import json
from ai_investigation import investigate_case, group_exceptions, propose_rule

ledger={'reference':'TRX001','amount':1000,'currency':'SGD','account_id':'A100','date':'2026-10-19'}
cases=[
 {'case_id':'EX-001','ledger':ledger,'settlement':{**ledger,'reference':'OCBC-TRX001'},'logs':['Export format changed']},
 {'case_id':'EX-002','ledger':{**ledger,'reference':'TRX002'},'settlement':None,'logs':['Settlement queued; still processing']},
 {'case_id':'EX-003','ledger':{**ledger,'reference':'TRX003'},'settlement':{**ledger,'reference':'TRX003','amount':1050},'logs':['Amount mismatch detected']},
 {'case_id':'EX-004','ledger':{**ledger,'reference':'TRX004'},'settlement':{**ledger,'reference':'OCBC-TRX004'},'logs':['Export format changed']},
]
for case in cases:
 print(json.dumps(investigate_case(case,cases),indent=2)); print()
groups=group_exceptions(cases)
print('GROUPS',json.dumps(groups,indent=2))
for group in groups:
 if proposal:=propose_rule(group):print('RULE PROPOSAL',json.dumps(proposal,indent=2))
