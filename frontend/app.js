import {caseBrief} from './case-brief.mjs';
import {mountEvaluation} from './ai-evaluation.mjs';
import {proposalDraft} from './proposal-draft.mjs';
import {renderTestReport,renderCaseDistribution} from './report-view.mjs?v=fixes-results-2';
import {createApi,loadDeskWorkspace} from './api.mjs';
import {readCaseInvestigation} from './case-investigation.mjs';
import {fields,normalise,candidates,classify,canLink} from './engine.mjs';
import {dataSourcesUsed} from './data-sources.mjs';
import {todayGroups,needsYou,defaultGroup,trustStatus,agentBoard,fixTrail,sentForReview} from './today.mjs';
import {renderMomPanel} from './mom-panel.mjs';
const app=document.querySelector('#app');
const escape=s=>String(s??'—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=l=>new Intl.NumberFormat('en-SG',{style:'currency',currency:l.currency}).format(l.amount_minor/100);
let ledger=[],settlements=[],logs=[],cases=[],links={},approved=false,view='desk',selected=null,query='',filter='All statuses',type='All types',clock='09:00',arrived=false,page=1;
const PAGE_SIZE=10;
const audit=[];
const api=createApi();
let backendMetrics={},ruleEntries=[],ruleEvents=[],momWorkspace=null,busy=false,ruleLoadError='',ruleEditing=false;
const caseEvidenceKey=c=>JSON.stringify([c.status,c.raw.related_settlements,c.raw.controls,c.raw.reviewer,
 c.type==='Delayed settlement'?c.raw.simulation_time:null]);
let refreshVersion=0;
let morning=null,morningTimer=null,morningPolling=false;
const morningPending=()=>['queued','running'].includes(morning?.status);
// Some findings are asked of Qwen in this run; the rest are kept from an earlier Qwen run. Say which.
const savedNote=()=>morning?.saved?` ${morning.saved} more are saved from an earlier Qwen review.`:'';
const liveDone=()=>morning?.live_done??morning?.done??0,liveTotal=()=>morning?.live_total??morning?.total??0;
const morningStatusText=()=>{
 if(morningPending())return 'Qwen advisory review in the background · '+liveDone()+' of '+liveTotal()+' exceptions reviewed live.'+savedNote()+' You can keep working.';
 if(morning?.status==='done')return 'Qwen review complete · '+morning.routed+' routed by Qwen · '+morning.investigated+' investigated by Qwen specialists.'+(morning.saved?' '+liveDone()+' reviewed live this morning; '+morning.saved+' saved from an earlier Qwen review.':'');
 if(morning?.status==='unavailable')return 'Qwen review incomplete or unavailable. The evidence rules still work, and any completed Qwen findings are shown.';
 return '';
};
// The Today screen's Qwen status: working, finished, or not running. Plain words, and it says when it is done.
let qwenSeen=null;
function qwenBadge(){
 if(morningPending())return `<span class="qwen-status working"><span class="spinner sm" aria-hidden="true"></span>Qwen is reviewing: ${escape(liveDone())} of ${escape(liveTotal())} done.${escape(savedNote())} You can keep working.</span>`;
 if(morning?.status==='done')return `<span class="qwen-status done">${icon('check')}${morning.saved?`Qwen finished: ${escape(liveDone())} reviewed live, ${escape(morning.saved)} saved from an earlier Qwen review.`:`Qwen finished: all ${escape(morning.total??morning.done)} reviewed.`}</span>`;
 // Some done, then stopped: the review was cut off (for example by a restart). None done: Qwen is off.
 if(morning?.status==='unavailable')return morning.done>0
  ?`<span class="qwen-status off">Qwen's review was interrupted at ${escape(morning.done)} of ${escape(morning.total)}. Reset the demo to run it again.</span>`
  :`<span class="qwen-status off">Qwen is not running. Everything still works without it.</span>`;
 return '';
}
function watchMorning(){
 if(morningTimer||morningPolling||!morningPending())return;
 morningTimer=setTimeout(async()=>{
  morningTimer=null;morningPolling=true;
  const version=refreshVersion;
  try{
   if(busy)return;
   const status=await api('/orchestrator/morning-ai');
   if(busy||version!==refreshVersion)return;
   if(status.id!==morning?.id||status.version!==morning?.version){
    await refreshData();
    if(!busy)paintMorning();
   }
  }catch(_){/* A connection failure never replaces the usable desk. */}
  finally{morningPolling=false;watchMorning();}
 },1500);
}
async function refreshData(prepare=false){
 const version=++refreshVersion;
 const state=await loadDeskWorkspace(api,prepare);
 if(version!==refreshVersion)return;
 const previous=new Map(cases.map(c=>[c.id,caseEvidenceKey(c)]));
 cases=state.cases;backendMetrics=state.metrics;clock=state.metrics.simulation_time;arrived=clock!=='09:00';
 const current=new Map(cases.map(c=>[c.id,caseEvidenceKey(c)]));
 for(const id of quickDeskAnswers.keys())if(previous.get(id)!==current.get(id))quickDeskAnswers.delete(id);
 for(const id in investigations){
  if(!investigations[id].active&&previous.get(id)!==current.get(id))delete investigations[id];
 }
 ledger=cases.map(c=>c.l);settlements=[...new Map(cases.flatMap(c=>c.settlements).map(s=>[s.settlement_id,s])).values()];
 logs=cases.flatMap(c=>(c.raw.evidence?.processing_logs||[]).map(l=>({...l,event_id:l.id,timestamp:l.event_time,reference:c.l.reference})));
 audit.splice(0,audit.length,...cases.flatMap(c=>c.events));
 run=state.run;ruleEntries=state.ruleEntries;ruleEvents=state.ruleEvents;ruleLoadError='';
 morning=state.morning_ai;watchMorning();
 momWorkspace=state.mom;
 latestTestReport=state.testReport;
 try{dayStart=await api('/forecast');}catch(_){dayStart=null;}
 try{recall=(await api('/recall')).recall;}catch(_){recall=null;}
 approved=ruleEntries.some(r=>r.rule_id===RULE&&r.status==='APPROVED');
 if(selected)selected=cases.find(c=>c.id===selected.id)||null;
}
async function act(operation,message,{prepare=false}={}){
 if(busy)return;
 busy=true;
 const button=document.activeElement?.closest('#app button');
 if(button){button.disabled=true;button.setAttribute('aria-busy','true');}
 const notice=setTimeout(()=>toast('Saving your action. You can keep browsing.'),300);
 try{await operation();await refreshData(prepare);clearTimeout(notice);toast(message);}
 catch(e){try{await refreshData();}catch(_){}clearTimeout(notice);toast(e.message);}
 finally{busy=false;render();}
}
function readyToResolve(c){return c.status!=='Resolved'&&c.raw.controls?.automatic_resolution_allowed&&(c.type!=='Prefix mismatch'||approved);}

let returnCase=null,returnView=null;
const CASE_SECTIONS={overview:"Overview",investigation:"Investigation",history:"History"};
let caseSection="overview";
let suggestedDraft=null;
// AI investigation per case: {state:'loading'|'done'|'error', data, error}. Advisory only.
const investigations={};
const quickDeskAnswers=new Set();
let autoInvestigate=false; // Opt-in for this page session; off on reload.
const ACTION_LABEL={PROPOSE_REFERENCE_LINK:'Link the matching records, after the backend checks pass',RECHECK_LATER:'Wait and recheck when the settlement arrives',ESCALATE_ANALYST:'Send to an analyst for review',NO_ACTION:'No action needed',REQUEST_EVIDENCE:'Request the missing evidence'};
const asList=v=>v==null||v===''?[]:Array.isArray(v)?v.map(x=>typeof x==='string'?x:JSON.stringify(x)):[typeof v==='string'?v:JSON.stringify(v)];
async function ensureInvestigation(c,force=false,deskIntent=null){
 const id=c.id,previous=investigations[id];
 if(previous?.active||(!force&&previous))return;
 const requestState={state:force?'loading':'checking',active:true,data:previous?.data,deskIntent};
 const current=()=>investigations[id]===requestState;
 investigations[id]=requestState;
 if(force)paint(id);
 try{
  const result=await readCaseInvestigation(api,id,{force,auto:autoInvestigate,deskIntent,isCurrent:current,onStatus:({job,investigation})=>{
   requestState.data=investigation;
   if(job?.status==='running')requestState.deskIntent=job.desk_intent||deskIntent;
   if(job?.status==='running'&&requestState.state!=='loading'){
    requestState.state='loading';
    paint(id);
   }
  }});
  if(!current()||!result)return;
  if(result.job?.status==='done'){
   // Update the audit trail even if the user navigated away during the job.
   try{await refreshData();}catch(_){}
   if(!current())return;
  }
  investigations[id]=result.job?.status==='failed'
   ?{state:'error',error:result.job.error,data:result.investigation,deskIntent:requestState.deskIntent}
   :result.investigation?{state:'done',data:result.investigation}:{state:'idle'};
  if(result.job?.status==='done'&&!busy&&view==='audit'&&!selected)render();
 }catch(e){if(current())investigations[id]={state:'error',error:e.message,data:requestState.data,deskIntent};}
 paint(id);
}
// Re-render only if the person is still looking at that case.
function paint(id){if(!busy&&(selected?.id===id||(!selected&&view==='desk'&&openWhy.has(id)&&!document.activeElement?.matches('input,textarea,select'))))render();}
function manualInvestigation(c){
 const inv=investigations[c.id]||{state:'idle'};
 const d=inv.data,r=d?.ai_report||{},o=d?.orchestration;
 const facts=asList(d?.evidence_used),missing=[...new Set([...asList(d?.missing_information),...asList(r.missing_information)])],risks=asList(r.risk_notes);
 const analysis=r.ai_enabled?r.ai_explanation:d?.explanation;
 const showStatus=inv.deskIntent!=='prefix_fix';
 return `<details class="case-report" name="case-reports" data-case-fold="manual" ${showStatus&&['loading','error'].includes(inv.state)?'open':''}>
 <summary>On-demand investigation</summary><div class="case-report-body">
 ${showStatus&&inv.state==='loading'?'<p role="status">Qwen is checking this case. You can keep working.</p>':''}
 ${showStatus&&inv.state==='error'?'<p role="alert">'+escape(inv.error||'Investigation unavailable.')+'</p>':''}
 ${analysis?'<p class="report-explanation">'+escape(analysis)+'</p>':''}
 ${d?.saved_at?'<p class="footer">Saved '+escape(d.saved_at)+' SGT.</p>':''}
 ${facts.length?'<h3>Evidence used</h3><ul class="ai-list">'+facts.map(x=>'<li>'+escape(x)+'</li>').join('')+'</ul>':''}
 ${missing.length?'<h3>Missing information</h3><ul class="ai-list">'+missing.map(x=>'<li>'+escape(x)+'</li>').join('')+'</ul>':''}
 ${risks.length?'<h3>Risk notes</h3><ul class="ai-list">'+risks.map(x=>'<li>'+escape(x)+'</li>').join('')+'</ul>':''}
 ${r.limitations?'<p class="footer">'+escape(r.limitations)+'</p>':''}
 ${orchestrationPanel(o,'manual-handoffs')}
 ${!d&&inv.state!=='loading'?'<p>No on-demand report has been saved for this case.</p>':''}
 <button class="ghost" id="ai-rerun" ${inv.active?'disabled':''}>${d?'Refresh Qwen investigation':'Ask the Qwen investigator'}</button>
 </div></details>`;
}
function deskConversation(c){
 const inv=investigations[c.id]||{};
 const exchange=inv.data?.desk_conversation;
 const inFlight=inv.state==='loading'&&inv.deskIntent==='prefix_fix';
 const error=inv.state==='error'&&inv.deskIntent==='prefix_fix';
 const question='Can I clear '+c.id+' with the prefix fix?';
 const tool=exchange?.evidence_tool;
 const orchestration=inv.data?.orchestration;
 const consulted=[...new Set((orchestration?.handoffs||[])
  .filter(h=>h.from==='orchestrator'&&AGENT_NAMES[h.to]).map(h=>agentName(h.to)))];
 const immediate=quickDeskAnswers.has(c.id)?caseBrief(c,approved):null;
 const saved=exchange?`
 <div class="desk-turn reply"><strong>ROOTSHIFT Orchestrator · saved investigation</strong><p>${escape(exchange.answer)}</p></div>
 <div class="desk-provenance">
  <span class="badge plain">${tool?.status==='read'?'MCP evidence read':'Backend evidence fallback'}</span>
  <span>${tool?.status==='read'?`<code>${escape(tool.tool)}</code> · ${tool.candidate_count} settlement candidate(s)`:'MCP unavailable. Used the backend case evidence.'}</span>
 </div>
 ${consulted.length?`<p class="footer">Consulted: ${escape(consulted.join(', '))}.</p>`:''}
 ${orchestrationPanel(orchestration,'conversation-handoffs')}`:'';
 return `<details class="case-report desk-conversation" name="case-reports" data-case-fold="conversation">
 <summary>Ask ROOTSHIFT about the prefix fix</summary><div class="case-report-body"><p>Ask whether the current evidence supports this fix.</p>
 <div aria-live="polite">${immediate?`<div class="desk-turn"><strong>Mei Ling</strong><p>${escape(question)}</p></div>
 <div class="desk-turn reply"><strong>ROOTSHIFT · current case evidence</strong><p>${escape(immediate.summary)} ${escape(immediate.action)}</p></div>`:''}
 ${inFlight?'<p role="status">Qwen is checking the evidence in the background. You can keep working.</p>':''}
 ${error?`<p role="alert">${escape(inv.error||'The detailed investigation did not finish.')}</p>`:''}</div>
 ${immediate?'':`<button class="ghost desk-ask" id="desk-ask">${escape(question)}</button>`}
 ${immediate||saved||inFlight||error?`<details id="desk-deeper" data-case-fold="conversation-deeper" ${inFlight||error||saved?'open':''}><summary>Deeper investigation</summary>
 ${saved}<button class="ghost desk-ask" id="desk-ask-qwen" ${inv.active?'disabled':''}>${saved?'Refresh Qwen explanation':'Investigate with Qwen'}</button>
 </details>`:''}
 </div></details>`;
}
function orchestrationPanel(o,key){
 return o?`<details class="ai-more" data-case-fold="${key}"><summary>Agent handoffs and sources</summary>${reasoning(o,key)}</details>`:'';
}
// The agent's prepared decision for a person: accept in one click, or edit it under Human review options.
function decisionCard(c){
 const d=investigations[c.id]?.data?.orchestration?.decision_draft||runCase(c.id)?.decision_draft;
 if(!d||c.raw.reviewer?.decision||c.status==='Resolved'||c.status==='Escalated')return '';
 return `<div class="decision-card"><h3>Recommendation</h3><p>Recommended action: <strong>${escape(DECISION_LABEL[d.recommended_decision]||d.recommended_decision)}</strong>. ${escape(d.reason||'')}</p>
 ${d.draft_query?`<details><summary>Draft query to the settlement team</summary><p class="draft">${escape(d.draft_query)}</p><p class="footer">Draft only. Nothing has been sent.</p></details>`:''}
 <div class="actions"><button class="primary" id="accept-draft">Accept recommendation</button><span class="footer">Or record a different decision below.</span></div></div>`;
}
let latestTestReport=null;let qwenFix=null;
let challengeStory=null,challengeError='';
const RULE='PREFIX-B-V2',PREFIX='OCBC-';

// One stroke icon set, drawn inline.
const ICONS={
 chevron:'<path d="m9 6 6 6-6 6"/>',
 back:'<path d="M19 12H5m6-6-6 6 6 6"/>',
 arrow:'<path d="M5 12h14m-6-6 6 6-6 6"/>',
 check:'<path d="m5 12.5 4.5 4.5L19 7.5"/>',
 circle:'<circle cx="12" cy="12" r="7.5"/>',
 alert:'<path d="M12 8v5m0 3.2v.3"/><circle cx="12" cy="12" r="9"/>',
 info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8.2v.3"/>',
 clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
 log:'<path d="M7 4h7l4 4v12H7z"/><path d="M14 4v4h4M10 13h5m-5 3h5"/>',
 layers:'<path d="m12 4 8 4-8 4-8-4z"/><path d="m4 12 8 4 8-4M4 16l8 4 8-4"/>',
 reset:'<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4.5v4h4"/>',
 shield:'<path d="M12 3.5 19 6v6c0 4.2-3 7.2-7 8.5-4-1.3-7-4.3-7-8.5V6z"/><path d="m9 12 2 2 4-4"/>',
};
const icon=n=>`<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n]}</svg>`;

const TYPES={'Prefix mismatch':'prefix','Delayed settlement':'delayed','Amount mismatch':'amount','Ambiguous match':'ambiguous','Unmatched transaction':'unmatched'};
// Chart order for every part-to-whole view. Colour follows the category, never its rank.
const CHART=[['matched','Matched'],['delayed','Waiting for a record'],['prefix','Same cause'],['amount','Amounts differ'],['ambiguous','No clear match'],['unmatched','Two problems']];
const LABELS={reference:'Reference',amount_minor:'Amount',currency:'Currency',account_token:'Account',business_date:'Business date',direction:'Direction'};

function toast(text){const el=document.querySelector('#toast');el.textContent=text;el.classList.remove('show');void el.offsetWidth;el.classList.add('show');clearTimeout(toast.t);toast.t=setTimeout(()=>el.classList.remove('show'),4000)}
function event(c,text){c.events.push({time:clock,text});audit.push({case:c.id,time:clock,text})}
// ---------- Plain-English labels (display only; backend values are unchanged) ----------
const STATUS_TEXT={New:'Needs action',Pending:'Waiting for data','Ready for review':'Ready to confirm',Escalated:'With a reviewer',Resolved:'Done'};
// The two outside parties that settle the bank's payments, in words a visitor understands.
const SYS_NAME={SETTLEMENT_A:'Bank transfer company',SETTLEMENT_B:'Card payment company'};
const sysThe=x=>SYS_NAME[x]?'the '+SYS_NAME[x].toLowerCase():x;
const OPT_NAME={...SYS_NAME,'1':'Version 1 (old format)','2':'Version 2 (new format)'};
const ACTOR_NAME={'ROOTSHIFT-AUTO':'Automatic (known fix)','DEMO-ANALYST':'Analyst','DEMO-APPROVER':'Approver','DEMO-REVIEWER':'Reviewer',SYSTEM:'System','ROOTSHIFT-RULES':'Evidence rules',ROOTSHIFT_RECHECK:'Automatic recheck','ROOTSHIFT-AGENT':'ROOTSHIFT AI','ROOTSHIFT-GENERALIST':'Generalist','ROOTSHIFT-MOM':'Mom agent (evidence rules)','ROOTSHIFT-ORCHESTRATOR':'Lead agent',VALIDATION:'Test runner'};
const actorText=a=>ACTOR_NAME[a]||({'ROOTSHIFT-AI (Qwen)':'AI (Qwen)','ROOTSHIFT-AI (rules)':'Rule-based investigation'}[a]??a);
const advanceLabel=()=>clock==='09:00'?'Advance clock to 09:15':'Advance clock to 10:00';

// ---------- Orchestrator desk: Mei Ling's morning run ----------
// The orchestrator holds the whole batch and calls only the specialists a case needs.
// Agents only read and suggest; outcomes come from the backend's own case state.
let run=null,deskTab='needs';
const openWhy=new Set();
const AGENTS={
 orchestrator:{name:'Lead agent',role:'Sorts each problem payment from the evidence and sends it to the specialist it needs.'},
 reference:{name:'Reference agent',role:'Can explain a reference discrepancy in a deeper Qwen investigation.'},
 late_payment:{name:'Late-payment agent',role:'Explains late or missing settlement evidence. The rules check arrivals and the deadline.'},
 amount:{name:'Amount agent',role:'Explains amount gaps and drafts a query. Never changes an amount.'},
 missing_or_duplicate:{name:'Missing or duplicate agent',role:'Lays out the evidence when a record is missing or several could match.'},
 generalist:{name:'Generalist',role:'Looks at payments no specialist covers and records a new pattern when the evidence supports it.'},
 mom:{name:'Mom agent',role:'Drafts a new read-only specialist when a pattern repeats. Rules test it and only a manager can add it to the team.'},
 person:{name:'Mei Ling',role:'Decides: approves fixes and every high-risk case.'},
};
const agentName=(k,o)=>k==='learned_specialist'?(o?.novel_pattern?.specialist?.name||'Approved specialist'):AGENTS[k]?.name||k;
const STEP_TEXT={inspect_reference:'Compared the two references',inspect_amount:'Compared the two amounts',inspect_arrival:'Checked whether the record has arrived',inspect_candidates:'Searched both files for possible matches',look_up_records:'Looked up both records',read_export_logs:'Read the export logs',check_arrivals:'Checked arrivals',read_processing_logs:'Read the processing logs',read_fee_schedule:'Read the fee schedule',draft_query:'Drafted a query',search_both_files:'Searched both files',read_past_decisions:'Read past decisions'};
const RETURN_TEXT={done:'Done',not_mine:'Not mine',needs_other:'Needs another agent'};
const OUTCOME={matched:['Matched automatically','The fixed rules matched these. No one was involved.'],known_fix:['Fixed by an approved rule','Cleared by a fix a manager signed off once.'],waiting:['Waiting for a record','Checked when records arrive and at the 10:00 cutoff.'],needs_person:['Needs Mei Ling','A person decides. The case evidence and next action are ready.']};
const MODE_TEXT={'qwen-agent':'Investigated by Qwen-Agent (Qwen through Alibaba Cloud)','qwen-route':'Qwen orchestrator picked the specialists; their findings come from the evidence rules','rule-based':'Routed by fixed rules · Qwen not used','partial-fallback':'Qwen did not finish · rule-based result shown',unavailable:'The agents could not look at this case'};
const runCase=id=>run?.cases?.find(x=>x.case_id===id);

// Lead with what each specialist reported. Keep requests and checks in the full log.
function findingExcerpt(value){
 const text=String(value??'').trim();
 if(text.length<=180)return text;
 const sentenceEnd=[...text.matchAll(/[.!?](?=\s|$)/g)].map(m=>m.index).filter(i=>i<180).at(-1);
 if(sentenceEnd>=75)return text.slice(0,sentenceEnd+1);
 const end=text.lastIndexOf(' ',180);
 return text.slice(0,end>125?end:180)+'…';
}
function agentTone(agent,rejected=false){
 return agent==='person'?'human':rejected?'rejected':agent==='reference'?'reference':agent==='amount'?'amount':'specialist';
}
function agentLogSection({key,id,title,count,tone,body,open=false}){
 return `<details class="agent-log-section log-section-${tone}" ${key?`data-case-fold="log-${escape(key)}-${id}"`:''} ${open?'open':''}>
  <summary><span>${title}</span><span class="agent-log-count">${count}</span></summary>
  <div class="agent-log-section-body">${body}</div>
 </details>`;
}
function reasoning(o,key){
 if(!o)return '';
 const name=k=>agentName(k,o);
 const hs=o.handoffs||[],trace=o.trace||[];
 const reports=hs.filter(h=>h.to==='orchestrator'&&h.from!=='orchestrator'&&h.from!=='person');
 const people=hs.filter(h=>h.to==='person');
 const latestReports=new Map(reports.map(h=>[h.from,h]));
 const rows=[...latestReports.values(),...people.slice(-1)].map(h=>{
  const human=h.to==='person',rejected=h.review?.verdict==='rejected';
  const who=human?name(h.to):name(h.from);
  const label=human?'Human review':rejected?'Report not used':'';
  const tone=agentTone(human?'person':h.from,rejected);
  const message=rejected?'This report did not pass the orchestrator’s checks. See the full log.':findingExcerpt(h.message);
  return `<li class="finding-${tone}"><strong>${escape(who)}</strong><div>${label?`<span class="flow-label">${label}</span>`:''}<p>${escape(message||'No finding was recorded.')}</p></div></li>`;
 }).join('');
 const flow=hs.map((h,i)=>{
  const status=h.status==='needs_other'&&h.next_specialist?'Needs the '+name(h.next_specialist):RETURN_TEXT[h.status]||h.status;
  const accepted=h.review?.verdict==='accepted',rejected=h.review?.verdict==='rejected';
  const human=h.to==='person',isReport=h.to==='orchestrator';
  const tone=agentTone(human?'person':isReport?h.from:h.to,rejected);
  const kind=human?'Human review':isReport?'Specialist report':'Request';
  const verdict=accepted?'Report accepted':rejected?'Report rejected':'';
  return `<li class="agent-log-row finding-${tone}"><details ${key?`data-case-fold="log-${escape(key)}-handoff-${i}"`:''}>
   <summary><span class="agent-log-number" aria-hidden="true">${i+1}</span>
   <span class="agent-log-route"><strong>${escape(name(h.from))}</strong><span aria-label="to">${icon('arrow')}</span><strong>${escape(name(h.to))}</strong></span>
   <span class="agent-log-kind">${kind}</span>${verdict?`<span class="agent-log-verdict ${accepted?'log-accepted':'log-rejected'}">${verdict}</span>`:''}</summary>
   <div class="agent-log-entry"><p>${escape(h.message)}</p>
   ${status?`<p class="agent-log-status"><strong>Handoff status</strong> · ${escape(status)}</p>`:''}
   ${h.review?`<p class="agent-log-check"><strong>Orchestrator check</strong>${h.review.reason?' · '+escape(h.review.reason):''}</p>`:''}</div>
   </details></li>`;
 }).join('');
 const steps=trace.map(t=>`<li class="finding-${agentTone(t.agent)}">
  <strong>${escape(STEP_TEXT[t.step]||String(t.step).replaceAll('_',' '))}</strong>
  <span class="agent-log-kind">${escape(name(t.agent))}</span>
  ${t.saw?`<p>${escape(t.saw)}</p>`:''}</li>`).join('');
 const sources=dataSourcesUsed(trace,o.knowledge);
 const srcs=sources.map(s=>`<li><strong>${escape(s.label)}</strong><p>${escape(s.detail)}</p>
  <div class="agent-source-meta"><span>${escape(s.by)}</span>${s.readBy.map(a=>`<span class="agent-log-kind finding-${agentTone(a)}">${escape(name(a))}</span>`).join('')}
  ${s.lookups>1?`<span>${s.lookups} lookups</span>`:''}</div></li>`).join('');
 const ins=Object.entries(o.instructions||{}).map(([,i])=>`<div class="ik-item"><b>${escape(i.name)}</b><dl><dt>Job</dt><dd>${escape(i.job)}</dd><dt>Never</dt><dd>${escape(i.never)}</dd><dt>Done when</dt><dd>${escape(i.finish)}</dd></dl></div>`).join('');
 const kn=Object.entries(o.knowledge||{}).map(([k,v])=>`<div class="ik-item"><b>${escape(agentName(k))} · ${escape(v.title)}</b><ul>${(v.facts||[]).map(f=>`<li>${escape(f)}</li>`).join('')}</ul></div>`).join('');
 const route=o.orchestrator,ruleCheck=String(route?.rules_check??'');
 const pick=route?.ai&&route.choice?`<p class="agent-routing"><strong>Routing</strong> Qwen selected the ${escape(agentName(route.choice))}.${ruleCheck==='agreed'?' <span class="routing-agreed">Evidence rules agreed</span>':ruleCheck.startsWith('overridden')?' The evidence rules changed the route.':''}</p>`:'';
 const mode=MODE_TEXT[o.mode]||o.mode;
 return `<div class="why agent-review">${pick}
  <h4>Findings at a glance</h4>
  ${rows?`<ul class="agent-findings">${rows}</ul>`:'<p class="agent-empty">No specialist findings were recorded yet.</p>'}
  <p class="agent-boundary">Agents provide advice only. They don’t approve fixes or change records.</p>
  <details class="agent-log" ${key?`data-case-fold="full-${escape(key)}"`:''}><summary>Full agent log and sources</summary>
   <div class="agent-log-body">
   ${agentLogSection({key,id:'handoffs',title:'Recorded handoffs',count:hs.length,tone:'handoffs',open:true,
    body:flow?`<ol class="agent-log-rows">${flow}</ol>`:'<p>No handoffs were recorded.</p>'})}
   ${steps?agentLogSection({key,id:'checks',title:'Checks performed',count:trace.length,tone:'checks',
    body:`<ul class="agent-check-list">${steps}</ul>`}):''}
   ${srcs?agentLogSection({key,id:'sources',title:'Data sources',count:sources.length,tone:'sources',
    body:`<ul class="agent-source-list">${srcs}</ul>`}):''}
   ${ins||kn?agentLogSection({key,id:'context',title:'Agent instructions and knowledge',count:Number(Boolean(ins))+Number(Boolean(kn)),tone:'context',
    body:`<div class="ik">${ins?`<section class="ik-box"><h4>Instructions</h4>${ins}</section>`:''}${kn?`<section class="ik-box"><h4>Knowledge</h4>${kn}</section>`:''}</div>`}):''}
   ${mode?`<p class="footer">${escape(mode)}</p>`:''}
   </div>
  </details></div>`;
}

function morningPanel(id,caseView=false,open=true){
 const finding=runCase(id)?.morning_ai;
 if(!finding){
  if(!caseView)return '';
  const hasCase=Boolean(runCase(id));
  const status=morningPending()&&hasCase?'The morning review is still running. You can keep working.'
   :morning?.status==='unavailable'&&hasCase?'No Qwen findings are available for this case. The case overview still uses the evidence rules.'
   :'No morning Qwen report is available for this case.';
  return `<p class="case-report-empty" role="status">${status}</p>`;
 }
 const label=finding.saved?(finding.mode==='qwen-agent'?'Qwen specialist findings · saved from an earlier Qwen review'
   :finding.mode==='partial-fallback'?'Saved Qwen routing · specialist review incomplete'
   :'Qwen routing · saved from an earlier Qwen review')
  :finding.mode==='qwen-agent'?'Qwen specialist findings from the morning run'
  :finding.mode==='partial-fallback'?'Morning Qwen routing · specialist review incomplete'
  :'Qwen routing from the morning run';
 if(caseView)return `<details class="case-report" name="case-reports" data-case-fold="morning" ${open?'open':''}>
 <summary>${label}</summary><div class="case-report-body">
 ${finding.ai_explanation?`<p class="report-explanation">${escape(finding.ai_explanation)}</p>`:''}
 ${orchestrationPanel(finding,'morning-handoffs')}
 </div></details>`;
 return `<details class="dc-more"><summary>${label}</summary>${finding.ai_explanation?`<p class="dc-ai">${escape(finding.ai_explanation)}</p>`:''}${reasoning(finding)}</details>`;
}
const morningSlot=(id,caseView=false)=>`<div data-morning-case="${escape(id)}" ${caseView?'data-morning-detail':''}>${morningPanel(id,caseView)}</div>`;
const foldStates=parent=>new Map([...parent.querySelectorAll('details[data-case-fold]')].map(el=>[el.dataset.caseFold,el.open]));
function restoreFolds(parent,states){
 for(const el of parent.querySelectorAll('details[data-case-fold]')){
  if(states.has(el.dataset.caseFold))el.open=states.get(el.dataset.caseFold);
 }
}
const morningMarkup=new WeakMap();
function paintMorning(){
 const headline=document.querySelector('#morning-review-status');
 if(headline)headline.textContent=morningStatusText();
 const badge=document.querySelector('#qwen-status');
 if(badge)badge.innerHTML=qwenBadge();
 const strip=document.querySelector('#agents-strip');
 if(strip&&!strip.querySelector('.td-who[open]'))strip.outerHTML=agentsStrip();
 // Say so once, the moment the background review finishes.
 if(qwenSeen&&['queued','running'].includes(qwenSeen)&&morning?.status==='done')toast(morning.saved?`Qwen has finished reviewing ${liveDone()} payments live. ${morning.saved} more are saved from an earlier review.`:`Qwen has finished reviewing all ${morning.total??morning.done} payments.`);
 qwenSeen=morning?.status??null;
 for(const el of app.querySelectorAll('[data-morning-case]')){
  const isCase=el.hasAttribute('data-morning-detail');
  const html=morningPanel(el.dataset.morningCase,isCase);
  if(morningMarkup.get(el)===html||el.innerHTML===html)continue;
  const wasOpen=el.querySelector('details')?.open,focused=el.contains(document.activeElement);
  const states=foldStates(el);
  const otherReportOpen=isCase&&Boolean(app.querySelector('details[name="case-reports"][open]:not([data-case-fold="morning"])'));
  el.innerHTML=isCase?morningPanel(el.dataset.morningCase,true,states.get('morning')??!otherReportOpen):html;morningMarkup.set(el,html);
  const disclosure=el.querySelector('details');
  if(isCase)restoreFolds(el,states);
  else if(disclosure&&wasOpen)disclosure.open=true;
  if(focused)disclosure?.querySelector('summary')?.focus({preventScroll:true});
 }
 const history=app.querySelector('#case-history-list');
 if(history&&selected){
  const entries=caseHistoryEntries(selected);
  if(history.innerHTML!==entries)history.innerHTML=entries;
 }
}

function deskNeeds(){return (run?.cases||[]).filter(r=>r.outcome==='needs_person'&&r.type!=='Prefix mismatch'&&!cases.find(c=>c.id===r.case_id)?.raw.reviewer?.decision);}
function deskSteps(){
 const pc=prefixCases(),open=pc.filter(c=>c.status!=='Resolved'),eligible=open.filter(readyToResolve).length,needs=deskNeeds();
 return [
  {title:'Morning desk ready',done:!!run,text:'The saved payment records are ready to review.',button:'Prepare desk',go:prepareDesk},
  {title:'Approve the fix',done:approved||!pc.length,text:`${pc.length} payments share one cause. Review the proposed fix and its tests, then approve it once.`,button:'Go to the fix',go:()=>document.querySelector('#fix-card')?.scrollIntoView({behavior:'smooth',block:'start'})},
  {title:`Apply it to ${pc.length} payments`,done:!open.length,text:'One click. The rules re-check every payment before linking it.',button:eligible?`Apply fix to ${eligible} payments`:null,go:resolveGroup},
  // Done at 10:00, or earlier only if no late payment is still waiting.
  {title:'Advance the clock',done:clock==='10:00'||!cases.some(c=>c.type==='Delayed settlement'&&c.status==='Pending'),text:clock==='09:00'?'Late records arrive at 09:15. The matching rules check new records and close safe matches automatically.':'Some late payments are still missing. At 10:00 they become overdue and come to you to decide.',button:advanceLabel(),go:advance},
  {title:'Decide what needs you',done:!!run&&!needs.length,text:`${needs.length} payment${needs.length===1?'':'s'} need a person. Read the reasoning, then accept the recommendation or open the case.`,button:'Show what needs me',go:showNeeds},
 ];
}
function showNeeds(){deskTab='needs';render();document.querySelector('#desk-list')?.scrollIntoView({behavior:'smooth',block:'start'});}
function deskGuide(){
 const steps=deskSteps(),current=steps.find(s=>!s.done);
 const list=`<ol class="guide-steps">${steps.map((s,i)=>`<li class="${s.done?'done':s===current?'current':''}"><span class="n">${s.done?icon('check'):i+1}</span><span>${escape(s.title)}</span></li>`).join('')}</ol>`;
 const next=current
  ?`<div class="guide-next"><div><strong>Next: ${escape(current.title)}</strong><p>${escape(current.text)}</p></div>${current.button?`<button class="primary" id="guide-go">${escape(current.button)}</button>`:''}</div>`
  :`<div class="guide-next"><div><strong>Morning done</strong><p>Every payment is matched, waiting, or with a reviewer. See how much the agents handled and how much needed you.</p></div><button class="primary" id="guide-results">See the results</button></div>`;
 return `<section class="panel guide" aria-label="Step-by-step guide">${list}${next}</section>`;
}
function deskIntro(){
 return `<section class="panel desk-intro"><h2>Today's batch: ${backendMetrics.total_ledger_transactions} payments</h2>
 <p>The desk organises cases from the saved records. Qwen adds advisory findings in the background.</p>
 <button class="primary big" id="run-start">Prepare desk</button></section>`;
}
function deskSummary(){
 const s=run.summary,keys=['matched','known_fix','waiting','needs_person'];
 return `<section class="panel desk-summary" aria-label="Morning run summary"><div class="panel-head"><h2>${s.total} payments checked</h2><p>Run at ${escape(run.run_at)} SGT · ${run.ai?.qwen_routed?`Qwen routed ${run.ai.qwen_routed}, investigated ${run.ai.qwen_investigated}`:'evidence rules prepared the desk'} · updates as you act${clock!=='09:00'?` · settlement checks updated at ${escape(clock)}`:''}</p></div>
 <p id="morning-review-status" class="footer" role="status">${escape(morningStatusText())}</p>
 <div class="bar" role="img" aria-label="${keys.map(k=>`${OUTCOME[k][0]} ${s[k]}`).join(', ')}">${keys.map(k=>`<span class="o-${k}" style="flex-grow:${s[k]}"></span>`).join('')}</div>
 <div class="tiles">${keys.map(k=>`<div class="tile o-${k}"><span class="swatch"></span><b>${s[k]}</b><strong>${OUTCOME[k][0]}</strong><p>${OUTCOME[k][1]}</p></div>`).join('')}</div></section>`;
}
function fixCard(){
 const pc=prefixCases();if(!pc.length)return '';
 const total=pc.length,done=pc.filter(c=>c.status==='Resolved').length,eligible=pc.filter(c=>c.status!=='Resolved'&&readyToResolve(c)).length;
 const entry=ruleEntries.filter(r=>r.rule_id===RULE).at(-1),example=pc.find(c=>c.settlements.length===1)||pc[0],s=example.settlements[0];
 const report=latestTestReport&&entry&&latestTestReport.version===entry.version?latestTestReport.result:null;
 let side;
 if(done===total)side=`<div class="notice ok">${icon('check')}<p><strong>All ${total} matched and verified.</strong> Original records are unchanged.</p></div>`;
 else if(approved)side=`<p><strong>Fix approved.</strong> ${done} of ${total} matched. Applying it re-checks amount, account and date on every payment before linking.</p><div class="progress"><span style="width:${done/total*100}%"></span></div><button class="primary" id="fix-apply" ${eligible?'':'disabled'}>Apply fix to ${eligible} payments</button>`;
 else{
  const tested=entry?.status==='TESTED_PASS',failed=entry?.status==='TESTED_FAIL';
  const result=report?`<p class="fix-result ${report.challenges?.pass&&report.replay?.safe?'ok':'bad'}">${icon(report.challenges?.pass&&report.replay?.safe?'check':'alert')}Passed ${escape(report.challenges?.passed)} of ${escape(report.challenges?.total)} tricky tests · ${escape(report.replay?.candidate?.wrong_matches??report.replay?.candidate?.score?.wrong_matches??0)} wrong matches when re-run on today's batch</p>`:tested?`<p class="fix-result ok">${icon('check')}Tests passed</p>`:'';
  side=`<ol class="fix-steps"><li class="${tested?'done':'current'}"><b>1. Review the suggested fix</b><span>The backend checks counterexamples and replays today's batch without changing any cases.</span>${!entry||!OPEN.includes(entry.status)?'<button id="fix-agent" class="primary">Prepare and test fix</button>':''}${entry?.status==='PROPOSED'?'<p>Test this version on the Fixes page.</p>':''}${failed?'<div class="notice warn"><p>This version failed its tests. Review or narrow its scope on the Fixes page.</p></div>':''}</li>
  <li class="${tested?'current':''}"><b>2. Approve it</b><span>A manager signs off once, with a reason.</span>${result}${tested?`<label for="fix-reason">Reason</label><textarea id="fix-reason" placeholder="e.g. Tests passed; the fix only covers the card payment company's new file format."></textarea><button class="primary" id="fix-approve">Approve fix</button>`:''}</li></ol>`;

 }
 return `<section class="cause" id="fix-card" aria-label="Shared cause"><div class="cause-main">
  <div class="cause-count"><span class="n">${total}</span><h2>payments, one cause</h2></div>
  <p>The card payment company's new file format adds <code>${PREFIX}</code> to the start of every reference, so they no longer match the bank's records. Amount, currency, account and date all still agree.</p>
  ${s?`<div class="transform"><span class="ref">${prefixRef(s.reference)}</span>${icon('arrow')}<span class="ref">${escape(example.l.reference)}</span></div>`:''}
  <p class="footer">The scope comes from the evidence. Testing previews the outcome. Only a manager can approve it.</p>
  <button class="ghost" id="fix-details">See the full fix and test report</button></div>
  <div class="cause-side">${side}</div></section>`;
}
const isOverdueLate=c=>c.type==='Delayed settlement'&&c.status!=='Resolved'&&(c.status==='Escalated'||clock==='10:00');
function deskRow(r){
 const c=cases.find(x=>x.id===r.case_id);if(!c)return '';
 const inv=investigations[c.id],o=!c.raw.novel_pattern&&inv?.state==='done'&&inv.data.orchestration?{...inv.data.orchestration,mode:inv.data.orchestration.mode}:r;
 const draft=o.decision_draft||r.decision_draft,decided=c.raw.reviewer?.decision,open=openWhy.has(c.id);
 const brief=caseBrief(c,approved);
 const called=(o.handoffs||[]).filter(h=>h.from==='orchestrator'&&h.to!=='person').map(h=>h.to);
 const route=['orchestrator',...(called.length?called:(r.specialists||[])),...(r.outcome==='needs_person'?['person']:[])].map(k=>`<span class="chip">${escape(agentName(k,r))}</span>`).join(icon('arrow'));
 // Recommendation and buttons first; the agents' explanation is one click away.
 // A late payment that is overdue (or already escalated) has moved past what its saved AI text
 // described, so only the rule text is shown for it.
 const overdue=isOverdueLate(c);
 const aiText=overdue||c.type==='Delayed settlement'&&clock!=='09:00'?'':inv?.state==='done'&&inv.data.ai_report?.ai_enabled?inv.data.ai_report.ai_explanation:r.ai_explanation;
 const rec=decided?`<p class="dc-rec done">${icon('check')}Decided: ${escape(DECISION_LABEL[decided]||decided)}${c.raw.reviewer?.reason?` · ${escape(c.raw.reviewer.reason)}`:''}</p>`
  :overdue?`<p class="dc-rec">Past the 10:00 deadline, so a person decides.</p>`
  :draft?`<p class="dc-rec"><b>Recommendation</b> · ${escape(DECISION_LABEL[draft.recommended_decision]||draft.recommended_decision)}.</p>`
  :r.outcome==='needs_person'?`<p class="dc-rec">${escape(c.raw.risk?.reason||'A person decides')}.</p>`:'';
 const actions=[
  !decided&&draft&&c.status!=='Resolved'?`<button class="primary" data-accept="${escape(c.id)}">Accept recommendation</button>`:'',
  !decided&&readyToResolve(c)&&c.type!=='Prefix mismatch'?`<button class="primary" data-confirm="${escape(c.id)}">Confirm match</button>`:'',
  // No prepared recommendation (e.g. a late payment that went overdue): offer the case page's own decisions.
  !decided&&!draft&&r.outcome==='needs_person'&&c.status!=='Resolved'&&!readyToResolve(c)?`<button class="primary" data-desk-decide="ESCALATE" data-case-id="${escape(c.id)}">Send for review</button><button data-desk-decide="KEEP_OPEN" data-case-id="${escape(c.id)}">Keep open</button>`:'',
  `<button data-why="${escape(c.id)}" aria-expanded="${open}">${open?'Hide reasoning':'Show reasoning'}</button>`,
  `<button class="ghost" data-open="${escape(c.id)}">Open case${icon('chevron')}</button>`].join('');
 return `<article class="desk-case"><div class="dc-head"><div class="dc-id"><button class="case-link" data-open="${escape(c.id)}">${escape(c.id)}</button><span class="type"><span class="swatch k-${TYPES[c.type]}"></span>${escape(c.type)}</span>${riskBadge(c)}<span class="mono">${money(c.l)}</span></div><div class="dc-actions">${actions}</div></div>
  <p class="dc-ai">${escape(brief.summary)}</p>${rec}<details class="dc-more"><summary>${aiText?'Why (AI explanation)':'How it was routed'}</summary><div class="dc-route">${route}</div>${aiText?`<p class="dc-ai">${escape(aiText)}</p>`:''}</details>
  ${morningSlot(c.id)}${open?`<div class="dc-why">${reasoning(o)}</div>`:''}</article>`;
}
// Amount mismatches: grouped in one panel, but every case still gets its own decision.
// Approve = do what the agents suggest; Deny = the opposite, with a reason from the person.
const denyOpen=new Set();
const amtDraft=r=>{const inv=investigations[r.case_id];return (inv?.state==='done'&&inv.data.orchestration?.decision_draft)||r.decision_draft;};
const otherDecision=d=>d==='ESCALATE'?'KEEP_OPEN':'ESCALATE';
function amountGroup(rows){
 const items=rows.map(r=>{const c=cases.find(x=>x.id===r.case_id);if(!c)return null;const s=c.settlements[0];
  return {r,c,d:amtDraft(r),s,gap:s?s.amount_minor-c.l.amount_minor:null};}).filter(Boolean);
 if(!items.length)return '';
 const fmt=(cur,m)=>money({currency:cur,amount_minor:m});
 const sameGap=new Map();
 for(const it of items){if(it.gap==null||!it.d)continue;const k=it.c.l.currency+' '+it.gap;if(!sameGap.has(k))sameGap.set(k,[]);sameGap.get(k).push(it);}
 const bulk=[...sameGap.values()].filter(g=>g.length>1).map(g=>{const it=g[0],diff=fmt(it.c.l.currency,Math.abs(it.gap));
  return `<div class="notice amt-bulk"><p><strong>${g.length} cases differ by exactly ${escape(diff)}</strong> (${g.map(x=>escape(x.c.id)).join(', ')}). Check the rows below first.</p><button data-amt-approve="${escape(g.map(x=>x.c.id).join(','))}">Approve these ${g.length}</button></div>`;}).join('');
 const row=({r,c,d,s,gap})=>{
  const deny=denyOpen.has(c.id),ai=r.ai_explanation||'';
  return `<article class="amt-row"><div class="amt-head"><button class="case-link" data-open="${escape(c.id)}">${escape(c.id)}</button>${riskBadge(c)}</div>
  <div class="amt-figs"><span><small>Bank record</small><b class="mono">${money(c.l)}</b></span><span><small>Settlement</small><b class="mono">${s?money(s):'none'}</b></span><span><small>Difference</small><b class="mono">${gap==null?'n/a':(gap>0?'+':'−')+escape(fmt(c.l.currency,Math.abs(gap)))}</b></span></div>
  <p class="dc-rec">${d?`<b>Recommendation</b> · ${escape(DECISION_LABEL[d.recommended_decision]||d.recommended_decision)}. ${escape(d.reason||'')}`:'No suggestion yet. Open the case to decide.'}</p>
  ${d?`<div class="dc-actions"><button class="primary" data-amt-approve="${escape(c.id)}">Approve</button><button data-amt-deny="${escape(c.id)}" aria-expanded="${deny}">Deny</button></div>`:''}
  ${deny?`<div class="amt-deny"><label for="deny-${escape(c.id)}">Why are you rejecting the suggestion? The case will be ${d.recommended_decision==='ESCALATE'?'kept open for you to investigate':'sent for review'}.</label><textarea id="deny-${escape(c.id)}" placeholder="e.g. The difference matches a known FX adjustment; I will check it myself."></textarea><button class="primary" data-amt-deny-confirm="${escape(c.id)}">Confirm deny</button></div>`:''}
  ${ai||d?.draft_query?`<details class="dc-more"><summary>${ai?'Why (AI explanation)':'Why (evidence rules)'}</summary>${ai?`<p class="dc-ai">${escape(ai)}</p>`:''}${d?.draft_query?`<p class="draft">${escape(d.draft_query)}</p>`:''}</details>`:''}${morningSlot(c.id)}</article>`;};
 return `<section class="amt-group" aria-label="Amount mismatches"><div class="panel-head"><h3>Amount mismatches (${items.length})</h3><p>The amounts differ, so a person decides each one. Read the recommendation, then approve or deny it.</p></div>${bulk}${items.map(row).join('')}</section>`;
}
function deskList(){
 const all=run.cases,needs=deskNeeds();
 const groups={
  needs:['Needs me',needs,'Nothing needs you right now.'],
  decided:['Decided',all.filter(r=>cases.find(c=>c.id===r.case_id)?.raw.reviewer?.decision),'You have not decided any cases yet.'],
  waiting:['Waiting',all.filter(r=>r.outcome==='waiting'),'No payments are waiting for a record.'],
  done:['Done',all.filter(r=>r.outcome==='matched'||r.outcome==='known_fix'),'No mismatches have been cleared yet.'],
 };
 const [,list,empty]=groups[deskTab];
 const amt=deskTab==='needs'?list.filter(r=>r.type==='Amount mismatch'):[];
 const shown=list.filter(r=>!amt.includes(r)).slice(0,25);
 return `<section class="panel" id="desk-list"><div class="desk-tabs" role="tablist">${Object.entries(groups).map(([k,[label,l]])=>`<button role="tab" aria-selected="${k===deskTab}" class="${k===deskTab?'current':''}" data-desk-tab="${k}">${label} <b>${l.length}</b></button>`).join('')}</div>
 ${deskTab==='needs'?'<p class="footer">The reference cases are handled together by the fix above, so they are not listed one by one.</p>':''}
 ${amountGroup(amt)}${shown.map(deskRow).join('')||(amt.length?'':`<p class="empty">${empty}</p>`)}
 ${list.length-amt.length>shown.length?`<p class="footer">Showing 25 of ${list.length}. <button class="ghost" id="to-queue">See all cases</button></p>`:''}</section>`;
}
function spotCheckPanel(){
 const list=cases.filter(c=>c.raw?.spot_check);
 if(!list.length)return '';
 const pending=list.filter(c=>c.raw.spot_check.status==='pending');
 const label={pending:'Waiting for you',confirmed:'Looks right',problem:'Problem reported'};
 return `<section class="panel" id="spot-check"><div class="panel-head"><h2>Spot-check the automatic fixes</h2><p>Fixed rules applied these with no person involved. One in ${escape(list[0].raw.spot_check.every)} is flagged so you can check it afterwards. A reported problem suspends the approved fix.</p></div>
 <ul class="spot-list">${list.map(c=>{const s=c.raw.spot_check;return `<li class="spot-row"><span class="mono">${escape(c.id)}</span><span class="mono">${escape(c.l.reference)}</span><span>${money(c.l)}</span><span class="spot-${escape(s.status)}">${label[s.status]||escape(s.status)}</span>${s.status==='pending'?`<span class="spot-actions"><button class="primary" data-spot="confirmed" data-case="${escape(c.id)}">Looks right</button><button data-spot="problem" data-case="${escape(c.id)}">Report a problem</button></span>`:''}</li>`;}).join('')}</ul>
 ${pending.length?`<label for="spot-note">What looked wrong (needed to report a problem)</label><input id="spot-note" type="text" maxlength="200">`:''}</section>`;
}
function whoDoesWhat(){
 return `<details class="panel fold"><summary>Who does what: the agents and the risk levels</summary>
 <div class="roster">${Object.entries(AGENTS).map(([k,a])=>`<div class="agent ${k==='person'?'person':k==='orchestrator'?'lead':''}"><b>${escape(a.name)}</b><p>${escape(a.role)}</p></div>`).join('')}</div>
 <h3>Who decides depends on the risk</h3><div class="risk-legend"><div><span class="risk risk-low">Low risk</span><p>The system acts: a late record still before 10:00, or a pattern with an approved fix. One in 10 automatic fixes is spot-checked afterwards.</p></div><div><span class="risk risk-medium">Medium risk</span><p>A manager signs off: a new pattern, like the "OCBC-" prefix.</p></div><div><span class="risk risk-high">High risk</span><p>A person decides, every time: the amount differs, two records could match, nothing covers it, or a payment is overdue.</p></div></div></details>`;
}
function deskView(){
 // Presenter-only controls stay available but out of Mei Ling's way.
 const actions=`<details class="demo-tools"><summary>Demo tools</summary><div class="demo-tools-panel"><p class="footer">For presenting the demo. Not part of Mei Ling's work.</p><button id="advance" ${clock==='10:00'?'disabled':''}>${icon('clock')}${advanceLabel()}</button><button id="start-early" class="ghost" title="Reset to 07:30, before the 9:00 run, to show the forecast">${icon('clock')}Start the day at 07:30</button><button id="reset-demo" class="ghost" title="Restore every case, the clock and fix approvals to 09:00">${icon('reset')}Reset demo</button></div></details>`;
 app.innerHTML=heading('Orchestrator desk','Good morning, Mei Ling. See the cases that need you. Safe matches and settlement checks are handled by the backend.',actions)
  +dayBanner()+recallPanel()+(run?deskGuide()+deskSummary()+renderMomPanel(momWorkspace)+fixCard()+spotCheckPanel()+deskList():deskIntro())+whoDoesWhat();
 const on=(sel,fn)=>document.querySelector(sel)?.addEventListener('click',fn);
 const current=deskSteps().find(s=>!s.done);
 on('#guide-go',()=>current?.go());on('#guide-results',()=>{view='metrics';render();});
 on('#run-start',prepareDesk);on('#advance',advance);
 on('#reset-demo',e=>resetDemo(e.currentTarget));on('#start-early',startEarly);on('#see-forecast',startEarly);wireRecall();
 on('#fix-apply',resolveGroup);on('#fix-agent',prepareFix);on('#ask-qwen',askQwen);on('#fix-approve',approveFix);
 on('#fix-details',()=>{view='rules';render();});on('#to-queue',()=>{view='queue';render();});
 app.querySelectorAll('form[data-mom-approve]').forEach(form=>form.onsubmit=e=>{
  e.preventDefault();
  const field=form.elements.reason,reason=field.value.trim();
  if(!reason){field.focus();return toast('Give a reason for approving this specialist.');}
  act(()=>api('/orchestrator/mom/'+encodeURIComponent(form.dataset.momApprove)+'/approve',{reason}),
   'Specialist active for future investigations. No payments changed.');
 });
 document.querySelectorAll('[data-spot]').forEach(b=>b.onclick=()=>{
  const id=b.dataset.case,result=b.dataset.spot,note=document.querySelector('#spot-note')?.value.trim()||'';
  if(result==='problem'&&!note){toast('Say what looked wrong first.');return;}
  act(()=>api('/cases/'+encodeURIComponent(id)+'/spot-check',{result,note,actor:'DEMO-ANALYST'}),result==='confirmed'?`${id}: spot-check confirmed.`:`${id}: problem reported. The approved fix is suspended.`);
 });
 document.querySelectorAll('[data-desk-tab]').forEach(b=>b.onclick=()=>{deskTab=b.dataset.deskTab;render();});
 document.querySelectorAll('[data-why]').forEach(b=>b.onclick=()=>{const id=b.dataset.why;openWhy.has(id)?openWhy.delete(id):openWhy.add(id);render();});
 document.querySelectorAll('[data-open]').forEach(b=>b.onclick=()=>{selected=cases.find(c=>c.id===b.dataset.open);render();});
 document.querySelectorAll('[data-confirm]').forEach(b=>b.onclick=()=>{const c=cases.find(x=>x.id===b.dataset.confirm);if(c)resolve(c);});
 document.querySelectorAll('[data-desk-decide]').forEach(b=>b.onclick=()=>{
  const id=b.dataset.caseId,decision=b.dataset.deskDecide,c=cases.find(x=>x.id===id);if(!c)return;
  const why=isOverdueLate(c)?'Past the 10:00 deadline and the settlement record is still missing.':(c.raw.risk?.reason||'A person must decide this case.');
  act(()=>api('/cases/'+encodeURIComponent(id)+'/review',{decision,reason:`Decided from the desk: ${why}`,actor:'DEMO-ANALYST'}),`${id}: ${decision==='ESCALATE'?'sent for review':'kept open'}.`);
 });
 document.querySelectorAll('[data-accept]').forEach(b=>b.onclick=()=>{
  const id=b.dataset.accept,inv=investigations[id]?.data?.orchestration?.decision_draft,d=inv||runCase(id)?.decision_draft;if(!d)return;
  act(()=>api('/cases/'+encodeURIComponent(id)+'/review',{decision:d.recommended_decision,reason:`Accepted recommendation: ${d.reason}`,actor:'DEMO-ANALYST'}),`${id}: recommendation accepted and recorded.`);
 });
 document.querySelectorAll('[data-amt-approve]').forEach(b=>b.onclick=()=>{
  const ids=b.dataset.amtApprove.split(','),todo=ids.map(id=>[id,amtDraft(runCase(id)||{case_id:id})]).filter(([,d])=>d);if(!todo.length)return;
  act(async()=>{
   const result=await api('/cases/batch/review',{reviews:todo.map(([id,d])=>({id,decision:d.recommended_decision,reason:`Accepted recommendation: ${d.reason}`}))});
   reportBatchFailures(result);
  },
   todo.length>1?`${todo.length} suggestions approved and recorded.`:`${todo[0][0]}: suggestion approved and recorded.`);
 });
 document.querySelectorAll('[data-amt-deny]').forEach(b=>b.onclick=()=>{const id=b.dataset.amtDeny;denyOpen.has(id)?denyOpen.delete(id):denyOpen.add(id);render();document.getElementById('deny-'+id)?.focus();});
 document.querySelectorAll('[data-amt-deny-confirm]').forEach(b=>b.onclick=()=>{
  const id=b.dataset.amtDenyConfirm,d=amtDraft(runCase(id)||{case_id:id}),f=document.getElementById('deny-'+id),reason=f?.value.trim();if(!d||!f)return;
  if(!reason){f.setAttribute('aria-invalid','true');f.setAttribute('aria-describedby','deny-err-'+id);
   if(!document.getElementById('deny-err-'+id))f.insertAdjacentHTML('afterend',`<p class="field-error" id="deny-err-${escape(id)}">Give a reason for rejecting the suggestion.</p>`);
   f.addEventListener('input',()=>{f.removeAttribute('aria-invalid');document.getElementById('deny-err-'+id)?.remove();},{once:true});f.focus();return;}
  const decision=otherDecision(d.recommended_decision);denyOpen.delete(id);
  act(()=>api('/cases/'+encodeURIComponent(id)+'/review',{decision,reason:`Rejected the recommendation (${DECISION_LABEL[d.recommended_decision]||d.recommended_decision}): ${reason}`,actor:'DEMO-ANALYST'}),`${id}: suggestion rejected; ${decision==='KEEP_OPEN'?'kept open':'sent for review'}.`);
 });
}
// ---------- 07:30 forecast: before the 9:00 run ----------
// The backend rehearses the 9:00 run on the file that has already arrived and throws the rehearsal away.
// A fix approved here is the same tested, manager-approved fix as on the desk, only earlier.
let dayStart=null;
const FORECAST_TYPE={'Prefix mismatch':['share one cause','A tested fix can stop these from opening.'],'Delayed settlement':['settlement record not in yet','Most arrive later in the morning and close on their own.'],'Amount mismatch':['amounts differ','A person decides each one.'],'Ambiguous match':['more than one possible match','A person decides each one.'],'Unmatched transaction':['fit no known pattern','A person decides each one.'],'Two problems':['have two problems at once','A changed reference and a different amount. The fix will not touch them: a person decides.']};
function forecastView(){
 const m=dayStart,e=m.expected_at_run,p=m.incoming_file.main_pattern,n=m.notices[0],ok=m.fix.approved;
 const entry=ruleEntries.filter(r=>r.rule_id===RULE).at(-1),tested=entry?.status==='TESTED_PASS',failed=entry?.status==='TESTED_FAIL';
 const sys=x=>SYS_NAME[x]||x,ex=p?.examples?.[0];
 const actions=`<details class="demo-tools"><summary>Demo tools</summary><div class="demo-tools-panel"><p class="footer">For presenting the demo. Not part of Mei Ling's work.</p><button id="start-early" class="ghost">${icon('clock')}Restart day 1 at 07:30</button><button id="reset-demo" class="ghost" title="Restore every case, the clock and fix approvals to 09:00">${icon('reset')}Reset demo</button></div></details>`;
 const report=latestTestReport&&entry&&latestTestReport.version===entry.version?latestTestReport.result:null;
 const tests=report?`Passed ${report.challenges?.passed} of ${report.challenges?.total} tricky tests · ${report.replay?.candidate?.wrong_matches??report.replay?.candidate?.score?.wrong_matches??0} wrong matches when rehearsed on today's file`:'Tests passed';
 const side=ok
  ?(m.carried?.approved
   ?`<div class="notice ok">${icon('check')}<p><strong>Already handled. Nothing to approve.</strong> ROOTSHIFT was told about this problem on day ${escape(m.carried.approved_on_day)}. The same fix covers today's ${e.already_handled} payments.</p></div><p>${chip('Trust: '+(m.carried.trusted?'Trusted':'On probation'),m.carried.trusted?'ok':'note')}</p><p class="footer">The rules still check amount, account and date on every payment, and one in ten is sent to you to double-check. Demo note: day ${escape(m.day)} replays the same synthetic file, so the payments are the same as day 1.</p>`
   :`<div class="notice ok">${icon('check')}<p><strong>Fix approved at ${escape(m.time)}.</strong> ${e.preventable} exceptions will not open at 9:00. The rules still check every payment before linking it.</p></div>`)
  :`${fixTrailHtml(entry)}${qwenTries()}<ol class="fix-steps"><li class="${tested?'done':'current'}"><b>1. Prepare and test the fix</b><span>Its scope comes from the incoming file. Trick cases and a rehearsal on today's file check it. Nothing changes yet.</span>${failed?`<div class="notice warn">${icon('alert')}<p>This fix failed its tests, so it stays off. You can still start the 9:00 run: these payments will open for a person.</p></div>`:''}</li>
  <li class="${tested?'current':''}"><b>2. Manager sign-off before the run</b><span>A manager signs off once, with a reason, in the box at the top of the page.</span></li></ol>`;
 // The decision lives in the top card, beside the numbers, so it is never below the fold.
 const actBox=ok?'':tested
  ?`<div class="forecast-act"><div class="td-signoff-head"><b>Manager sign-off</b>${chip('Demo role: Manager','note')}</div><p class="fix-result ok">${icon('check')}${escape(tests)}</p><label for="fix-reason">Manager's reason</label><input id="fix-reason" type="text" placeholder="e.g. Tested, and it only covers the card payment company's new format"><div class="actions"><button class="primary" id="fix-approve">Approve as manager</button>${entry?.proposed_by==='ROOTSHIFT-AGENT'?'':askQwenButton()}</div><p class="td-note">Mei Ling plays the manager in this demo. Whoever proposed a fix cannot approve it.</p></div>`
  :`<div class="forecast-act"><b>First, prepare the fix</b><p class="td-note">ROOTSHIFT works out the fix from the incoming file and tests it. Nothing changes until a manager approves.</p><div class="actions">${!entry||!OPEN.includes(entry.status)?'<button id="fix-agent" class="primary">Prepare and test fix</button>':''}${askQwenButton()}</div></div>`;
 const types=Object.entries(e.by_type).sort((a,b)=>b[1]-a[1]).map(([t,c])=>{const f=FORECAST_TYPE[t]||[t.toLowerCase(),''];return `<li class="${t==='Prefix mismatch'?(ok?'prevented':'cause-row'):''}"><b>${c}</b><span><strong>${escape(f[0])}</strong>${escape(t==='Prefix mismatch'&&ok?(m.carried?.approved?`Covered by the fix approved on day ${m.carried.approved_on_day}. They will not open.`:'Covered by the fix you approved. They will not open.'):f[1])}</span></li>`;}).join('');
 app.innerHTML=heading(m.day>1?`Day ${m.day}: before the morning run`:'Before the morning run',`Good morning, Mei Ling. It is ${escape(m.time)}${m.day>1?' on day '+m.day:''} and the 9:00 run has not started. This is what it will find.`,actions)
 +`<section class="panel forecast" aria-label="Forecast for the 9:00 run">
  <div class="forecast-top"><div><div class="forecast-nums"><div class="${ok?'was':''}"><b>${e.opening_without_fix}</b><span>open at 9:00 without early approval</span></div>${icon('arrow')}<div class="${ok?'now':''}"><b>${e.opening_with_fix}</b><span>${m.carried?.approved?`will open. The other ${e.already_handled} are already handled`:ok?'will open, now that the fix is approved':'open at 9:00 with early approval'}</span></div></div>
  <p class="forecast-take"><strong>${e.preventable} fewer payments on your list</strong>${m.carried?.approved?', because ROOTSHIFT was already told about this problem.':ok?', because the fix was approved before 9:00.':' if the fix is approved before 9:00.'}</p>
  </div>${actBox}</div>
  <div class="guide-next"><div><strong>${ok?`Start the 9:00 run: ${e.opening_with_fix} will open, not ${e.opening_without_fix}`:'Start the 9:00 run'}</strong><p>${ok?`The ${e.preventable} covered payments are matched as the run finds them. Each keeps its own record and checks, and one in ten is spot-checked.`:`Without the fix, all ${e.opening_without_fix} open at 9:00. You can still approve it after the run: one approval clears the ${e.preventable}.`}</p></div><button class="${ok?'primary':''}" id="run-morning">Start the 9:00 run</button></div></section>`
 +(p?`<section class="cause" id="fix-card" aria-label="Shared cause"><div class="cause-main">
  <div class="cause-count"><span class="n">${e.preventable}</span><h2>payments, one cause</h2></div>
  ${n?`<p><strong>${escape(n.time)} · Change notice from ${escape(sysThe(n.source_system))}.</strong> ${p?`From file version ${escape(p.format_version)}, it adds ${escape(p.prefix)} to the front of every reference. Amounts and accounts are unchanged.`:escape(n.message)}</p>`:''}
  <p><strong>Incoming file.</strong> ${p.records} of ${p.records_in_file} records in ${escape(sysThe(p.source_system))}'s new file (version ${escape(p.format_version)}) start with <code>${escape(p.prefix)}</code>. ${p.everything_else_agrees} agree with the bank's record on amount, currency, account and date.${p.amount_also_differs?` ${p.amount_also_differs} also ${p.amount_also_differs===1?'has':'have'} a different amount, so the fix will not touch ${p.amount_also_differs===1?'it':'them'}: a person decides.`:''}</p>
  ${ex?`<div class="transform"><span class="ref"><mark>${escape(p.prefix)}</mark>${escape(ex.settlement_reference.slice(p.prefix.length))}</span>${icon('arrow')}<span class="ref">${escape(ex.ledger_reference)}</span></div>`:''}
  <p class="footer">The scope comes from the evidence. Testing previews the outcome. Only a manager can approve it.</p></div>
  <div class="cause-side">${side}</div></section>`:`<section class="panel"><p>The incoming file shows no shared pattern. The 9:00 run will handle each exception as usual.</p></section>`)
 +`<section class="panel" aria-label="What the run will find"><ul class="forecast-types">${types}</ul>
  <p class="footer">ROOTSHIFT rehearsed the 9:00 run on the ${m.incoming_file.records_checked} records that have already arrived, using the same rules as the real run. Nothing has been matched or changed. ${e.matched_straight_away} of ${e.payments} payments will match straight away.</p></section>`;
 const on=(sel,fn)=>document.querySelector(sel)?.addEventListener('click',fn);
 on('#fix-agent',prepareEarlyFix);on('#ask-qwen',askQwen);on('#fix-approve',approveFix);on('#run-morning',startMorningRun);
 on('#start-early',startEarly);on('#reset-demo',e=>resetDemo(e.currentTarget));
}
function startEarly(){
 act(async()=>{await api('/forecast/start',{});selected=null;returnCase=null;latestTestReport=null;qwenFix=null;ruleEditing=false;for(const k in investigations)delete investigations[k];run=null;suggestedDraft=null;showChallenge=false;quickDeskAnswers.clear();openWhy.clear();deskTab='needs';todayPick=null;latestFinding=null;seenFindings.clear();arrival=null;view='desk';page=1;query='';filter='All statuses';type='All types';},'It is 07:30. The 9:00 run has not started.');
}
// One click sends a ready-made set of payments the system has never seen: ten in the card payment
// company's new format, and one with two problems. It shows what the fix does to new data.
let arrival=null;
function sendNewPayments(){
 act(async()=>{
  let matched=0,waiting=0,held=0;
  for(let i=0;i<10;i++){const r=await api('/simulation/inject',{type:'PREFIX_MISMATCH'});if(r.case?.status==='Resolved')matched++;else waiting++;}
  const two=await api('/simulation/inject',{type:'TWO_PROBLEMS'});if(two.case&&two.case.status!=='Resolved')held++;
  arrival={matched,waiting,held};
 },'11 new payments arrived.');
}
// The unfamiliar pattern for the Generalist and the Mom agent: payments whose reference has a new ending.
function sendNovelPayments(n){
 act(async()=>{for(let i=0;i<n;i++)await api('/simulation/inject',{type:'NOVEL_REFERENCE_SUFFIX'});todayPick='novel';},
  n===1?'1 more payment with the new ending arrived.':`${n} payments with an unfamiliar ending arrived.`);
}
function wireMom(){
 app.querySelectorAll('form[data-mom-approve]').forEach(form=>form.onsubmit=e=>{
  e.preventDefault();
  const field=form.elements.reason,reason=field.value.trim();
  if(!reason){field.focus();return toast('Give a reason for approving this specialist.');}
  act(()=>api('/orchestrator/mom/'+encodeURIComponent(form.dataset.momApprove)+'/approve',{reason}),'The new specialist is on the team, read-only. No payments changed.');
 });
 app.querySelectorAll('[data-mom-qwen]').forEach(b=>b.onclick=()=>act(async()=>{
  const r=await api('/orchestrator/mom/'+encodeURIComponent(b.dataset.momQwen)+'/ask-qwen',{});
  if(!r.used)throw new Error('Qwen did not write the instructions, so the template stays. '+(r.reason||''));
 },'Qwen wrote the instructions. A manager still has to approve.'));
}
function arrivalBanner(){
 const a=arrival;if(!a)return '';
 const fixed=a.matched?`<strong>${a.matched} were matched by the fix with no approval.</strong>`:`<strong>${a.waiting} joined "Same cause"</strong> and wait for the fix to be approved.`;
 return `<div class="notice ${a.matched?'ok':''} morning-banner">${icon(a.matched?'check':'clock')}<p>11 new payments just arrived, none seen before. ${fixed}${a.matched&&a.waiting?` ${a.waiting} are waiting.`:''} ${a.held?`${a.held} was held back on purpose: it has two problems.`:''}</p></div>`;
}
function startNextDay(){
 act(async()=>{await api('/forecast/next-day',{});selected=null;returnCase=null;latestTestReport=null;qwenFix=null;ruleEditing=false;for(const k in investigations)delete investigations[k];run=null;suggestedDraft=null;showChallenge=false;quickDeskAnswers.clear();openWhy.clear();todayPick=null;qwenSeen=null;latestFinding=null;seenFindings.clear();arrival=null;view='desk';page=1;query='';filter='All statuses';type='All types';},'It is 07:30 the next morning. The demo replays the same file as the next day\'s batch.');
}
function prepareEarlyFix(){
 return act(async()=>{
  const result=await api('/forecast/fix',{});
  if(!result.passed)throw new Error('This fix did not pass. Review the test report before approving.');
 },'Tested and ready for review. No payment records changed.');
}
function startMorningRun(){
 return act(async()=>{await api('/forecast/run',{});todayPick=null;},'The 9:00 run has finished. Here is what needs you.',{prepare:true});
}
function dayBanner(){
 const r=dayStart?.phase==='after_run'&&dayStart.result;if(!r)return '';
 if(r.no_approval_needed)return `<div class="notice ok morning-banner">${icon('check')}<p><strong>${r.prevented} problems stopped before they started. No approval was needed.</strong> ROOTSHIFT was told about this problem on ${escape(r.approved_at)}, so today it handled them without anyone. Forecast: ${r.forecast_with_fix} would open. Actual: ${r.opened_for_people}.</p></div>`;
 return r.approved_early
  ?`<div class="notice ok morning-banner">${icon('check')}<p><strong>${r.prevented} problems stopped before they started.</strong> You approved the fix at ${escape(r.approved_at)}, so the 9:00 run matched those payments the moment it found them and they never reached your list. Forecast: ${r.forecast_with_fix} would open. Actual: ${r.opened_for_people}.</p></div>`
  :`<div class="notice morning-banner">${icon('clock')}<p><strong>Forecast at 07:30: ${r.forecast_without_fix} exceptions. Actual: ${r.exceptions_found}.</strong> The fix was not approved before the run, so the payments that share one cause are waiting for one approval below.</p></div>`;
}
// ---------- Recall: a reported spot-check problem puts the fix's matches under review ----------
// The backend owns the state. A manager upholds or overrules the report; either way the reported
// payment becomes a test the fix must pass before it can be approved again.
let recall=null;
const underReview=id=>!!recall?.under_review?.includes(id);
function recallPanel(){
 const r=recall;if(!r)return '';
 const id=escape(r.reported_case_id),all=r.case_ids.length,left=r.under_review.length,t=r.retest;
 const learned=r.learned_tests.find(x=>x.case_id===r.reported_case_id);
 const learnedLine=learned?`<p class="recall-learned">${icon('check')}Learned test added: ${id} ${learned.expected==='BLOCK'?'must not match':'must still match'}.</p>`:'';
 const retestButton=`<button id="recall-retest">Test the fix again</button>`;
 if(r.status==='open')return `<section class="panel recall" id="recall" aria-label="Fix suspended"><div class="panel-head"><h2>Fix suspended: ${left} matches under review</h2></div>
 <p>Mei Ling reported a problem on ${id}: "${escape(r.note)}". Every match this fix made is under review. Nothing has been undone.</p>
 ${r.also_reported.length?`<p class="footer">Also reported: ${r.also_reported.map(x=>escape(x.case_id)+' ("'+escape(x.note)+'")').join(', ')}.</p>`:''}
 <label for="recall-reason">Manager's reason</label><textarea id="recall-reason" placeholder="e.g. Checked the two records with the settlement team."></textarea>
 <div class="actions"><button class="primary" id="recall-uphold">The report is right</button><button id="recall-overrule">The match was correct</button></div>
 <p class="footer">A manager decides, not the person who reported it. Either way ${id} becomes a test this fix must pass before it can be approved again.</p></section>`;
 if(r.status==='upheld')return `<section class="panel recall" id="recall" aria-label="Report upheld"><div class="panel-head"><h2>Fix suspended</h2></div>
 <p>Report upheld. ${id}'s match was undone and it is with a reviewer.</p>${learnedLine}
 ${left?`<p>${left} other matches are still under review.</p>`:r.confirmed?`<p>The other ${all-1} matches were confirmed and stand.</p>`:''}
 ${t&&!t.passed?`<div class="notice warn">${icon('alert')}<p><strong>Failed ${t.tests_total-t.tests_passed} of ${t.tests_total} tests.</strong> This fix cannot be approved again as it is: it would repeat the match on ${id}.</p></div><p>Next: its payments stay with people today. A narrower fix can be proposed and tested on the Fixes page.</p>`:''}
 <div class="actions">${left?`<button class="primary" id="recall-confirm">Confirm the remaining ${left} matches</button>`:''}${t?(t.passed?'':'<button id="recall-to-fixes">Open the Fixes page</button>'):retestButton}</div></section>`;
 if(r.reapproved)return `<section class="panel recall done" id="recall" aria-label="Fix approved again"><div class="notice ok">${icon('check')}<p><strong>The fix is approved again.</strong> ${t?`It was re-approved after passing ${t.tests_total} tests, 1 of them learned from ${id}.`:`It was re-approved with a test learned from ${id}.`}</p></div></section>`;
 return `<section class="panel recall" id="recall" aria-label="Report overruled"><div class="panel-head"><h2>Fix suspended</h2></div>
 <p>Report overruled: ${escape(r.decision.reason.replace(/[.\s]+$/,''))}. All ${all} matches are released.</p>${learnedLine}
 ${t?.passed?`<p class="fix-result ok">${icon('check')}Passed ${t.tests_passed} of ${t.tests_total} tests, including 1 learned from ${id}.</p><label for="recall-approve-reason">Manager's reason</label><textarea id="recall-approve-reason" placeholder="e.g. The report was overruled and the fix passed its tests again."></textarea><div class="actions"><button class="primary" id="recall-approve">Approve fix again</button></div>`
  :t?`<div class="notice warn">${icon('alert')}<p><strong>Failed ${t.tests_total-t.tests_passed} of ${t.tests_total} tests.</strong> Review the test report on the Fixes page.</p></div>`
  :`<div class="actions">${retestButton}</div>`}</section>`;
}
// Read a required reason; mark the field itself when it is empty.
function recallReason(selector,message){
 const field=document.querySelector(selector),reason=field?.value.trim();
 if(reason)return reason;
 if(field){field.setAttribute('aria-invalid','true');field.setAttribute('aria-describedby','recall-reason-error');
  if(!document.querySelector('#recall-reason-error'))field.insertAdjacentHTML('afterend',`<p class="field-error" id="recall-reason-error">${escape(message)}</p>`);
  field.addEventListener('input',()=>{field.removeAttribute('aria-invalid');document.querySelector('#recall-reason-error')?.remove();},{once:true});field.focus();}
 toast(message);return null;
}
function decideRecall(decision){
 const reason=recallReason('#recall-reason','Give a reason for the decision.');if(!reason)return;
 act(()=>api('/recall/decision',{decision,reason,actor:'DEMO-APPROVER'}),decision==='uphold'?'Report upheld. That match was undone.':'Report overruled. The matches are released.');
}
function wireRecall(){
 const on=(sel,fn)=>document.querySelector(sel)?.addEventListener('click',fn);
 on('#recall-uphold',()=>decideRecall('uphold'));on('#recall-overrule',()=>decideRecall('overrule'));
 on('#recall-confirm',()=>act(()=>api('/recall/confirm',{actor:'DEMO-ANALYST'}),'The remaining matches are confirmed.'));
 on('#recall-to-fixes',()=>{view='rules';render();});
 on('#recall-retest',()=>act(()=>api('/recall/retest',{}),'The fix was tested again. Nothing has changed yet.'));
 on('#recall-approve',()=>{const reason=recallReason('#recall-approve-reason','Give a reason for approving the fix.');if(!reason)return;
  act(()=>api('/validation/rules/'+RULE+'/approve',{approver:'DEMO-APPROVER',reason}),'Fix approved again. New payments with this pattern are fixed automatically.');});
}
// ---------- Today: the morning as a short to-do list ----------
// One row per kind of problem on the left; what to do about the picked row on the right.
// Every count and outcome comes from the backend; this screen only lays it out.
let todayPick=null;
const chip=(text,tone='')=>`<span class="td-chip ${tone}">${escape(text)}</span>`;
const signedMoney=(currency,minor)=>(minor>=0?'+':'−')+money({currency,amount_minor:Math.abs(minor)});
// ---------- Agents at work: the lead agent and its specialists, shown on Today ----------
// Routing comes from the backend's run. Qwen's findings arrive in the background and are advisory:
// rules and people decide every outcome.
const GROUP_AGENTS={cause:['reference'],two:['reference','amount'],amount:['amount'],unclear:['missing_or_duplicate'],overdue:['late_payment'],waiting:['late_payment']};
let latestFinding=null;
const seenFindings=new Set();
function noteFindings(){
 for(const r of run?.cases||[]){
  if(!r.morning_ai||seenFindings.has(r.case_id))continue;
  seenFindings.add(r.case_id);
  const text=r.morning_ai.ai_explanation||r.ai_explanation;
  if(text)latestFinding={case_id:r.case_id,agent:(r.morning_ai.specialists||r.specialists||[])[0],text};
 }
}
const clip=(s,n=150)=>{s=String(s||'');return s.length>n?s.slice(0,n-1).trimEnd()+'…':s;};
let stripNums=null;
// The Generalist once it has seen something, and every specialist a manager has added to the team.
function grownTeam(){
 const patterns=momWorkspace?.patterns||[];if(!patterns.length)return '';
 const seen=patterns.reduce((n,p)=>n+p.case_ids.length-p.routed_case_ids.length,0);
 const added=patterns.filter(p=>p.status==='APPROVED');
 return `<li><b>Generalist</b><span>${seen} seen</span></li>`+added.map(p=>`<li class="new"><b>${escape(p.draft?.name||'New specialist')}</b><span><em>New</em> · ${p.routed_case_ids.length} sent</span></li>`).join('');
}
function agentsStrip(){
 if(!run)return '';
 noteFindings();
 const stopped=new Set(cases.filter(c=>c.events.some(e=>e.type==='PREVENTED_BY_EARLY_APPROVAL')).map(c=>c.id));
 const board=agentBoard(run.cases,{prevented:id=>stopped.has(id)}),working=morningPending(),off=morning?.status==='unavailable';
 // Say what Qwen is doing in words. A row of zeros reads as broken.
 const progress=s=>!s.assigned?'':s.reviewed?` · ${s.reviewed} reviewed`:working?' · Qwen starting':'';
 const spec=s=>`<li class="${s.assigned&&s.reviewed===s.assigned?'done':''}"><b>${escape(agentName(s.key))}</b><span>${s.assigned} sent${progress(s)}</span></li>`;
 const split=!stripNums?'':stripNums.need||stripNums.waiting?` · now ${stripNums.need} need you, ${stripNums.waiting} waiting`:' · none need you now';
 const line=latestFinding?`<p class="td-agents-latest"><b>${escape(agentName(latestFinding.agent))} · ${escape(latestFinding.case_id)}:</b> ${escape(clip(latestFinding.text))}</p>`
  :`<p class="td-agents-latest">${working?'The specialists are investigating. Their findings appear here as they arrive.':off?(morning.done>0?'Qwen\'s review was interrupted, so some specialists have not reported. The rules sorted every payment, and everything still works.':'Rules-only mode: Qwen is off, so the specialists have not reported. The rules sorted every payment, and everything still works.'):`The lead agent has sent each problem to its specialist${board.toTwo?`, ${board.toTwo} of them to two specialists`:''}.`}</p>`;
 return `<section class="td-card td-agents" id="agents-strip" aria-label="Agents at work">
 <div class="td-agents-row"><div class="td-lead-agent"><b>Lead agent</b><span title="${board.toTwo?board.toTwo+' went to two agents. ':''}Problems already handled make up the rest.">Problems today ${board.sent}${split}${board.byFix?` · ${board.byFix} more never opened`:''}</span></div>
 <span class="td-agents-arrow" aria-hidden="true">${icon('arrow')}</span>
 <ul>${board.specialists.map(spec).join('')}${grownTeam()}</ul>
 <details class="td-who"><summary>Who does what</summary><div class="td-who-panel"><div class="roster">${Object.entries(AGENTS).map(([k,a])=>`<div class="agent ${k==='person'?'person':k==='orchestrator'?'lead':''}"><b>${escape(a.name)}</b><p>${escape(a.role)}</p></div>`).join('')}</div><p class="footer">Agents read and explain. Rules match and check. People approve fixes and decide every risky payment.</p></div></details></div>
 <div class="td-agents-foot"><div id="qwen-status" role="status">${qwenBadge()}</div>${line}</div></section>`;
}
// What the specialist for this group found, in one line, next to the rule's own reason.
function agentNote(g){
 const keys=GROUP_AGENTS[g.id];if(!keys||!g.items.length)return '';
 const rows=g.items.map(c=>runCase(c.id)).filter(Boolean),reviewed=rows.filter(r=>r.morning_ai);
 // With nothing from Qwen yet, the strip above already says who was assigned.
 if(!reviewed.length&&!morningPending())return '';
 const who=keys.map(agentName).join(' and ');
 const sample=reviewed.find(r=>r.morning_ai.ai_explanation)||rows.find(r=>r.ai_explanation);
 const text=sample?(sample.morning_ai?.ai_explanation||sample.ai_explanation):'';
 return `<div class="td-agent-note"><b>${escape(who)}</b><span>${reviewed.length?`Reviewed ${reviewed.length} of ${rows.length} with Qwen.`:morningPending()?'Assigned. Qwen is still reviewing these.':'Assigned by the lead agent.'}${text?` ${escape(sample.case_id)}: “${escape(clip(text,190))}”`:''}</span></div>`;
}
const reviewedMark=id=>runCase(id)?.morning_ai?`<span class="td-reviewed" title="Reviewed by a Qwen specialist">${icon('check')}<span class="sr-only">Reviewed by Qwen</span></span>`:'';
function todayData(){
 const groups=todayGroups({cases,outcome:id=>runCase(id)?.outcome,underReview,checksPaused:fixSuspended()});
 // The picked row stays picked while she works on it, so she sees it turn to Done.
 const pick=todayPick=groups.some(g=>g.id===todayPick)?todayPick:defaultGroup(groups);
 return {groups,pick,group:groups.find(g=>g.id===pick)};
}
function todayRow(g,picked){
 const off=g.id==='cause'&&fixSuspended()&&!!recall;
 const end=off?`${chip('Suspended','warn')}<span class="td-count" aria-hidden="true">${icon('alert')}</span>`:g.done?`${chip('Done','ok')}<span class="td-count" aria-hidden="true">${icon('check')}</span>`:`${chip(g.tag)}<span class="td-count">${g.items.length}</span>`;
 const hint=off?'The fix is suspended':g.id==='review'&&recall&&recall.status!=='open'?'A manager decided. Confirm the rest.':g.items.length?g.hint:'Nothing left here';
 return `<li><button class="td-row${picked?' picked':''}" data-today="${g.id}" aria-pressed="${picked}"><span class="td-row-text"><b>${escape(g.title)}</b><span>${escape(hint)}</span></span><span class="td-row-end">${end}</span></button></li>`;
}
// The main button for a panel sits in its header, next to the status, so it is always in view.
const panelHead=(title,chipHtml,action='')=>`<div class="td-panel-head"><h2>${escape(title)}</h2><span class="td-head-end">${chipHtml}${action}</span></div>`;
// ---------- Who did what on a fix, and Qwen's own tries ----------
// Qwen may suggest a fix. The same tests decide, and the fix that was already there is kept if Qwen's fails.
const fixTrailHtml=entry=>{const t=fixTrail({proposedBy:entry?.proposed_by,status:entry?.status});return t.length?`<ol class="td-trail" aria-label="Who did what">${t.map(s=>`<li class="${s.state}">${escape(s.label)}</li>`).join('')}</ol>`:'';};
function qwenTries(){
 if(!qwenFix?.attempts?.length)return '';
 if(qwenFix.current&&fixEntry()&&qwenFix.current.version!==fixEntry().version)return '';
 const line=a=>a.error?`<li class="bad"><b>Qwen try ${escape(a.try)}</b><span>No suggestion. ${escape(a.error)}</span></li>`
  :`<li class="${a.passed?'ok':'bad'}"><b>Qwen try ${escape(a.try)}</b><span>Ignore <code>${escape(a.rule.prefix)}</code> for ${escape(a.rule.source_system?sysThe(a.rule.source_system):'every company')}, ${a.rule.format_version?'file version '+escape(a.rule.format_version):'any file version'}. ${a.passed?`Passed ${escape(a.challenges.passed)} of ${escape(a.challenges.total)} tests.`:`Failed ${escape(a.challenges.total-a.challenges.passed)} of ${escape(a.challenges.total)} tests${a.replay.wrong_matches?` and made ${escape(a.replay.wrong_matches)} wrong matches`:''}.`}</span></li>`;
 const end=qwenFix.passed?"Qwen's fix passed. It is the version a manager approves.":qwenFix.kept?"Qwen's fix was not used. The rules fix is kept, tested and ready.":"Qwen's fix did not pass and there is no other fix yet. A person takes over.";
 return `<div class="td-qwen" id="qwen-tries"><ol>${qwenFix.attempts.map(line).join('')}</ol><p>${escape(end)}</p></div>`;
}
const askQwenButton=()=>`<button id="ask-qwen" title="Optional. Qwen suggests a fix and the same tests decide. The fix you already have stays if Qwen's does not pass.">Ask Qwen to propose a fix</button>`;
function askQwen(){
 const early=dayStart?.phase==='before_run';
 return act(async()=>{
  qwenFix=await api(early?'/forecast/ask-qwen':'/orchestrator/fix',{});
  if(!qwenFix.passed)throw new Error(qwenFix.kept?"Qwen's fix was not used. The rules fix is kept.":"Qwen's fix did not pass. A person takes over.");
 },"Qwen's fix passed its tests. It is ready for a manager.");
}
// One place decides whether the fix is suspended and how far it is trusted, so every panel agrees.
const fixEntry=()=>ruleEntries.filter(r=>r.rule_id===RULE).at(-1);
const fixSuspended=()=>fixEntry()?.status==='REVOKED'||(!approved&&!!recall&&!recall.reapproved);
function fixTrust(){
 const spot=cases.map(c=>c.raw?.spot_check?.status).filter(Boolean);
 const checks={pending:spot.filter(x=>x==='pending').length,confirmed:spot.filter(x=>x==='confirmed').length,problem:spot.filter(x=>x==='problem').length};
 // A report a manager overruled was a correct match, so once the fix is approved again it counts as clean.
 if(recall?.status==='overruled'&&recall.reapproved&&checks.problem>0){checks.problem-=1;checks.confirmed+=1;}
 return {...trustStatus({carriedTrusted:!!dayStart?.carried?.trusted,approved,suspended:fixSuspended(),checks}),checks};
}
function causePanel(){
 const pc=prefixCases(),total=pc.length,done=pc.filter(c=>c.status==='Resolved').length,eligible=pc.filter(c=>c.status!=='Resolved'&&readyToResolve(c)).length;
 if(!total)return panelHead('No shared cause today',chip('Nothing to do'))+`<div class="td-panel-body"><p>No group of payments shares one cause this morning.</p></div>`;
 const entry=ruleEntries.filter(r=>r.rule_id===RULE).at(-1),example=pc.find(c=>c.settlements.length===1)||pc[0],s=example.settlements[0];
 const report=latestTestReport&&entry&&latestTestReport.version===entry.version?latestTestReport.result:null;
 const tested=entry?.status==='TESTED_PASS',failed=entry?.status==='TESTED_FAIL',allDone=done===total;
 const early=dayStart?.result?.approved_early;
 const trust=fixTrust(),recalled=fixSuspended()&&!!recall;
 const state=fixSuspended()?chip('Suspended','warn'):allDone?chip(early?'Stopped before they started':'All fixed','ok'):approved?chip('Approved','ok'):tested?chip('Fix tested and ready','ok'):failed?chip('Fix failed its tests','warn'):chip('Needs a fix');
 const facts=[
  report?['Tested on trick cases',`Passed ${escape(report.challenges?.passed)} of ${escape(report.challenges?.total)}`]:null,
  report?['Wrong matches on today\'s payments',escape(report.replay?.candidate?.wrong_matches??report.replay?.candidate?.score?.wrong_matches??0)]:null,
  ['Still checked on every payment','Amount, account and date'],
  ['Trust level',`<strong>${escape(trust.level)}.</strong> ${escape(trust.detail)}`],
  entry?.rule?['Only applies to',`${escape(SYS_NAME[entry.rule.source_system]||entry.rule.source_system||'every system')}, file version ${escape(entry.rule.format_version||'any')}`]:null,
 ].filter(Boolean);
 let action,headAction='';
 if(recalled)action=`<div class="notice warn">${icon('alert')}<p><strong>This fix is suspended.</strong> A double-check reported a problem, so ${recall.under_review.length?`${recall.under_review.length} of its matches are under review`:'its matches were reviewed'}. ${recall.status==='open'?'Nothing more is fixed automatically until a manager decides, in the panel at the top of the page.':'A manager has decided on the report. Nothing more is fixed automatically until a new version is approved.'}</p></div>`;
 else if(allDone)action=`<div class="notice ok">${icon('check')}<p><strong>${early?`${total} problems stopped before they started.`:`All ${total} matched and checked.`}</strong> ${dayStart?.result?.no_approval_needed?'Nobody had to approve anything today: ROOTSHIFT was already told about this problem. ':early?'The fix was approved at 07:30, so they never reached your list. ':''}The original records are unchanged.</p></div>`;
 else if(approved){headAction=`<button class="primary" id="fix-apply" ${eligible?'':'disabled'}>Fix all ${eligible}</button>`;action=`<p class="td-note">${done} of ${total} done. Press Fix all ${eligible} at the top. Amount, account and date are checked again on each one.</p>`;}
 else if(tested){headAction='<button class="primary" id="fix-approve">Approve as manager</button>';action=`<div class="td-foot td-signoff"><div class="td-signoff-head"><b>Manager sign-off</b>${chip('Demo role: Manager','note')}<span class="td-note">Mei Ling plays the manager in this demo. Whoever proposed a fix cannot approve it.</span></div>
  <div class="td-field"><label for="fix-reason">Manager's reason</label><input id="fix-reason" type="text" placeholder="e.g. Tested, and it only covers the card payment company's new format"></div>
  ${entry.proposed_by==='ROOTSHIFT-AGENT'?'':`<div class="td-actions">${askQwenButton()}<span class="td-note">Optional. The tested fix stays if Qwen's does not pass.</span></div>`}</div>`;
}
 else if(!entry||!OPEN.includes(entry.status)){headAction='<button class="primary" id="fix-agent">Prepare and test the fix</button>';action=`<div class="td-actions">${askQwenButton()}<span class="td-note">Nothing changes until a manager approves it.</span></div>`;}
 else action=`<div class="notice warn">${icon('alert')}<p>${failed?'This fix failed its tests, so it cannot be approved.':'This fix has not been tested yet.'} Open the Fixes page to review it.</p></div>${failed?`<div class="td-actions">${askQwenButton()}</div>`:''}`;
 return panelHead(`${total} payments, one cause`,`<span class="td-chips">${state}${chip('Trust: '+trust.level,trust.tone)}</span>`,headAction)+`<div class="td-panel-body">
 ${report?`<p class="td-fixline"><span><b>${total}</b> payments affected</span>${report.challenges?.passed<report.challenges?.total?`<span class="bad"><b>${escape(report.challenges.total-report.challenges.passed)} of ${escape(report.challenges.total)}</b> tests failed</span>`:`<span><b>${escape(report.challenges?.passed)} of ${escape(report.challenges?.total)}</b> tests passed</span>`}<span><b>${escape(report.replay?.candidate?.wrong_matches??report.replay?.candidate?.score?.wrong_matches??0)}</b> wrong matches in the rehearsal</span></p>`:''}
 ${fixTrailHtml(entry)}
 ${allDone?'':qwenTries()}
 ${action}
 <p class="td-lead">The card payment company started adding <code>${PREFIX}</code> to the front of every reference this morning, so its records stopped matching ours. Amount, account and date still agree.</p>
 ${s?`<div class="td-pair"><div><span>Their record says</span><b class="mono">${prefixRef(s.reference)}</b></div><div><span>Our record says</span><b class="mono">${escape(example.l.reference)}</b></div></div>`:''}
 <details class="td-more"><summary>Details</summary><div class="td-more-body"><p>The card payment company is an outside company that moves card payments for the bank.</p>${allDone?'':agentNote({id:'cause',items:pc.filter(c=>c.status!=='Resolved')})}
 <table class="td-facts"><tbody>${facts.map(([k,v])=>`<tr><th scope="row">${k}</th><td>${v}</td></tr>`).join('')}</tbody></table></div></details>
 <div class="td-links"><button class="td-link" id="today-see-cause">See the ${total} payments</button><button class="td-link" id="fix-details">Full fix and test report</button></div></div>`;
}
const LIST_TEXT={
 two:[n=>`${n} payment${n===1?' has':'s have'} two problems at once`,`The reference has the extra <code>${PREFIX}</code> and the amount is different too.`],
 amount:[n=>`${n} payment${n===1?'':'s'} where the amounts differ`,'The reference matches but the money doesn\'t. ROOTSHIFT never changes an amount. It suggests sending each one to the settlement team to confirm.'],
 unclear:[n=>`${n} payment${n===1?'':'s'} with no clear match`,'More than one record on the other side fits, or none does. ROOTSHIFT will not guess. Open a payment to review the available evidence.'],
 novel:[n=>`${n} payment${n===1?' has':'s have'} a new kind of problem`,'Their reference has an ending no specialist knew. The Generalist recorded them, and once a manager approves the new specialist it takes the later ones. ROOTSHIFT does not match these: a person reviews each one.'],
 overdue:[n=>`${n} payment${n===1?' is':'s are'} still missing after the deadline`,'The other side never sent these records and the 10:00 deadline has passed, so a person follows up.'],
};
function listPanel(g){
 const [title,text]=LIST_TEXT[g.id],n=g.items.length,money2=g.id==='two'||g.id==='amount';
 if(g.done)return panelHead(title(g.total).replace(/^\d+ /,'').replace(/^./,x=>x.toUpperCase()),chip('Done','ok'))+`<div class="td-panel-body"><div class="notice ok">${icon('check')}<p><strong>All ${g.total} sent for review.</strong> Nothing is left for you in this group. They stay open with a reviewer.</p></div><div class="td-links"><button class="td-link" id="to-queue">See them in All payments</button></div></div>`;
 if(!n)return panelHead(g.title,chip('Nothing to do'))+`<div class="td-panel-body"><p>No payments are in this group today.</p></div>`;
 const head=money2?'<th>Payment</th><th class="num">Our record</th><th class="num">Their record</th><th class="num">Difference</th>':'<th>Payment</th><th class="num">Amount</th><th>What we found</th>';
 const row=c=>{const s=c.settlements[0],open=`<button class="td-link mono" data-open="${escape(c.id)}">${escape(c.id)}</button>${reviewedMark(c.id)}`;
  if(money2)return `<tr><td>${open}</td><td class="num mono">${money(c.l)}</td><td class="num mono">${s?money(s):'—'}</td><td class="num mono"><b>${s?signedMoney(c.l.currency,s.amount_minor-c.l.amount_minor):'—'}</b></td></tr>`;
  const found=g.id==='novel'?(c.raw.novel_pattern?.specialist?.name?'Sent to the '+escape(c.raw.novel_pattern.specialist.name):'Seen by the Generalist'):g.id==='overdue'?'No record received':c.settlements.length>1?`${c.settlements.length} records fit equally well`:c.settlements.length===1?'One record, but it does not match':'No record fits';
  return `<tr><td>${open}</td><td class="num mono">${money(c.l)}</td><td>${found}</td></tr>`;};
 // A repeated difference is a clue, not proof. Say so, and leave the decision with a person.
 const gaps=g.id==='amount'?g.items.map(c=>c.settlements[0]?c.settlements[0].amount_minor-c.l.amount_minor:null):[];
 const sameGap=gaps.length>1&&gaps[0]!==null&&gaps.every(x=>x===gaps[0]);
 const clue=sameGap?`<div class="td-agent-note"><b>Possibly one cause</b><span>All ${n} of their records are ${(Math.abs(gaps[0])/100).toFixed(2)} ${gaps[0]>0?'higher':'lower'} than ours. That is a clue, not proof, and ROOTSHIFT never fixes money. Ask the other side once, not ${n} times.</span></div>`:'';
 return panelHead(title(n),chip(g.id==='two'?'Not fixed on purpose':'Human review',g.id==='two'?'note':'warn'),`<button class="primary" data-today-review="${g.id}">Send ${n===1?'it':'all '+n} for review</button>`)+`<div class="td-panel-body">
 <p class="td-lead">${text}</p>
 ${agentNote(g)}${clue}
 ${g.id==='two'?`<div class="notice">${icon('check')}<p><strong>Held back on purpose.</strong> The fix could match these on the reference alone. ROOTSHIFT holds them back, because that would hide the money difference in the last column. A person decides.</p></div>`:''}
 <div class="td-table-box"><table class="td-table"><thead><tr>${head}</tr></thead><tbody>${g.items.map(row).join('')}</tbody></table></div>
 <div class="td-actions"><button class="td-link" data-open="${escape(g.items[0].id)}">Open them one by one</button><span class="td-note">A reviewer takes ${n===1?'it':'them'}. Nothing is matched and no amount changes.</span></div></div>`;
}
// Payments a person now holds because of a recall: matches under review, and a match that was undone.
function heldPanel(g){
 const review=g.id==='review',n=g.items.length;
 if(!n)return panelHead(g.title,chip('Done','ok'))+`<div class="td-panel-body"><p>Nothing is left in this group.</p></div>`;
 return panelHead(review?`${n} match${n===1?' is':'es are'} under review`:`${n} payment${n===1?' is':'s are'} with a reviewer`,chip('Human review','warn'))+`<div class="td-panel-body">
 <p class="td-lead">${review?(recall&&recall.status!=='open'?'The manager has decided on the reported payment. These other matches were made by the same fix, so they stay under review until someone confirms them in the panel at the top of the page.':'The fix that matched these is suspended after a reported problem. Nothing has been undone. A manager decides in the panel at the top of the page. Until then they count as needing a person.'):'These were taken out of the automatic fix, so a reviewer decides each one. A match that a manager undid after a report is listed here.'}</p>
 <div class="td-table-box"><table class="td-table"><thead><tr><th>Payment</th><th class="num">Amount</th><th>Status</th></tr></thead><tbody>${g.items.map(c=>`<tr><td><button class="td-link mono" data-open="${escape(c.id)}">${escape(c.id)}</button></td><td class="num mono">${money(c.l)}</td><td>${review?'Matched, under review':'With a reviewer'}</td></tr>`).join('')}</tbody></table></div></div>`;
}
function waitingPanel(g){
 const n=g.items.length;
 if(!n)return panelHead('Waiting for a record',chip(g.total?'Done':'Nothing to do',g.total?'ok':''))+`<div class="td-panel-body"><p>No payments are waiting for a record right now.</p></div>`;
 return panelHead(`${n} payment${n===1?' is':'s are'} waiting for a record`,chip('Nothing to do yet'))+`<div class="td-panel-body">
 <p class="td-lead">${clock==='09:00'?"The other side hasn't sent these yet. Most arrive by 09:15 and match on their own. Any still missing at 10:00 come back to you.":`${cases.filter(c=>c.type==='Delayed settlement'&&c.status==='Resolved').length} late records arrived and matched on their own. ${n===1?'This one is':'These '+n+' are'} still missing. If ${n===1?'it is':'they are'} not here by 10:00, ${n===1?'it comes':'they come'} to you.`}</p>
 ${agentNote(g)}
 <table class="td-facts"><tbody><tr><th scope="row">Next check</th><td>${clock==='09:00'?'09:15':'10:00'}</td></tr><tr><th scope="row">Deadline</th><td>10:00</td></tr></tbody></table>
 <div class="td-actions"><button data-advance ${clock==='10:00'?'disabled':''}>${icon('clock')}${advanceLabel()}</button><span class="td-note">Demo only. In real use the records arrive on their own.</span></div></div>`;
}
function checkPanel(g){
 const list=cases.filter(c=>c.raw?.spot_check),pending=g.items.length;
 const label={pending:'Waiting for you',confirmed:'Looks right',problem:'Problem reported'};
 const trust=fixTrust(),flagged=list.length,paused=fixSuspended();
 return panelHead(pending?`Double-check ${pending} automatic fix${pending===1?'':'es'}`:'Double-checks',`<span class="td-chips">${chip(`${trust.checks.confirmed} of ${flagged} clean`,trust.checks.confirmed===flagged?'ok':'')}${chip('Trust: '+trust.level,trust.tone)}</span>`)+`<div class="td-panel-body">
 ${!paused&&!pending&&trust.level==='Trusted'?`<div class="notice ok">${icon('check')}<p><strong>${trust.checks.confirmed} of ${flagged} clean. This fix is now Trusted.</strong> It earned that from your checks. One in ten of its fixes is still sent to you.</p></div>`:''}
 ${paused?`<div class="notice warn">${icon('alert')}<p><strong>The fix is suspended, so these checks are paused.</strong> ${recall?.status==='open'?'A manager is reviewing the reported problem.':'A manager has decided on the report. The fix stays off until a new version is approved.'}</p></div>`:''}
 <p class="td-lead">ROOTSHIFT fixed these on its own. One in ${escape(list[0]?.raw.spot_check.every??10)} comes to you with both records. If one looks wrong, say so: the fix is suspended until a manager reviews it.</p>
 <div class="td-table-box td-check"><table class="td-table"><thead><tr><th>Payment</th><th>Their record and our record</th><th>Your check</th></tr></thead><tbody>${list.map(c=>{const s=c.raw.spot_check,r=c.settlements[0];
  const same=f=>r&&String(r[f])===String(c.l[f]),differs=[['amount_minor','amount'],['currency','currency'],['account_token','account'],['business_date','date']].filter(([f])=>!same(f)).map(([,n])=>n);
  const proof=r?`<span class="td-check-refs mono">${prefixRef(r.reference)} ${icon('arrow')} ${escape(c.l.reference)}</span><span class="td-check-rest ${differs.length?'bad':''}">${differs.length?`${icon('alert')}Different ${escape(differs.join(', '))}`:`${icon('check')}${money(c.l)} · amount, account and date agree`}</span>`:'<span class="td-check-rest bad">No record on their side</span>';
  return `<tr><td><button class="td-link mono" data-open="${escape(c.id)}">${escape(c.id)}</button></td><td>${proof}</td><td>${s.status==='pending'?`<span class="td-row-actions"><button data-spot="confirmed" data-case="${escape(c.id)}" ${paused?'disabled':''}>Looks right</button><button data-spot="problem" data-case="${escape(c.id)}" ${paused?'disabled':''}>Report a problem</button></span>`:`<span class="spot-${escape(s.status)}">${s.status==='problem'&&recall?.status==='overruled'&&recall.reported_case_id===c.id?'Reported, then confirmed correct by a manager':label[s.status]||escape(s.status)}</span>`}</td></tr>`;}).join('')}</tbody></table></div>
 ${pending&&!paused?`<div class="td-field"><label for="spot-note">What looked wrong (only needed to report a problem)</label><input id="spot-note" type="text" maxlength="200"></div>`:''}</div>`;
}
function todaySteps(){
 const steps=deskSteps(),stopped=!!dayStart?.result?.prevented;
 const labels=["Check today's payments",fixSuspended()&&recall?'Fix suspended':dayStart?.result?.no_approval_needed?'Already approved':stopped?'Manager approved early':'Manager approves',stopped?'Stopped before 9:00':'Fix the shared cause','Late records by 09:15','Decide the rest (any time)'];
 // A suspended fix is settled for the day once a manager has decided and its other matches are confirmed:
 // the undone match is with a reviewer, so nothing is left to approve or apply.
 if(fixSuspended()&&recall&&recall.status!=='open'&&!recall.under_review.length){steps[1].done=true;steps[2].done=prefixCases().every(c=>c.status==='Resolved'||c.status==='Escalated');}
 const list=steps.map((s,i)=>({done:s.done,label:labels[i],go:i}));
 // Once the fix has run, checking one in ten of its work is part of the morning too.
 const t=fixTrust().checks;
 if(t.pending+t.confirmed+t.problem)list.splice(3,0,{done:!t.pending||fixSuspended(),label:'Double-check',go:'check'});
 const at=list.findIndex(s=>!s.done);
 const item=(s,i)=>s.done?`<li class="done"><span class="n" aria-hidden="true">${icon('check')}</span><span class="td-step-label">${escape(s.label)}<span class="sr-only"> (done)</span></span></li>`
  :i===at?`<li class="current" aria-current="step"><span class="n" aria-hidden="true">${i+1}</span><button class="td-link td-step-label" data-step="${s.go}">${escape(s.label)}</button></li>`
  :`<li><span class="n" aria-hidden="true">${i+1}</span><span class="td-step-label">${escape(s.label)}</span></li>`;
 return `<nav class="td-steps" aria-label="Steps for this morning">${at<0?'<b>Morning done</b>':''}<ol style="--steps:${list.length}">${list.map(item).join('')}</ol>${at<0?'<div class="td-step-actions"><button id="guide-results">See the results</button><button class="primary" data-next-day>Go to the next morning</button></div>':''}</nav>`;
}
function todayView(){
 // Today scrolls like a normal page; the numbers bar stays pinned under the top bar.
 document.body.classList.remove('fit');
 if(qwenSeen===null)qwenSeen=morning?.status??null;
 const demo=`<details class="demo-tools"><summary>Demo tools</summary><div class="demo-tools-panel"><p class="footer">For presenting the demo. Not part of Mei Ling's work.</p><button data-advance ${clock==='10:00'?'disabled':''}>${icon('clock')}${advanceLabel()}</button><button id="start-early" class="ghost" title="Reset to 07:30, before the 9:00 run, to show the forecast">${icon('clock')}Start the day at 07:30</button><button data-send-new class="ghost" ${approved?'':'disabled'} title="${approved?'Ten new payments in the card payment company\'s new format, and one with two problems. None has been seen before.':'Approve the fix first. New payments before then would change the data the fix was tested on.'}">${icon('layers')}Send 11 new payments</button><button data-send-novel="5" class="ghost" ${approved?'':'disabled'} title="${approved?'Five payments whose reference has an ending no specialist knows. The Generalist picks them up and the Mom agent drafts a specialist.':'Approve the fix first. New payments before then would change the data the fix was tested on.'}">${icon('layers')}Send 5 with an unfamiliar ending</button><button data-send-novel="1" class="ghost" ${approved?'':'disabled'} title="One more with the same ending, to see where it goes.">${icon('layers')}Send 1 more</button><button data-next-day class="ghost" title="The next morning. The demo replays the same file as that day's batch. An approved fix and the trust it earned carry over.">${icon('clock')}Go to the next morning</button><button id="reset-demo" class="ghost" title="Restore every case, the clock and fix approvals to 09:00">${icon('reset')}Reset demo</button></div></details>`;
 const forecastBtn=!approved&&!recall&&(dayStart?.day||1)===1&&clock==='09:00'?`<button id="see-forecast" title="Goes back to 07:30, before the 9:00 run, and shows what the run will find.">${icon('clock')}Preview the 07:30 forecast</button>`:'';
 const kicker=`<p class="td-kicker">Payment operations · Mei Ling's desk${dayStart?.day>1?' · Day '+dayStart.day:''}</p>`;
 if(!run){
  app.innerHTML=`<div class="td-head"><div>${kicker}<h1>Good morning, Mei Ling.</h1></div><div class="td-head-right">${forecastBtn}${demo}</div></div>`+dayBanner()+recallPanel()
  +`<section class="td-card td-start"><h2>Today's batch: ${backendMetrics.total_ledger_transactions} payments</h2><p>ROOTSHIFT matches the ones that agree and sorts the rest into a short list for you.</p><button class="primary big" id="run-start">Check today's payments</button></section>`;
 }else{
  const {groups,pick,group}=todayData(),need=needsYou(groups),same=groups.find(g=>g.id==='cause').items.length,s=run.summary;
  stripNums={need,waiting:s.waiting};
  const headline=need?`${need} payment${need===1?' needs':'s need'} you today.${same>1?` ${same} have the same cause.`:''}`:`Nothing needs you right now.${sentForReview(cases)?` ${sentForReview(cases)} ${sentForReview(cases)===1?'is':'are'} with a reviewer.`:''}`;
  const panel=pick==='cause'?causePanel():pick==='waiting'?waitingPanel(group):pick==='check'?checkPanel(group):pick==='review'?heldPanel(group):listPanel(group);
  const stat=(label,value,tone='')=>`<div><span>${label}</span><b class="${tone}">${value}</b></div>`;
  app.innerHTML=`<section class="td-card td-stats" aria-label="Today in numbers">${stat('Payments today',s.total)}${stat('Handled without you',s.matched+s.known_fix-(groups.find(g=>g.id==='review')?.items.length||0))}${stat('Need you',need,need?'hot':'')}${stat('Sent for review',sentForReview(cases))}${stat('Waiting for a record',s.waiting)}</section>`
  +todaySteps()
  +`<div class="td-head"><div>${kicker}<h1>${escape(headline)}</h1></div><div class="td-head-right">${forecastBtn}${demo}</div></div>`
  +dayBanner()+arrivalBanner()+recallPanel()
  +`${agentsStrip()}${renderMomPanel(momWorkspace)}
  <div class="td-cols"><section class="td-card td-list" aria-label="To do"><div class="td-list-head"><h2>To do</h2><span>${groups.filter(g=>g.items.length).length?groups.filter(g=>g.items.length).length+' to do':'All done'}</span></div><div class="td-list-cols"><span>Problem</span><span>Payments</span></div><ul>${groups.map(g=>todayRow(g,g.id===pick)).join('')}</ul><p class="td-list-foot">Click a row to see what to do. Nothing changes until you press a button on the right.</p></section>
  <section class="td-card td-panel" id="today-panel" aria-label="Details" aria-live="polite">${panel}</section></div>`
  ;
 }
 const on=(sel,fn)=>document.querySelector(sel)?.addEventListener('click',fn);
 on('#run-start',prepareDesk);on('#guide-results',()=>{view='metrics';render();});
 const who=document.querySelector('.td-who'),tools=document.querySelector('.demo-tools');
 who?.addEventListener('toggle',()=>{if(who.open&&tools)tools.open=false;});
 tools?.addEventListener('toggle',()=>{if(tools.open&&who)who.open=false;});
 on('#reset-demo',e=>resetDemo(e.currentTarget));on('#start-early',startEarly);on('#see-forecast',startEarly);wireRecall();
 on('#fix-apply',resolveGroup);on('#fix-agent',prepareFix);on('#ask-qwen',askQwen);on('#fix-approve',approveFix);
 on('#fix-details',()=>{view='rules';render();});on('#to-queue',()=>{view='queue';render();});
 on('#today-see-cause',()=>{view='queue';type='Prefix mismatch';filter='All statuses';query='';page=1;render();});
 document.querySelectorAll('[data-advance]').forEach(b=>b.onclick=advance);
 document.querySelectorAll('[data-next-day]').forEach(b=>b.onclick=startNextDay);
 document.querySelectorAll('[data-send-new]').forEach(b=>b.onclick=sendNewPayments);
 document.querySelectorAll('[data-send-novel]').forEach(b=>b.onclick=()=>sendNovelPayments(Number(b.dataset.sendNovel)));
 wireMom();
 document.querySelectorAll('[data-today]').forEach(b=>b.onclick=()=>{todayPick=b.dataset.today;render();});
 document.querySelectorAll('[data-step]').forEach(b=>b.onclick=()=>{
  const groups=todayData().groups;
  if(b.dataset.step==='check'){todayPick='check';render();document.querySelector('#today-panel')?.scrollIntoView({behavior:'smooth',block:'nearest'});return;}
  const i=Number(b.dataset.step);
  if(i===0)return prepareDesk();
  todayPick=i<3?'cause':i===3?(groups.find(g=>g.id==='waiting')?.items.length?'waiting':'overdue'):defaultGroup(groups);
  if(!groups.some(g=>g.id===todayPick))todayPick=defaultGroup(groups);
  render();document.querySelector('#today-panel')?.scrollIntoView({behavior:'smooth',block:'nearest'});
 });
 document.querySelectorAll('[data-open]').forEach(b=>b.onclick=()=>{selected=cases.find(c=>c.id===b.dataset.open);render();});
 document.querySelectorAll('[data-spot]').forEach(b=>b.onclick=()=>{
  const id=b.dataset.case,result=b.dataset.spot,note=document.querySelector('#spot-note')?.value.trim()||'';
  if(result==='problem'&&!note){toast('Say what looked wrong first.');document.querySelector('#spot-note')?.focus();return;}
  const t=fixTrust().checks,last=result==='confirmed'&&t.pending===1&&!t.problem,left=t.pending-1;
  act(()=>api('/cases/'+encodeURIComponent(id)+'/spot-check',{result,note,actor:'DEMO-ANALYST'}),result!=='confirmed'?`${id}: problem reported. The fix is suspended.`:last?`All ${t.confirmed+1} double-checks came back clean. The fix is now Trusted.`:`${id} looks right. ${left} double-check${left===1?'':'s'} left.`);
 });
 document.querySelectorAll('[data-today-review]').forEach(b=>b.onclick=()=>{
  const g=todayData().groups.find(x=>x.id===b.dataset.todayReview);if(!g?.items.length)return;
  const reviews=g.items.map(c=>{const d=amtDraft(runCase(c.id)||{case_id:c.id});
   return {id:c.id,decision:d?.recommended_decision||'ESCALATE',reason:d?`Accepted recommendation: ${d.reason}`:g.id==='overdue'?'Past the 10:00 deadline and the settlement record is still missing.':(c.raw.risk?.reason||'A person must decide this case.')};});
  act(async()=>reportBatchFailures(await api('/cases/batch/review',{reviews})),reviews.length>1?`${reviews.length} payments sent for review.`:`${reviews[0].id} sent for review.`);
 });
}
function prepareDesk(){
 return act(async()=>{},'Desk ready. See what needs you.',{prepare:true});
}
function prepareFix(){
 return act(async()=>{
  const result=await api('/orchestrator/prepare-fix',{});
  if(!result.passed)throw new Error('This fix did not pass. Review the test report before approving.');
 },'Tested and ready for review. No payment records changed.');
}
function approveFix(){
 const field=document.querySelector('#fix-reason'),reason=field?.value.trim();
 if(!reason){
  // Mark the field itself, not only a toast.
  if(field){field.setAttribute('aria-invalid','true');field.setAttribute('aria-describedby','fix-reason-error');
   if(!document.querySelector('#fix-reason-error'))field.insertAdjacentHTML('afterend','<p class="field-error" id="fix-reason-error">Give a reason for approving the fix.</p>');
   field.addEventListener('input',()=>{field.removeAttribute('aria-invalid');document.querySelector('#fix-reason-error')?.remove();},{once:true});field.focus();}
  return toast('Give a reason for approving the fix.');
 }
 act(()=>api('/validation/rules/'+RULE+'/approve',{approver:'DEMO-APPROVER',reason}),dayStart?.phase==='before_run'?'Fix approved at 07:30. Those exceptions will not open at 9:00.':'Fix approved. Next: apply it to the payments.');
}

