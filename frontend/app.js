import {mountEvaluation} from './ai-evaluation.mjs';
import {proposalDraft} from './proposal-draft.mjs';
import {renderTestReport,renderCaseDistribution} from './report-view.mjs';
import {createApi,loadWorkspace} from './api.mjs';
import {readCaseInvestigation} from './case-investigation.mjs';
import {fields,normalise,candidates,classify,canLink} from './engine.mjs';
import {dataSourcesUsed} from './data-sources.mjs';
const app=document.querySelector('#app');
const escape=s=>String(s??'—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=l=>new Intl.NumberFormat('en-SG',{style:'currency',currency:l.currency}).format(l.amount_minor/100);
let ledger=[],settlements=[],logs=[],cases=[],links={},approved=false,view='desk',selected=null,query='',filter='All statuses',type='All types',clock='09:00',arrived=false,page=1;
const PAGE_SIZE=10;
const audit=[];
const api=createApi();
let backendMetrics={},ruleEntries=[],ruleEvents=[],busy=false,ruleLoadError='',ruleEditing=false;
async function refreshData(){
 const oldState=JSON.stringify(cases.map(c=>[c.id,c.status,c.raw.related_settlements,c.raw.controls,c.raw.reviewer]));
 const oldClock=clock;
 const state=await loadWorkspace(api);
 cases=state.cases;backendMetrics=state.metrics;clock=state.metrics.simulation_time;arrived=clock!=='09:00';
 const newState=JSON.stringify(cases.map(c=>[c.id,c.status,c.raw.related_settlements,c.raw.controls,c.raw.reviewer]));
 if(oldState!==newState||oldClock!==clock){for(const k in investigations)if(!investigations[k].active)delete investigations[k];}
 ledger=cases.map(c=>c.l);settlements=[...new Map(cases.flatMap(c=>c.settlements).map(s=>[s.settlement_id,s])).values()];
 logs=cases.flatMap(c=>(c.raw.evidence?.processing_logs||[]).map(l=>({...l,event_id:l.id,timestamp:l.event_time,reference:c.l.reference})));
 audit.splice(0,audit.length,...cases.flatMap(c=>c.events));
 try{run=await api('/orchestrator/run');}catch(_){run=null;}
 try{morning=await api('/forecast');}catch(_){morning=null;}
 try{[ruleEntries,ruleEvents]=await Promise.all([api('/validation/rules'),api('/validation/rules/events')]);ruleLoadError='';}catch(e){ruleEntries=[];ruleEvents=[];ruleLoadError=e.message;}
 // The backend registry and execution controls are authoritative.
 approved=ruleEntries.some(r=>r.rule_id===RULE&&r.status==='APPROVED');
 if(selected)selected=cases.find(c=>c.id===selected.id)||null;
 suggestedDraft=null;
}
async function act(operation,message){
 if(busy)return;busy=true;document.querySelectorAll('#app button').forEach(b=>b.disabled=true);
 try{await operation();await refreshData();render();toast(message);}
 catch(e){try{await refreshData();render();}catch(_){}toast(e.message);}
 finally{busy=false;render();}
}
function readyToResolve(c){return c.status!=='Resolved'&&c.raw.controls?.automatic_resolution_allowed&&(c.type!=='Prefix mismatch'||approved);}

let returnCase=null;
let suggestedDraft=null;
// AI investigation per case: {state:'loading'|'done'|'error', data, error}. Advisory only.
const investigations={};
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
function paint(id){if(!busy&&(selected?.id===id||(!selected&&view==='desk')))render();}
function aiPanel(c){
 const inv=investigations[c.id]||{state:'idle'};
 // Reuse the morning run's explanation instead of asking for it again, unless it is out of date.
 const fromRun=!isOverdueLate(c)&&runCase(c.id)?.ai_explanation;
 if((inv.state==='idle'||inv.state==='checking')&&fromRun)return `<p class="ai-text">${escape(fromRun)}</p><div class="ai-meta"><span class="badge plain ai-note">From the morning run</span><span>Advisory only: ROOTSHIFT's checks decide what can be done.</span><button class="ghost" id="ai-rerun" ${inv.state==='checking'?'disabled':''}>Ask Qwen again</button></div>${orchestrationPanel(runCase(c.id))}`;
 if(inv.state==='idle'||inv.state==='checking')return `<p>${escape(explanation(c))}</p><p class="footer">Qwen is optional. Run an investigation for an advisory explanation.</p><button id="ai-rerun" ${inv.state==='checking'?'disabled':''}>Ask Qwen to investigate</button>${orchestrationPanel(runCase(c.id))}`;
 const previous=inv.data?`<p class="footer">Previous saved explanation: ${escape(inv.data.ai_report?.ai_enabled?inv.data.ai_report.ai_explanation:inv.data.explanation)}</p>`:'';
 if(inv.state==='loading')return `<div class="ai-box loading" role="status"><span class="spinner" aria-hidden="true"></span><p>ROOTSHIFT AI is investigating in the background. You can leave this case and come back.</p></div><p class="footer">Rule-based summary while you wait: ${escape(explanation(c))}</p>${previous}`;
 if(inv.state==='error')return `<p>${escape(explanation(c))}</p><div class="notice warn">${icon('alert')}<p><strong>AI investigation unavailable.</strong> ${escape(inv.error||'Please try again.')}</p></div>${previous}<span class="badge plain ai-note">Rule-based explanation</span> <button class="ghost" id="ai-rerun">Retry AI investigation</button>`;
 const d=inv.data,r=d.ai_report||{},live=r.ai_enabled===true;
 const text=live?r.ai_explanation:(d.explanation||explanation(c));
 const missing=[...new Set([...asList(live?r.missing_information:null),...asList(d.missing_information)])];
 const risks=asList(r.risk_notes);
 return `<p class="ai-text">${escape(text)}</p>
 <dl class="ai-facts">
  <div><dt>Likely cause</dt><dd>${escape(live&&r.likely_root_cause?r.likely_root_cause:String(d.root_cause||'').replaceAll('_',' ').toLowerCase())}</dd></div>
  <div><dt>Suggested next step</dt><dd>${escape(ACTION_LABEL[d.proposed_action]||d.proposed_action)}</dd></div>
 </dl>
 ${asList(d.evidence_used).length||missing.length||risks.length?`<details class="ai-more"><summary>Full analysis</summary>`:''}
 ${asList(d.evidence_used).length?`<h3>Evidence used</h3><ul class="ai-list">${asList(d.evidence_used).map(x=>`<li>${escape(x)}</li>`).join('')}</ul>`:''}
 ${missing.length?`<h3>Missing information</h3><ul class="ai-list">${missing.map(x=>`<li>${escape(x)}</li>`).join('')}</ul>`:''}
 ${risks.length?`<h3>Risk notes</h3><ul class="ai-list">${risks.map(x=>`<li>${escape(x)}</li>`).join('')}</ul>`:''}
 ${asList(d.evidence_used).length||missing.length||risks.length?'</details>':''}
 <div class="ai-meta"><span class="badge plain ai-note ${live?'live':''}">${live?'Explained by AI (Qwen)':'Standard explanation'}</span><span>Advisory only: ROOTSHIFT's checks decide what can be done.</span>${d.saved_at?`<span>Saved ${escape(d.saved_at)} SGT</span>`:''}<button class="ghost" id="ai-rerun">Re-run investigation</button></div>
 ${!live&&r.limitations?`<p class="footer">${escape(r.limitations)}</p>`:''}${orchestrationPanel(d.orchestration)}`;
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
 const answer=exchange&&!inFlight&&!error?`
 <div class="desk-turn"><strong>Mei Ling</strong><p>${escape(exchange.question)}</p></div>
 <div class="desk-turn reply"><strong>ROOTSHIFT Orchestrator</strong><p>${escape(exchange.answer)}</p></div>
 <div class="desk-provenance">
  <span class="badge plain">${tool?.status==='read'?'MCP evidence read':'Backend evidence fallback'}</span>
  <span>${tool?.status==='read'?`<code>${escape(tool.tool)}</code> · ${tool.candidate_count} settlement candidate(s)`:'MCP unavailable. Used the backend case evidence.'}</span>
 </div>
 <p class="footer">${consulted.length?`Consulted ${escape(consulted.join(' and '))}. `:''}${escape(MODE_TEXT[orchestration?.mode]||'')}.</p>
 ${orchestrationPanel(orchestration)}`:'';
 return `<section class="panel desk-conversation" aria-labelledby="desk-conversation-title">
 <div class="panel-head"><h2 id="desk-conversation-title">Ask ROOTSHIFT</h2><p>Ask the orchestrator what you can do with this case.</p></div>
 <div aria-live="polite">${inFlight?`<div class="desk-turn"><strong>Mei Ling</strong><p>${escape(question)}</p></div><p role="status">The orchestrator is checking the evidence and consulting specialists.</p>`:answer}
 ${error?`<p role="alert">${escape(inv.error||'The orchestrator could not answer. Try again.')}</p>`:''}</div>
 <button class="ghost desk-ask" id="desk-ask" ${inv.active?'disabled':''}>${exchange&&!error?'Ask again':escape(question)}</button>
 <p class="footer">Read-only advice. Asking does not change the case or match any records.</p></section>`;
}
function orchestrationPanel(o){
 return o?`<details class="ai-more"><summary>Show reasoning: how the agents handled it</summary>${reasoning(o)}</details>`:'';
}
// The agent's prepared decision for a person: accept in one click, or edit it under Human review options.
function decisionCard(c){
 const d=investigations[c.id]?.data?.orchestration?.decision_draft||runCase(c.id)?.decision_draft;
 if(!d||c.raw.reviewer?.decision||c.status==='Resolved'||c.status==='Escalated')return '';
 return `<div class="decision-card"><h3>Recommendation</h3><p>The agents recommend <strong>${escape(DECISION_LABEL[d.recommended_decision]||d.recommended_decision)}</strong>. ${escape(d.reason||'')}</p>
 ${d.draft_query?`<details><summary>Draft query to the settlement team</summary><p class="draft">${escape(d.draft_query)}</p></details>`:''}
 <div class="actions"><button class="primary" id="accept-draft">Accept recommendation</button><span class="footer">Or record a different decision below.</span></div></div>`;
}
let latestTestReport=null;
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
const CHART=[['matched','Matched'],['delayed','Delayed settlement'],['prefix','Prefix mismatch'],['amount','Amount mismatch'],['ambiguous','Ambiguous match'],['unmatched','Unmatched transaction']];
const LABELS={reference:'Reference',amount_minor:'Amount',currency:'Currency',account_token:'Account',business_date:'Business date',direction:'Direction'};

function toast(text){const el=document.querySelector('#toast');el.textContent=text;el.classList.remove('show');void el.offsetWidth;el.classList.add('show');clearTimeout(toast.t);toast.t=setTimeout(()=>el.classList.remove('show'),4000)}
function event(c,text){c.events.push({time:clock,text});audit.push({case:c.id,time:clock,text})}
// ---------- Plain-English labels (display only; backend values are unchanged) ----------
const STATUS_TEXT={New:'Needs action',Pending:'Waiting for data','Ready for review':'Ready to confirm',Escalated:'With a reviewer',Resolved:'Done'};
const SYS_NAME={SETTLEMENT_A:'Settlement system A',SETTLEMENT_B:'Settlement system B'};
const OPT_NAME={...SYS_NAME,'1':'Version 1 (old format)','2':'Version 2 (new format)'};
const ACTOR_NAME={'ROOTSHIFT-AUTO':'Automatic (known fix)','DEMO-ANALYST':'Analyst','DEMO-APPROVER':'Approver','DEMO-REVIEWER':'Reviewer',SYSTEM:'System',ROOTSHIFT_RECHECK:'Automatic recheck','ROOTSHIFT-AGENT':'ROOTSHIFT AI',VALIDATION:'Test runner'};
const actorText=a=>ACTOR_NAME[a]||({'ROOTSHIFT-AI (Qwen)':'AI (Qwen)','ROOTSHIFT-AI (rules)':'Rule-based investigation'}[a]??a);
const advanceLabel=()=>clock==='09:00'?'Advance clock to 09:15':'Advance clock to 10:00';

// ---------- Orchestrator desk: Mei Ling's morning run ----------
// The orchestrator holds the whole batch and calls only the specialists a case needs.
// Agents only read and suggest; outcomes come from the backend's own case state.
let run=null,runBusy=false,deskTab='needs',fixReport=null;
const openWhy=new Set();
const AGENTS={
 orchestrator:{name:'Orchestrator',role:'Holds the whole batch, calls only the specialists each case needs, and reports back to you.'},
 reference:{name:'Reference agent',role:'Finds why references differ and suggests one narrow fix.'},
 late_payment:{name:'Late-payment agent',role:'Rechecks late records until the 10:00 deadline.'},
 amount:{name:'Amount agent',role:'Explains amount gaps and drafts a query. Never changes an amount.'},
 missing_or_duplicate:{name:'Missing or duplicate agent',role:'Lays out the evidence when a record is missing or several could match.'},
 person:{name:'Mei Ling',role:'Decides: approves fixes and every high-risk case.'},
};
const agentName=k=>AGENTS[k]?.name||k;
const STEP_TEXT={inspect_reference:'Compared the two references',inspect_amount:'Compared the two amounts',inspect_arrival:'Checked whether the record has arrived',inspect_candidates:'Searched both files for possible matches',look_up_records:'Looked up both records',read_export_logs:'Read the export logs',check_arrivals:'Checked arrivals',read_processing_logs:'Read the processing logs',read_fee_schedule:'Read the fee schedule',draft_query:'Drafted a query',search_both_files:'Searched both files',read_past_decisions:'Read past decisions'};
const RETURN_TEXT={done:'Done',not_mine:'Not mine',needs_other:'Needs another agent'};
const OUTCOME={matched:['Matched automatically','The fixed rules matched these. No one was involved.'],known_fix:['Fixed by an approved rule','Cleared by a fix a manager signed off once.'],waiting:['Waiting for a record','Rechecked by the Late-payment agent until 10:00.'],needs_person:['Needs Mei Ling','A person decides. The agents prepared the evidence.']};
const MODE_TEXT={'qwen-agent':'Investigated by Qwen-Agent (Qwen through Alibaba Cloud)','qwen-route':'Qwen orchestrator picked the specialists; their findings come from the evidence rules','rule-based':'Routed by fixed rules · Qwen not used','partial-fallback':'Qwen did not finish · rule-based result shown',unavailable:'The agents could not look at this case'};
const runCase=id=>run?.cases?.find(x=>x.case_id===id);

// Hand-offs with arrows both ways, the tool steps, and Instructions kept apart from Knowledge.
function reasoning(o){
 if(!o)return '';
 const hs=o.handoffs||[],trace=o.trace||[];
 const flow=hs.map(h=>{const dir=h.to==='orchestrator'?'back':h.to==='person'?'person':'out';
  const status=dir==='back'&&h.status?`<span class="ho-status s-${escape(h.status)}">${escape(h.status==='needs_other'&&h.next_specialist?'Needs the '+agentName(h.next_specialist):RETURN_TEXT[h.status]||h.status)}</span>`:'';
  return `<li class="ho ${dir}"><span class="ho-path"><b>${escape(agentName(h.from))}</b>${icon('arrow')}<b>${escape(agentName(h.to))}</b>${dir==='back'?'<span class="ho-tag">reports back</span>':''}${status}</span><span class="ho-msg">${escape(h.message)}</span>${h.review?`<span class="ho-review ${h.review.verdict==='accepted'?'ok':'bad'}">${icon(h.review.verdict==='accepted'?'check':'alert')}<b>Orchestrator ${h.review.verdict==='accepted'?'accepted the report':'rejected the report'}.</b> ${escape(h.review.reason)}</span>`:''}</li>`;}).join('');
 const steps=trace.map(t=>`<li><b>${escape(agentName(t.agent))}</b> · ${escape(STEP_TEXT[t.step]||String(t.step).replaceAll('_',' '))}<span>${escape(String(t.saw||'').slice(0,220))}</span></li>`).join('');
 const srcs=dataSourcesUsed(trace,o.knowledge).map(s=>`<li><b>${escape(s.label)}</b><span>${escape(s.detail)}</span><em>${escape(s.by)} ${escape(s.readBy.map(agentName).join(', '))}${s.lookups>1?` · ${s.lookups} lookups`:''}</em></li>`).join('');
 const ins=Object.entries(o.instructions||{}).map(([,i])=>`<div class="ik-item"><b>${escape(i.name)}</b><dl><dt>Job</dt><dd>${escape(i.job)}</dd><dt>Never</dt><dd>${escape(i.never)}</dd><dt>Done when</dt><dd>${escape(i.finish)}</dd></dl></div>`).join('');
 const kn=Object.entries(o.knowledge||{}).map(([k,v])=>`<div class="ik-item"><b>${escape(agentName(k))} · ${escape(v.title)}</b><ul>${(v.facts||[]).map(f=>`<li>${escape(f)}</li>`).join('')}</ul></div>`).join('');
 const pick=o.orchestrator?.ai?`<p class="orch-pick"><b>Orchestrator (Qwen)</b> picked the ${escape(agentName(o.orchestrator.choice))}. <span class="rules-check ${String(o.orchestrator.rules_check).startsWith('agreed')?'ok':''}">Rules check: ${escape(String(o.orchestrator.rules_check).startsWith('overridden')?'overridden, the evidence needs the '+agentName(o.specialists?.[0]||o.orchestrator.rules_check.split(' ').pop()):o.orchestrator.rules_check)}</span></p>`:'';
 return `<div class="why">${pick}
  <h4>How the agents handled it</h4><ol class="handoffs">${flow||'<li class="ho">No hand-offs recorded.</li>'}</ol>
  ${steps?`<h4>What they looked at</h4><ol class="trace">${steps}</ol>`:''}
  ${srcs?`<h4>Data sources used</h4><p class="footer">Everything the agents read for this case came from these sources.</p><ul class="sources">${srcs}</ul>`:''}
  ${ins||kn?`<div class="ik"><section class="ik-box"><h4>Instructions</h4><p class="footer">What each agent must do, and must never do.</p>${ins}</section><section class="ik-box"><h4>Knowledge</h4><p class="footer">The bank's facts each agent may rely on.</p>${kn||'<p>None needed.</p>'}</section></div>`:''}
  <p class="footer">${escape(MODE_TEXT[o.mode]||o.mode||'')}. Agents only read and suggest; they never approve, match or change a record.</p></div>`;
}

function deskNeeds(){return (run?.cases||[]).filter(r=>r.outcome==='needs_person'&&r.type!=='Prefix mismatch'&&!cases.find(c=>c.id===r.case_id)?.raw.reviewer?.decision);}
function deskSteps(){
 const pc=prefixCases(),open=pc.filter(c=>c.status!=='Resolved'),eligible=open.filter(readyToResolve).length,needs=deskNeeds();
 return [
  {title:'Start the morning run',done:!!run,text:'The orchestrator reads all of today\'s payments. Fixed rules match the clean ones; each mismatch goes only to the specialist it needs.',button:'Start morning run',go:startRun},
  {title:'Approve the fix',done:approved||!pc.length,text:`${pc.length} payments share one cause. Test the Reference agent's suggested fix, then approve it once.`,button:'Go to the fix',go:()=>document.querySelector('#fix-card')?.scrollIntoView({behavior:'smooth',block:'start'})},
  {title:`Apply it to ${pc.length} payments`,done:!open.length,text:'One click. The rules re-check every payment before linking it.',button:eligible?`Apply fix to ${eligible} payments`:null,go:resolveGroup},
  // Done at 10:00, or earlier only if no late payment is still waiting.
  {title:'Advance the clock',done:clock==='10:00'||!cases.some(c=>c.type==='Delayed settlement'&&c.status==='Pending'),text:clock==='09:00'?'Late records arrive at 09:15. The Late-payment agent rechecks them and the safe ones close on their own.':'Some late payments are still missing. At 10:00 they become overdue and come to you to decide.',button:advanceLabel(),go:advance},
  {title:'Decide what needs you',done:!!run&&!needs.length,text:`${needs.length} payment${needs.length===1?'':'s'} need a person. Read the reasoning, then accept the recommendation or open the case.`,button:'Show what needs me',go:showNeeds},
 ];
}
function showNeeds(){deskTab='needs';render();document.querySelector('#desk-list')?.scrollIntoView({behavior:'smooth',block:'start'});}
function deskGuide(){
 const steps=deskSteps(),current=steps.find(s=>!s.done);
 const list=`<ol class="guide-steps">${steps.map((s,i)=>`<li class="${s.done?'done':s===current?'current':''}"><span class="n">${s.done?icon('check'):i+1}</span><span>${escape(s.title)}</span></li>`).join('')}</ol>`;
 const next=current
  ?`<div class="guide-next"><div><strong>Next: ${escape(current.title)}</strong><p>${escape(current.text)}</p></div>${current.button?`<button class="primary" id="guide-go" ${runBusy?'disabled':''}>${escape(current.button)}</button>`:''}</div>`
  :`<div class="guide-next"><div><strong>Morning done</strong><p>Every payment is matched, waiting, or with a reviewer. See how much the agents handled and how much needed you.</p></div><button class="primary" id="guide-results">See the results</button></div>`;
 return `<section class="panel guide" aria-label="Step-by-step guide">${list}${next}</section>`;
}
function deskIntro(){
 return `<section class="panel desk-intro"><h2>Today's batch: ${backendMetrics.total_ledger_transactions} payments</h2>
 <ol class="intro-steps"><li><b>Rules</b><span>Match every payment whose two records agree exactly.</span></li><li><b>Orchestrator</b><span>Sends each mismatch to the one specialist it needs, or two if it has two problems.</span></li><li><b>You</b><span>Approve fixes and decide the risky cases. Everything else is handled.</span></li></ol>
 <button class="primary big" id="run-start" ${runBusy?'disabled':''}>${runBusy?'<span class="spinner sm" aria-hidden="true"></span>The orchestrator is reading the batch…':'Start morning run'}</button></section>`;
}
function deskSummary(){
 const s=run.summary,keys=['matched','known_fix','waiting','needs_person'];
 return `<section class="panel desk-summary" aria-label="Morning run summary"><div class="panel-head"><h2>${s.total} payments checked</h2><p>Run at ${escape(run.run_at)} SGT · ${run.ai?.qwen_routed?`Qwen routed ${run.ai.qwen_routed}, investigated ${run.ai.qwen_investigated}`:'rule-based route, Qwen not used'} · updates as you act${run.rechecked_at?` · late payments rechecked at ${escape(run.rechecked_at)}`:''} <button class="ghost" id="run-again" ${runBusy?'disabled':''}>${icon('reset')}Run again</button></p></div>
 <div class="bar" role="img" aria-label="${keys.map(k=>`${OUTCOME[k][0]} ${s[k]}`).join(', ')}">${keys.map(k=>`<span class="o-${k}" style="flex-grow:${s[k]}"></span>`).join('')}</div>
 <div class="tiles">${keys.map(k=>`<div class="tile o-${k}"><span class="swatch"></span><b>${s[k]}</b><strong>${OUTCOME[k][0]}</strong><p>${OUTCOME[k][1]}</p></div>`).join('')}</div></section>`;
}
function fixCard(){
 const pc=prefixCases();if(!pc.length)return '';
 const total=pc.length,done=pc.filter(c=>c.status==='Resolved').length,eligible=pc.filter(c=>c.status!=='Resolved'&&readyToResolve(c)).length;
 const entry=ruleEntries.filter(r=>r.rule_id===RULE).at(-1),example=pc.find(c=>c.settlements.length===1)||pc[0],s=example.settlements[0];
 const report=fixReport&&entry&&fixReport.version===entry.version?fixReport.result:null;
 let side;
 if(done===total)side=`<div class="notice ok">${icon('check')}<p><strong>All ${total} matched and verified.</strong> Original records are unchanged.</p></div>`;
 else if(approved)side=`<p><strong>Fix approved.</strong> ${done} of ${total} matched. Applying it re-checks amount, account and date on every payment before linking.</p><div class="progress"><span style="width:${done/total*100}%"></span></div><button class="primary" id="fix-apply" ${eligible?'':'disabled'}>Apply fix to ${eligible} payments</button>`;
 else{
  const tested=entry?.status==='TESTED_PASS',failed=entry?.status==='TESTED_FAIL';
  const result=report?`<p class="fix-result ${report.challenges?.pass&&report.replay?.safe?'ok':'bad'}">${icon(report.challenges?.pass&&report.replay?.safe?'check':'alert')}Passed ${escape(report.challenges?.passed)} of ${escape(report.challenges?.total)} tricky tests · ${escape(report.replay?.candidate?.wrong_matches??report.replay?.candidate?.score?.wrong_matches??0)} wrong matches when re-run on today's batch</p>`:tested?`<p class="fix-result ok">${icon('check')}Tests passed</p>`:'';
  const tries=fixAttempts?.attempts||[];
  const tryList=tries.length?`<ol class="fix-tries">${tries.map(a=>a.error?`<li class="bad"><b>Try ${a.try}</b> · ${escape(a.error)}</li>`:`<li class="${a.passed?'ok':'bad'}"><b>Try ${a.try}: ${a.passed?'passed':'rejected by the tests'}</b><span>Ignore <code>${escape(a.rule.prefix)}</code> for ${escape(a.rule.source_system?SYS_NAME[a.rule.source_system]||a.rule.source_system:'every system')}, ${escape(a.rule.format_version?'version '+a.rule.format_version:'every version')}.</span><span>${escape(a.reason)}</span><span>${a.passed?`Passed ${a.challenges.passed} of ${a.challenges.total} tricky tests · ${a.replay.wrong_matches} wrong matches when re-run on today's batch`:`Failed ${a.challenges.total-a.challenges.passed} of ${a.challenges.total}: ${a.challenges.failed.map(f=>escape(f.challenge_id.replaceAll('_',' '))+': should be '+(f.expected==='MATCH'?'matched':'blocked')+', but it was '+(f.actual==='MATCH'?'matched':f.actual==='BLOCK'?'blocked':'left alone')).join('; ')}`}</span></li>`).join('')}</ol>`:'';
  const handedOver=fixAttempts&&fixAttempts.handed_to_person;
  side=`<ol class="fix-steps"><li class="${tested?'done':'current'}"><b>1. The Reference agent suggests a fix</b><span>The tests decide: 15 tricky cases and a re-run of today's batch. If it fails, the agent reads why and narrows it. At most 2 tries. Nothing changes yet.</span>${tryList}${tested||handedOver?'':`<button id="fix-agent" class="primary">Ask the Reference agent</button>`}${handedOver?`<div class="notice warn">${icon('alert')}<p>Two tries failed, so a person takes over. Change the scope on the Fixes page.</p></div>`:''}</li>
  <li class="${tested?'current':''}"><b>2. Approve it</b><span>A manager signs off once, with a reason.</span>${result}${tested?`<label for="fix-reason">Reason</label><textarea id="fix-reason" placeholder="e.g. Tests passed; the fix only covers Settlement B, version 2."></textarea><button class="primary" id="fix-approve">Approve fix</button>`:''}</li></ol>
  ${failed&&!fixAttempts?`<div class="notice warn">${icon('alert')}<p>This version failed its tests. Ask the Reference agent again, or change its scope on the Fixes page.</p></div>`:''}`;
 }
 return `<section class="cause" id="fix-card" aria-label="Shared cause"><div class="cause-main">
  <div class="cause-count"><span class="n">${total}</span><h2>payments, one cause</h2></div>
  <p>Settlement system B's new file format adds <code>${PREFIX}</code> to the start of every reference, so they no longer match the bank's records. Amount, currency, account and date all still agree.</p>
  ${s?`<div class="transform"><span class="ref">${prefixRef(s.reference)}</span>${icon('arrow')}<span class="ref">${escape(example.l.reference)}</span></div>`:''}
  <p class="footer">The Reference agent suggests the fix and the tests decide. It cannot approve its own fix: a manager does.</p>
  <button class="ghost" id="fix-details">See the full fix and test report</button></div>
  <div class="cause-side">${side}</div></section>`;
}
const isOverdueLate=c=>c.type==='Delayed settlement'&&c.status!=='Resolved'&&(c.status==='Escalated'||clock==='10:00');
function deskRow(r){
 const c=cases.find(x=>x.id===r.case_id);if(!c)return '';
 const inv=investigations[c.id],o=inv?.state==='done'&&inv.data.orchestration?{...inv.data.orchestration,mode:inv.data.orchestration.mode}:r;
 const draft=o.decision_draft||r.decision_draft,decided=c.raw.reviewer?.decision,open=openWhy.has(c.id);
 const called=(o.handoffs||[]).filter(h=>h.from==='orchestrator'&&h.to!=='person').map(h=>h.to);
 const route=['orchestrator',...(called.length?called:(r.specialists||[])),...(r.outcome==='needs_person'?['person']:[])].map(k=>`<span class="chip">${escape(agentName(k))}</span>`).join(icon('arrow'));
 // Recommendation and buttons first; the agents' explanation is one click away.
 // A late payment that is overdue (or already escalated) has moved past what its saved AI text
 // described, so only the rule text is shown for it.
 const overdue=isOverdueLate(c);
 const aiText=overdue?'':inv?.state==='done'&&inv.data.ai_report?.ai_enabled?inv.data.ai_report.ai_explanation:r.ai_explanation;
 const rec=decided?`<p class="dc-rec done">${icon('check')}Decided: ${escape(DECISION_LABEL[decided]||decided)}${c.raw.reviewer?.reason?` · ${escape(c.raw.reviewer.reason)}`:''}</p>`
  :overdue?`<p class="dc-rec">Past the 10:00 deadline, so a person decides.</p>`
  :draft?`<p class="dc-rec"><b>Recommendation:</b> ${escape(DECISION_LABEL[draft.recommended_decision]||draft.recommended_decision)}. ${escape(draft.reason)}</p>`
  :r.outcome==='needs_person'?`<p class="dc-rec">${escape(c.raw.risk?.reason||'A person decides')}.</p>`:'';
 const actions=[
  !decided&&draft&&c.status!=='Resolved'?`<button class="primary" data-accept="${escape(c.id)}">Accept recommendation</button>`:'',
  !decided&&readyToResolve(c)&&c.type!=='Prefix mismatch'?`<button class="primary" data-confirm="${escape(c.id)}">Confirm match</button>`:'',
  // No prepared recommendation (e.g. a late payment that went overdue): offer the case page's own decisions.
  !decided&&!draft&&r.outcome==='needs_person'&&c.status!=='Resolved'&&!readyToResolve(c)?`<button class="primary" data-desk-decide="ESCALATE" data-case-id="${escape(c.id)}">Send for review</button><button data-desk-decide="KEEP_OPEN" data-case-id="${escape(c.id)}">Keep open</button>`:'',
  `<button data-why="${escape(c.id)}" aria-expanded="${open}">${open?'Hide reasoning':'Show reasoning'}</button>`,
  `<button class="ghost" data-open="${escape(c.id)}">Open case${icon('chevron')}</button>`].join('');
 const qwen=inv?.state==='loading'?`<p class="footer"><span class="spinner sm" aria-hidden="true"></span>Qwen is investigating this case in the background.</p>`
  :inv?.state==='error'?`<p class="footer">Qwen unavailable: ${escape(inv.error)}</p><button class="ghost" data-ask-qwen="${escape(c.id)}">Retry AI investigation</button>`
  :inv?.state==='done'?'':`<button class="ghost" data-ask-qwen="${escape(c.id)}">Ask Qwen to investigate this case</button>`;
 return `<article class="desk-case"><div class="dc-head"><div class="dc-id"><button class="case-link" data-open="${escape(c.id)}">${escape(c.id)}</button><span class="type"><span class="swatch k-${TYPES[c.type]}"></span>${escape(c.type)}</span>${riskBadge(c)}<span class="mono">${money(c.l)}</span></div><div class="dc-actions">${actions}</div></div>
  ${rec}<details class="dc-more"><summary>${aiText?'Why (AI explanation)':'How it was routed'}</summary><div class="dc-route">${route}</div>${aiText?`<p class="dc-ai">${escape(aiText)}</p>`:''}</details>
  ${open?`<div class="dc-why">${reasoning(o)}${qwen}</div>`:''}</article>`;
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
  <p class="dc-rec">${d?`<b>AI suggests:</b> ${escape(DECISION_LABEL[d.recommended_decision]||d.recommended_decision)}. ${escape(d.reason||'')}`:'No suggestion yet. Open the case to decide.'}</p>
  ${d?`<div class="dc-actions"><button class="primary" data-amt-approve="${escape(c.id)}">Approve</button><button data-amt-deny="${escape(c.id)}" aria-expanded="${deny}">Deny</button></div>`:''}
  ${deny?`<div class="amt-deny"><label for="deny-${escape(c.id)}">Why are you rejecting the suggestion? The case will be ${d.recommended_decision==='ESCALATE'?'kept open for you to investigate':'sent for review'}.</label><textarea id="deny-${escape(c.id)}" placeholder="e.g. The difference matches a known FX adjustment; I will check it myself."></textarea><button class="primary" data-amt-deny-confirm="${escape(c.id)}">Confirm deny</button></div>`:''}
  ${ai||d?.draft_query?`<details class="dc-more"><summary>Why (AI explanation)</summary>${ai?`<p class="dc-ai">${escape(ai)}</p>`:''}${d?.draft_query?`<p class="draft">${escape(d.draft_query)}</p>`:''}</details>`:''}</article>`;};
 return `<section class="amt-group" aria-label="Amount mismatches"><div class="panel-head"><h3>Amount mismatches (${items.length})</h3><p>The amounts differ, so a person decides each one. Read the AI's suggestion, then approve or deny it.</p></div>${bulk}${items.map(row).join('')}</section>`;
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
 ${deskTab==='needs'?'<p class="footer">The 40 reference cases are handled together by the fix above, so they are not listed one by one.</p>':''}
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
 <h3>Who decides depends on the risk</h3><div class="risk-legend"><div><span class="risk risk-low">Low risk</span><p>The system acts: a late record still before 10:00, or a pattern with an approved fix. One in 10 automatic fixes is spot-checked afterwards.</p></div><div><span class="risk risk-medium">Medium risk</span><p>A manager signs off: a new pattern, like the "OCBC-" prefix, or an amount gap under 5% of the payment.</p></div><div><span class="risk risk-high">High risk</span><p>A person decides, every time: an amount gap of 5% or more, two records could match, nothing covers it, or a payment is overdue.</p></div></div></details>`;
}
function deskView(){
 // Presenter-only controls stay available but out of Mei Ling's way.
 const actions=`<details class="demo-tools"><summary>Demo tools</summary><div class="demo-tools-panel"><p class="footer">For presenting the demo. Not part of Mei Ling's work.</p><button id="advance" ${clock==='10:00'?'disabled':''}>${icon('clock')}${advanceLabel()}</button><button id="start-early" class="ghost" title="Reset to 07:30, before the 9:00 run, to show the forecast">${icon('clock')}Start the day at 07:30</button><button id="reset-demo" class="ghost" title="Restore every case, the clock and fix approvals to 09:00">${icon('reset')}Reset demo</button>${fullToggle()}</div></details>`;
 app.innerHTML=heading('Orchestrator desk','Good morning, Mei Ling. The orchestrator checks today\'s payments and brings you only the ones a person must decide.',actions)
  +morningBanner()+(runBusy&&runProgress?liveRun():'')+(runError&&!runBusy?runRecovery():'')+(run?deskGuide()+deskSummary()+fixCard()+spotCheckPanel()+deskList():runBusy&&runProgress?'':deskIntro())+whoDoesWhat();
 const on=(sel,fn)=>document.querySelector(sel)?.addEventListener('click',fn);
 const current=deskSteps().find(s=>!s.done);
 on('#guide-go',()=>current?.go());on('#guide-results',()=>{view='metrics';render();});
 on('#run-start',()=>startRun());on('#run-again',()=>startRun());on('#run-rules-only',()=>startRun(false));on('#advance',advance);
 document.querySelector('#run-full')?.addEventListener('change',e=>{runFull=e.target.checked;});
 on('#reset-demo',e=>resetDemo(e.currentTarget));on('#start-early',startEarly);
 on('#fix-apply',resolveGroup);on('#fix-agent',askFixAgent);on('#fix-approve',approveFix);
 on('#fix-details',()=>{view='rules';render();});on('#to-queue',()=>{view='queue';render();});
 document.querySelectorAll('[data-spot]').forEach(b=>b.onclick=()=>{
  const id=b.dataset.case,result=b.dataset.spot,note=document.querySelector('#spot-note')?.value.trim()||'';
  if(result==='problem'&&!note){toast('Say what looked wrong first.');return;}
  act(()=>api('/cases/'+encodeURIComponent(id)+'/spot-check',{result,note,actor:'DEMO-ANALYST'}),result==='confirmed'?`${id}: spot-check confirmed.`:`${id}: problem reported. The approved fix is suspended.`);
 });
 document.querySelectorAll('[data-desk-tab]').forEach(b=>b.onclick=()=>{deskTab=b.dataset.deskTab;render();});
 document.querySelectorAll('[data-why]').forEach(b=>b.onclick=()=>{const id=b.dataset.why;openWhy.has(id)?openWhy.delete(id):openWhy.add(id);render();});
 document.querySelectorAll('[data-open]').forEach(b=>b.onclick=()=>{selected=cases.find(c=>c.id===b.dataset.open);render();});
 document.querySelectorAll('[data-ask-qwen]').forEach(b=>b.onclick=()=>{const c=cases.find(x=>x.id===b.dataset.askQwen);if(c)ensureInvestigation(c,true);});
 document.querySelectorAll('[data-confirm]').forEach(b=>b.onclick=()=>{const c=cases.find(x=>x.id===b.dataset.confirm);if(c)resolve(c);});
 document.querySelectorAll('[data-desk-decide]').forEach(b=>b.onclick=()=>{
  const id=b.dataset.caseId,decision=b.dataset.deskDecide,c=cases.find(x=>x.id===id);if(!c)return;
  const why=isOverdueLate(c)?'Past the 10:00 deadline and the settlement record is still missing.':(c.raw.risk?.reason||'A person must decide this case.');
  act(()=>api('/cases/'+encodeURIComponent(id)+'/review',{decision,reason:`Decided from the desk: ${why}`,actor:'DEMO-ANALYST'}),`${id}: ${decision==='ESCALATE'?'sent for review':'kept open'}.`);
 });
 document.querySelectorAll('[data-accept]').forEach(b=>b.onclick=()=>{
  const id=b.dataset.accept,inv=investigations[id]?.data?.orchestration?.decision_draft,d=inv||runCase(id)?.decision_draft;if(!d)return;
  act(()=>api('/cases/'+encodeURIComponent(id)+'/review',{decision:d.recommended_decision,reason:`Accepted the agents' recommendation: ${d.reason}`,actor:'DEMO-ANALYST'}),`${id}: recommendation accepted and recorded.`);
 });
 document.querySelectorAll('[data-amt-approve]').forEach(b=>b.onclick=()=>{
  const ids=b.dataset.amtApprove.split(','),todo=ids.map(id=>[id,amtDraft(runCase(id)||{case_id:id})]).filter(([,d])=>d);if(!todo.length)return;
  act(async()=>{for(const [id,d] of todo)await api('/cases/'+encodeURIComponent(id)+'/review',{decision:d.recommended_decision,reason:`Approved the agents' suggestion: ${d.reason}`,actor:'DEMO-ANALYST'});},
   todo.length>1?`${todo.length} suggestions approved and recorded.`:`${todo[0][0]}: suggestion approved and recorded.`);
 });
 document.querySelectorAll('[data-amt-deny]').forEach(b=>b.onclick=()=>{const id=b.dataset.amtDeny;denyOpen.has(id)?denyOpen.delete(id):denyOpen.add(id);render();document.getElementById('deny-'+id)?.focus();});
 document.querySelectorAll('[data-amt-deny-confirm]').forEach(b=>b.onclick=()=>{
  const id=b.dataset.amtDenyConfirm,d=amtDraft(runCase(id)||{case_id:id}),f=document.getElementById('deny-'+id),reason=f?.value.trim();if(!d||!f)return;
  if(!reason){f.setAttribute('aria-invalid','true');f.setAttribute('aria-describedby','deny-err-'+id);
   if(!document.getElementById('deny-err-'+id))f.insertAdjacentHTML('afterend',`<p class="field-error" id="deny-err-${escape(id)}">Give a reason for rejecting the suggestion.</p>`);
   f.addEventListener('input',()=>{f.removeAttribute('aria-invalid');document.getElementById('deny-err-'+id)?.remove();},{once:true});f.focus();return;}
  const decision=otherDecision(d.recommended_decision);denyOpen.delete(id);
  act(()=>api('/cases/'+encodeURIComponent(id)+'/review',{decision,reason:`Rejected the agents' suggestion (${DECISION_LABEL[d.recommended_decision]||d.recommended_decision}): ${reason}`,actor:'DEMO-ANALYST'}),`${id}: suggestion rejected; ${decision==='KEEP_OPEN'?'kept open':'sent for review'}.`);
 });
}
let runProgress=null,runFull=false,runError=null;
function runRecovery(){
 return `<section class="panel" role="alert"><h2>Morning run interrupted</h2>
 <p>${escape(runError)}</p>
 <p>${run?'The last completed results are still shown. ':''}If Qwen is unavailable but the local AI service is running, you can continue with rules.</p>
 <button class="ghost" id="run-rules-only">Run without Qwen</button></section>`;
}
const fullToggle=()=>`<label class="inline-check full-toggle"><input type="checkbox" id="run-full" ${runFull?'checked':''}> Investigate every case with Qwen, not only the ones you decide (slower: several minutes)</label>`;
async function startRun(useQwen=true){
 if(runBusy||busy)return;
 runBusy=true;runError=null;runProgress={done:0,total:cases.length,active:[],events:[]};render();
 const query=useQwen?(runFull?'?full=true':''):'?use_qwen=false';
 try{await api('/orchestrator/start'+query,{});await followRun();}
 catch(e){runError=e.message;runBusy=false;runProgress=null;render();}
}
// Poll the background run and show the agents working, until it is saved.
async function followRun(){
 runBusy=true;
 try{
  for(;;){
   await new Promise(r=>setTimeout(r,1500));
   const p=await api('/orchestrator/progress');
   if(p.status==='failed')throw new Error(p.error||'The morning run failed.');
   if(p.status==='done')break;
   if(p.status!=='running')throw new Error('The morning run is no longer active. Start it again.');
   runProgress=p;if(view==='desk'&&!selected&&!busy)render();
  }
  const recheck=runProgress?.recheck;
  await refreshData();toast(recheck?'Late payments rechecked. The rules matched the safe ones.':'Morning run finished. Here is what needs you.');
 }catch(e){runError=e.message;}
 finally{runBusy=false;runProgress=null;render();}
}
function liveRun(){
 const p=runProgress||{done:0,total:0,active:[],events:[]},pct=p.total?Math.round(p.done/p.total*100):0;
 const line=e=>`<li><span class="mono">${escape(e.case_id)}</span><b>${escape(agentName(e.agent))}</b>${escape(e.text)}</li>`;
 return `<section class="panel run-live" aria-live="polite"><div class="panel-head"><h2><span class="spinner sm" aria-hidden="true"></span>${p.recheck?'The Late-payment agent is rechecking the late payments':'The agents are working'}</h2><p>${p.done} of ${p.total} ${p.recheck?'late payments rechecked':'mismatches handled'}</p></div>
 <div class="progress"><span style="width:${pct}%"></span></div>
 <p class="footer">${p.recheck?`The rules have already matched the safe arrivals. The Late-payment agent checks each one and reports back: ${p.qwen_investigated||0} reported so far. About a minute.`:`Qwen orchestrator routed ${p.qwen_routed||0} · Qwen specialists investigated ${p.qwen_investigated||0}. The ones a person must decide go first. This takes a few minutes; you can keep working.`}</p>
 <div class="live-grid"><div><h4>Working now</h4><ul class="live">${(p.active||[]).map(line).join('')||'<li>Starting…</li>'}</ul></div>
 <div><h4>Latest</h4><ul class="live">${(p.events||[]).slice().reverse().map(line).join('')||'<li>Waiting for the first report…</li>'}</ul></div></div></section>`;
}
// ---------- 07:30 forecast: before the 9:00 run ----------
// The backend rehearses the 9:00 run on the file that has already arrived and throws the rehearsal away.
// A fix approved here is the same tested, manager-approved fix as on the desk, only earlier.
let morning=null;
const FORECAST_TYPE={'Prefix mismatch':['share one cause','A tested fix can stop these from opening.'],'Delayed settlement':['settlement record not in yet','Most arrive later in the morning and close on their own.'],'Amount mismatch':['amounts differ','A person decides each one.'],'Ambiguous match':['more than one possible match','A person decides each one.'],'Unmatched transaction':['fit no known pattern','A person decides each one.']};
function forecastView(){
 const m=morning,e=m.expected_at_run,p=m.incoming_file.main_pattern,n=m.notices[0],ok=m.fix.approved;
 const entry=ruleEntries.filter(r=>r.rule_id===RULE).at(-1),tested=entry?.status==='TESTED_PASS',failed=entry?.status==='TESTED_FAIL';
 const sys=x=>SYS_NAME[x]||x,ex=p?.examples?.[0];
 const actions=`<details class="demo-tools"><summary>Demo tools</summary><div class="demo-tools-panel"><p class="footer">For presenting the demo. Not part of Mei Ling's work.</p><button id="start-early" class="ghost">${icon('clock')}Restart at 07:30</button><button id="reset-demo" class="ghost" title="Restore every case, the clock and fix approvals to 09:00">${icon('reset')}Reset demo to 09:00</button></div></details>`;
 const last=fixAttempts?.attempts?.filter(a=>!a.error).at(-1),report=fixReport&&entry&&fixReport.version===entry.version?fixReport.result:null;
 const tests=last?.passed?`Passed ${last.challenges.passed} of ${last.challenges.total} tricky tests · ${last.replay.wrong_matches} wrong matches when rehearsed on today's file`
  :report?`Passed ${report.challenges?.passed} of ${report.challenges?.total} tricky tests · ${report.replay?.candidate?.wrong_matches??0} wrong matches when rehearsed on today's file`:'Tests passed';
 const side=ok
  ?`<div class="notice ok">${icon('check')}<p><strong>Fix approved at ${escape(m.time)}.</strong> ${e.preventable} exceptions will not open at 9:00. The rules still check every payment before linking it.</p></div>`
  :`<ol class="fix-steps"><li class="${tested?'done':'current'}"><b>1. The Reference agent suggests a fix</b><span>It works from the incoming file. 15 tricky tests and a rehearsal of today's file decide. Nothing changes yet.</span>${tested?'':`<button id="fix-agent" class="primary">Ask the Reference agent</button>`}${failed?`<div class="notice warn">${icon('alert')}<p>That fix failed its tests. Ask again, or change its scope on the Fixes page.</p></div>`:''}</li>
  <li class="${tested?'current':''}"><b>2. Approve it before the run</b><span>A manager signs off once, with a reason.</span>${tested?`<p class="fix-result ok">${icon('check')}${escape(tests)}</p><label for="fix-reason">Reason</label><textarea id="fix-reason" placeholder="e.g. Tests passed; the fix only covers Settlement B, version 2."></textarea><button class="primary" id="fix-approve">Approve fix</button>`:''}</li></ol>`;
 const types=Object.entries(e.by_type).sort((a,b)=>b[1]-a[1]).map(([t,c])=>{const f=FORECAST_TYPE[t]||[t.toLowerCase(),''];return `<li class="${t==='Prefix mismatch'?(ok?'prevented':'cause-row'):''}"><b>${c}</b><span><strong>${escape(f[0])}</strong>${escape(t==='Prefix mismatch'&&ok?'Covered by the fix you approved. They will not open.':f[1])}</span></li>`;}).join('');
 app.innerHTML=heading('Before the morning run',`Good morning, Mei Ling. It is ${escape(m.time)} and the 9:00 run has not started. This is what it will find.`,actions)
 +`<section class="panel forecast" aria-label="Forecast for the 9:00 run">
  <div class="forecast-nums"><div class="${ok?'was':''}"><b>${e.opening_without_fix}</b><span>exceptions expected at 9:00</span></div>${icon('arrow')}<div class="${ok?'now':''}"><b>${e.opening_with_fix}</b><span>${ok?'will open, now that the fix is approved':'if the fix is approved before the run'}</span></div></div>
  <p class="footer">ROOTSHIFT rehearsed the 9:00 run on the ${m.incoming_file.records_checked} settlement records that have already arrived, using the same rules as the real run. Nothing has been matched or changed. ${e.matched_straight_away} of ${e.payments} payments will match straight away.</p>
  <ul class="forecast-types">${types}</ul></section>`
 +(p?`<section class="cause" id="fix-card" aria-label="Shared cause"><div class="cause-main">
  <div class="cause-count"><span class="n">${e.preventable}</span><h2>payments, one cause</h2></div>
  ${n?`<p><strong>${escape(n.time)} · Change notice from ${escape(sys(n.source_system))}.</strong> ${escape(n.message)}</p>`:''}
  <p><strong>Incoming file.</strong> ${p.records} of ${p.records_in_file} records in ${escape(sys(p.source_system))}'s version ${escape(p.format_version)} file start with <code>${escape(p.prefix)}</code>. ${p.everything_else_agrees} agree with the bank's record on amount, currency, account and date.${p.amount_also_differs?` ${p.amount_also_differs} also ${p.amount_also_differs===1?'has':'have'} a different amount, so the fix will not touch ${p.amount_also_differs===1?'it':'them'}: a person decides.`:''}</p>
  ${ex?`<div class="transform"><span class="ref"><mark>${escape(p.prefix)}</mark>${escape(ex.settlement_reference.slice(p.prefix.length))}</span>${icon('arrow')}<span class="ref">${escape(ex.ledger_reference)}</span></div>`:''}
  <p class="footer">The Reference agent suggests the fix and the tests decide. It cannot approve its own fix: a manager does.</p></div>
  <div class="cause-side">${side}</div></section>`:`<section class="panel"><p>The incoming file shows no shared pattern. The 9:00 run will handle each exception as usual.</p></section>`)
 +`<section class="panel guide"><div class="guide-next"><div><strong>${ok?`Start the 9:00 run: ${e.opening_with_fix} will open, not ${e.opening_without_fix}`:'Start the 9:00 run'}</strong><p>${ok?`The ${e.preventable} covered payments are matched as the run finds them. Each keeps its own record and checks, and one in ten is spot-checked.`:`Without the fix, all ${e.opening_without_fix} open at 9:00. You can still approve it after the run: one approval clears the ${e.preventable}.`}</p></div><button class="${ok?'primary':''}" id="run-morning">Start the 9:00 run</button></div></section>`;
 const on=(sel,fn)=>document.querySelector(sel)?.addEventListener('click',fn);
 on('#fix-agent',askEarlyFix);on('#fix-approve',approveFix);on('#run-morning',startMorningRun);
 on('#start-early',startEarly);on('#reset-demo',e=>resetDemo(e.currentTarget));
}
function clearSession(){selected=null;returnCase=null;latestTestReport=null;ruleEditing=false;for(const k in investigations)delete investigations[k];run=null;runProgress=null;runError=null;fixReport=null;fixAttempts=null;openWhy.clear();deskTab='needs';view='desk';page=1;query='';filter='All statuses';type='All types';}
function startEarly(){
 if(runBusy)return toast('Wait for the morning run to finish first.');
 act(async()=>{await api('/forecast/start',{});clearSession();},'It is 07:30. The 9:00 run has not started.');
}
function askEarlyFix(){
 const button=document.querySelector('#fix-agent');if(button){button.disabled=true;button.innerHTML='<span class="spinner sm" aria-hidden="true"></span>The Reference agent is working…';}
 const p=morning.incoming_file.main_pattern;
 act(async()=>{
  fixAttempts=await api('/forecast/fix',{});
  if(fixAttempts.attempts.length&&fixAttempts.attempts.every(a=>a.error)){
   // The AI service is not reachable: test the fix the file check points to, with the same tests.
   fixAttempts=null;
   await api('/validation/rules/propose',{rule:{id:RULE,reference_transform:'REMOVE_ONE_LEADING_LITERAL_PREFIX',source_system:p.source_system,format_version:p.format_version,prefix:p.prefix},actor:'ROOTSHIFT-AGENT',evidence:`From the incoming file check at ${morning.time}: ${p.records} references in ${p.source_system} version ${p.format_version} carry a leading ${p.prefix}.`});
   const latest=(await api('/validation/rules')).filter(r=>r.rule_id===RULE).at(-1);
   fixReport={version:latest.version,result:await api('/validation/rules/'+RULE+'/test',{})};
  }
 },'The tests decided. Nothing has changed yet.');
}
async function startMorningRun(){
 if(busy||runBusy)return;
 await act(()=>api('/forecast/run',{}),'The 9:00 run has started.');
 if(morning?.phase==='after_run')startRun();
}
function morningBanner(){
 const r=morning?.phase==='after_run'&&morning.result;if(!r)return '';
 return r.approved_early
  ?`<div class="notice ok morning-banner">${icon('check')}<p><strong>${r.prevented} exceptions never opened.</strong> You approved the fix at ${escape(r.approved_at)}, so the 9:00 run matched those payments as it found them. Forecast: ${r.forecast_with_fix} would open. Actual: ${r.opened_for_people}.</p></div>`
  :`<div class="notice morning-banner">${icon('clock')}<p><strong>Forecast at 07:30: ${r.forecast_without_fix} exceptions. Actual: ${r.exceptions_found}.</strong> The fix was not approved before the run, so the payments that share one cause are waiting for one approval below.</p></div>`;
}
let fixAttempts=null;
function askFixAgent(){
 const button=document.querySelector('#fix-agent');if(button){button.disabled=true;button.innerHTML='<span class="spinner sm" aria-hidden="true"></span>The Reference agent is working…';}
 act(async()=>{fixAttempts=await api('/orchestrator/fix',{});},'The Reference agent finished. The tests decided.');
}
function testFix(){
 const entry=ruleEntries.filter(r=>r.rule_id===RULE).at(-1);
 act(async()=>{
  if(!entry||!OPEN.includes(entry.status))await api('/validation/rules/propose',{rule:{id:RULE,reference_transform:'REMOVE_ONE_LEADING_LITERAL_PREFIX',...RULE_DEFAULT},actor:'ROOTSHIFT-AGENT',evidence:'Suggested by the Reference agent: settlement references carry one leading OCBC- in Settlement system B, file version 2; amount, currency, account and date agree.'});
  const latest=(await api('/validation/rules')).filter(r=>r.rule_id===RULE).at(-1);
  fixReport={version:latest.version,result:await api('/validation/rules/'+RULE+'/test',{})};
 },'Fix tested. Nothing has changed yet.');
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
 act(()=>api('/validation/rules/'+RULE+'/approve',{approver:'DEMO-APPROVER',reason}),morning?.phase==='before_run'?'Fix approved at 07:30. Those exceptions will not open at 9:00.':'Fix approved. Next: apply it to the payments.');
}

