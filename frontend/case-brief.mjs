// The analyst-facing answer uses observed records and backend status, not model prose.
export function caseBrief({l, settlements=[], type, status, raw={}}, approved=false){
 const money=amount=>new Intl.NumberFormat('en-US',{style:'currency',currency:l.currency,currencyDisplay:'code'}).format(amount/100);
 const gap=settlements.length===1 && l.currency===settlements[0].currency
  ?settlements[0].amount_minor-l.amount_minor:null;
 const hasPrefix=settlements.length===1 && settlements[0].reference==='OCBC-'+l.reference;
 const difference=gap!==null&&gap!==0?`The settlement amount is ${money(Math.abs(gap))} ${gap>0?'higher':'lower'} than the ledger.`:null;

 if(status==='Resolved')return {
  summary:type==='Prefix mismatch'
   ?'The approved prefix rule matched these records. The backend verified the link.'
   :'The backend matched and verified these records.',
  action:'No action needed.'
 };
 if(raw.reviewer?.decision==='ESCALATE')return {
  summary:[hasPrefix?'The references differ by an OCBC- prefix.':null,difference,'The case was sent for review and is still unmatched.'].filter(Boolean).join(' '),
  action:'Follow up on the review.'
 };
 if(raw.reviewer?.decision==='OVERRIDE_KEEP_OPEN')return {
  summary:'An analyst placed this case on hold. Automatic delayed-settlement matching is paused.',
  action:'Review the analyst’s decision before acting.'
 };
 if(raw.novel_pattern)return {
  summary:`${raw.novel_pattern.specialist ? raw.novel_pattern.specialist.name+' recognised its approved reference pattern.' : 'The Generalist found an unfamiliar reference pattern.'} ${raw.novel_pattern.finding} The other fields agree.`,
  action:'Send for review. The pattern helps explain the exception but does not authorise a match.'
 };
 if(type==='Delayed settlement'&&settlements.length===0)return status==='Escalated'
  ?{summary:'The settlement record was still missing at its deadline.',action:'Send for analyst follow-up.'}
  :{summary:'The settlement record has not arrived.',action:'Wait for its arrival or the cutoff.'};
 if(type==='Delayed settlement'&&raw.controls?.automatic_resolution_allowed)
  return {summary:'The settlement has arrived and the matching checks passed.',action:'Review the case and confirm the match.'};
 if(type==='Ambiguous match'||settlements.length>1)
  return {summary:'More than one settlement record could match this payment.',action:'Review the candidates. The system cannot choose a unique match.'};
 if(difference&&(hasPrefix||type==='Amount mismatch'||raw.evidence?.amount_mismatch_detected))
  return {summary:[hasPrefix?'The references differ by an OCBC- prefix.':null,difference].filter(Boolean).join(' '),action:'Send for review. A reference fix cannot correct an amount difference.'};
 if(type==='Prefix mismatch')return {
  summary:'The settlement reference has an extra OCBC- prefix. The other matching fields agree.',
  action:approved?'Apply the approved fix. The backend still checks each match.':'Review and approve the scoped prefix fix before matching.'
 };
 return {summary:'No unique, eligible match was confirmed.',action:'Review the evidence before matching.'};
}
