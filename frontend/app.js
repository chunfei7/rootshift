import {mountEvaluation} from './ai-evaluation.mjs';
import {proposalDraft} from './proposal-draft.mjs';
import {renderTestReport,renderCaseDistribution} from './report-view.mjs';
import {createApi,loadWorkspace} from './api.mjs';
import {fields,normalise,candidates,classify,canLink} from './engine.mjs';
const app=document.querySelector('#app');
const escape=s=>String(s??'—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=l=>new Intl.NumberFormat('en-SG',{style:'currency',currency:l.currency}).format(l.amount_minor/100);
let ledger=[],settlements=[],logs=[],cases=[],links={},approved=false,view='queue',selected=null,query='',filter='All statuses',type='All types',clock='09:00',arrived=false,page=1;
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
 if(oldState!==newState||oldClock!==clock){for(const k in investigations)delete investigations[k];groupInv=null;}
 ledger=cases.map(c=>c.l);settlements=[...new Map(cases.flatMap(c=>c.settlements).map(s=>[s.settlement_id,s])).values()];
 logs=cases.flatMap(c=>(c.raw.evidence?.processing_logs||[]).map(l=>({...l,event_id:l.id,timestamp:l.event_time,reference:c.l.reference})));
 audit.splice(0,audit.length,...cases.flatMap(c=>c.events));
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
// Shared root cause (workflow step 5): {state, data, error}. Advisory only.
let groupInv=null;
let focusedIssue='Prefix mismatch';
async function ensureGroupInvestigation(force=false){
 if(groupInv?.state==='loading'||(!force&&groupInv))return;
 const requestState={state:'loading'};groupInv=requestState;paintQueue();
 try{
  let data=force?null:(await api('/root-cause')).root_cause;
  if(!data)data=(await api('/root-cause/investigate',{})).root_cause;
  if(groupInv!==requestState)return;groupInv={state:'done',data};
 }catch(e){if(groupInv===requestState)groupInv={state:'error',error:e.message};}
 paintQueue();
}
function paintQueue(){if(!selected&&view==='queue'&&!busy)render();}
const ACTION_LABEL={PROPOSE_REFERENCE_LINK:'Link the matching records, after the backend checks pass',RECHECK_LATER:'Wait and recheck when the settlement arrives',ESCALATE_ANALYST:'Send to an analyst for review',NO_ACTION:'No action needed',REQUEST_EVIDENCE:'Request the missing evidence'};
const asList=v=>v==null||v===''?[]:Array.isArray(v)?v.map(x=>typeof x==='string'?x:JSON.stringify(x)):[typeof v==='string'?v:JSON.stringify(v)];
async function ensureInvestigation(c,force=false){
 const id=c.id;if(investigations[id]?.state==='loading'||(!force&&investigations[id]))return;
 const requestState={state:'loading'};investigations[id]=requestState;paint(id);
 try{
  let data=force?null:(await api('/cases/'+encodeURIComponent(id)+'/investigation')).investigation;
  if(!data)data=(await api('/cases/'+encodeURIComponent(id)+'/investigate',{})).investigation;
  if(investigations[id]!==requestState)return;investigations[id]={state:'done',data};
  try{await refreshData();}catch(_){}
 }catch(e){if(investigations[id]===requestState)investigations[id]={state:'error',error:e.message};}
 paint(id);
}
// Re-render only if the person is still looking at that case.
function paint(id){if(selected?.id===id&&!busy)render();}
function aiPanel(c){
 const inv=investigations[c.id]||{state:'idle'};
 if(inv.state==='idle')return `<p>${escape(explanation(c))}</p><p class="footer">Rule-based summary. Qwen has not been requested in this session.</p><button id="ai-rerun">Run Qwen investigation</button>`;
 if(inv.state==='loading')return `<div class="ai-box loading"><span class="spinner" aria-hidden="true"></span><p>ROOTSHIFT AI is investigating this case. This can take up to 90 seconds.</p></div><p class="footer">Rule-based summary while you wait: ${escape(explanation(c))}</p>`;
 if(inv.state==='error')return `<p>${explanation(c)}</p><div class="notice warn">${icon('alert')}<p><strong>AI investigation unavailable.</strong> ${escape(inv.error)}</p></div><span class="badge plain ai-note">Rule-based explanation</span> <button class="ghost" id="ai-rerun">Retry AI investigation</button>`;
 const d=inv.data,r=d.ai_report||{},live=r.ai_enabled===true;
 const text=live?r.ai_explanation:(d.explanation||explanation(c));
 const missing=[...new Set([...asList(live?r.missing_information:null),...asList(d.missing_information)])];
 const risks=asList(r.risk_notes);
 return `<p class="ai-text">${escape(text)}</p>
 <dl class="ai-facts">
  <div><dt>Likely cause</dt><dd>${escape(live&&r.likely_root_cause?r.likely_root_cause:String(d.root_cause||'').replaceAll('_',' ').toLowerCase())}</dd></div>
  <div><dt>Suggested next step</dt><dd>${escape(ACTION_LABEL[d.proposed_action]||d.proposed_action)}</dd></div>
 </dl>
 ${asList(d.evidence_used).length?`<h3>Evidence used</h3><ul class="ai-list">${asList(d.evidence_used).map(x=>`<li>${escape(x)}</li>`).join('')}</ul>`:''}
 ${missing.length?`<h3>Missing information</h3><ul class="ai-list">${missing.map(x=>`<li>${escape(x)}</li>`).join('')}</ul>`:''}
 ${risks.length?`<h3>Risk notes</h3><ul class="ai-list">${risks.map(x=>`<li>${escape(x)}</li>`).join('')}</ul>`:''}
 <div class="ai-meta"><span class="badge plain ai-note ${live?'live':''}">${live?'AI investigation · Qwen':'Rule-based investigation · Qwen not used'}</span><span>Advisory only. The backend's checks decide what can be done.</span>${d.saved_at?`<span>Saved ${escape(d.saved_at)} SGT</span>`:''}<button class="ghost" id="ai-rerun">Re-run investigation</button></div>
 ${!live&&r.limitations?`<p class="footer">${escape(r.limitations)}</p>`:''}${orchestrationPanel(d.orchestration)}`;
}
function orchestrationPanel(o){
 if(!o)return '';
 const sp=o.specialist||{},or=o.orchestrator||{},agreed=String(or.rules_check||'').startsWith('agreed');
 return `<div class="orch"><h3>How the agents handled it</h3><ol class="orch-steps">
  <li><strong>Orchestrator agent</strong> picked the <strong>${escape(AGENT_NAMES[or.choice]||or.choice||sp.name)}</strong>. ${escape(or.reason||'')} <span class="rules-check ${agreed?'ok':''}">Rules check: ${escape(or.rules_check||'rules only')}</span></li>
  <li><strong>${escape(sp.name||'Specialist')}</strong>: ${escape(sp.job||'')} <span class="never">Never: ${escape(sp.never||'')}</span></li>
  <li><strong>Read-only tools</strong>: ${(o.tools_used||[]).length?o.tools_used.map(t=>`<code>${escape(t)}</code>`).join(' '):'none used'} · ${o.lookups_used||0} of ${o.lookup_budget||10} lookups</li>
  <li><strong>Finish</strong>: ${o.finish_status==='done'?'done':'stopped, handed to a person'}. ${escape(sp.finish||'')}</li></ol>
 <p class="footer">${o.mode==='qwen-agent'?'Qwen-Agent · Qwen models via Alibaba Cloud. Agents only read and suggest.':'Rule-based route · Qwen not used. Agents only read and suggest.'}</p></div>`;
}
// The agent's prepared decision for a person: accept in one click, or edit it under Human review options.
function decisionCard(c){
 const d=investigations[c.id]?.data?.orchestration?.decision_draft;
 if(!d||c.status==='Resolved'||c.status==='Escalated')return '';
 return `<div class="decision-card"><h3>Prepared decision</h3><p>The agent recommends <strong>${escape(DECISION_LABEL[d.recommended_decision]||d.recommended_decision)}</strong>. ${escape(d.reason||'')}</p>
 ${d.draft_query?`<details><summary>Draft query to the settlement team</summary><p class="draft">${escape(d.draft_query)}</p></details>`:''}
 <div class="actions"><button class="primary" id="accept-draft">Accept: ${escape(DECISION_LABEL[d.recommended_decision]||d.recommended_decision)}</button><span class="footer">Or change it under Human review options.</span></div></div>`;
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
const actorText=a=>ACTOR_NAME[a]||(/^ROOTSHIFT-AI/.test(a||'')?'AI (Qwen)':a);
const advanceLabel=()=>clock==='09:00'?'Simulate 15 minutes passing':'Simulate time to 10:00';

// ---------- Step-by-step guide: always shows the one next thing to do ----------
let guideHidden=(()=>{try{return localStorage.getItem('rs-guide-hidden')==='1'}catch(_){return false}})();
function guideSteps(){
 const pc=prefixCases(),amount=cases.filter(c=>c.type==='Amount mismatch');
 const eligible=pc.filter(c=>c.status!=='Resolved'&&readyToResolve(c)).length;
 return [
  {title:'Approve the fix',done:approved,
   text:`${pc.length} transactions fail for the same reason: settlement system B adds "OCBC-" to the front of references. Review the suggested fix, test it, then approve it. Nothing changes until you do.`,
   button:'Review the fix',run:()=>openSuggestedFix(null,true)},
  {title:`Match the ${pc.length} prefix cases`,done:pc.every(c=>c.status==='Resolved'),
   text:approved?'The fix is approved. Apply it: ROOTSHIFT re-checks each case and only links records whose amount, account and date all match.':'Approve the fix first. Approval only gives permission; this step applies it.',
   button:approved&&eligible?`Apply fix to ${eligible} cases`:null,run:resolveGroup},
  {title:'Let 15 minutes pass',done:clock!=='09:00',
   text:'Some settlement records arrive late. Simulate 15 minutes passing: ROOTSHIFT rechecks them and closes the safe ones by itself, with no one clicking anything.',
   button:'Simulate 15 minutes',run:advance},
  {title:'Review an amount mismatch',done:amount.some(c=>c.status==='Escalated'||!!c.raw.reviewer?.decision),
   text:'When amounts differ, ROOTSHIFT never fixes it automatically. Open a case, check the evidence and send it to a reviewer with a reason.',
   button:'Open an amount mismatch',run:()=>{selected=amount.find(c=>c.status!=='Resolved')||amount[0];render();}},
 ];
}
function guide(){
 if(guideHidden)return `<div class="guide-min"><button class="ghost" id="guide-show">${icon('info')}Show the step-by-step guide</button></div>`;
 const steps=guideSteps(),current=steps.find(s=>!s.done);
 const list=`<ol class="guide-steps">${steps.map((s,i)=>`<li class="${s.done?'done':s===current?'current':''}"><span class="n">${s.done?icon('check'):i+1}</span><span>${escape(s.title)}</span></li>`).join('')}</ol>`;
 const next=current
  ?`<div class="guide-next"><div><strong>Next: ${escape(current.title)}</strong><p>${escape(current.text)}</p></div>${current.button?`<button class="primary" id="guide-go">${escape(current.button)}</button>`:''}</div>`
  :`<div class="guide-next"><div><strong>All steps done</strong><p>See what ROOTSHIFT achieved: how many cases closed, how many needed a person, and how long it took.</p></div><button class="primary" id="guide-results">See the results</button></div>`;
 return `<section class="panel guide" aria-label="Step-by-step guide"><div class="guide-top"><p><strong>ROOTSHIFT</strong> finds transactions where the bank's records and the settlement records don't match, fixes the safe ones and sends the rest to a person.</p><button class="ghost" id="guide-hide">Hide guide</button></div>${list}${next}</section>`;
}
function bindGuide(){
 const current=guideSteps().find(s=>!s.done);
 document.querySelector('#guide-go')?.addEventListener('click',()=>current?.run());
 document.querySelector('#guide-results')?.addEventListener('click',()=>{view='metrics';render();});
 document.querySelector('#guide-hide')?.addEventListener('click',()=>{guideHidden=true;try{localStorage.setItem('rs-guide-hidden','1')}catch(_){}render();});
 document.querySelector('#guide-show')?.addEventListener('click',()=>{guideHidden=false;try{localStorage.removeItem('rs-guide-hidden')}catch(_){}render();});
}

const badge=c=>`<span class="badge ${c.status.toLowerCase()}">${escape(STATUS_TEXT[c.status]||c.status)}</span>`;
// Risk decides who acts: low = the system, medium = a manager signs off once, high = a person every time.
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
 document.querySelector('#breadcrumb').textContent=selected?'Case workspace':({queue:'Exception queue',rules:'Proposed fixes',metrics:'Performance',audit:'Audit trail',demo:'Demo',evaluation:'Qwen evaluation'})[view];
 document.querySelector('#clock').textContent=`${clock} SGT`;
 // Open each new screen at the top; re-renders of the same screen keep their place.
 const screen=selected?'case:'+selected.id:view;if(screen!==render.screen){render.screen=screen;window.scrollTo(0,0)}
 if(!backendMetrics.total_ledger_transactions){selected=null;return emptyState();}
 if(selected){detail();if(autoInvestigate)ensureInvestigation(selected);return;}if(view==='rules')return rules();if(view==='metrics')return metrics();if(view==='audit')return auditView();if(view==='evaluation')return mountEvaluation(app,{cases,api});if(view==='demo')return demoView();queue();
}

// The shared root cause behind the prefix cases, shown at the top of the queue.
function rootCause(){
 const group=prefixCases();if(!group.length)return '';
 const done=group.filter(c=>c.status==='Resolved').length,total=group.length;
 const example=group[0],s=related(example)[0];
 const eligible=group.filter(c=>c.status!=='Resolved'&&readyToResolve(c)).length;
 const side=!approved
  ?`<span class="state">${icon('shield')}Fix needs your approval</span><p>One fix could clear all ${total} cases. Nothing changes until a person approves it.</p><button class="primary" id="cause-review">Review proposed fix</button>`
  :done===total
  ?`<span class="state ok">${icon('check')}All ${total} matched and verified</span><div class="progress"><span style="width:100%"></span></div><p>Every link passed all the matching checks. Original records are unchanged.</p>`
  :`<span class="state ok">${icon('check')}Approved · ready to apply</span><div class="progress"><span style="width:${done/total*100}%"></span></div><p><span class="mono">${done} of ${total}</span> matched. Approval only gives permission. Click below to apply the fix; totals update after successful matches are saved.</p><button class="primary" id="cause-run" ${eligible?'':'disabled'}>Apply fix · check &amp; match ${eligible} cases</button>`;
 const g=groupInv?.state==='done'?groupInv.data:null,f=g?.group,ai=g?.ai_report||{},live=ai.ai_enabled===true;
 const supported=f?.evidence_status==='SUPPORTED_BY_LOG',slog=f?.supporting_logs?.[0];
 const text=groupInv?.state==='done'&&f?(live?ai.summary:g.summary):`Settlement system B's new file format adds <code>${PREFIX}</code> to the start of transaction references, so they no longer match the bank's records. The amounts are unaffected.`;
 const status=!groupInv?`<span class="badge plain ai-note">Standard explanation</span><button class="ghost" id="cause-ai-rerun">Explain with AI (Qwen)</button>`:groupInv.state==='loading'?`<span class="badge plain ai-note"><span class="spinner sm" aria-hidden="true"></span>ROOTSHIFT AI is analysing the shared cause…</span>`
  :groupInv.state==='error'?`<span class="badge plain ai-note">Rule-based summary · AI unavailable</span><button class="ghost" id="cause-ai-rerun">Retry</button><span class="ai-error">${escape(groupInv.error)}</span>`
  :`<span class="evidence-status ${supported?'ok':'hyp'}">${icon(supported?'check':'alert')}${supported?'Confirmed by system log':'Likely cause · not yet confirmed'}</span><span class="badge plain ai-note ${live?'live':''}">${live?'Explained by AI (Qwen)':'Standard explanation'}</span><button class="ghost" id="cause-ai-rerun">Re-run</button>`;
 return `<section class="cause" aria-label="Shared root cause">
  <div class="cause-main">
   <div class="cause-count"><span class="n">${f?.count??total}</span><h2>${live&&ai.headline?escape(ai.headline):'transactions fail for the same reason'}</h2></div>
   <p>${groupInv?.state==='done'&&f?escape(text):text}</p>
   ${s?`<div class="transform"><span class="ref">${prefixRef(s.reference)}</span>${icon('arrow')}<span class="ref">${escape(example.l.reference)}</span></div>`:''}
   <div class="scope"><span class="chip">Settlement system B only</span><span class="chip">New file format (v2) only</span><span class="chip">Original records never changed</span></div>
   ${slog?`<div class="evidence-line">${icon('log')}<span>System log at ${escape(String(slog.timestamp).slice(11,16))}: “${escape(slog.message)}”</span></div>`:''}
   ${live&&asList(ai.caveats).length?`<p class="footer">Caveats: ${asList(ai.caveats).map(escape).join(' · ')}</p>`:''}
   <div class="ai-meta">${status}</div>
  </div>
  <div class="cause-side">${side}</div></section>`;
}

function issueFocus(){
 const kinds=Object.keys(TYPES),remaining=k=>cases.filter(c=>c.type===k&&c.status!=='Resolved');
 if(!remaining(focusedIssue).length){
  const index=kinds.indexOf(focusedIssue);
  focusedIssue=[...kinds.slice(index+1),...kinds.slice(0,index+1)].find(k=>remaining(k).length)||null;
 }
 const selector=`<section class="panel issue-selector"><label for="issue-focus">Work on an issue</label><select id="issue-focus">${kinds.map(k=>`<option value="${escape(k)}" ${k===focusedIssue?'selected':''} ${remaining(k).length?'':'disabled'}>${escape(k)} · ${remaining(k).length} open</option>`).join('')}</select><p class="footer">Choose any open issue. When all its cases are resolved, the next open issue appears here.</p></section>`;
 if(!focusedIssue)return '<section class="panel"><h2>All issues resolved</h2><p>Saved cases remain available in the queue and audit trail.</p></section>';
 if(focusedIssue==='Prefix mismatch')return selector+rootCause();
 const open=remaining(focusedIssue),all=cases.filter(c=>c.type===focusedIssue),ready=open.filter(readyToResolve);
 const descriptions={
  'Delayed settlement':'Settlement records are missing or arrived later. Advancing the demo checks arrivals; valid unique matches resolve automatically after all backend controls pass.',
  'Amount mismatch':'Ledger and settlement amounts differ. Review the records and send the discrepancy for analyst follow-up; amounts are never changed automatically.',
  'Ambiguous match':'More than one record may match. Review the candidates and escalate if needed. A non-unique match cannot be resolved automatically.'
 };
 const next=ready[0]||open.find(c=>c.status!=='Escalated')||open[0];
 return selector+`<section class="cause" aria-label="Selected issue"><div class="cause-main"><div class="cause-count"><span class="n">${open.length}</span><h2>${escape(focusedIssue)}</h2></div><p>${descriptions[focusedIssue]}</p><p>${all.length-open.length} of ${all.length} resolved${ready.length?` · ${ready.length} ready for confirmation`:''}</p><p class="footer">Escalated cases remain unresolved and stay in this count.</p></div><div class="cause-side"><strong>Next case: ${escape(next.id)}</strong><p>${escape(nextAction(next))}</p><button class="primary" id="open-focused-case" data-id="${escape(next.id)}">Open case</button><button class="ghost" id="filter-focused">Show these cases in queue</button></div></section>`;
}

function nextAction(c){return c.status==='Resolved'?'View receipt':c.status==='Escalated'?'With a reviewer':c.type==='Delayed settlement'?(readyToResolve(c)?'Confirm match':related(c).length?'Review evidence':'Wait for settlement'):c.type==='Prefix mismatch'?(approved?'Match records':'Approve the fix first'):'Review evidence'}

function queue(){
 app.innerHTML=heading('Exception queue','Transactions where the bank\'s records and the settlement records don\'t match. Follow the guide below, or open any case.',`<div class="heading-actions"><button id="reset-demo" class="ghost" title="Restore all cases, the clock and rule approvals to the start of the demo">${icon('reset')}Reset demo</button><button id="advance" ${clock==='10:00'?'disabled':''}>${icon('clock')}${advanceLabel()}</button></div>`)
 +guide()+composition()+`<details class="panel inject-panel"><summary>Add a test exception (advanced)</summary><p>Add a synthetic transaction to the live demo. It follows the same matching and review controls as existing cases.</p><div class="actions"><select id="inject-type" aria-label="Exception to inject">${[['PREFIX_MISMATCH','Prefix mismatch'],['AMOUNT_MISMATCH','Amount mismatch'],['DELAYED_SETTLEMENT','Delayed settlement'],['AMBIGUOUS','Ambiguous match'],['WRONG_VERSION','Wrong format version'],['PREFIX_COLLISION','Prefix collision']].map(([value,label])=>`<option value="${value}">${label}</option>`).join('')}</select><button class="primary" id="inject-exception">Inject exception</button></div><p class="footer">A collision scenario may match exactly under the baseline without creating an exception. Delayed records arrive 15 demo minutes after injection.</p></details>`+issueFocus()
 +`<section class="panel"><div class="toolbar"><input id="search" type="search" aria-label="Search cases" placeholder="Search case or transaction reference" value="${escape(query)}"><select id="status" aria-label="Filter by status">${['All statuses','New','Pending','Ready for review','Resolved','Escalated'].map(x=>`<option value="${x}" ${x===filter?'selected':''}>${STATUS_TEXT[x]||x}</option>`).join('')}</select><select id="type" aria-label="Filter by type">${['All types',...Object.keys(TYPES)].map(x=>`<option ${x===type?'selected':''}>${x}</option>`).join('')}</select><span class="spacer"></span><span id="result-count" class="footer" style="margin:0"></span></div>
 <div class="table-wrap"><table><thead><tr><th>Case / reference</th><th>Exception type</th><th class="num">Amount</th><th>Status</th><th>Next action</th></tr></thead><tbody id="rows"></tbody></table></div><nav class="pager" id="pager" aria-label="Case pages"></nav></section>
 <p class="footer">${backendMetrics.exact_matches_reconciled} exact matches · Cases and actions saved in the backend database</p>`;
 rows();bindGuide();
 document.querySelector('#issue-focus')?.addEventListener('change',e=>{focusedIssue=e.target.value;render();});
 document.querySelector('#open-focused-case')?.addEventListener('click',e=>{selected=cases.find(c=>c.id===e.currentTarget.dataset.id);render();});
 document.querySelector('#filter-focused')?.addEventListener('click',()=>{type=focusedIssue;filter='All statuses';query='';page=1;render();document.querySelector('#rows')?.scrollIntoView({block:'center'});});
 document.querySelector('#search').oninput=e=>{query=e.target.value;page=1;rows()};
 document.querySelector('#status').onchange=e=>{filter=e.target.value;page=1;rows()};
 document.querySelector('#type').onchange=e=>{type=e.target.value;page=1;rows()};
 document.querySelector('#inject-exception').onclick=()=>{const kind=document.querySelector('#inject-type').value;act(async()=>{const result=await api('/simulation/inject',{type:kind});if(result.case){focusedIssue=result.case.type;type=result.case.type;query='';filter='All statuses';page=1;}},'Synthetic transaction injected. Queue and totals refreshed.');};
 document.querySelector('#advance').onclick=advance;
 document.querySelector('#reset-demo').onclick=e=>resetDemo(e.currentTarget);
 document.querySelector('#cause-review')?.addEventListener('click',()=>openSuggestedFix());
 document.querySelector('#cause-run')?.addEventListener('click',resolveGroup);
 document.querySelector('#cause-ai-rerun')?.addEventListener('click',()=>ensureGroupInvestigation(true));
 // Shared root-cause AI runs only from its explicit button.
}

function demoView(){
 const unresolved=cases.filter(c=>c.status!=='Resolved').length;
 app.innerHTML=heading('Demo','A short walkthrough using synthetic data and the live backend.', '<button id="open-evaluation">Evaluate saved Qwen reports</button>')+`
 <section class="panel demo-panel"><h2>Run a scenario</h2><p>Inject an exception, inspect its evidence in the queue, and show how ROOTSHIFT handles it.</p>
 <div class="actions"><select id="demo-inject-type" aria-label="Demo exception type">${[['PREFIX_MISMATCH','Prefix mismatch'],['AMOUNT_MISMATCH','Amount mismatch'],['DELAYED_SETTLEMENT','Delayed settlement'],['AMBIGUOUS','Ambiguous match'],['WRONG_VERSION','Wrong format version'],['PREFIX_COLLISION','Prefix collision']].map(([value,label])=>`<option value="${value}">${label}</option>`).join('')}</select><button class="primary" id="demo-inject">Inject exception</button></div>
 <p class="footer">${unresolved} open cases · ${clock} SGT. An exact match or collision may be handled without creating a new exception case.</p></section>
 <section class="panel demo-panel"><h2>Show what happens next</h2><p>Advance the simulated clock to receive delayed settlements. Safe, unique matches resolve after the backend checks pass.</p><div class="actions"><button id="demo-advance" ${clock==='10:00'?'disabled':''}>${advanceLabel()}</button><button id="demo-queue">Open exception queue</button><button id="demo-audit">View audit trail</button></div></section>
 <section class="panel demo-panel"><h2>Start over</h2><p>Reset restores the synthetic cases, clock and rule approvals. This requires two clicks.</p><button class="ghost" id="reset-demo">${icon('reset')}Reset demo</button></section>`;
 document.querySelector('#open-evaluation').onclick=()=>{view='evaluation';render();};
 document.querySelector('#demo-inject').onclick=()=>{const kind=document.querySelector('#demo-inject-type').value;act(async()=>{const result=await api('/simulation/inject',{type:kind});view='queue';if(result.case){focusedIssue=result.case.type;type=result.case.type;query='';filter='All statuses';page=1;}},'Synthetic transaction injected. Queue and totals refreshed.');};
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
 return `<section class="panel"><h2>Evidence from other cases</h2><p>Two examples with the same issue type. Compare the actual records below, or open a case for its complete evidence and history.</p>${peers.length?peers.map(c=>`<article class="peer-evidence"><div class="panel-head"><h3><button class="case-link" data-evidence-case="${escape(c.id)}">Open ${escape(c.id)}</button></h3>${badge(c)}</div><p class="footer">Ledger record ${escape(c.l.ledger_id)} · ${escape(c.type)} · ${c.settlements.length} related settlement record(s)</p>${c.settlements.length?c.settlements.map(record=>`<p class="footer">Settlement record ${escape(record.settlement_id)}</p>${comparison(c.l,record)}`).join(''):comparison(c.l,null)}</article>`).join(''):'<p>No other cases with this issue type are available.</p>'}</section>`;
}

function detail(){
 const c=selected,rs=related(c),s=rs[0],found=candidates(c.l,settlements,approved);
 const resolved=c.status==='Resolved',ready=readyToResolve(c);
 const needsFix=c.type==='Prefix mismatch'&&!approved;
 const waiting=c.type==='Delayed settlement'&&!rs.length&&c.status==='Pending';
 const controls=c.raw.controls;const checks=[['Settlement record received',controls.settlement_record_received],['Required fields match',controls.required_fields_match],['One eligible settlement match',controls.unique_match],['Comparison approved',c.type!=='Prefix mismatch'||approved]];
 const next=resolved?'No further action is needed.':needsFix?'Review the proposed fix first. Once approved, return here to check and match this transaction.':ready?'Matching checks passed. This case is still open. Review the evidence, then confirm the match to link the records and close it.':waiting?'Wait for the settlement record. Use the demo time controls in the queue to simulate its arrival.':'Send this case for human review. It cannot be matched automatically.';
 const step=resolved?4:3;
 app.innerHTML=`<button class="back ghost" id="back">${icon('back')}Back to queue</button>`
 +`<div class="heading"><div><h1>${c.id} · ${c.type}</h1><div class="heading-meta"><span class="mono">${escape(c.l.reference)}</span><span aria-hidden="true">·</span><span class="mono">${money(c.l)}</span>${badge(c)}${riskBadge(c)}</div>${c.raw.risk?`<p class="risk-reason">${escape(c.raw.risk.reason)}</p>`:''}</div></div>`
 +`<ol class="stepper">${['What happened','Evidence','Next action','Result'].map((t,i)=>`<li class="${i+1<step||resolved?'done':i+1===step?'current':''}">${t}</li>`).join('')}</ol>
 <section class="panel"><h2>What happened</h2><p class="footer">${autoInvestigate?'Investigations load automatically for opened cases; saved results are reused. Re-run requests a fresh report.':'Qwen runs only when you click Run investigation. Enable auto-run from More in the top navbar to investigate cases as you open them.'}</p>${aiPanel(c)}<p><a href="#case-record-evidence">View the records for ${escape(c.id)}</a></p>${renderCaseDistribution(cases,c.type)}</section>
 <section class="panel" id="case-record-evidence"><div class="panel-head"><h2>Evidence · ${escape(c.id)}</h2><p>Bank record against settlement record, field by field.</p></div>${comparison(c.l,s)}
 ${rs.length>1?`<div class="notice warn">${icon('alert')}<p>There are ${rs.length} possible matches: <span class="mono">${rs.map(s=>escape(s.settlement_id)).join(', ')}</span>. A person must investigate which is correct.</p></div>`:''}
 <details><summary>Supporting logs and record IDs</summary><p class="footer">Ledger <span class="mono">${escape(c.l.ledger_id)}</span>${rs.map(s=>` · Settlement <span class="mono">${escape(s.settlement_id)}</span>`).join('')}</p>${logs.filter(l=>l.reference===c.l.reference||(c.type==='Prefix mismatch'&&l.event_type==='EXPORT_CONFIG_CHANGE')).map(l=>`<div class="notice">${icon('log')}<p><span class="mono">${escape(l.event_id)} · ${escape(l.timestamp)}</span><br>${escape(l.message)}</p></div>`).join('')||'<p>No supporting log is available for this case.</p>'}</details></section>
 ${relatedCaseEvidence(c)}<section class="panel"><h2>Next action</h2>${c.raw.reviewer?.decision==='OVERRIDE_KEEP_OPEN'?'<div class="notice warn"><p><strong>Reviewer hold active.</strong> Automatic delayed-settlement matching is paused. Record a normal review decision to release the hold, or manually check and match when eligible.</p></div>':''}<p>${next}</p>
 ${decisionCard(c)}${needsFix?`<button class="primary" id="go-rules">Review proposed fix</button>`:ready?`<button class="primary" id="resolve">${icon('shield')}${c.type==='Delayed settlement'?'Confirm match':'Match these records'}</button>`:''}
 ${!resolved?`<details><summary>Matching checks</summary><ul class="checks">${checks.map(([label,ok])=>`<li class="${ok?'pass':'fail'}">${icon(ok?'check':'circle')}<span>${label}</span></li>`).join('')}</ul><p class="footer">Before linking, the system also checks that neither record is linked elsewhere and that the settlement has only one eligible bank record.</p></details>
 <details ${!ready&&!needsFix&&!waiting?'open':''}><summary>Human review options</summary><p>Record a review decision. The case stays open for follow-up; this does not change transaction amounts.</p>${investigations[c.id]?.data?.ai_report?.recommended_next_step?`<label style="display:flex;align-items:center;gap:8px"><input style="width:16px;height:16px;padding:0" type="checkbox" id="override-ai"> Override the saved AI recommendation</label><p class="footer">Original recommendation: ${escape(investigations[c.id].data.ai_report.recommended_next_step)}. Keeping an override open pauses automatic delayed-settlement matching until you record a normal review decision or manually match it.</p>`:''}<label for="reason">Why are you taking this action?</label><textarea id="reason" placeholder="Enter your reason and the next step"></textarea><div class="actions"><button data-decision="KEEP_OPEN">Keep open for investigation</button><button data-decision="ESCALATE">Send for review</button></div></details>`:''}</section>
 <section class="panel"><h2>Result</h2>${resolved?`<div class="notice ok">${icon('check')}<p><strong>Matched and verified.</strong> <span class="mono">${escape(c.l.ledger_id)}</span> has a saved resolution: <span class="mono">${escape(c.raw.resolution)}</span>. See the backend audit history below for the verification record.</p></div>`:`<p>${c.status==='Escalated'?'Sent for review. The discrepancy is still unresolved.':waiting?'Waiting for settlement. This case is not resolved yet.':'This case is not resolved yet. Complete the next action above.'}</p>`}
 <details ${resolved?'open':''}><summary>Action history${resolved?' and resolution receipt':''}</summary>${resolved?`<p class="footer">Approved comparison: <span class="rule-id">${c.type==='Prefix mismatch'?RULE:'EXACT-V1'}</span> · Verification passed</p>`:''}<ol class="timeline">${c.events.map(e=>`<li><small>${escape(e.time)} · ${escape(actorText(e.actor))}</small>${escape(e.text)}</li>`).join('')}</ol></details></section>`;
 document.querySelectorAll('[data-evidence-case]').forEach(b=>b.onclick=()=>{selected=cases.find(item=>item.id===b.dataset.evidenceCase);render();document.querySelector('#case-record-evidence')?.scrollIntoView({block:'start'});});
 document.querySelector('#back').onclick=()=>{selected=null;view='queue';render()};
 document.querySelector('#ai-rerun')?.addEventListener('click',()=>ensureInvestigation(c,true));
 document.querySelector('#resolve')?.addEventListener('click',()=>resolve(c));
 document.querySelector('#go-rules')?.addEventListener('click',()=>openSuggestedFix(c));
 document.querySelector('#accept-draft')?.addEventListener('click',()=>{const d=investigations[c.id]?.data?.orchestration?.decision_draft;if(!d)return;act(()=>api('/cases/'+encodeURIComponent(c.id)+'/review',{decision:d.recommended_decision,reason:`Accepted the agent's prepared decision: ${d.reason}`,actor:'DEMO-ANALYST'}),'Decision recorded in one click.');});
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
 act(async()=>{await api('/demo/reset',{});selected=null;returnCase=null;latestTestReport=null;ruleEditing=false;focusedIssue='Prefix mismatch';for(const k in investigations)delete investigations[k];groupInv=null;view='queue';page=1;query='';filter='All statuses';type='All types';},'Demo reset. All cases, the clock and rule approvals are back to the start.');
}
function advance(){if(clock==='10:00')return;act(()=>api('/simulation/advance',{to:clock==='09:00'?'09:15':'10:00'}),'Demo advanced. Arriving settlements are checked; safe unique matches resolve automatically.');}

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
 app.innerHTML=heading('Proposed fixes','Propose, test and approve the shared prefix fix. Every version and decision is recorded.')+`
 <section class="panel"><h2>Why scope matters</h2><p>Compare an unrestricted prefix fix with the scoped reference rule using the counterexample fixtures. This comparison does not approve or apply either rule.</p><button id="challenge-story">Compare broad and scoped fixes</button>${challengeError?`<p role="alert">${escape(challengeError)}</p>`:''}${challengeStory?challengeStory.steps.map(step=>`<article class="test-summary-card"><h3>${step.step===1?'Broad fix: ignore prefix across sources and versions':'Scoped fix: Settlement B, format version 2'}</h3><strong>${escape(step.verdict)}</strong><p>${escape(step.summary)}</p><ul>${step.report.results.filter(r=>!r.pass).map(r=>`<li>${escape(r.challenge_id)}: expected ${escape(r.expected)}, got ${escape(r.actual)}. ${escape(r.reason)}</li>`).join('')}</ul></article>`).join(''):''}</section>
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
const EVENT_LABEL={CASE_CREATED:'Case created',AUTOMATIC_RESOLUTION:'Records linked',VERIFICATION_PASSED:'Verification passed',VERIFICATION_FAILED:'Verification failed',MATCH_READY:'Match ready for manual confirmation',RECHECK_STARTED:'Recheck run',HUMAN_REVIEW:'Reviewer decision',AI_INVESTIGATION:'AI investigation',KNOWN_FIX_APPLIED:'Known fix applied automatically',KNOWN_FIX_BLOCKED:'Known fix blocked',ESCALATED:'Escalated',PROPOSED:'Fix proposed',TESTED_PASS:'Fix tests passed',TESTED_FAIL:'Fix tests failed',APPROVED:'Fix approved',REVOKED:'Approval revoked',WITHDRAWN:'Proposal withdrawn',SUPERSEDED:'Fix replaced',REJECTED:'Fix rejected',BASELINE_REGISTERED:'Baseline rule'};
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
 app.innerHTML=heading('Performance','How the exceptions in today\'s batch were handled, measured from the saved audit trail.')+composition()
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
 document.querySelector('#load-demo').onclick=()=>act(async()=>{await api('/demo/reset',{});view='queue';},'Demo data loaded.');
}

async function init(){
 document.querySelector('.demo').textContent='Connecting…';
 app.innerHTML='<section class="panel"><p>Loading saved cases from the backend…</p></section>';
 try{await refreshData();render();}
 catch(e){document.querySelector('.demo').textContent='Backend offline';app.innerHTML=`<section class="panel"><h1>Backend unavailable</h1><p>${escape(e.message)}</p><p>Run <code>npm start</code> inside the backend folder, then retry. The website expects http://localhost:3000.</p><button id="retry">Retry connection</button></section>`;document.querySelector('#retry').onclick=init;}
}
document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>{view=b.dataset.view;selected=null;returnCase=null;ruleEditing=false;render()});document.querySelector('.brand').onclick=e=>{e.preventDefault();view='queue';selected=null;render()};init();

document.querySelector('#nav-auto').addEventListener('change',event=>{
 autoInvestigate=event.target.checked;
 render();
});
document.addEventListener('click',event=>{const menu=document.querySelector('#nav-more');if(!menu.contains(event.target))menu.open=false;});
document.addEventListener('keydown',event=>{if(event.key==='Escape'){const menu=document.querySelector('#nav-more');if(menu.open){menu.open=false;menu.querySelector('summary').focus();}}});