const badge=c=>`<span class="badge ${c.status.toLowerCase()}">${escape(STATUS_TEXT[c.status]||c.status)}</span>`;
// Risk decides who acts: low = the system (1 in 10 fixes is spot-checked), medium = a manager signs off, high = a person every time.
const riskBadge=c=>{const r=c.raw?.risk;return r?`<span class="risk risk-${escape(r.level.toLowerCase())}" title="${escape(r.reason)}">${escape(r.level)} risk</span>`:''};
const AGENT_NAMES={reference:'Reference agent',late_payment:'Late-payment agent',amount:'Amount agent',missing_or_duplicate:'Missing or duplicate agent'};
const DECISION_LABEL={ESCALATE:'Send for review',KEEP_OPEN:'Keep open for investigation'};
const counts=()=>({resolved:cases.filter(c=>c.status==='Resolved').length,pending:cases.filter(c=>c.status==='Pending').length,escalated:cases.filter(c=>c.status==='Escalated').length});
const prefixCases=()=>cases.filter(c=>c.type==='Prefix mismatch');
const prefixRef=r=>r.startsWith(PREFIX)?`<mark>${PREFIX}</mark>${escape(r.slice(PREFIX.length))}`:escape(r);

// The 200 transactions as one bar: matched, plus each open exception type.
function composition(){
 const open=cases.filter(c=>c.status!=='Resolved');
 const segs=CHART.map(([k,l])=>[k,l,k==='matched'?(backendMetrics.exact_matches_reconciled+backendMetrics.automatically_resolved_exceptions):open.filter(c=>TYPES[c.type]===k).length]);
 const n=counts();
 return `<section class="panel composition" aria-label="Reconciliation status of all transactions">
  <div class="composition-top"><span class="composition-total"><strong>${backendMetrics.total_ledger_transactions}</strong>transactions in today's batch</span>
  <span class="tally"><span><b>${n.resolved}</b>resolved</span><span><b>${n.pending}</b>pending</span><span><b>${cases.length-n.resolved-n.pending}</b>need attention</span></span></div>
  <div class="bar" role="img" aria-label="${segs.map(([,l,v])=>`${l} ${v}`).join(', ')}">${segs.map(([k,,v])=>`<span class="k-${k}" style="flex-grow:${v}"></span>`).join('')}</div>
  <ul class="legend">${segs.map(([k,l,v])=>`<li><span class="swatch k-${k}"></span>${l} <b>${v}</b></li>`).join('')}</ul></section>`;
}