const badge=c=>`<span class="badge ${c.status.toLowerCase()}">${escape(STATUS_TEXT[c.status]||c.status)}</span>${underReview(c.id)?'<span class="under-review">Under review</span>':''}${c.raw?.proposed_action==='ESCALATE_MIXED'&&c.status!=='Resolved'?'<span class="under-review">Not fixed on purpose</span>':''}`;
// Risk decides who acts: low = the system (1 in 10 fixes is spot-checked), medium = a manager signs off, high = a person every time.
const riskBadge=c=>{const r=c.raw?.risk;return r?`<span class="risk risk-${escape(r.level.toLowerCase())}" title="${escape(r.reason)}">${escape(r.level)} risk</span>`:''};
const AGENT_NAMES={reference:'Reference agent',late_payment:'Late-payment agent',amount:'Amount agent',missing_or_duplicate:'Missing or duplicate agent'};
const DECISION_LABEL={ESCALATE:'Send for review',KEEP_OPEN:'Keep open for investigation'};
const counts=()=>({resolved:cases.filter(c=>c.status==='Resolved').length,pending:cases.filter(c=>c.status==='Pending').length,escalated:cases.filter(c=>c.status==='Escalated').length});
const prefixCases=()=>cases.filter(c=>c.type==='Prefix mismatch');
// A payment with two problems is stored as an unmatched transaction; show what it actually is.
const PLAIN_TYPE={'Prefix mismatch':'Same cause','Delayed settlement':'Waiting for a record','Amount mismatch':'Amounts differ','Ambiguous match':'No clear match','Unmatched transaction':'No record fits'};
const typeName=c=>c.raw?.proposed_action==='ESCALATE_MIXED'?'Two problems':PLAIN_TYPE[c.type]||c.type;
const prefixRef=r=>r.startsWith(PREFIX)?`<mark>${PREFIX}</mark>${escape(r.slice(PREFIX.length))}`:escape(r);

