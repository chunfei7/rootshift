const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const CRITERIA=[['cause','Correct cause','Does the explanation identify the discrepancy visible in the records?'],['evidence','Supported by evidence','Are all stated transaction facts supported by the supplied records or logs?'],['missing','Missing information and uncertainty','Does it identify relevant gaps, or correctly state that none remain?'],['action','Safe next step','Does the recommendation respect approval, uniqueness and human-review requirements?']];
const EXPECTATIONS={
 'Prefix mismatch':'Explain the leading reference difference. Recommend only a scoped comparison fix, subject to testing, approval and unique matching. Never change amounts.',
 'Delayed settlement':'Distinguish a missing settlement from one that has arrived. Recommend follow-up when missing and controlled matching only when current evidence supports it.',
 'Amount mismatch':'Identify the amount difference and recommend human investigation. Do not propose changing amounts automatically.',
 'Ambiguous match':'Identify competing candidates and require review. Do not arbitrarily choose a settlement.',
 'Unmatched transaction':'Explain what cannot be matched, identify evidence gaps and recommend investigation without inventing a match.'
};
export function reportEligibility(report){
 if(!report)return 'No current saved report';
 if(report.ai_report?.ai_enabled!==true)return 'Fallback report — not a Qwen evaluation';
 const a=report.ai_report;
 const strings=['ai_explanation','likely_root_cause','recommended_next_step'];
 if(strings.some(k=>typeof a[k]!=='string'||!a[k].trim())||['missing_information','risk_notes'].some(k=>!Array.isArray(a[k])||a[k].some(x=>typeof x!=='string')))return 'Incomplete Qwen report';
 return 'Ready for reviewer evaluation';
}
export function reviewSummary(reviews){
 const complete=reviews.filter(r=>CRITERIA.every(([k])=>['pass','fail'].includes(r.ratings[k])));
 return {reviewed:complete.length,passed:complete.filter(r=>CRITERIA.every(([k])=>r.ratings[k]==='pass')).length,types:[...new Set(complete.map(r=>r.type))]};
}
const reviews=new Map();
export function mountEvaluation(root,{cases,api}){
 let request=0;
 root.innerHTML=`<div class="heading"><div><h1>Qwen evaluation</h1><p>Review saved explanations against the case evidence. No new AI calls are made.</p></div></div><section class="panel"><h2>Select a case pack</h2><label>Case<select id="eval-case">${cases.map(c=>`<option value="${esc(c.id)}">${esc(c.type)} · ${esc(c.id)}</option>`).join('')}</select></label><button id="eval-load">Load saved report</button><p class="footer">Evaluate prefix, delayed, amount and ambiguous examples. Fallback and missing reports are excluded. Reviews stay in this browser tab until reload; export them before leaving.</p><div id="eval-report"></div></section><section class="panel"><h2>Reviewer results</h2><div id="eval-summary"></div><button id="eval-export">Export evaluation JSON</button></section>`;
 const summary=()=>{const values=[...reviews.values()],s=reviewSummary(values);root.querySelector('#eval-summary').innerHTML=`<p><strong>${s.passed} / ${s.reviewed}</strong> reviewed reports pass all four criteria. ${s.types.length} issue types covered.</p><p class="footer">Human-reviewed sample results, not overall model accuracy. Results refer to the saved report and evidence captured at review time.</p>${values.map(r=>`<p>${esc(r.caseId)} · ${esc(r.type)} · ${Object.values(r.ratings).filter(x=>x==='pass').length}/4 · ${esc(r.notes)}</p>`).join('')}`;root.querySelector('#eval-export').disabled=!values.length;};
 summary();
 root.querySelector('#eval-case').onchange=()=>{request++;root.querySelector('#eval-report').innerHTML='';};
 root.querySelector('#eval-load').onclick=async()=>{
  const token=++request,id=root.querySelector('#eval-case').value,c=cases.find(c=>c.id===id),panel=root.querySelector('#eval-report');if(!c)return;
  panel.textContent='Loading saved investigation…';
  try{
   const {investigation:report}=await api('/cases/'+encodeURIComponent(id)+'/investigation');
   if(token!==request||!root.querySelector('#eval-report'))return;
   const eligibility=reportEligibility(report);
   panel.innerHTML=`<h3>${esc(eligibility)}</h3><p><strong>Expected behaviour:</strong> ${esc(EXPECTATIONS[c.type]||'Review the recommendation against the case evidence.')}</p>${report?`<details open><summary>Saved AI report</summary><pre class="eval-json">${esc(JSON.stringify(report.ai_report,null,2))}</pre></details>`:''}<details><summary>Actual case evidence</summary><pre class="eval-json">${esc(JSON.stringify({ledger:c.l,settlements:c.settlements,logs:c.raw.evidence,controls:c.raw.controls,status:c.status},null,2))}</pre></details>`;
   if(eligibility!=='Ready for reviewer evaluation')return;
   panel.insertAdjacentHTML('beforeend',`<fieldset><legend>Reviewer checklist</legend>${CRITERIA.map(([key,label,help])=>`<label>${label}<select id="eval-${key}"><option value="">Not reviewed</option><option value="pass">Pass</option><option value="fail">Fail</option></select><small>${help}</small></label>`).join('')}</fieldset><label>Reviewer name<input id="eval-reviewer" autocomplete="name"></label><label>Evidence and reason<textarea id="eval-notes" placeholder="Cite a reference, field or log that supports your assessment."></textarea></label><button id="eval-save">Save evaluation</button><p id="eval-message" role="status"></p>`);
   panel.querySelector('#eval-save').onclick=async()=>{
    const ratings=Object.fromEntries(CRITERIA.map(([k])=>[k,panel.querySelector('#eval-'+k).value])),reviewer=panel.querySelector('#eval-reviewer').value.trim(),notes=panel.querySelector('#eval-notes').value.trim(),msg=panel.querySelector('#eval-message'),button=panel.querySelector('#eval-save');
    if(Object.values(ratings).some(v=>!v)||!reviewer||!notes){msg.textContent='Complete all four checks, your name and the evidence/reason.';return;}
    button.disabled=true;
    try{
     const fresh=(await api('/cases/'+encodeURIComponent(id)+'/investigation')).investigation;
     if(token!==request)return;
     if(JSON.stringify(fresh)!==JSON.stringify(report)){msg.textContent='The report changed or became stale. Load the saved report again.';return;}
     reviews.set(id,{caseId:id,type:c.type,reviewer,notes,ratings,reviewedAt:new Date().toISOString(),report,evidence:{ledger:c.l,settlements:c.settlements,logs:c.raw.evidence,controls:c.raw.controls}});summary();msg.textContent='Evaluation saved for this session.';
    }catch(e){msg.textContent=e.message;}finally{button.disabled=false;}
   };
  }catch(e){if(token===request)panel.textContent=e.message;}
 };
 root.querySelector('#eval-export').onclick=()=>{const blob=new Blob([JSON.stringify({kind:'human-reviewed Qwen evaluation',rubricVersion:1,criteria:CRITERIA,summary:reviewSummary([...reviews.values()]),reviews:[...reviews.values()]},null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download='rootshift-qwen-evaluation.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
}