function heading(title,sub,actions=''){return `<div class="heading"><div><h1>${title}</h1>${sub?`<p>${sub}</p>`:''}</div>${actions}</div>`}

function render(){
 document.querySelector('.demo').textContent='Backend connected';
 document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('active',b.dataset.view===view));
 document.querySelector('#breadcrumb').textContent=selected?'Case workspace':({desk:'Orchestrator desk',queue:'All cases',rules:'Fixes',metrics:'Results',audit:'Audit trail',demo:'Demo tools',evaluation:'Qwen evaluation'})[view];
 const early=morning?.phase==='before_run';
 document.querySelector('#clock').textContent=`${early?morning.time:clock} SGT`;
 // Open each new screen at the top; re-renders of the same screen keep their place.
 const screen=selected?'case:'+selected.id:view;if(screen!==render.screen){render.screen=screen;window.scrollTo(0,0)}
 if(!backendMetrics.total_ledger_transactions){selected=null;return emptyState();}
 if(selected){const c=selected;if(!investigations[c.id])void ensureInvestigation(c);detail();return;}if(view==='rules')return rules();if(view==='metrics')return metrics();if(view==='audit')return auditView();if(view==='evaluation')return mountEvaluation(app,{cases,api});if(view==='demo')return demoView();if(view==='queue')return queue();if(early)return forecastView();deskView();
}