// Plain descriptions for reporting only. Case routing and matching still use the backend types.
const RESULT_PROBLEMS={
 prefix:{label:'Same cause',short:'Same cause',detail:'Only the reference format changed, such as an added prefix.'},
 amount:{label:'Amounts differ',short:'Amounts differ',detail:'The amounts in our record and their record do not agree.'},
 delayed:{label:'Waiting for a record',short:'Waiting for a record',detail:'The expected record did not arrive in time for the initial match.'},
 ambiguous:{label:'No clear match',short:'No clear match',detail:'Several records could fit, so ROOTSHIFT needs a person to check.'},
 two:{label:'Two problems at once',short:'Two problems',detail:'A reference fix cannot clear the difference in money.'},
 unmatched:{label:'No clear match',short:'No clear match',detail:'ROOTSHIFT did not find a record it could link to this payment.'},
 other:{label:'Other matching problem',short:'Other problem',detail:'Open the payment to review why it could not be matched.'}
};
const resultProblem=c=>c.type==='Unmatched transaction'&&c.raw?.proposed_action==='ESCALATE_MIXED'
 ?'two':TYPES[c.type]||'other';
const problemColor=k=>k==='two'||k==='other'?'unmatched':k==='unmatched'?'no-record':k;
function composition(){
 const open=cases.filter(c=>c.status!=='Resolved');
 const openByProblem=new Map();
 for(const c of open){const k=resultProblem(c);openByProblem.set(k,(openByProblem.get(k)||0)+1);}
 const segs=[['matched','Matched',backendMetrics.exact_matches_reconciled+backendMetrics.automatically_resolved_exceptions],
  ...Object.entries(RESULT_PROBLEMS).filter(([k])=>openByProblem.has(k))
   .map(([k,v])=>[problemColor(k),v.short,openByProblem.get(k)])];
 const n=counts();
 return `<section class="panel composition" aria-label="Reconciliation status of all transactions">
  <div class="composition-top"><span class="composition-total"><strong>${backendMetrics.total_ledger_transactions}</strong>payments in today's batch</span>
  <span class="tally"><span><b>${n.resolved}</b>resolved</span><span><b>${n.pending}</b>pending</span><span><b>${cases.length-n.resolved-n.pending}</b>need attention</span></span></div>
  <div class="bar" role="img" aria-label="${segs.map(([,l,v])=>`${l} ${v}`).join(', ')}">${segs.map(([k,,v])=>`<span class="k-${k}" style="flex-grow:${v}"></span>`).join('')}</div>
  <ul class="legend">${segs.map(([k,l,v])=>`<li><span class="swatch k-${k}" aria-hidden="true"></span>${l} <b>${v}</b></li>`).join('')}</ul></section>`;
}

