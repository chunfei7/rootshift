// Translate existing recommendations and current evidence; never calls an AI API.
export function proposalDraft(report,cases,caseId=null){
 if(!report)return null;
 const proposal=report.rule_proposals?.find(p=>p.scope?.prefix);
 if(!proposal&&report.proposed_action!=='PROPOSE_REFERENCE_LINK')return null;
 const ids=proposal?.affected_case_ids||(caseId?[caseId]:[]);
 const affected=cases.filter(c=>ids.includes(c.id)&&c.type==='Prefix mismatch');
 if(!affected.length||affected.length!==new Set(ids).size)return null;
 const scopes=affected.map(c=>{
  if(c.settlements.length!==1)return null;
  const r=c.settlements[0],ref=c.l.reference;
  if(!ref||!r.reference.endsWith(ref)||r.reference===ref)return null;
  return {prefix:r.reference.slice(0,-ref.length),source_system:r.source_system,format_version:String(r.format_version??'')};
 });
 if(scopes.some(s=>!s||!s.source_system||!s.format_version))return null;
 const scope=scopes[0];
 if(scopes.some(s=>JSON.stringify(s)!==JSON.stringify(scope)))return null;
 if(proposal&&proposal.scope.prefix!==scope.prefix)return null;
 return {rule:{id:'PREFIX-B-V2',reference_transform:'REMOVE_ONE_LEADING_LITERAL_PREFIX',...scope},caseIds:ids,
  evidence:`Draft translated from saved ${report.ai_report?.ai_enabled?'Qwen-assisted':'rule-based'} investigation. Cases: ${ids.join(', ')}. Recommendation: ${proposal?.description||report.proposed_action}. Prefix and scope verified against current case records.`,
  summary:report.ai_report?.summary||report.ai_report?.ai_explanation||report.summary||report.explanation||''};
}