function nextAction(c){return c.status==='Resolved'?'View receipt':c.status==='Escalated'?'With a reviewer':c.type==='Delayed settlement'?(readyToResolve(c)?'Confirm match':related(c).length?'Review evidence':'Wait for settlement'):c.type==='Prefix mismatch'?(approved?'Match records':'Approve the fix first'):'Review evidence'}

function queue(){
 app.innerHTML=heading('All cases','Every payment where the two records don’t match. The Orchestrator desk shows the ones that need you.','<div class="heading-actions"><button id="to-desk">Back to the desk</button></div>')
 +composition()
 +`<section class="panel"><div class="toolbar"><input id="search" type="search" aria-label="Search cases" placeholder="Search case or transaction reference" value="${escape(query)}"><select id="status" aria-label="Filter by status">${['All statuses','New','Pending','Ready for review','Resolved','Escalated'].map(x=>`<option value="${x}" ${x===filter?'selected':''}>${STATUS_TEXT[x]||x}</option>`).join('')}</select><select id="type" aria-label="Filter by type">${['All types',...Object.keys(TYPES)].map(x=>`<option ${x===type?'selected':''}>${x}</option>`).join('')}</select><span class="spacer"></span><span id="result-count" class="footer" style="margin:0"></span></div>
 <div class="table-wrap"><table><thead><tr><th>Case / reference</th><th>Exception type</th><th class="num">Amount</th><th>Status</th><th>Next action</th></tr></thead><tbody id="rows"></tbody></table></div><nav class="pager" id="pager" aria-label="Case pages"></nav></section>`;
 rows();
 document.querySelector('#to-desk').onclick=()=>{view='desk';render();};
 document.querySelector('#search').oninput=e=>{query=e.target.value;page=1;rows()};
 document.querySelector('#status').onchange=e=>{filter=e.target.value;page=1;rows()};
 document.querySelector('#type').onchange=e=>{type=e.target.value;page=1;rows()};
}