function heading(title,sub,actions=''){return `<div class="heading"><div><h1>${title}</h1>${sub?`<p>${sub}</p>`:''}</div>${actions}</div>`}

// What the backend does not hold is kept in this browser, so closing and reopening the site shows the
// same morning: the new-payments banner, Qwen's tries on the fix, the open row and the open page.
// It is tied to this batch (payment count and day), so a reset from anywhere makes it stale and it is dropped.
const UI_KEEP='rootshift-ui-v1';
const uiBatch=()=>`${backendMetrics.total_ledger_transactions}|${dayStart?.day||1}|${dayStart?.phase||'normal'}`;
function keepUi(){
 try{localStorage.setItem(UI_KEEP,JSON.stringify({batch:uiBatch(),arrival,qwenFix,todayPick,view:selected?'desk':view}));}catch(_){}
}
function restoreUi(){
 try{
  const kept=JSON.parse(localStorage.getItem(UI_KEEP)||'null');
  if(!kept)return;
  if(kept.batch!==uiBatch()){localStorage.removeItem(UI_KEEP);return;}
  arrival=kept.arrival||null;qwenFix=kept.qwenFix||null;todayPick=kept.todayPick||null;
  if(['desk','queue','rules','metrics','audit'].includes(kept.view))view=kept.view;
 }catch(_){}
}
function render(){
 keepUi();
 // Only the Today screen is sized to the window; every other page scrolls normally.
 document.body.classList.remove('fit');
 document.querySelector('.demo').textContent='Backend connected';
 document.querySelectorAll('.topbar [data-view]').forEach(b=>{
  const active=b.dataset.view===view;
  b.classList.toggle('active',active);
  if(active)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');
 });
 document.querySelector('#breadcrumb').textContent=selected?selected.id:({desk:'Today',queue:'All payments',rules:'Fixes',metrics:'Results',audit:'Audit trail',demo:'Demo tools',evaluation:'Qwen evaluation'})[view];
 const early=dayStart?.phase==='before_run';
 document.querySelector('#clock').textContent=`${dayStart?.day>1?'Day '+dayStart.day+' · ':''}${early?dayStart.time:clock} SGT`;
 // Open each new screen at the top; re-renders of the same screen keep their place.
 const screen=selected?'case:'+selected.id:view;if(screen!==render.screen){render.screen=screen;caseSection="overview";window.scrollTo(0,0)}
 if(!backendMetrics.total_ledger_transactions){selected=null;return emptyState();}
 if(selected){const c=selected;if(!investigations[c.id])void ensureInvestigation(c);detail();return;}if(view==='rules')return rules();if(view==='metrics')return metrics();if(view==='audit')return auditView();if(view==='evaluation')return mountEvaluation(app,{cases,api});if(view==='demo')return demoView();if(view==='queue')return queue();if(early)return forecastView();todayView();
}

