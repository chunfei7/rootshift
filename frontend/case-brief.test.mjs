import assert from 'node:assert/strict';
import {test} from 'node:test';
import {caseBrief} from './case-brief.mjs';

const ledger={reference:'TRX38304646',amount_minor:465633,currency:'USD'};
const mixed={l:ledger,settlements:[{...ledger,reference:'OCBC-'+ledger.reference,amount_minor:470633}],
 type:'Unmatched transaction',status:'New'};
test('the main brief explains the real amount gap without assuming the fix can match',()=>{
 const brief=caseBrief(mixed,true);
 assert.match(brief.summary,/OCBC- prefix.*USD\s50\.00 higher/);
 assert.match(brief.action,/Send for review/);
 const reviewed=caseBrief({...mixed,status:'Escalated',raw:{reviewer:{decision:'ESCALATE'}}},true);
 assert.match(reviewed.summary,/still unmatched/);
 assert.equal(reviewed.action,'Follow up on the review.');
});
test('prefix-only, pending, overdue and resolved each get a different next step',()=>{
 const prefix={...mixed,type:'Prefix mismatch',settlements:[{...ledger,reference:'OCBC-'+ledger.reference}]};
 assert.match(caseBrief(prefix).action,/approve/);
 assert.match(caseBrief(prefix,true).action,/Apply the approved fix/);
 const delayed={...mixed,type:'Delayed settlement',settlements:[],status:'Pending'};
 assert.match(caseBrief(delayed).action,/Wait/);
 assert.match(caseBrief({...delayed,status:'Escalated'}).summary,/deadline/);
 assert.match(caseBrief({...prefix,status:'Resolved'},true).summary,/verified/);
});