function demoView(){
 const unresolved=cases.filter(c=>c.status!=='Resolved').length;
 app.innerHTML=heading('Demo tools','Add a test exception or evaluate saved Qwen reports. Synthetic data only.', '<button id="open-evaluation">Evaluate saved Qwen reports</button>')+`
 <section class="panel demo-panel"><h2>Run a scenario</h2><p>Inject an exception, inspect its evidence in the queue, and show how ROOTSHIFT handles it.</p>
 <div class="actions"><select id="demo-inject-type" aria-label="Demo exception type">${[['PREFIX_MISMATCH','Prefix mismatch'],['AMOUNT_MISMATCH','Amount mismatch'],['DELAYED_SETTLEMENT','Delayed settlement'],['AMBIGUOUS','Ambiguous match'],['WRONG_VERSION','Wrong format version'],['PREFIX_COLLISION','Prefix collision']].map(([value,label])=>`<option value="${value}">${label}</option>`).join('')}</select><button class="primary" id="demo-inject">Inject exception</button></div>
 <p class="footer">${unresolved} open cases · ${clock} SGT. An exact match or collision may be handled without creating a new exception case.</p></section>
 <section class="panel demo-panel"><h2>Show what happens next</h2><p>Advance the simulated clock to receive delayed settlements. Safe, unique matches resolve after the backend checks pass.</p><div class="actions"><button id="demo-advance" ${clock==='10:00'?'disabled':''}>${advanceLabel()}</button><button id="demo-queue">Open exception queue</button><button id="demo-audit">View audit trail</button></div></section>
 <section class="panel demo-panel"><h2>Start over</h2><p>Reset restores the synthetic cases, clock and rule approvals. This requires two clicks.</p><button class="ghost" id="reset-demo">${icon('reset')}Reset demo</button></section>`;
 document.querySelector('#open-evaluation').onclick=()=>{view='evaluation';render();};
 document.querySelector('#demo-inject').onclick=()=>{const kind=document.querySelector('#demo-inject-type').value;act(async()=>{const result=await api('/simulation/inject',{type:kind});view='queue';if(result.case){type=result.case.type;query='';filter='All statuses';page=1;}},'Synthetic transaction injected. Queue and totals refreshed.');};
 document.querySelector('#demo-advance').onclick=advance;
 document.querySelector('#demo-queue').onclick=()=>{view='queue';render();};
 document.querySelector('#demo-audit').onclick=()=>{view='audit';render();};
 document.querySelector('#reset-demo').onclick=e=>resetDemo(e.currentTarget);
}