function nextAction(c){return c.status==='Resolved'?'View receipt':c.status==='Escalated'?'With a reviewer':c.type==='Delayed settlement'?(readyToResolve(c)?'Confirm match':related(c).length?'Review evidence':'Wait for settlement'):c.type==='Prefix mismatch'?(approved?'Match records':'Approve the fix first'):'Review evidence'}

function queue(){
 app.innerHTML=heading('All payments','Every payment where the two records don’t match. Today shows the ones that need you.','<div class="heading-actions"><button id="to-desk">Back to Today</button></div>')
 +composition()
 +`<section class="panel"><div class="toolbar"><input id="search" type="search" aria-label="Search cases" placeholder="Search case or transaction reference" value="${escape(query)}"><select id="status" aria-label="Filter by status">${['All statuses','New','Pending','Ready for review','Resolved','Escalated'].map(x=>`<option value="${x}" ${x===filter?'selected':''}>${STATUS_TEXT[x]||x}</option>`).join('')}</select><select id="type" aria-label="Filter by type">${['All types',...Object.keys(TYPES)].map(x=>`<option value="${x}" ${x===type?'selected':''}>${x==='Unmatched transaction'?'Two problems, or no record fits':PLAIN_TYPE[x]||x}</option>`).join('')}</select><button class="ghost" id="clear-case-filters" hidden>Clear filters</button><span class="spacer"></span><span id="result-count" class="footer" style="margin:0"></span></div>
 <div class="table-wrap"><table><thead><tr><th>Case / reference</th><th>Kind of problem</th><th class="num">Amount</th><th>Status</th><th>Next action</th></tr></thead><tbody id="rows"></tbody></table></div><nav class="pager" id="pager" aria-label="Case pages"></nav></section>`;
 rows();
 document.querySelector('#to-desk').onclick=()=>{view='desk';render();};
 document.querySelector('#search').oninput=e=>{query=e.target.value;page=1;rows()};
 document.querySelector('#status').onchange=e=>{filter=e.target.value;page=1;rows()};
 document.querySelector('#type').onchange=e=>{type=e.target.value;page=1;rows()};
 document.querySelector('#clear-case-filters').onclick=()=>{
  query='';filter='All statuses';type='All types';page=1;queue();
  document.querySelector('#search').focus();
 };
}

function demoView(){
 const unresolved=cases.filter(c=>c.status!=='Resolved').length;
 app.innerHTML=heading('Demo tools','Add a test exception or evaluate saved Qwen reports. Synthetic data only.', '<button id="open-evaluation">Evaluate saved Qwen reports</button>')+`
 <section class="panel demo-panel"><h2>Simulate one new payment</h2><p>Use the existing synthetic feed to send one payment in the card payment company's new format, with the known prefix pattern. The approved rule still has to pass the normal matching checks.</p><button class="primary" id="demo-next-payment" ${approved?'':'disabled'}>Send one synthetic payment</button>${approved?'':'<p class="footer">Approve the prefix fix before showing this scenario.</p>'}</section>
 <section class="panel demo-panel"><h2>Run a scenario</h2><p>Inject an exception, inspect its evidence in the queue, and show how ROOTSHIFT handles it.</p>
 <div class="actions"><select id="demo-inject-type" aria-label="Demo exception type">${[['PREFIX_MISMATCH','Prefix mismatch'],['AMOUNT_MISMATCH','Amount mismatch'],['DELAYED_SETTLEMENT','Delayed settlement'],['AMBIGUOUS','Ambiguous match'],['TWO_PROBLEMS','Two problems: reference and amount'],['WRONG_VERSION','Wrong format version'],['PREFIX_COLLISION','Prefix collision'],['NOVEL_REFERENCE_SUFFIX','Unfamiliar reference suffix']].map(([value,label])=>`<option value="${value}">${label}</option>`).join('')}</select><button class="primary" id="demo-inject">Inject exception</button></div>
 <p class="footer">${unresolved} open cases · ${clock} SGT. An exact match or collision may be handled without creating a new exception case.</p></section>
 <section class="panel demo-panel"><h2>Show what happens next</h2><p>Advance the simulated clock to receive delayed settlements. Safe, unique matches resolve after the backend checks pass.</p><div class="actions"><button id="demo-advance" ${clock==='10:00'?'disabled':''}>${advanceLabel()}</button><button id="demo-queue">Open exception queue</button><button id="demo-audit">View audit trail</button></div></section>
 <section class="panel demo-panel"><h2>Show the 07:30 forecast</h2><p>Go back to 07:30, before the 9:00 run. ROOTSHIFT forecasts the morning's exceptions, and a fix approved early stops the ones that share a cause from opening.</p><button class="primary" id="demo-start-early">${icon('clock')}Start the day at 07:30</button></section>
 <section class="panel demo-panel"><h2>Start over</h2><p>Reset restores the synthetic cases, clock and rule approvals. This requires two clicks.</p><button class="ghost" id="reset-demo">${icon('reset')}Reset demo</button></section>`;
 document.querySelector('#open-evaluation').onclick=()=>{view='evaluation';render();};
 document.querySelector('#demo-next-payment').onclick=()=>act(async()=>{
  const result=await api('/simulation/inject',{type:'PREFIX_MISMATCH'});
  selected=result.case?{id:result.case.case_id}:null;
  view='queue'; type='All types'; filter='All statuses'; query=result.case?.case_id||result.ledger_reference; page=1;
 },'One synthetic payment received. The backend checked it using the active rules.');
 document.querySelector('#demo-inject').onclick=()=>{const kind=document.querySelector('#demo-inject-type').value;act(async()=>{const result=await api('/simulation/inject',{type:kind});view=kind==='NOVEL_REFERENCE_SUFFIX'?'desk':'queue';if(result.case){type=result.case.type;query='';filter='All statuses';page=1;}},'Synthetic transaction injected. Queue and totals refreshed.');};
 document.querySelector('#demo-advance').onclick=advance;
 document.querySelector('#demo-start-early').onclick=startEarly;
 document.querySelector('#demo-queue').onclick=()=>{view='queue';render();};
 document.querySelector('#demo-audit').onclick=()=>{view='audit';render();};
 document.querySelector('#reset-demo').onclick=e=>resetDemo(e.currentTarget);
}

function rows(){
 const list=cases.filter(c=>(filter==='All statuses'||c.status===filter)&&(type==='All types'||c.type===type)&&(c.id+' '+c.l.reference).toLowerCase().includes(query.toLowerCase()));
 const pages=Math.max(1,Math.ceil(list.length/PAGE_SIZE));page=Math.min(Math.max(page,1),pages);
 const start=(page-1)*PAGE_SIZE,shown=list.slice(start,start+PAGE_SIZE);
 document.querySelector('#rows').innerHTML=shown.map(c=>`<tr><td><button class="case-link" data-case="${c.id}">${c.id}</button><span class="sub-ref">${escape(c.l.reference)}</span></td><td><span class="type"><span class="swatch k-${TYPES[c.type]}"></span>${typeName(c)}</span>${riskBadge(c)}</td><td class="num">${money(c.l)}</td><td>${badge(c)}</td><td><button class="next queue-action" data-next-case="${escape(c.id)}" aria-label="${escape(nextAction(c))} for ${escape(c.id)}">${nextAction(c)}${icon('chevron')}</button></td></tr>`).join('')||'<tr><td colspan="5" class="empty">No cases match these filters. Clear the search or choose another status.</td></tr>';
 document.querySelector('#clear-case-filters').hidden=!query&&filter==='All statuses'&&type==='All types';
 document.querySelector('#result-count').textContent=list.length?`Showing ${start+1}–${start+shown.length} of ${list.length}${list.length<cases.length?` (filtered from ${cases.length})`:''} exceptions`:`0 of ${cases.length} exceptions`;
 const pager=document.querySelector('#pager');
 pager.innerHTML=pages<2?'':`<button data-page="${page-1}" ${page===1?'disabled':''}>Previous</button><span class="pages">${Array.from({length:pages},(_,i)=>`<button data-page="${i+1}" class="${i+1===page?'current':''}" ${i+1===page?'aria-current="page"':''} aria-label="Page ${i+1}">${i+1}</button>`).join('')}</span><button data-page="${page+1}" ${page===pages?'disabled':''}>Next</button>`;
 pager.querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>{page=Number(b.dataset.page);rows();document.querySelector('.toolbar').scrollIntoView({block:'nearest'})});
 document.querySelectorAll('[data-case]').forEach(b=>b.onclick=()=>{selected=cases.find(c=>c.id===b.dataset.case);render()});
 document.querySelectorAll('[data-next-case]').forEach(b=>b.onclick=()=>{
  const c=cases.find(c=>c.id===b.dataset.nextCase);if(!c)return;
  if(c.type==='Prefix mismatch'&&!approved&&c.status!=='Resolved'&&c.status!=='Escalated')return reviewPreparedFix(c);
  selected=c;render();
 });
}

function related(c){return c.settlements;}

// Bank record and settlement record side by side, one row per matching field.
function comparison(l,s,focusable=false){
 const row=f=>{
  const a=l[f],b=s?.[f],show=r=>f==='amount_minor'?money(r):escape(r[f]);
  let cls='',verdict;
  if(!s)verdict=`<span class="verdict none">${icon('circle')}Not received</span>`;
  else if(a===b)verdict=`<span class="verdict same">${icon('check')}Same</span>`;
  else if(f==='reference'&&normalise(s,true)===a){cls='prefix';verdict=`<span class="verdict prefix">${icon('alert')}Extra ${escape(PREFIX)} only</span>`}
  else{cls='diff';verdict=`<span class="verdict differs">${icon('alert')}Differs</span>`}
  const sv=!s?'<td class="v missing">No record yet</td>':`<td class="v">${f==='reference'?`<span class="ref">${prefixRef(b)}</span>`:show(s)}</td>`;
  return `<tr class="${cls}"><td>${LABELS[f]}</td><td class="v">${show(l)}</td>${sv}<td>${verdict}</td></tr>`;
 };
 return `<div class="table-wrap"${focusable?' tabindex="0" role="region" aria-label="Transaction evidence comparison"':''}><table class="compare"><thead><tr><th>Field</th><th>Our record</th><th>Their record</th><th>Check</th></tr></thead><tbody>${['reference',...fields].map(row).join('')}</tbody></table></div>`;
}

function relatedCaseEvidence(current){
 const peers=cases.filter(c=>c.id!==current.id&&c.type===current.type).slice(0,2);
 if(!peers.length)return '';
 return `<details class="case-secondary" data-case-fold="similar"><summary>Similar cases (${peers.length})</summary><p>Two examples with the same issue type. Compare the actual records below, or open a case for its complete evidence and history.</p>${peers.length?peers.map(c=>`<article class="peer-evidence"><div class="panel-head"><h3><button class="case-link" data-evidence-case="${escape(c.id)}">Open ${escape(c.id)}</button></h3>${badge(c)}</div><p class="footer">Ledger record ${escape(c.l.ledger_id)} · ${escape(c.type)} · ${c.settlements.length} related settlement record(s)</p>${c.settlements.length?c.settlements.map(record=>`<p class="footer">Settlement record ${escape(record.settlement_id)}</p>${comparison(c.l,record)}`).join(''):comparison(c.l,null)}</article>`).join(''):'<p>No other cases with this issue type are available.</p>'}</details>`;
}