function rows(){
 const list=cases.filter(c=>(filter==='All statuses'||c.status===filter)&&(type==='All types'||c.type===type)&&(c.id+' '+c.l.reference).toLowerCase().includes(query.toLowerCase()));
 const pages=Math.max(1,Math.ceil(list.length/PAGE_SIZE));page=Math.min(Math.max(page,1),pages);
 const start=(page-1)*PAGE_SIZE,shown=list.slice(start,start+PAGE_SIZE);
 document.querySelector('#rows').innerHTML=shown.map(c=>`<tr><td><button class="case-link" data-case="${c.id}">${c.id}</button><span class="sub-ref">${escape(c.l.reference)}</span></td><td><span class="type"><span class="swatch k-${TYPES[c.type]}"></span>${c.type}</span>${riskBadge(c)}</td><td class="num">${money(c.l)}</td><td>${badge(c)}</td><td><button class="next queue-action" data-next-case="${escape(c.id)}" aria-label="${escape(nextAction(c))} for ${escape(c.id)}">${nextAction(c)}${icon('chevron')}</button></td></tr>`).join('')||'<tr><td colspan="5" class="empty">No cases match these filters. Clear the search or choose another status.</td></tr>';
 document.querySelector('#result-count').textContent=list.length?`Showing ${start+1}–${start+shown.length} of ${list.length}${list.length<cases.length?` (filtered from ${cases.length})`:''} exceptions`:`0 of ${cases.length} exceptions`;
 const pager=document.querySelector('#pager');
 pager.innerHTML=pages<2?'':`<button data-page="${page-1}" ${page===1?'disabled':''}>Previous</button><span class="pages">${Array.from({length:pages},(_,i)=>`<button data-page="${i+1}" class="${i+1===page?'current':''}" ${i+1===page?'aria-current="page"':''} aria-label="Page ${i+1}">${i+1}</button>`).join('')}</span><button data-page="${page+1}" ${page===pages?'disabled':''}>Next</button>`;
 pager.querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>{page=Number(b.dataset.page);rows();document.querySelector('.toolbar').scrollIntoView({block:'nearest'})});
 document.querySelectorAll('[data-case]').forEach(b=>b.onclick=()=>{selected=cases.find(c=>c.id===b.dataset.case);render()});
 document.querySelectorAll('[data-next-case]').forEach(b=>b.onclick=()=>{
  const c=cases.find(c=>c.id===b.dataset.nextCase);if(!c||busy)return;
  if(c.type==='Prefix mismatch'&&!approved&&c.status!=='Resolved'&&c.status!=='Escalated')return openSuggestedFix(c);
  selected=c;render();
 });
}

function related(c){return c.settlements;}

// Bank record and settlement record side by side, one row per matching field.
function comparison(l,s){
 const row=f=>{
  const a=l[f],b=s?.[f],show=r=>f==='amount_minor'?money(r):escape(r[f]);
  let cls='',verdict;
  if(!s)verdict=`<span class="verdict none">${icon('circle')}Not received</span>`;
  else if(a===b)verdict=`<span class="verdict same">${icon('check')}Same</span>`;
  else if(f==='reference'&&normalise(s,true)===a){cls='prefix';verdict=`<span class="verdict prefix">${icon('alert')}Prefix only</span>`}
  else{cls='diff';verdict=`<span class="verdict differs">${icon('alert')}Differs</span>`}
  const sv=!s?'<td class="v missing">No record yet</td>':`<td class="v">${f==='reference'?`<span class="ref">${prefixRef(b)}</span>`:show(s)}</td>`;
  return `<tr class="${cls}"><td>${LABELS[f]}</td><td class="v">${show(l)}</td>${sv}<td>${verdict}</td></tr>`;
 };
 return `<div class="table-wrap"><table class="compare"><thead><tr><th>Field</th><th>Bank ledger</th><th>Settlement</th><th>Check</th></tr></thead><tbody>${['reference',...fields].map(row).join('')}</tbody></table></div>`;
}

function explanation(c){if(c.type==='Prefix mismatch')return 'The settlement reference has an extra OCBC- at the start. The bank reference does not. A proposed fix lets the system compare these references while still checking all other transaction details.';if(c.type==='Delayed settlement')return related(c).length?'The settlement record is now available. Recheck all matching controls before closing.':'No settlement record is available. The processing log reports PROCESSING with a 10:00 deadline. Keep this case pending.';if(c.type==='Unmatched transaction')return 'No settlement record matches under any approved rule. The reference may come from an export version the approved fix does not cover. A person needs to investigate before this case can be resolved.';if(c.type==='Ambiguous match')return 'Two settlement records satisfy the matching fields. A unique match cannot be established. Automatic linking is blocked.';return 'The bank and settlement records show different amounts. A person needs to investigate the difference before this case can be resolved.'}

function relatedCaseEvidence(current){
 const peers=cases.filter(c=>c.id!==current.id&&c.type===current.type).slice(0,2);
 return `<details class="panel fold"><summary>Similar cases (${peers.length})</summary><p>Two examples with the same issue type. Compare the actual records below, or open a case for its complete evidence and history.</p>${peers.length?peers.map(c=>`<article class="peer-evidence"><div class="panel-head"><h3><button class="case-link" data-evidence-case="${escape(c.id)}">Open ${escape(c.id)}</button></h3>${badge(c)}</div><p class="footer">Ledger record ${escape(c.l.ledger_id)} · ${escape(c.type)} · ${c.settlements.length} related settlement record(s)</p>${c.settlements.length?c.settlements.map(record=>`<p class="footer">Settlement record ${escape(record.settlement_id)}</p>${comparison(c.l,record)}`).join(''):comparison(c.l,null)}</article>`).join(''):'<p>No other cases with this issue type are available.</p>'}</details>`;
}