function caseHistoryEntries(c){
 return c.events.map(e=>`<li><small>${escape(e.time)} · ${escape(actorText(e.actor))}</small>${escape(plainAudit(e.text))}</li>`).join('')
  ||'<li>No actions recorded for this case yet.</li>';
}
function activateCaseSection(section){
 if(!Object.hasOwn(CASE_SECTIONS,section))return;
 caseSection=section;
 for(const tab of app.querySelectorAll('[data-case-tab]')){
  const active=tab.dataset.caseTab===section;
  tab.setAttribute('aria-selected',String(active));tab.tabIndex=active?0:-1;
  document.getElementById(tab.getAttribute('aria-controls')).hidden=!active;
 }
}
function detail(){
 const c=selected,rs=related(c),s=rs[0],brief=caseBrief(c,approved);
 const sameWorkspace=app.querySelector('[data-case-workspace]')?.dataset.caseWorkspace===c.id;
 const folds=sameWorkspace?foldStates(app):new Map();
 const focusedTab=sameWorkspace?document.activeElement?.dataset.caseTab:null;
 const focusedManual=sameWorkspace&&document.activeElement?.id==='ai-rerun';
 const sameCase=app.querySelector('[data-review-case]')?.dataset.reviewCase===c.id;
 const reviewReason=sameCase?app.querySelector('#reason')?.value??'':'';
 const reviewOverride=sameCase&&app.querySelector('#override-ai')?.checked;
 const focusedField=sameCase&&['reason','override-ai'].includes(document.activeElement?.id)?document.activeElement.id:null;
 const selection=focusedField==='reason'?[document.activeElement.selectionStart,document.activeElement.selectionEnd]:null;
 const resolved=c.status==='Resolved',ready=readyToResolve(c);
 const autonomous=c.events.some(e=>e.type==='KNOWN_FIX_APPLIED')&&c.events.some(e=>e.type==='VERIFICATION_PASSED');
 const needsFix=c.type==='Prefix mismatch'&&!approved;
 const waiting=c.type==='Delayed settlement'&&!rs.length&&c.status==='Pending';
 const controls=c.raw.controls;const checks=[['Settlement record received',controls.settlement_record_received],['Required fields match',controls.required_fields_match],['One eligible settlement match',controls.unique_match],['Comparison approved',c.type!=='Prefix mismatch'||approved]];
 const hold=c.raw.reviewer?.decision==='OVERRIDE_KEEP_OPEN'?'<div class="notice warn"><p><strong>Reviewer hold active.</strong> Automatic delayed-settlement matching is paused. Record a normal review decision to release the hold, or match it manually when eligible.</p></div>':'';
 const checksList=`<ul class="checks">${checks.map(([label,ok])=>`<li class="${ok?'pass':'fail'}">${icon(ok?'check':'circle')}<span>${label}</span></li>`).join('')}</ul>`;
 const reviewForm=`<details class="review-form" data-case-fold="review" data-review-case="${escape(c.id)}" ${!ready&&!needsFix&&!waiting&&c.status!=='Escalated'?'open':''}><summary>Record a review decision</summary><p>The case stays open for follow-up. Transaction amounts are never changed.</p>${investigations[c.id]?.data?.ai_report?.recommended_next_step?`<label class="inline-check"><input type="checkbox" id="override-ai" ${reviewOverride?'checked':''}> Override the saved AI recommendation</label><p class="footer">Original recommendation: ${escape(ACTION_LABEL[investigations[c.id].data.ai_report.recommended_next_step]||investigations[c.id].data.ai_report.recommended_next_step)}. Keeping an override open pauses automatic delayed-settlement matching until you record a normal review decision or match it manually.</p>`:''}<label for="reason">Reason</label><textarea id="reason" placeholder="What did you find, and what should happen next?">${escape(reviewReason)}</textarea><div class="actions"><button data-decision="ESCALATE" class="${!ready&&!needsFix?'primary':''}">Send for review</button><button data-decision="KEEP_OPEN" class="ghost">Keep open</button></div></details>`;
 const recommendation=decisionCard(c);
 const decision=resolved
  ?`<p class="case-verified">${icon('check')}<strong>${autonomous?'Matched automatically and verified.':'Matched and verified.'}</strong></p>
  <p class="footer">${autonomous?'An existing approved rule covered this payment. No new approval was needed.':'The backend verified this match.'}</p>
  <p class="footer">Saved resolution: <code>${escape(c.raw.resolution)}</code></p>
  <button class="ghost" data-open-case-section="history">View action history</button>`
  :`${hold}${c.status==='Escalated'?'<p class="decision-state">Sent for review. The discrepancy is still unresolved.</p>':''}
   ${needsFix?`<button class="primary block" id="go-rules">Review proposed fix</button>`:ready?`<button class="primary block" id="resolve">${icon('shield')}${c.type==='Delayed settlement'?'Confirm match':'Match these records'}</button>`:''}
   ${reviewForm}
   ${recommendation?`<details class="case-secondary" data-case-fold="recommendation"><summary>Suggested review decision</summary>${recommendation}</details>`:''}
   <details class="case-secondary" data-case-fold="checks"><summary>Matching checks</summary>${checksList}<p class="footer">ROOTSHIFT also checks that neither record is already linked and that the settlement matches only this bank record.</p></details>`;
 app.innerHTML=`<div class="case-workspace" data-case-workspace="${escape(c.id)}">
 <button class="back ghost case-back" id="back">${icon('back')}Back to ${({desk:'Today',queue:'All payments',audit:'the audit trail'})[view]||'Today'}</button>
 <header class="heading case-heading"><div><h1 tabindex="-1">${escape(c.id)} <span aria-hidden="true">·</span> ${escape(typeName(c))}</h1>
 <div class="heading-meta"><span class="mono">${escape(c.l.reference)}</span><span>${money(c.l)}</span>${badge(c)}${riskBadge(c)}</div></div></header>
 <div class="case-tabs" role="tablist" aria-label="Case sections">${Object.entries(CASE_SECTIONS).map(([key,label])=>
  `<button type="button" id="case-tab-${key}" data-case-tab="${key}" role="tab" aria-controls="case-panel-${key}">${label}</button>`).join('')}</div>
 <div id="case-panel-overview" class="case-layout" role="tabpanel" tabindex="0" aria-labelledby="case-tab-overview">
  <section class="panel case-brief">
   <h2>What happened</h2><p class="case-explanation">${escape(brief.summary)}</p>
   <div class="case-next"><span>Next step</span><p>${escape(brief.action)}</p></div>
  </section>
  <aside class="case-side" aria-label="Case decision">
   <section class="panel decision"><h2>${resolved?'Result':waiting?'Waiting for settlement':'Your decision'}</h2>
   ${c.raw.risk?.reason&&!resolved?`<p class="case-risk-reason">${escape(c.raw.risk.reason)}</p>`:''}${decision}</section>
  </aside>
  <section class="panel case-evidence" id="case-record-evidence">
   <div class="panel-head"><h2>Evidence</h2><p>Our record compared with their record</p></div><p class="evidence-scroll-hint">Scroll the table to see every column.</p>${comparison(c.l,s,true)}
   ${rs.length>1?`<div class="notice warn">${icon('alert')}<p>There are ${rs.length} possible matches: <span class="mono">${rs.map(s=>escape(s.settlement_id)).join(', ')}</span>. A person must investigate which is correct.</p></div>`:''}
   <details class="case-secondary" data-case-fold="logs"><summary>Supporting logs and record IDs</summary><p class="footer">Ledger <span class="mono">${escape(c.l.ledger_id)}</span>${rs.map(s=>`, settlement <span class="mono">${escape(s.settlement_id)}</span>`).join('')}</p>${logs.filter(l=>l.reference===c.l.reference||(c.type==='Prefix mismatch'&&l.event_type==='EXPORT_CONFIG_CHANGE')).map(l=>`<div class="notice">${icon('log')}<p><span class="mono">${escape(l.event_id)}</span>, ${escape(l.timestamp)}<br>${escape(l.message)}</p></div>`).join('')||'<p>No supporting log is available for this case.</p>'}</details>
   ${relatedCaseEvidence(c)}
   <details class="case-secondary" data-case-fold="distribution"><summary>${escape(typeName(c))} across all cases</summary>${renderCaseDistribution(cases,c.type)}</details>
  </section>
 </div>
 <section id="case-panel-investigation" class="panel case-detail-pane" role="tabpanel" tabindex="0" aria-labelledby="case-tab-investigation">
  <h2>Investigation</h2><p class="case-pane-intro">Qwen can explain the evidence. Matching and approval happen separately.</p>
  <div class="case-reports">${morningSlot(c.id,true)}${manualInvestigation(c)}
  ${c.type==='Prefix mismatch'?deskConversation(c):''}
  ${runCase(c.id)?`<details class="case-report" name="case-reports" data-case-fold="routing"><summary>Evidence-based routing</summary><div class="case-report-body">${reasoning(runCase(c.id),'evidence-routing')}</div></details>`:''}
  </div>
 </section>
 <section id="case-panel-history" class="panel case-detail-pane" role="tabpanel" tabindex="0" aria-labelledby="case-tab-history">
  <h2>Action history</h2><p class="case-pane-intro">Decisions, checks and changes recorded for this case.</p>
  <ol class="timeline" id="case-history-list">${caseHistoryEntries(c)}</ol>
 </section>
 </div>`;
 restoreFolds(app,folds);
 if(focusedManual&&['loading','error','done'].includes(investigations[c.id]?.state)){
  const report=app.querySelector('[data-case-fold="manual"]');
  report.open=true;report.querySelector('summary')?.focus({preventScroll:true});
 }
 activateCaseSection(caseSection);
 if(!sameWorkspace)app.querySelector('.case-heading h1').focus({preventScroll:true});
 if(focusedTab)document.getElementById('case-tab-'+focusedTab)?.focus({preventScroll:true});
 const tabs=[...app.querySelectorAll('[data-case-tab]')];
 tabs.forEach((tab,i)=>{
  tab.onclick=()=>activateCaseSection(tab.dataset.caseTab);
  tab.onkeydown=e=>{
   const target={ArrowRight:(i+1)%tabs.length,ArrowLeft:(i+tabs.length-1)%tabs.length,Home:0,End:tabs.length-1}[e.key];
   if(target===undefined)return;
   e.preventDefault();tabs[target].click();tabs[target].focus();
  };
 });
 app.querySelectorAll('[data-open-case-section]').forEach(button=>button.onclick=()=>{
  const tab=document.getElementById('case-tab-'+button.dataset.openCaseSection);
  tab?.click();tab?.focus();
 });
 if(focusedField){
  const field=document.getElementById(focusedField);
  field?.focus({preventScroll:true});
  if(selection)field?.setSelectionRange(...selection);
 }
 document.querySelectorAll('[data-evidence-case]').forEach(b=>b.onclick=()=>{selected=cases.find(item=>item.id===b.dataset.evidenceCase);render();document.querySelector('#case-record-evidence')?.scrollIntoView({block:'start'});});
 document.querySelector('#back').onclick=()=>{
  selected=null;render();
  app.querySelector('h1')?.setAttribute('tabindex','-1');
  app.querySelector('h1')?.focus({preventScroll:true});
 };
 document.querySelector('#ai-rerun')?.addEventListener('click',()=>ensureInvestigation(c,true));
 document.querySelector('#desk-ask')?.addEventListener('click',()=>{quickDeskAnswers.add(c.id);render();});
 document.querySelector('#desk-ask-qwen')?.addEventListener('click',()=>ensureInvestigation(c,true,'prefix_fix'));
 document.querySelector('#resolve')?.addEventListener('click',()=>resolve(c));
 document.querySelector('#go-rules')?.addEventListener('click',()=>reviewPreparedFix(c));
 document.querySelector('#accept-draft')?.addEventListener('click',()=>{const d=investigations[c.id]?.data?.orchestration?.decision_draft||runCase(c.id)?.decision_draft;if(!d)return;act(()=>api('/cases/'+encodeURIComponent(c.id)+'/review',{decision:d.recommended_decision,reason:`Accepted recommendation: ${d.reason}`,actor:'DEMO-ANALYST'}),'Decision recorded in one click.');});
 document.querySelectorAll('[data-decision]').forEach(b=>b.onclick=()=>{const reason=document.querySelector('#reason').value.trim();if(!reason)return toast('Add a reason before recording a decision.');act(()=>api('/cases/'+encodeURIComponent(c.id)+'/review',{decision:b.dataset.decision,reason,actor:'DEMO-ANALYST',override:document.querySelector('#override-ai')?.checked===true,expected_report:JSON.stringify(Object.fromEntries(Object.entries(investigations[c.id]?.data||{}).filter(([key])=>key!=='saved_at')))}),'Review saved by the backend.');});
}

// Actions are authoritative backend operations; never mutate case status optimistically.
function resolve(c){act(()=>api('/cases/'+encodeURIComponent(c.id)+'/resolve',{actor:'DEMO-ANALYST'}),'Resolution saved and verified by the backend.');}
function reportBatchFailures(result){
 if(result.failures.length)throw new Error(`${result.saved.length} saved, ${result.failures.length} blocked. ${result.failures[0].id}: ${result.failures[0].error}`);
}
function resolveGroup(){
 const case_ids=prefixCases().filter(readyToResolve).map(c=>c.id);
 if(!case_ids.length)return;
 act(async()=>{reportBatchFailures(await api('/cases/batch/resolve-prefix',{case_ids}));todayPick='check';},'Fixed. Each payment was checked again before it was matched. One in ten is waiting for your double-check.');
}
// Re-seeds the backend so the whole walkthrough can be run again. Two clicks to confirm.
function resetDemo(btn){
 if(!btn.classList.contains('confirm')){btn.classList.add('confirm');btn.innerHTML=`${icon('reset')}Click again to reset`;clearTimeout(resetDemo.t);resetDemo.t=setTimeout(()=>{if(btn.isConnected){btn.classList.remove('confirm');btn.innerHTML=`${icon('reset')}Reset demo`}},4000);return;}
 clearTimeout(resetDemo.t);
 act(async()=>{await api('/demo/reset',{});selected=null;returnCase=null;latestTestReport=null;qwenFix=null;ruleEditing=false;for(const k in investigations)delete investigations[k];run=null;suggestedDraft=null;showChallenge=false;quickDeskAnswers.clear();openWhy.clear();deskTab='needs';todayPick=null;latestFinding=null;seenFindings.clear();arrival=null;view='desk';page=1;query='';filter='All statuses';type='All types';},'Demo reset. All cases, the clock and rule approvals are back to the start.',{prepare:true});
}
async function advance(){
 if(clock==='10:00'||busy)return;
 const next=clock==='09:00'?'09:15':'10:00';
 await act(async()=>{await api('/simulation/advance',{to:next});if(next==='10:00')todayPick='overdue';}, next==='09:15'?'09:15. Late records arrived. The ones that match were closed on their own.':'10:00. The deadline has passed. Payments still missing now need you.');
 // Clock events are handled by the backend rules. No second Qwen batch.
}

// How the ledger splits into matched and each exception type under a comparison rule.
function breakdown(approvedRule){
 const out=Object.fromEntries(CHART.map(([k])=>[k,0]));
 for(const l of ledger){
  if(candidates(l,settlements,approvedRule).length===1){out.matched++;continue}
  const k=TYPES[classify(l,settlements)];if(k)out[k]++;
 }
 return out;
}

// SVG donut: one ring segment per category, 2px surface gaps, hover tooltip from data-tip.
function donut(title,data){
 const total=CHART.reduce((t,[k])=>t+data[k],0)||1,r=62,C=2*Math.PI*r,gap=2;
 let at=0;
 const arcs=CHART.filter(([k])=>data[k]>0).map(([k,l])=>{
  const len=data[k]/total*C,dash=Math.max(len-gap,0.5);
  const arc=`<circle class="seg k-${k}" r="${r}" cx="80" cy="80" stroke-dasharray="${dash} ${C-dash}" stroke-dashoffset="${-at}" data-tip="${l}: ${data[k]} of ${total} (${Math.round(data[k]/total*100)}%)" tabindex="0"><title>${l}: ${data[k]}</title></circle>`;
  at+=len;return arc;
 }).join('');
 return `<figure class="donut"><svg viewBox="0 0 160 160" role="img" aria-label="${title}: ${CHART.map(([k,l])=>`${l} ${data[k]}`).join(', ')}"><g transform="rotate(-90 80 80)">${arcs}</g><text x="80" y="78" class="donut-n">${data.matched}</text><text x="80" y="98" class="donut-sub">of ${total} matched</text></svg><figcaption>${title}</figcaption></figure>`;
}

function chartTip(root){
 const tip=root.querySelector('.chart-tip');if(!tip)return;
 root.querySelectorAll('[data-tip]').forEach(seg=>{
  const show=e=>{const b=root.getBoundingClientRect(),p=e.clientX!==undefined&&e.type!=='focus'?e:seg.getBoundingClientRect();tip.textContent=seg.dataset.tip;tip.hidden=false;const x=(p.clientX??p.left+p.width/2)-b.left,y=(p.clientY??p.top)-b.top;tip.style.left=x+'px';tip.style.top=y+'px'};
  seg.addEventListener('mousemove',show);seg.addEventListener('focus',show);
  seg.addEventListener('mouseleave',()=>tip.hidden=true);seg.addEventListener('blur',()=>tip.hidden=true);
 });
}

// Proposed fix lifecycle: propose -> test -> approve, with edit, withdraw and revoke.
const RULE_DEFAULT={source_system:'SETTLEMENT_B',format_version:'2',prefix:PREFIX};
const sameScope=r=>!!r&&r.source_system===RULE_DEFAULT.source_system&&String(r.format_version??'')===RULE_DEFAULT.format_version&&r.prefix===RULE_DEFAULT.prefix;
const OPEN=['PROPOSED','TESTED_PASS','TESTED_FAIL'];
const STATUS_LABEL={PROPOSED:'Proposed · not tested',TESTED_PASS:'Tests passed · awaiting approval',TESTED_FAIL:'Tests failed',APPROVED:'Approved · matching enabled',SUPERSEDED:'Replaced by a newer version',WITHDRAWN:'Withdrawn',REVOKED:'Approval revoked',REJECTED:'Rejected'};
const statusChip=s=>`<span class="rule-status s-${String(s).toLowerCase()}">${escape(STATUS_LABEL[s]||s)}</span>`;
function scopeText(r){
 if(!r)return '';
 return `Remove one leading <code>${escape(r.prefix)}</code> from references · ${r.source_system?escape(SYS_NAME[r.source_system]||r.source_system)+' only':'<strong class="wide">every settlement system</strong>'} · ${r.format_version?'file format version '+escape(r.format_version)+' only':'<strong class="wide">every format version</strong>'}`;
}
function ruleForm(base,{editing,revising}){
 const opt=(vals,cur,any)=>vals.map(v=>`<option value="${v}" ${v===String(cur??'')?'selected':''}>${OPT_NAME[v]||v||any}</option>`).join('');
 const sample=returnCase?.type==='Prefix mismatch'?returnCase:prefixCases().find(c=>c.settlements.length===1);
 const record=sample?.settlements?.[0];
 const prefix=record?.reference?.endsWith(sample.l.reference)?record.reference.slice(0,-sample.l.reference.length):'';
 const suggested=suggestedDraft?.rule;
 const hintPrefix=suggested?.prefix||prefix;
 const hintSource=suggested?.source_system||record?.source_system;
 const hintVersion=suggested?.format_version||record?.format_version;
 return `<div class="rule-form">
  <div class="proposal-help"><strong>Suggested comparison change</strong><p>${sample&&record?`In ${escape(sample.id)}, the ledger reference is <code>${escape(sample.l.reference)}</code> and the settlement reference is <code>${escape(record.reference)}</code>. Compare them after ignoring one leading <code>${escape(hintPrefix||'prefix')}</code> on the settlement side.`:'Choose a prefix only when the case evidence shows that it appears at the start of a settlement reference.'}</p><p>Review the suggested scope below. Broader settings can affect unrelated records and must pass the test simulation before approval.</p></div>
  <div class="form-grid">
   <label>Prefix to ignore<input id="f-prefix" value="${escape(base.prefix||hintPrefix||'')}" placeholder="${escape(hintPrefix||'e.g. OCBC-')}" autocomplete="off"><small>Suggested: <code>${escape(hintPrefix||'Review case references')}</code>. Enter the exact leading characters, including the hyphen.</small></label>
   <label>Who sent the record<select id="f-source">${opt(['SETTLEMENT_B','SETTLEMENT_A',''],base.source_system,'Any source system')}</select><small>Suggested: ${escape(hintSource||'Check the settlement record')}. Use “Any” only if evidence supports every source.</small></label>
   <label>File format version<select id="f-version">${opt(['2','1',''],base.format_version,'Any format version')}</select><small>Suggested: ${escape(hintVersion||'Check the settlement record')}. Keep the fix limited to the affected export version.</small></label>
  </div>
  <label for="f-note">${editing||revising?'What changed and why':'Notes for the reviewer'}</label>
  <textarea id="f-note" placeholder="${editing||revising?'What did you change, and what evidence supports it?':'Example: Case references differ by one leading prefix; amounts, currency, account and date agree. Limit comparison to the affected source and format version.'}"></textarea><p class="field-help">Mention the supporting case or log and why this scope is appropriate. You can edit every field before registering the proposal.</p>
  <div class="actions"><button class="primary" id="save-proposal">${editing?'Save as new version':revising?'Propose revised version':'Register proposal'}</button>${editing||revising?'<button class="ghost" id="cancel-edit">Cancel</button>':''}</div>
  <p class="footer">${editing?'Saving withdraws the current version and registers your edit as a new version. It has to be tested and approved again.':revising?'The approved version stays in use until this revision is tested and approved.':'Amount, currency, account, date and uniqueness checks always apply, whatever the scope.'}</p>
 </div>`;
}
function readForm(){
 const prefix=document.querySelector('#f-prefix').value.trim(),source=document.querySelector('#f-source').value,version=document.querySelector('#f-version').value;
 const rule={id:RULE,reference_transform:'REMOVE_ONE_LEADING_LITERAL_PREFIX',prefix};
 if(source)rule.source_system=source;if(version)rule.format_version=version;
 return {rule,note:document.querySelector('#f-note').value.trim()};
}
function showSuggestedFix(c) {
 returnCase=c;returnView=view;selected=null;view='rules';render();
}
function reviewPreparedFix(c){
 suggestedDraft=null;
 showSuggestedFix(c);
}
async function openSuggestedFix(c=null){
 if(busy)return;
 const originalView=view,originalCase=selected?.id;
 try{
  const report=c?(await api('/cases/'+encodeURIComponent(c.id)+'/investigation')).investigation:(await api('/root-cause')).root_cause;
  if(view!==originalView||selected?.id!==originalCase)return;
  suggestedDraft=proposalDraft(report,cases,c?.id);
  if(!suggestedDraft){toast('No supported saved recommendation is available. Run an investigation explicitly, or enter a manual proposal.');}
  showSuggestedFix(c);
 }catch(e){toast(e.message);}
}
let challengeRequest=null,showChallenge=false;
function loadChallengeStory(){
 if(challengeStory)return Promise.resolve();
 if(challengeRequest)return challengeRequest;
 challengeError='';
 challengeRequest=api('/validation/rules/challenge-story').then(result=>{challengeStory=result;})
  .catch(e=>{challengeError=e.message;}).finally(()=>{challengeRequest=null;});
 return challengeRequest;
}
function rules(){
 const versions=ruleEntries.filter(r=>r.rule_id===RULE),entry=versions.at(-1);
 const live=versions.filter(r=>r.status==='APPROVED').at(-1);
 const open=entry&&OPEN.includes(entry.status);
 const report=latestTestReport&&entry&&latestTestReport.version===entry.version?latestTestReport.result:null;
 if(ruleEditing&&!(open||live))ruleEditing=false;
 const mode=ruleLoadError?'error':ruleEditing?(open?'edit':'revise'):open?'open':entry?.status==='APPROVED'?'approved':'new';
 let body='';
 if(mode==='error')body=`<p role="alert">Validation unavailable: ${escape(ruleLoadError)}</p>`;
 else if(mode==='new'||mode==='edit'||mode==='revise'){
  const base=mode==='new'?(entry?.rule||suggestedDraft?.rule||{prefix:'',source_system:'SETTLEMENT_B',format_version:'2'}):entry.rule;
  body=`<h2>${mode==='new'?(entry?'Propose a new version':'Review suggested fix'):mode==='edit'?`Edit version ${entry.version}`:`Revise approved version ${live.version}`}</h2>
  <p>${mode==='new'&&!entry?(suggestedDraft?'This editable draft uses your saved investigation and current case evidence. No new Qwen call was made. Review or edit it, then register, test and approve.':'Load a suggestion from a saved investigation, or enter a manual proposal. No Qwen call is made here.'):mode==='new'?`Version ${entry.version} was ${escape((STATUS_LABEL[entry.status]||entry.status).toLowerCase())}. Start from it and register a new version.`:'Change the scope below.'}</p>
  ${mode==='new'&&!entry?`<button id="load-suggestion">Use saved investigation</button>${suggestedDraft?`<p class="footer">${escape(suggestedDraft.evidence)}</p><p>${escape(suggestedDraft.summary)}</p>`:''}`:''}${ruleForm(base,{editing:mode==='edit',revising:mode==='revise'})}`;
 }else if(mode==='open'){
  body=`<div class="rule-head"><h2>Version ${entry.version}</h2>${statusChip(entry.status)}</div>
  <p class="scope-line">${scopeText(entry.rule)}</p>
  ${entry.evidence?`<p class="footer">Note: ${escape(entry.evidence)}</p>`:''}
  ${live?`<div class="notice">${icon('info')}<p>Version ${live.version} stays in use until this version is approved.</p></div>`:''}
  <div class="actions"><button id="test-rule" class="${entry.status==='PROPOSED'?'primary':''}">1. Test this fix</button><button id="edit-rule" class="ghost">Edit proposal</button><button id="withdraw-rule" class="ghost danger">Withdraw</button></div>
  <p class="footer">Testing and approval do not resolve cases. After approval, apply the fix from the desk.</p><div id="test-result" aria-live="polite">${report?renderTestReport(report,false):entry.status==='TESTED_FAIL'?'<div class="notice warn"><p>This version failed its tests. Edit the scope or withdraw it.</p></div>':''}</div>
  ${entry.status==='TESTED_PASS'?`<label for="rule-reason">Approval reason</label><textarea id="rule-reason" placeholder="Explain your approval after reviewing the tests"></textarea>
  <div class="actions"><button class="primary" id="approve-rule">2. Approve tested fix</button></div><p class="footer">Approval is recorded under a second person (the approver), not the person who proposed the fix.</p>`:''}`;
 }else{
  const usable=true;
  body=`<div class="rule-head"><h2>Version ${entry.version}</h2>${statusChip(entry.status)}</div>
  <p class="scope-line">${scopeText(entry.rule)}</p>
  <div class="notice ${usable?'ok':'warn'}">${icon(usable?'check':'alert')}<p>${usable?(prefixCases().some(c=>c.status!=='Resolved')?'Approved. Approval alone changes no payment. Next, use the Fix button on Today to check and match them.':'Approved, and every payment it covers has been fixed and checked.'):'This version is approved, but this prototype\'s matching engine only supports the original scope (OCBC- · SETTLEMENT_B · format version 2), so no cases will be matched with it.'}</p></div>
  ${report?renderTestReport(report,true):''}<div class="actions">${prefixCases().some(c=>c.status!=='Resolved'&&c.status!=='Escalated')?'<button class="primary" id="apply-from-desk">Go to Today to fix them</button>':''}<button id="revise-rule">Propose a revised version</button></div>
  <details class="revoke"><summary>Revoke approval</summary>
   <p>Matching stops using this fix. Cases already matched stay matched and keep their audit trail. To undo those too, use Reset demo in the queue.</p>
   <label for="revoke-reason">Why are you revoking it?</label><textarea id="revoke-reason" placeholder="e.g. The card payment company confirmed the prefix was a temporary export error"></textarea>
   <div class="actions"><button class="danger" id="revoke-rule">Revoke approval</button></div></details>`;
 }
 const history=ruleEvents.filter(e=>e.rule_id===RULE).slice().reverse();
 app.innerHTML=heading('Fixes','The fix for the shared cause: its evidence, its tests and who approved it.',
  `<button class="ghost" id="return-case">${icon('back')}${returnCase?'Back to '+escape(returnCase.id):'Back to All payments'}</button>`)+`
 <section class="panel"><h2>Why the fix is kept narrow</h2><p>Compare a fix with no limits against the narrow one, on the same trick cases. This only compares them: it approves nothing and changes no payment.</p><button id="challenge-story">Compare a wide fix with the narrow one</button>${showChallenge&&challengeError?`<p role="alert">${escape(challengeError)}</p>`:''}${showChallenge&&challengeStory?challengeStory.steps.map(step=>`<article class="test-summary-card"><h3>${step.step===1?'Broad fix: ignore prefix across sources and versions':'Scoped fix: card payment company, format version 2'}</h3><strong>${escape(step.verdict)}</strong><p>${escape(step.summary)}</p><ul>${step.report.results.filter(r=>!r.pass).map(r=>`<li>${escape(r.challenge_id)}: expected ${escape(r.expected)}, got ${escape(r.actual)}. ${escape(r.reason)}</li>`).join('')}</ul></article>`).join(''):''}</section>
 <section class="panel"><ol class="fix-workflow" aria-label="Fix workflow"><li><strong>1. Test</strong><span>See what it would match. No payment changes.</span></li><li><strong>2. Approve</strong><span>A manager gives permission. Payments stay open.</span></li><li><strong>3. Fix on Today</strong><span>Each payment is checked again, then matched.</span></li></ol>${body}
 <div class="notice"><p>Tests run on today's real records and clock. An approval stays until it is revoked or the demo is reset.</p></div>
 </section>
 ${versions.length?`<section class="panel"><h2>Version history</h2><div class="table-wrap"><table><thead><tr><th>Version</th><th>Scope</th><th>Status</th><th>Proposed by</th></tr></thead><tbody>${versions.slice().reverse().map(v=>`<tr><td class="mono">v${v.version}</td><td class="scope-cell">${scopeText(v.rule)}</td><td>${statusChip(v.status)}</td><td>${escape(actorText(v.proposed_by))}</td></tr>`).join('')}</tbody></table></div>
 ${history.length?`<details><summary>Decision log (${history.length})</summary><ol class="timeline">${history.map(e=>`<li><small>${escape(String(e.at).slice(11,16))} · ${escape(actorText(e.actor))} · v${e.version} ${escape(e.action)}</small>${escape(e.detail||'')}</li>`).join('')}</ol></details>`:''}</section>`:''}`;
 const on=(id,fn)=>document.querySelector(id)?.addEventListener('click',fn);
 on('#challenge-story',async()=>{showChallenge=true;if(!challengeStory)await loadChallengeStory();if(view==='rules'&&!selected&&!busy)render();});
 on('#load-suggestion',()=>openSuggestedFix(returnCase));
 on('#save-proposal',()=>{
  const {rule,note}=readForm();if(!rule.prefix)return toast('Enter the prefix to ignore.');
  if((mode==='edit'||mode==='revise')&&!note)return toast('Say what changed and why.');
  const draftEvidence=suggestedDraft?.evidence;const agent=false;
  act(async()=>{
   if(mode==='edit')await api('/validation/rules/'+RULE+'/withdraw',{actor:'DEMO-ANALYST',reason:'Replaced by an edited version: '+note});
   await api('/validation/rules/propose',{rule,actor:agent?'ROOTSHIFT-AGENT':'DEMO-ANALYST',evidence:[draftEvidence,note||'Reviewer registered the proposed comparison scope.'].filter(Boolean).join(' Reviewer notes: ')});
   ruleEditing=false;latestTestReport=null;
  },mode==='edit'?'Edit saved as a new version. Run the tests again.':'Proposal registered. Run the tests before approving.');
 });
 on('#apply-from-desk',()=>{
  selected=null;returnCase=null;returnView=null;view='desk';render();
  document.querySelector('#fix-card')?.scrollIntoView({block:'start'});
  document.querySelector('#fix-apply')?.focus({preventScroll:true});
 });
 on('#cancel-edit',()=>{ruleEditing=false;render()});
 on('#edit-rule',()=>{ruleEditing=true;render()});
 on('#revise-rule',()=>{ruleEditing=true;render()});
 on('#withdraw-rule',e=>{
  const b=e.currentTarget;if(!b.classList.contains('confirm')){b.classList.add('confirm');b.textContent='Click again to withdraw';return;}
  act(()=>api('/validation/rules/'+RULE+'/withdraw',{actor:'DEMO-ANALYST',reason:'Withdrawn by analyst'}),'Proposal withdrawn. You can register a new version.');
 });
 on('#test-rule',async()=>{
  act(()=>api('/validation/rules/'+RULE+'/test',{}),'Test report updated. No payment records changed.');
 });
 on('#approve-rule',()=>{const reason=document.querySelector('#rule-reason').value.trim();if(!reason)return toast('Enter an approval reason.');act(()=>api('/validation/rules/'+RULE+'/approve',{approver:'DEMO-APPROVER',reason}),'Fix approved. Apply it to eligible cases from the desk.');});
 on('#revoke-rule',()=>{const reason=document.querySelector('#revoke-reason').value.trim();if(!reason)return toast('Enter a reason for revoking.');act(()=>api('/validation/rules/'+RULE+'/revoke',{reviewer:'DEMO-APPROVER',reason}),'Approval revoked. New matches will no longer use this fix.');});
 on('#return-case',()=>{selected=returnCase?cases.find(c=>c.id===returnCase.id):null;view=selected&&returnView?returnView:'queue';returnCase=null;returnView=null;render();});
}

// ---------- Shared: who did what (from the backend audit trail) ----------
// People act as DEMO-*; ROOTSHIFT-AI/ROOTSHIFT-AGENT is the AI; everything else is the system.
const actorKind=a=>/^DEMO-/i.test(a||'')?'person':/^ROOTSHIFT-(AI|AGENT)/i.test(a||'')?'ai':'system';
const KIND_LABEL={person:'Person',ai:'AI (advisory)',system:'Automatic'};
const toMin=t=>{const m=/(\d{1,2}):(\d{2})/.exec(String(t||''));return m?+m[1]*60+ +m[2]:null};
const EVENT_LABEL={ORCHESTRATOR_ROUTED:'Lead agent routed',MATCH_RECALLED:'Match put under review',RECALL_UPHELD:'Report upheld',MATCH_UNDONE:'Match undone',RECALL_OVERRULED:'Report overruled',RECALL_RELEASED:'Released from review',RECALL_CONFIRMED:'Match confirmed after review',PREVENTED_BY_EARLY_APPROVAL:'Matched under a fix approved before the run',CASE_CREATED:'Case created',AUTOMATIC_RESOLUTION:'Records linked',VERIFICATION_PASSED:'Verification passed',VERIFICATION_FAILED:'Verification failed',MATCH_READY:'Match ready for manual confirmation',RECHECK_STARTED:'Recheck run',DEADLINE_EXCEEDED:'Settlement deadline passed',HUMAN_REVIEW:'Reviewer decision',AI_INVESTIGATION:'AI investigation',KNOWN_FIX_APPLIED:'Known fix applied automatically',KNOWN_FIX_BLOCKED:'Known fix blocked',ESCALATED:'Escalated',PROPOSED:'Fix proposed',TESTED_PASS:'Fix tests passed',TESTED_FAIL:'Fix tests failed',APPROVED:'Fix approved',REVOKED:'Approval revoked',WITHDRAWN:'Proposal withdrawn',SUPERSEDED:'Fix replaced',REJECTED:'Fix rejected',BASELINE_REGISTERED:'Baseline rule'};
const plainAudit=t=>String(t??'').replace(/\bESCALATE: /g,'Sent for review. ').replace(/\bKEEP_OPEN: /g,'Kept open. ').replace(/\bneeds_other\b/g,'needs another agent').replace(/\bnot_mine\b/g,'not mine').replace(/\bOrchestrator\b/g,'Lead agent').replace(/\bSettlement B\b/g,'the card payment company').replace(/\bSettlement A\b/g,'the bank transfer company');
const evLabel=t=>EVENT_LABEL[t]||String(t||'Event').replaceAll('_',' ').toLowerCase().replace(/^./,c=>c.toUpperCase());
function allEvents(){
 const caseEvents=cases.flatMap(c=>c.events.map((e,i)=>({time:e.time,actor:e.actor,type:e.type,text:plainAudit(e.text),case:c.id,caseType:c.type,order:i})));
 const rule=ruleEvents.filter(e=>e.actor!=='SYSTEM').map((e,i)=>({time:String(e.at).slice(11,16),actor:e.actor,type:e.action,text:`${RULE} v${e.version}${e.detail?': '+e.detail:''}`,case:null,caseType:'Proposed fix',order:1000+i}));
 return [...caseEvents,...rule];
}
const batchOf=e=>e.type==='AUTOMATIC_RESOLUTION'&&/ Batch ([A-Za-z0-9-]+)\./.exec(e.text||'')?.[1];
// Per-case timing and effort, measured from its audit events (demo clock).
function caseStats(c){
 const created=c.events.find(e=>e.type==='CASE_CREATED');
 const verified=[...c.events].reverse().find(e=>e.type==='VERIFICATION_PASSED');
 const link=[...c.events].reverse().find(e=>e.type==='AUTOMATIC_RESOLUTION');
 // A batched Apply fix click is one action shared by many cases; it is counted once in metrics().
 const human=c.events.filter(e=>actorKind(e.actor)==='person'&&!batchOf(e)).length;
 const minutes=c.status==='Resolved'&&created&&verified?toMin(verified.time)-toMin(created.time):null;
 return {human,minutes,byPerson:c.status==='Resolved'&&!!link&&actorKind(link.actor)==='person',auto:c.status==='Resolved'&&!!link&&actorKind(link.actor)!=='person'};
}
const avg=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null;
const fmtMin=m=>m==null?'—':m<1?'under 1 min':`${Math.round(m)} min`;

// ---------- Performance (Process Owner) ----------
function metrics(){
 const stage=c=>underReview(c.id)?'review':c.status==='Resolved'?'matched':c.status==='Pending'?'waiting':c.status==='Escalated'?'review':'action';
 const stats=cases.map(c=>({c,...caseStats(c),stage:stage(c)}));
 const tally=list=>list.reduce((n,x)=>(n[x.stage]++,n),{matched:0,action:0,waiting:0,review:0});
 const now=tally(stats);
 const resolved=stats.filter(x=>x.stage==='matched');
 const auto=resolved.filter(x=>x.auto);
 const ruleHuman=ruleEvents.filter(e=>actorKind(e.actor)==='person').length;
 const batches=new Set(cases.flatMap(c=>c.events.filter(e=>actorKind(e.actor)==='person').map(batchOf).filter(Boolean)));
 const caseActions=stats.reduce((t,x)=>t+x.human,0);
 const humanActions=caseActions+ruleHuman+batches.size;
 const acc=backendMetrics.verified_auto_resolution_accuracy||{};
 const times=resolved.map(x=>x.minutes).filter(m=>m!=null);
 const tile=(value,label,sub)=>`<div class="kpi"><div class="kpi-value">${value}</div><div class="kpi-label">${label}</div><p>${sub}</p></div>`;
 const problems=new Map();
 for(const stat of stats){const key=resultProblem(stat.c);if(!problems.has(key))problems.set(key,[]);problems.get(key).push(stat);}
 const types=Object.keys(RESULT_PROBLEMS).filter(key=>problems.has(key));
 const prevented=cases.filter(c=>c.events.some(e=>e.type==='PREVENTED_BY_EARLY_APPROVAL')).length;
 const reviewed=stats.filter(x=>underReview(x.c.id)).length;
 const statusCards=[
  ['action','Needs a decision','Someone still needs to act on these.'],
  ['waiting','Waiting for a record','The matching record hasn’t arrived yet.'],
  ['review','With a reviewer',reviewed?`${reviewed} ${reviewed===1?'match is':'matches are'} under review following a recall.`:'These were sent to someone to check.'],
  ['matched','Matched','ROOTSHIFT linked and checked both records.']
 ];
 const statusCell=(stage,count)=>`<td class="num"><span class="result-count ${count===0?'result-count--zero':stage==='action'?'result-count--action':'result-count--active'}">${count}</span></td>`;
 const row=t=>{const list=problems.get(t),problem=RESULT_PROBLEMS[t],n=tally(list);
  return `<tr><th scope="row" class="result-problem"><div class="result-problem-name"><span class="swatch k-${problemColor(t)}" aria-hidden="true"></span><span>${problem.label}</span></div><p>${problem.detail}</p></th><td class="num result-total">${list.length}</td>${statusCards.map(([stage])=>statusCell(stage,n[stage])).join('')}</tr>`};
 const total=backendMetrics.total_ledger_transactions;
 const totalText=Number.isFinite(total)?`Of ${total} payments in this batch, `:'In this batch, ';
 const mainSummary=cases.length?`${totalText}${cases.length} needed a closer look. Here’s where those payments are now.`:'No payment problems have been recorded in this run yet.';
 app.innerHTML=heading('Results','See what happened to payments that needed a closer look.')+dayBanner()
 +`<section class="panel results-overview" aria-labelledby="results-status-title"><h2 id="results-status-title">Where things stand</h2>
  <p>${mainSummary}</p>
  <dl class="results-status-grid">${statusCards.map(([key,label,detail])=>`<div class="results-status results-status--${key}"><dt>${label}</dt><dd><strong>${now[key]}</strong><span>${detail}</span></dd></div>`).join('')}</dl>
 </section>
 <section class="panel results-breakdown"><div class="panel-head"><h2>What went wrong?</h2><p>One row for each kind of problem.</p></div>
 ${types.length?`<div class="table-wrap" role="region" aria-label="Results by kind of problem" tabindex="0"><table><thead><tr><th scope="col">Problem</th><th scope="col" class="num">Total</th>${statusCards.map(([,label])=>`<th scope="col" class="num">${label}</th>`).join('')}</tr></thead><tbody>${types.map(row).join('')}</tbody></table></div>`:'<p>No problems to break down yet.</p>'}
 <p class="footer">Payments with different amounts are reviewed by a person, even if their references can be matched.${prevented?` The ${prevented} payments fixed before they reached the queue still have case records for audit.`:''}</p></section>
 <details class="panel results-details"><summary>See matching and audit metrics</summary>
  <div class="kpis" aria-label="Audit metrics">
  ${tile(auto.length,'Matched automatically','The system linked these records without an individual confirmation.')}
  ${tile(humanActions,'Actions taken by people',`${caseActions} on individual cases, ${ruleHuman} on the proposed fix, and ${batches.size} batch ${batches.size===1?'action':'actions'}.`)}
  ${tile(fmtMin(avg(times)),'Average time to match',`Measured on the demo clock for ${times.length} verified ${times.length===1?'case':'cases'}.`)}
  ${tile(acc.denominator?`${Math.min(acc.numerator,acc.denominator)}<span class="of">/ ${acc.denominator}</span>`:'—','Matches that passed re-check',acc.denominator?'Every new match is checked again. A failed check keeps the case open.':'No matches have been checked yet.')}
  </div>
 </details>
 <section class="panel"><h2>Refresh or start over</h2><p>Refresh reloads the latest saved results. Reset demo restores every case, the clock and rule approvals to 09:00.</p><div class="actions"><button id="reset">Refresh from backend</button><button id="reset-demo" class="ghost">${icon('reset')}Reset demo</button><button class="ghost" id="to-audit">View audit trail</button></div></section>`;
 document.querySelector('#reset').onclick=()=>act(async()=>{},'Latest backend state loaded.');
 document.querySelector('#reset-demo').onclick=e=>resetDemo(e.currentTarget);
 document.querySelector('#to-audit').onclick=()=>{view='audit';render()};
}

// ---------- Audit trail (Administrator) ----------
let auditQuery='',auditKind='all',auditType='all',auditPage=1;
const AUDIT_PAGE=25;
function auditView(){
 const ev=allEvents();
 const typeOpts=[...new Set(ev.map(e=>e.type))].sort((a,b)=>evLabel(a).localeCompare(evLabel(b)));
 app.innerHTML=heading('Audit trail','Every recorded action across all cases and the proposed fix: who did it, when, and the outcome.')
 +`<section class="panel"><div class="toolbar"><input id="a-search" type="search" aria-label="Search the audit trail" placeholder="Search case, actor or details" value="${escape(auditQuery)}">
 <select id="a-kind" aria-label="Filter by who acted">${[['all','Everyone'],['person','People'],['system','Automatic'],['ai','AI (advisory)']].map(([v,l])=>`<option value="${v}" ${v===auditKind?'selected':''}>${l}</option>`).join('')}</select>
 <select id="a-type" aria-label="Filter by action"><option value="all">All actions</option>${typeOpts.map(t=>`<option value="${escape(t)}" ${t===auditType?'selected':''}>${escape(evLabel(t))}</option>`).join('')}</select>
 <span class="spacer"></span><span id="a-count" class="footer" style="margin:0"></span></div>
 <div class="table-wrap"><table class="audit"><thead><tr><th>Time</th><th>Case</th><th>Action</th><th>By</th><th>Details</th></tr></thead><tbody id="a-rows"></tbody></table></div><nav class="pager" id="a-pager" aria-label="Audit pages"></nav>
 <p class="footer">Times use the demo clock. AI entries are advisory: the AI never changes a case.</p></section>`;
 auditRows();
 document.querySelector('#a-search').oninput=e=>{auditQuery=e.target.value;auditPage=1;auditRows()};
 document.querySelector('#a-kind').onchange=e=>{auditKind=e.target.value;auditPage=1;auditRows()};
 document.querySelector('#a-type').onchange=e=>{auditType=e.target.value;auditPage=1;auditRows()};
}
function auditRows(){
 const q=auditQuery.toLowerCase();
 const list=allEvents().filter(e=>(auditKind==='all'||actorKind(e.actor)===auditKind)&&(auditType==='all'||e.type===auditType)&&[e.case,e.actor,e.text,evLabel(e.type)].join(' ').toLowerCase().includes(q))
  .sort((a,b)=>(toMin(b.time)??0)-(toMin(a.time)??0)||String(b.case).localeCompare(String(a.case))||b.order-a.order);
 const pages=Math.max(1,Math.ceil(list.length/AUDIT_PAGE));auditPage=Math.min(Math.max(auditPage,1),pages);
 const start=(auditPage-1)*AUDIT_PAGE,shown=list.slice(start,start+AUDIT_PAGE);
 document.querySelector('#a-rows').innerHTML=shown.map(e=>{const k=actorKind(e.actor);return `<tr><td class="mono">${escape(e.time)}</td><td>${e.case?`<button class="case-link" data-case="${e.case}">${e.case}</button>`:'<span class="sub-ref">Proposed fix</span>'}</td><td>${escape(evLabel(e.type))}</td><td><span class="who who-${k}">${KIND_LABEL[k]}</span><span class="sub-ref">${escape(actorText(e.actor))}</span></td><td class="details">${escape(e.text)}</td></tr>`}).join('')||'<tr><td colspan="5" class="empty">No actions match these filters.</td></tr>';
 document.querySelector('#a-count').textContent=list.length?`Showing ${start+1}–${start+shown.length} of ${list.length} actions`:'0 actions';
 const pager=document.querySelector('#a-pager');
 pager.innerHTML=pages<2?'':`<button data-page="${auditPage-1}" ${auditPage===1?'disabled':''}>Previous</button><span class="pages">${Array.from({length:pages},(_,i)=>`<button data-page="${i+1}" class="${i+1===auditPage?'current':''}" aria-label="Page ${i+1}">${i+1}</button>`).join('')}</span><button data-page="${auditPage+1}" ${auditPage===pages?'disabled':''}>Next</button>`;
 pager.querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>{auditPage=Number(b.dataset.page);auditRows()});
 document.querySelectorAll('#a-rows [data-case]').forEach(b=>b.onclick=()=>{selected=cases.find(c=>c.id===b.dataset.case);render()});
}

// ---------- Empty database ----------
function emptyState(){
 app.innerHTML=`<section class="panel empty-db"><h1>The database is empty</h1><p>There are no transactions to reconcile yet. Load the synthetic demo data to start: 204 ledger transactions, their settlement records and processing logs.</p><div class="actions"><button class="primary" id="load-demo">${icon('layers')}Load the demo data</button></div><p class="footer">This is the same as Reset demo: the clock starts at 09:00 and every case is new.</p></section>`;
 document.querySelector('#load-demo').onclick=()=>act(async()=>{await api('/demo/reset',{});view='desk';},'Demo data loaded.',{prepare:true});
}

async function init(){
 document.querySelector('.demo').textContent='Connecting…';
 app.innerHTML='<section class="panel"><p role="status">Loading saved cases from the backend…</p></section>';
 try{await refreshData(true);restoreUi();render();loadChallengeStory();}
 catch(e){document.querySelector('.demo').textContent='Backend offline';app.innerHTML=`<section class="panel"><h1>Backend unavailable</h1><p>${escape(e.message)}</p><p>Run <code>npm start</code> inside the backend folder, then retry. The website expects http://localhost:3000.</p><button id="retry">Retry connection</button></section>`;document.querySelector('#retry').onclick=init;}
}
document.querySelectorAll('.topbar [data-view]').forEach(b=>b.onclick=()=>{view=b.dataset.view;selected=null;returnCase=null;returnView=null;ruleEditing=false;document.querySelector('#nav-more').open=false;render()});document.querySelector('.brand').onclick=e=>{e.preventDefault();view='desk';selected=null;returnCase=null;returnView=null;ruleEditing=false;document.querySelector('#nav-more').open=false;render()};init();

document.querySelector('#nav-auto').addEventListener('change',event=>{
 autoInvestigate=event.target.checked;
 if(autoInvestigate&&selected&&investigations[selected.id]?.state==='idle')delete investigations[selected.id];
 render();
});
document.addEventListener('click',event=>{const menu=document.querySelector('#nav-more');if(!menu.contains(event.target))menu.open=false;});
document.addEventListener('keydown',event=>{if(event.key==='Escape'){const menu=document.querySelector('#nav-more');if(menu.open){menu.open=false;menu.querySelector('summary').focus();}}});