function detail(){
 const c=selected,rs=related(c),s=rs[0],found=candidates(c.l,settlements,approved);
 const sameCase=app.querySelector('[data-review-case]')?.dataset.reviewCase===c.id;
 const reviewReason=sameCase?app.querySelector('#reason')?.value??'':'';
 const reviewOverride=sameCase&&app.querySelector('#override-ai')?.checked;
 const focusedField=sameCase&&['reason','override-ai'].includes(document.activeElement?.id)?document.activeElement.id:null;
 const selection=focusedField==='reason'?[document.activeElement.selectionStart,document.activeElement.selectionEnd]:null;
 const resolved=c.status==='Resolved',ready=readyToResolve(c);
 const needsFix=c.type==='Prefix mismatch'&&!approved;
 const waiting=c.type==='Delayed settlement'&&!rs.length&&c.status==='Pending';
 const controls=c.raw.controls;const checks=[['Settlement record received',controls.settlement_record_received],['Required fields match',controls.required_fields_match],['One eligible settlement match',controls.unique_match],['Comparison approved',c.type!=='Prefix mismatch'||approved]];
 const next=resolved?'No further action is needed.':needsFix?'Review the proposed fix first. Once approved, return here to check and match this transaction.':ready?'Matching checks passed. This case is still open. Review the evidence, then confirm the match to link the records and close it.':waiting?'Wait for the settlement record. Use the demo time controls in the queue to simulate its arrival.':'Send this case for human review. It cannot be matched automatically.';
 const hold=c.raw.reviewer?.decision==='OVERRIDE_KEEP_OPEN'?'<div class="notice warn"><p><strong>Reviewer hold active.</strong> Automatic delayed-settlement matching is paused. Record a normal review decision to release the hold, or match it manually when eligible.</p></div>':'';
 const checksList=`<ul class="checks">${checks.map(([label,ok])=>`<li class="${ok?'pass':'fail'}">${icon(ok?'check':'circle')}<span>${label}</span></li>`).join('')}</ul>`;
 const reviewForm=`<details class="review-form" data-review-case="${escape(c.id)}" ${!ready&&!needsFix&&!waiting?'open':''}><summary>Record a review decision</summary><p>The case stays open for follow-up. Transaction amounts are never changed.</p>${investigations[c.id]?.data?.ai_report?.recommended_next_step?`<label class="inline-check"><input type="checkbox" id="override-ai" ${reviewOverride?'checked':''}> Override the saved AI recommendation</label><p class="footer">Original recommendation: ${escape(ACTION_LABEL[investigations[c.id].data.ai_report.recommended_next_step]||investigations[c.id].data.ai_report.recommended_next_step)}. Keeping an override open pauses automatic delayed-settlement matching until you record a normal review decision or match it manually.</p>`:''}<label for="reason">Reason</label><textarea id="reason" placeholder="What did you find, and what should happen next?">${escape(reviewReason)}</textarea><div class="actions"><button data-decision="ESCALATE" class="${!ready&&!needsFix?'primary':''}">Send for review</button><button data-decision="KEEP_OPEN" class="ghost">Keep open</button></div></details>`;
 const decision=resolved
  ?`<div class="notice ok">${icon('check')}<p><strong>Matched and verified.</strong> Saved resolution: <span class="mono">${escape(c.raw.resolution)}</span>.</p></div><p class="footer">Approved comparison: <span class="rule-id">${c.type==='Prefix mismatch'?RULE:'EXACT-V1'}</span>. Verification passed; the full record is in the action history.</p>`
  :`${hold}${c.status==='Escalated'?'<p class="decision-state">Sent for review. The discrepancy is still unresolved.</p>':''}<p class="decision-next">${next}</p>
   ${decisionCard(c)}${needsFix?`<button class="primary block" id="go-rules">Review proposed fix</button>`:ready?`<button class="primary block" id="resolve">${icon('shield')}${c.type==='Delayed settlement'?'Confirm match':'Match these records'}</button>`:''}
   ${reviewForm}
   <h3>Matching checks</h3>${checksList}<p class="footer">Before linking, ROOTSHIFT also checks that neither record is already linked and that the settlement matches only this bank record.</p>`;
 app.innerHTML=`<button class="back ghost" id="back">${icon('back')}Back to ${({desk:'the desk',queue:'all cases',audit:'the audit trail'})[view]||'the desk'}</button>`
 +`<div class="heading"><div><h1>${c.id} · ${c.type}</h1><div class="heading-meta"><span class="mono">${escape(c.l.reference)}</span><span>${money(c.l)}</span>${badge(c)}${riskBadge(c)}</div>${c.raw.risk?`<p class="risk-reason">${escape(c.raw.risk.reason)}</p>`:''}</div></div>`
 +`<div class="case-layout">
 <div class="case-main">
 <section class="panel ai-summary"><h2>What happened</h2>${aiPanel(c)}<p class="footer">${autoInvestigate?'Investigations load automatically for opened cases; saved results are reused.':'Qwen runs only when you ask. To ask it every time you open a case, turn it on under More.'}</p></section>
 ${c.type==='Prefix mismatch'?deskConversation(c):''}
 <section class="panel" id="case-record-evidence"><div class="panel-head"><h2>Evidence</h2><p>Bank record against settlement record, field by field.</p></div>${comparison(c.l,s)}
 ${rs.length>1?`<div class="notice warn">${icon('alert')}<p>There are ${rs.length} possible matches: <span class="mono">${rs.map(s=>escape(s.settlement_id)).join(', ')}</span>. A person must investigate which is correct.</p></div>`:''}
 <details><summary>Supporting logs and record IDs</summary><p class="footer">Ledger <span class="mono">${escape(c.l.ledger_id)}</span>${rs.map(s=>`, settlement <span class="mono">${escape(s.settlement_id)}</span>`).join('')}</p>${logs.filter(l=>l.reference===c.l.reference||(c.type==='Prefix mismatch'&&l.event_type==='EXPORT_CONFIG_CHANGE')).map(l=>`<div class="notice">${icon('log')}<p><span class="mono">${escape(l.event_id)}</span>, ${escape(l.timestamp)}<br>${escape(l.message)}</p></div>`).join('')||'<p>No supporting log is available for this case.</p>'}</details></section>
 ${relatedCaseEvidence(c)}
 <details class="panel fold"><summary>${escape(c.type)} across all cases</summary>${renderCaseDistribution(cases,c.type)}</details>
 <section class="panel"><h2>Action history</h2><ol class="timeline">${c.events.map(e=>`<li><small>${escape(e.time)}, ${escape(actorText(e.actor))}</small>${escape(e.text)}</li>`).join('')}</ol></section>
 </div>
 <aside class="case-side" aria-label="Summary and decision">
 <section class="panel decision"><h2>${resolved?'Result':'Your decision'}</h2>${decision}</section>
 </aside>
 </div>`;
 if(focusedField){
  const field=document.getElementById(focusedField);
  field?.focus({preventScroll:true});
  if(selection)field?.setSelectionRange(...selection);
 }
 document.querySelectorAll('[data-evidence-case]').forEach(b=>b.onclick=()=>{selected=cases.find(item=>item.id===b.dataset.evidenceCase);render();document.querySelector('#case-record-evidence')?.scrollIntoView({block:'start'});});
 document.querySelector('#back').onclick=()=>{selected=null;render()};
 document.querySelector('#ai-rerun')?.addEventListener('click',()=>ensureInvestigation(c,true));
 document.querySelector('#desk-ask')?.addEventListener('click',()=>ensureInvestigation(c,true,'prefix_fix'));
 document.querySelector('#resolve')?.addEventListener('click',()=>resolve(c));
 document.querySelector('#go-rules')?.addEventListener('click',()=>openSuggestedFix(c));
 document.querySelector('#accept-draft')?.addEventListener('click',()=>{const d=investigations[c.id]?.data?.orchestration?.decision_draft||runCase(c.id)?.decision_draft;if(!d)return;act(()=>api('/cases/'+encodeURIComponent(c.id)+'/review',{decision:d.recommended_decision,reason:`Accepted the agents' recommendation: ${d.reason}`,actor:'DEMO-ANALYST'}),'Decision recorded in one click.');});
 document.querySelectorAll('[data-decision]').forEach(b=>b.onclick=()=>{const reason=document.querySelector('#reason').value.trim();if(!reason)return toast('Add a reason before recording a decision.');act(()=>api('/cases/'+encodeURIComponent(c.id)+'/review',{decision:b.dataset.decision,reason,actor:'DEMO-ANALYST',override:document.querySelector('#override-ai')?.checked===true,expected_report:JSON.stringify(Object.fromEntries(Object.entries(investigations[c.id]?.data||{}).filter(([key])=>key!=='saved_at')))}),'Review saved by the backend.');});
}

// Actions are authoritative backend operations; never mutate case status optimistically.
function resolvePayload(c,batch){return batch?{actor:'DEMO-ANALYST',batch_id:batch}:{actor:'DEMO-ANALYST'};}
function resolve(c){act(()=>api('/cases/'+encodeURIComponent(c.id)+'/resolve',resolvePayload(c)),'Resolution saved and verified by the backend.');}
function resolveGroup(){
 act(async()=>{let done=0;const failures=[];const batch='APPLY-'+Date.now().toString(36);
 for(const c of prefixCases().filter(readyToResolve)){try{await api('/cases/'+encodeURIComponent(c.id)+'/resolve',resolvePayload(c,batch));done++;}catch(e){failures.push(c.id+': '+e.message);}}
 if(failures.length)throw new Error(`${done} saved; ${failures.length} blocked. ${failures[0]}`);
 },'Eligible cases processed by the backend.');
}
// Re-seeds the backend so the whole walkthrough can be run again. Two clicks to confirm.
function resetDemo(btn){
 if(!btn.classList.contains('confirm')){btn.classList.add('confirm');btn.innerHTML=`${icon('reset')}Click again to reset`;clearTimeout(resetDemo.t);resetDemo.t=setTimeout(()=>{if(btn.isConnected){btn.classList.remove('confirm');btn.innerHTML=`${icon('reset')}Reset demo`}},4000);return;}
 clearTimeout(resetDemo.t);
 act(async()=>{await api('/demo/reset',{});selected=null;returnCase=null;latestTestReport=null;ruleEditing=false;for(const k in investigations)delete investigations[k];run=null;runProgress=null;runError=null;fixReport=null;fixAttempts=null;openWhy.clear();deskTab='needs';view='desk';page=1;query='';filter='All statuses';type='All types';},'Demo reset. All cases, the clock and rule approvals are back to the start.');
}
async function advance(){
 if(clock==='10:00'||busy||runBusy)return;
 await act(()=>api('/simulation/advance',{to:clock==='09:00'?'09:15':'10:00'}),'Clock advanced. Arriving records are checked by the rules; safe unique matches close on their own.');
 if(!run)return;
 // The orchestrator sends the late payments back to the Late-payment agent to recheck and explain.
 try{const r=await api('/orchestrator/recheck',{});if(r.status==='running'){runError=null;runProgress={...r,active:[],events:[]};render();await followRun();}}
 catch(e){toast(e.message);}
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
   <label>Settlement system (who sent the record)<select id="f-source">${opt(['SETTLEMENT_B','SETTLEMENT_A',''],base.source_system,'Any source system')}</select><small>Suggested: ${escape(hintSource||'Check the settlement record')}. Use “Any” only if evidence supports every source.</small></label>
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
async function openSuggestedFix(c=null,quiet=false){
 if(busy)return;
 busy=true;
 try{
  const report=c?(await api('/cases/'+encodeURIComponent(c.id)+'/investigation')).investigation:(await api('/root-cause')).root_cause;
  suggestedDraft=proposalDraft(report,cases,c?.id);
  if(!suggestedDraft&&!quiet){toast('No supported saved recommendation is available. Run an investigation explicitly, or enter a manual proposal.');}
  returnCase=c;selected=null;view='rules';render();
 }catch(e){toast(e.message);}finally{busy=false;}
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
  <p class="footer">Testing and approval do not resolve cases. After approval, go to the queue and apply the fix yourself.</p><div id="test-result" aria-live="polite">${report?renderTestReport(report,false):entry.status==='TESTED_FAIL'?'<div class="notice warn"><p>This version failed its tests. Edit the scope or withdraw it.</p></div>':''}</div>
  ${entry.status==='TESTED_PASS'?`<label for="rule-reason">Approval reason</label><textarea id="rule-reason" placeholder="Explain your approval after reviewing the tests"></textarea>
  <div class="actions"><button class="primary" id="approve-rule">2. Approve tested fix</button></div><p class="footer">Approval is recorded under a second person (the approver), not the person who proposed the fix.</p>`:''}`;
 }else{
  const usable=true;
  body=`<div class="rule-head"><h2>Version ${entry.version}</h2>${statusChip(entry.status)}</div>
  <p class="scope-line">${scopeText(entry.rule)}</p>
  <div class="notice ${usable?'ok':'warn'}">${icon(usable?'check':'alert')}<p>${usable?'Approval saved. Approval does not resolve cases or change the totals. Next: go to the queue and click Apply fix to check and match eligible cases.':'This version is approved, but this prototype\'s matching engine only supports the original scope (OCBC- · SETTLEMENT_B · format version 2), so no cases will be matched with it.'}</p></div>
  ${report?renderTestReport(report,true):''}<div class="actions"><button class="primary" id="match-in-queue">3. Go to queue to apply fix</button><button id="revise-rule">Propose a revised version</button></div>
  <details class="revoke"><summary>Revoke approval</summary>
   <p>Matching stops using this fix. Cases already matched stay matched and keep their audit trail. To undo those too, use Reset demo in the queue.</p>
   <label for="revoke-reason">Why are you revoking it?</label><textarea id="revoke-reason" placeholder="e.g. Settlement B confirmed the prefix was a temporary export error"></textarea>
   <div class="actions"><button class="danger" id="revoke-rule">Revoke approval</button></div></details>`;
 }
 const history=ruleEvents.filter(e=>e.rule_id===RULE).slice().reverse();
 app.innerHTML=heading('Fixes','Propose, test and approve the shared prefix fix. Every version and decision is recorded.')+`
 <section class="panel"><h2>Why scope matters</h2><p>Compare an unrestricted prefix fix with the scoped reference rule using the tricky test cases. This comparison does not approve or apply either rule.</p><button id="challenge-story">Compare broad and scoped fixes</button>${challengeError?`<p role="alert">${escape(challengeError)}</p>`:''}${challengeStory?challengeStory.steps.map(step=>`<article class="test-summary-card"><h3>${step.step===1?'Broad fix: ignore prefix across sources and versions':'Scoped fix: Settlement B, format version 2'}</h3><strong>${escape(step.verdict)}</strong><p>${escape(step.summary)}</p><ul>${step.report.results.filter(r=>!r.pass).map(r=>`<li>${escape(r.challenge_id)}: expected ${escape(r.expected)}, got ${escape(r.actual)}. ${escape(r.reason)}</li>`).join('')}</ul></article>`).join(''):''}</section>
 <section class="panel"><ol class="fix-workflow" aria-label="Fix workflow"><li><strong>1. Test</strong><span>Preview matches. No cases change.</span></li><li><strong>2. Approve</strong><span>Give permission. Cases stay open.</span></li><li><strong>3. Apply in queue</strong><span>Check, match and save. Totals update.</span></li></ol>${body}
 <div class="notice"><p>Validation uses the operational database and clock. Approvals persist across restarts until revoked or the demo is reset.</p></div>
 <button id="return-case">${returnCase?'Return to your case':'Back to queue'}</button></section>
 ${versions.length?`<section class="panel"><h2>Version history</h2><div class="table-wrap"><table><thead><tr><th>Version</th><th>Scope</th><th>Status</th><th>Proposed by</th></tr></thead><tbody>${versions.slice().reverse().map(v=>`<tr><td class="mono">v${v.version}</td><td class="scope-cell">${scopeText(v.rule)}</td><td>${statusChip(v.status)}</td><td>${escape(actorText(v.proposed_by))}</td></tr>`).join('')}</tbody></table></div>
 ${history.length?`<details><summary>Decision log (${history.length})</summary><ol class="timeline">${history.map(e=>`<li><small>${escape(String(e.at).slice(11,16))} · ${escape(actorText(e.actor))} · v${e.version} ${escape(e.action)}</small>${escape(e.detail||'')}</li>`).join('')}</ol></details>`:''}</section>`:''}`;
 const on=(id,fn)=>document.querySelector(id)?.addEventListener('click',fn);
 on('#challenge-story',async()=>{if(busy)return;busy=true;document.querySelector('#challenge-story').disabled=true;try{challengeStory=await api('/validation/rules/challenge-story');challengeError='';}catch(e){challengeError=e.message;}finally{busy=false;render();}});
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
 on('#match-in-queue',()=>{selected=null;returnCase=null;view='queue';render();});
 on('#cancel-edit',()=>{ruleEditing=false;render()});
 on('#edit-rule',()=>{ruleEditing=true;render()});
 on('#revise-rule',()=>{ruleEditing=true;render()});
 on('#withdraw-rule',e=>{
  const b=e.currentTarget;if(!b.classList.contains('confirm')){b.classList.add('confirm');b.textContent='Click again to withdraw';return;}
  act(()=>api('/validation/rules/'+RULE+'/withdraw',{actor:'DEMO-ANALYST',reason:'Withdrawn by analyst'}),'Proposal withdrawn. You can register a new version.');
 });
 on('#test-rule',async()=>{
  if(busy)return;busy=true;document.querySelector('#test-rule').disabled=true;
  try{const result=await api('/validation/rules/'+RULE+'/test',{});latestTestReport={version:entry.version,result};await refreshData();render();}catch(e){toast(e.message);}finally{busy=false;const button=document.querySelector('#test-rule');if(button)button.disabled=false;}
 });
 on('#approve-rule',()=>{const reason=document.querySelector('#rule-reason').value.trim();if(!reason)return toast('Enter an approval reason.');act(()=>api('/validation/rules/'+RULE+'/approve',{approver:'DEMO-APPROVER',reason}),'Fix approved only. Next: go to the queue and apply it to eligible cases.');});
 on('#revoke-rule',()=>{const reason=document.querySelector('#revoke-reason').value.trim();if(!reason)return toast('Enter a reason for revoking.');act(()=>api('/validation/rules/'+RULE+'/revoke',{reviewer:'DEMO-APPROVER',reason}),'Approval revoked. New matches will no longer use this fix.');});
 on('#return-case',()=>{selected=returnCase?cases.find(c=>c.id===returnCase.id):null;returnCase=null;view='queue';render();});
}

// ---------- Shared: who did what (from the backend audit trail) ----------
// People act as DEMO-*; ROOTSHIFT-AI/ROOTSHIFT-AGENT is the AI; everything else is the system.
const actorKind=a=>/^DEMO-/i.test(a||'')?'person':/^ROOTSHIFT-(AI|AGENT)/i.test(a||'')?'ai':'system';
const KIND_LABEL={person:'Person',ai:'AI (advisory)',system:'Automatic'};
const toMin=t=>{const m=/(\d{1,2}):(\d{2})/.exec(String(t||''));return m?+m[1]*60+ +m[2]:null};
const EVENT_LABEL={PREVENTED_BY_EARLY_APPROVAL:'Matched under a fix approved before the run',CASE_CREATED:'Case created',AUTOMATIC_RESOLUTION:'Records linked',VERIFICATION_PASSED:'Verification passed',VERIFICATION_FAILED:'Verification failed',MATCH_READY:'Match ready for manual confirmation',RECHECK_STARTED:'Recheck run',HUMAN_REVIEW:'Reviewer decision',AI_INVESTIGATION:'AI investigation',KNOWN_FIX_APPLIED:'Known fix applied automatically',KNOWN_FIX_BLOCKED:'Known fix blocked',ESCALATED:'Escalated',PROPOSED:'Fix proposed',TESTED_PASS:'Fix tests passed',TESTED_FAIL:'Fix tests failed',APPROVED:'Fix approved',REVOKED:'Approval revoked',WITHDRAWN:'Proposal withdrawn',SUPERSEDED:'Fix replaced',REJECTED:'Fix rejected',BASELINE_REGISTERED:'Baseline rule'};
const evLabel=t=>EVENT_LABEL[t]||String(t||'Event').replaceAll('_',' ').toLowerCase().replace(/^./,c=>c.toUpperCase());
function allEvents(){
 const caseEvents=cases.flatMap(c=>c.events.map((e,i)=>({time:e.time,actor:e.actor,type:e.type,text:e.text,case:c.id,caseType:c.type,order:i})));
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
 const stats=cases.map(c=>({c,...caseStats(c)}));
 const resolved=stats.filter(s=>s.c.status==='Resolved'),auto=stats.filter(s=>s.auto),oneClick=stats.filter(s=>s.byPerson);
 const touched=stats.filter(s=>s.human>0).length;
 const ruleHuman=ruleEvents.filter(e=>actorKind(e.actor)==='person').length;
 const batches=new Set(cases.flatMap(c=>c.events.filter(e=>actorKind(e.actor)==='person').map(batchOf).filter(Boolean)));
 const humanActions=stats.reduce((t,s)=>t+s.human,0)+ruleHuman+batches.size;
 const acc=backendMetrics.verified_auto_resolution_accuracy||{};
 const times=resolved.map(s=>s.minutes).filter(m=>m!=null);
 const pct=(a,b)=>b?Math.round(a/b*100)+'%':'—';
 const tile=(value,label,sub)=>`<div class="kpi"><div class="kpi-value">${value}</div><div class="kpi-label">${label}</div><p>${sub}</p></div>`;
 const types=[...new Set(cases.map(c=>c.type))];
 const row=t=>{const s=stats.filter(x=>x.c.type===t);const r=s.filter(x=>x.c.status==='Resolved');const tm=r.map(x=>x.minutes).filter(m=>m!=null);
  return `<tr><td><span class="type"><span class="swatch k-${TYPES[t]}"></span>${t}</span></td><td class="num">${s.length}</td><td class="num">${r.length}</td><td class="num">${s.filter(x=>x.auto).length}</td><td class="num">${s.filter(x=>x.c.status==='Pending').length}</td><td class="num">${s.filter(x=>x.c.status!=='Resolved'&&x.c.status!=='Pending').length}</td><td class="num">${fmtMin(avg(tm))}</td><td class="num">${s.reduce((t,x)=>t+x.human,0)+new Set(s.flatMap(x=>x.c.events.filter(e=>actorKind(e.actor)==='person').map(batchOf).filter(Boolean))).size}</td></tr>`};
 app.innerHTML=heading('Results','How the exceptions in today\'s batch were handled, measured from the saved audit trail.')+composition()
 +`<section class="kpis" aria-label="Key measures">
  ${tile(`${resolved.length}<span class="of">/ ${cases.length}</span>`,'Exceptions resolved',`${pct(resolved.length,cases.length)} of today's exceptions are matched and verified.`)}
  ${tile(auto.length,'Resolved with no person involved',`Rechecks that closed on their own. ${oneClick.length} more closed after one analyst click.`)}
  ${tile(humanActions,'Human actions recorded so far',`${resolved.length?`Assumed manual baseline: at least ${resolved.length} decision${resolved.length===1?'':'s'} to close the ${resolved.length} resolved case${resolved.length===1?'':'s'} by hand, one each. `:''}Recorded: ${[touched?`${touched} on individual case${touched===1?'':'s'}`:'',ruleHuman?`${ruleHuman} on the proposed fix`:'',batches.size?`${batches.size} Apply fix click${batches.size===1?'':'s'}`:''].filter(Boolean).join(', ')||'none yet'}.`)}
  ${tile(fmtMin(avg(times)),'Average time to resolve',`From detection to verified match, on the demo clock (${times.length} case${times.length===1?'':'s'}).`)}
  ${tile(acc.denominator?`${acc.numerator}<span class="of">/ ${acc.denominator}</span>`:'—','Links that passed verification',acc.denominator?'Every link is re-checked after it is made. Failed checks keep the case open.':'No links made yet.')}
 </section>
 <section class="panel"><div class="panel-head"><h2>By exception type</h2><p>What happened to each kind of exception.</p></div>
 <div class="table-wrap"><table><thead><tr><th>Exception type</th><th class="num">Cases</th><th class="num">Resolved</th><th class="num">No person needed</th><th class="num">Waiting</th><th class="num">Still open</th><th class="num">Avg time to resolve</th><th class="num">Human actions</th></tr></thead><tbody>${types.map(row).join('')}</tbody></table></div>
 <p class="footer">Times use the demo clock, which only moves when you advance it, so cases matched at 09:00 show under 1 minute. Amount mismatches are never resolved automatically; they always go to a person.</p></section>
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
 app.innerHTML=`<section class="panel empty-db"><h1>The database is empty</h1><p>There are no transactions to reconcile yet. Load the synthetic demo data to start: 200 ledger transactions, their settlement records and processing logs.</p><div class="actions"><button class="primary" id="load-demo">${icon('layers')}Load the demo data</button></div><p class="footer">This is the same as Reset demo: the clock starts at 09:00 and every case is new.</p></section>`;
 document.querySelector('#load-demo').onclick=()=>act(async()=>{await api('/demo/reset',{});view='desk';},'Demo data loaded.');
}

async function init(){
 document.querySelector('.demo').textContent='Connecting…';
 app.innerHTML='<section class="panel"><p>Loading saved cases from the backend…</p></section>';
 try{await refreshData();render();api('/orchestrator/progress').then(p=>{if(p.status==='running'&&!runBusy){runProgress=p;followRun();render();}else if(p.status==='failed'&&!runBusy){runError=p.error||'The morning run failed.';render();}}).catch(()=>{});}
 catch(e){document.querySelector('.demo').textContent='Backend offline';app.innerHTML=`<section class="panel"><h1>Backend unavailable</h1><p>${escape(e.message)}</p><p>Run <code>npm start</code> inside the backend folder, then retry. The website expects http://localhost:3000.</p><button id="retry">Retry connection</button></section>`;document.querySelector('#retry').onclick=init;}
}
document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>{view=b.dataset.view;selected=null;returnCase=null;ruleEditing=false;render()});document.querySelector('.brand').onclick=e=>{e.preventDefault();view='desk';selected=null;render()};init();

document.querySelector('#nav-auto').addEventListener('change',event=>{
 autoInvestigate=event.target.checked;
 if(autoInvestigate&&selected&&investigations[selected.id]?.state==='idle')delete investigations[selected.id];
 render();
});
document.addEventListener('click',event=>{const menu=document.querySelector('#nav-more');if(!menu.contains(event.target))menu.open=false;});
document.addEventListener('keydown',event=>{if(event.key==='Escape'){const menu=document.querySelector('#nav-more');if(menu.open){menu.open=false;menu.querySelector('summary').focus();}}});
