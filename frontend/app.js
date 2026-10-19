import {renderTestReport} from './report-view.mjs';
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
 const state=await loadWorkspace(api);
 cases=state.cases;backendMetrics=state.metrics;clock=state.metrics.simulation_time;arrived=clock!=='09:00';
 ledger=cases.map(c=>c.l);settlements=[...new Map(cases.flatMap(c=>c.settlements).map(s=>[s.settlement_id,s])).values()];
 logs=cases.flatMap(c=>(c.raw.evidence?.processing_logs||[]).map(l=>({...l,event_id:l.id,timestamp:l.event_time,reference:c.l.reference})));
 audit.splice(0,audit.length,...cases.flatMap(c=>c.events));
 try{[ruleEntries,ruleEvents]=await Promise.all([api('/validation/rules'),api('/validation/rules/events')]);ruleLoadError='';}catch(e){ruleEntries=[];ruleEvents=[];ruleLoadError=e.message;}
 // Only an approved version with the scope the matching engine implements enables prefix matching.
 approved=sameScope(ruleEntries.filter(r=>r.rule_id===RULE&&r.status==='APPROVED').at(-1)?.rule);
 if(selected)selected=cases.find(c=>c.id===selected.id)||null;
}
async function act(operation,message){
 if(busy)return;busy=true;document.querySelectorAll('#app button').forEach(b=>b.disabled=true);
 try{await operation();await refreshData();render();toast(message);}
 catch(e){try{await refreshData();render();}catch(_){}toast(e.message);}
 finally{busy=false;render();}
}
function readyToResolve(c){return c.status!=='Resolved'&&c.raw.controls?.automatic_resolution_allowed&&(c.type!=='Prefix mismatch'||approved);}

let returnCase=null;
// AI investigation per case: {state:'loading'|'done'|'error', data, error}. Advisory only.
const investigations={};
// Shared root cause (workflow step 5): {state, data, error}. Advisory only.
let groupInv=null;
async function ensureGroupInvestigation(force=false){
 if(!force&&groupInv)return;
 groupInv={state:'loading'};paintQueue();
 try{
  let data=force?null:(await api('/root-cause')).root_cause;
  if(!data)data=(await api('/root-cause/investigate',{})).root_cause;
  groupInv={state:'done',data};
 }catch(e){groupInv={state:'error',error:e.message};}
 paintQueue();
}
function paintQueue(){if(!selected&&view==='queue'&&!busy)render();}
const ACTION_LABEL={PROPOSE_REFERENCE_LINK:'Link the matching records, after the backend checks pass',RECHECK_LATER:'Wait and recheck when the settlement arrives',ESCALATE_ANALYST:'Send to an analyst for review',NO_ACTION:'No action needed',REQUEST_EVIDENCE:'Request the missing evidence'};
const asList=v=>v==null||v===''?[]:Array.isArray(v)?v.map(x=>typeof x==='string'?x:JSON.stringify(x)):[typeof v==='string'?v:JSON.stringify(v)];
async function ensureInvestigation(c,force=false){
 const id=c.id;if(!force&&investigations[id])return;
 investigations[id]={state:'loading'};paint(id);
 try{
  let data=force?null:(await api('/cases/'+encodeURIComponent(id)+'/investigation')).investigation;
  if(!data)data=(await api('/cases/'+encodeURIComponent(id)+'/investigate',{})).investigation;
  investigations[id]={state:'done',data};
  try{await refreshData();}catch(_){}
 }catch(e){investigations[id]={state:'error',error:e.message};}
 paint(id);
}
// Re-render only if the person is still looking at that case.
function paint(id){if(selected?.id===id&&!busy)render();}
function aiPanel(c){
 const inv=investigations[c.id]||{state:'loading'};
 if(inv.state==='loading')return `<div class="ai-box loading"><span class="spinner" aria-hidden="true"></span><p>ROOTSHIFT AI is investigating this case. This can take up to a minute.</p></div><p class="footer">Rule-based summary while you wait: ${escape(explanation(c))}</p>`;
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
 ${!live&&r.limitations?`<p class="footer">${escape(r.limitations)}</p>`:''}`;
}
let latestTestReport=null;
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

const TYPES={'Prefix mismatch':'prefix','Delayed settlement':'delayed','Amount mismatch':'amount','Ambiguous match':'ambiguous'};
// Chart order for every part-to-whole view. Colour follows the category, never its rank.
const CHART=[['matched','Matched'],['delayed','Delayed settlement'],['prefix','Prefix mismatch'],['amount','Amount mismatch'],['ambiguous','Ambiguous match']];
const LABELS={reference:'Reference',amount_minor:'Amount',currency:'Currency',account_token:'Account',business_date:'Business date',direction:'Direction'};

function toast(text){const el=document.querySelector('#toast');el.textContent=text;el.classList.remove('show');void el.offsetWidth;el.classList.add('show');clearTimeout(toast.t);toast.t=setTimeout(()=>el.classList.remove('show'),4000)}
function event(c,text){c.events.push({time:clock,text});audit.push({case:c.id,time:clock,text})}
const badge=c=>`<span class="badge ${c.status.toLowerCase()}">${escape(c.status)}</span>`;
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
 document.querySelector('#breadcrumb').textContent=selected?'Case workspace':({queue:'Exception queue',rules:'Proposed fixes',metrics:'Performance'})[view];
 document.querySelector('#clock').textContent=`${clock} SGT`;
 // Open each new screen at the top; re-renders of the same screen keep their place.
 const screen=selected?'case:'+selected.id:view;if(screen!==render.screen){render.screen=screen;window.scrollTo(0,0)}
 if(selected){detail();ensureInvestigation(selected);return;}if(view==='rules')return rules();if(view==='metrics')return metrics();queue();
}

// The shared root cause behind the prefix cases, shown at the top of the queue.
function rootCause(){
 const group=prefixCases();if(!group.length)return '';
 const done=group.filter(c=>c.status==='Resolved').length,total=group.length;
 const example=group[0],s=related(example)[0];
 const eligible=group.filter(c=>c.status!=='Resolved'&&readyToResolve(c)).length;
 const side=!approved
  ?`<span class="state">${icon('shield')}Fix waiting for approval</span><p>One reviewed rule could clear all ${total} cases. Nothing is matched until a person approves it.</p><button class="primary" id="cause-review">Review proposed fix ${icon('arrow')}</button>`
  :done===total
  ?`<span class="state ok">${icon('check')}All ${total} matched and verified</span><div class="progress"><span style="width:100%"></span></div><p>Every link passed the matching controls under ${RULE}. Original records are unchanged.</p>`
  :`<span class="state ok">${icon('check')}${RULE} approved</span><div class="progress"><span style="width:${done/total*100}%"></span></div><p><span class="mono">${done} of ${total}</span> matched. Each case is still checked individually before it is linked.</p><button class="primary" id="cause-run" ${eligible?'':'disabled'}>Check &amp; match ${eligible} cases</button>`;
 const g=groupInv?.state==='done'?groupInv.data:null,f=g?.group,ai=g?.ai_report||{},live=ai.ai_enabled===true;
 const supported=f?.evidence_status==='SUPPORTED_BY_LOG',slog=f?.supporting_logs?.[0];
 const text=groupInv?.state==='done'&&f?(live?ai.summary:g.summary):`Settlement B's export (format version 2) adds an <code>${PREFIX}</code> prefix to references.`;
 const status=!groupInv||groupInv.state==='loading'?`<span class="badge plain ai-note"><span class="spinner sm" aria-hidden="true"></span>ROOTSHIFT AI is analysing the shared cause…</span>`
  :groupInv.state==='error'?`<span class="badge plain ai-note">Rule-based summary · AI unavailable</span><button class="ghost" id="cause-ai-rerun">Retry</button><span class="ai-error">${escape(groupInv.error)}</span>`
  :`<span class="evidence-status ${supported?'ok':'hyp'}">${icon(supported?'check':'alert')}${supported?'Supported by export log':'Hypothesis · not confirmed by logs'}</span><span class="badge plain ai-note ${live?'live':''}">${live?'AI root-cause analysis · Qwen':'Rule-based analysis · Qwen not used'}</span><button class="ghost" id="cause-ai-rerun">Re-run</button>`;
 return `<section class="cause" aria-label="Shared root cause">
  <div class="cause-main">
   <div class="cause-count"><span class="n">${f?.count??total}</span><h2>${live&&ai.headline?escape(ai.headline):'exceptions share one root cause'}</h2></div>
   <p>${groupInv?.state==='done'&&f?escape(text):text}</p>
   ${s?`<div class="transform"><span class="ref">${prefixRef(s.reference)}</span>${icon('arrow')}<span class="ref">${escape(example.l.reference)}</span></div>`:''}
   <div class="scope"><span class="chip">SETTLEMENT_B only</span><span class="chip">Format v2 only</span><span class="chip">Stored references unchanged</span></div>
   ${slog?`<div class="evidence-line">${icon('log')}<span><span class="mono">${escape(slog.event_id)}</span> · ${escape(String(slog.timestamp).slice(11,16))} · ${escape(slog.message)}</span></div>`:''}
   ${live&&asList(ai.caveats).length?`<p class="footer">Caveats: ${asList(ai.caveats).map(escape).join(' · ')}</p>`:''}
   <div class="ai-meta">${status}</div>
  </div>
  <div class="cause-side">${side}</div></section>`;
}

function nextAction(c){return c.status==='Resolved'?'View receipt':c.status==='Escalated'?'Analyst follow-up':c.type==='Delayed settlement'?(related(c).length?'Check & match':'Wait for settlement'):c.type==='Prefix mismatch'?(approved?'Check & match':'Review proposed fix'):'Review evidence'}

function queue(){
 app.innerHTML=heading('Exception queue','Records that did not reconcile automatically. Open a case to see the evidence and the next step.',`<div class="heading-actions"><button id="reset-demo" class="ghost" title="Restore all cases, the clock and rule approvals to the start of the demo">${icon('reset')}Reset demo</button><button id="advance" ${clock==='10:00'?'disabled':''}>${icon('clock')}Advance demo to ${arrived?'10:00':'09:15'}</button></div>`)
 +composition()+rootCause()
 +`<section class="panel"><div class="toolbar"><input id="search" type="search" aria-label="Search cases" placeholder="Search case or transaction reference" value="${escape(query)}"><select id="status" aria-label="Filter by status">${['All statuses','New','Pending','Resolved','Escalated'].map(x=>`<option ${x===filter?'selected':''}>${x}</option>`).join('')}</select><select id="type" aria-label="Filter by type">${['All types',...Object.keys(TYPES)].map(x=>`<option ${x===type?'selected':''}>${x}</option>`).join('')}</select><span class="spacer"></span><span id="result-count" class="footer" style="margin:0"></span></div>
 <div class="table-wrap"><table><thead><tr><th>Case / reference</th><th>Exception type</th><th class="num">Amount</th><th>Status</th><th>Next action</th></tr></thead><tbody id="rows"></tbody></table></div><nav class="pager" id="pager" aria-label="Case pages"></nav></section>
 <p class="footer">${backendMetrics.exact_matches_reconciled} exact matches · Cases and actions saved in the backend database</p>`;
 rows();
 document.querySelector('#search').oninput=e=>{query=e.target.value;page=1;rows()};
 document.querySelector('#status').onchange=e=>{filter=e.target.value;page=1;rows()};
 document.querySelector('#type').onchange=e=>{type=e.target.value;page=1;rows()};
 document.querySelector('#advance').onclick=advance;
 document.querySelector('#reset-demo').onclick=e=>resetDemo(e.currentTarget);
 document.querySelector('#cause-review')?.addEventListener('click',()=>{view='rules';render()});
 document.querySelector('#cause-run')?.addEventListener('click',resolveGroup);
 document.querySelector('#cause-ai-rerun')?.addEventListener('click',()=>ensureGroupInvestigation(true));
 if(prefixCases().length)ensureGroupInvestigation();
}

function rows(){
 const list=cases.filter(c=>(filter==='All statuses'||c.status===filter)&&(type==='All types'||c.type===type)&&(c.id+' '+c.l.reference).toLowerCase().includes(query.toLowerCase()));
 const pages=Math.max(1,Math.ceil(list.length/PAGE_SIZE));page=Math.min(Math.max(page,1),pages);
 const start=(page-1)*PAGE_SIZE,shown=list.slice(start,start+PAGE_SIZE);
 document.querySelector('#rows').innerHTML=shown.map(c=>`<tr><td><button class="case-link" data-case="${c.id}">${c.id}</button><span class="sub-ref">${escape(c.l.reference)}</span></td><td><span class="type"><span class="swatch k-${TYPES[c.type]}"></span>${c.type}</span></td><td class="num">${money(c.l)}</td><td>${badge(c)}</td><td><span class="next">${nextAction(c)}${icon('chevron')}</span></td></tr>`).join('')||'<tr><td colspan="5" class="empty">No cases match these filters. Clear the search or choose another status.</td></tr>';
 document.querySelector('#result-count').textContent=list.length?`Showing ${start+1}–${start+shown.length} of ${list.length}${list.length<cases.length?` (filtered from ${cases.length})`:''} exceptions`:`0 of ${cases.length} exceptions`;
 const pager=document.querySelector('#pager');
 pager.innerHTML=pages<2?'':`<button data-page="${page-1}" ${page===1?'disabled':''}>${icon('back')}Previous</button><span class="pages">${Array.from({length:pages},(_,i)=>`<button data-page="${i+1}" class="${i+1===page?'current':''}" ${i+1===page?'aria-current="page"':''} aria-label="Page ${i+1}">${i+1}</button>`).join('')}</span><button data-page="${page+1}" ${page===pages?'disabled':''}>Next${icon('arrow')}</button>`;
 pager.querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>{page=Number(b.dataset.page);rows();document.querySelector('.toolbar').scrollIntoView({block:'nearest'})});
 document.querySelectorAll('[data-case]').forEach(b=>b.onclick=()=>{selected=cases.find(c=>c.id===b.dataset.case);render()});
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

function explanation(c){if(c.type==='Prefix mismatch')return 'The settlement reference has an extra OCBC- at the start. The bank reference does not. A proposed fix lets the system compare these references while still checking all other transaction details.';if(c.type==='Delayed settlement')return related(c).length?'The settlement record is now available. Recheck all matching controls before closing.':'No settlement record is available. The processing log reports PROCESSING with a 10:00 deadline. Keep this case pending.';if(c.type==='Ambiguous match')return 'Two settlement records satisfy the matching fields. A unique match cannot be established. Automatic linking is blocked.';return 'The bank and settlement records show different amounts. A person needs to investigate the difference before this case can be resolved.'}

function detail(){
 const c=selected,rs=related(c),s=rs[0],found=candidates(c.l,settlements,approved);
 const resolved=c.status==='Resolved',ready=readyToResolve(c);
 const needsFix=c.type==='Prefix mismatch'&&!approved;
 const waiting=c.type==='Delayed settlement'&&!rs.length&&c.status==='Pending';
 const controls=c.raw.controls;const checks=[['Settlement record received',controls.settlement_record_received],['Required fields match',controls.required_fields_match],['One eligible settlement match',controls.unique_match],['Comparison approved',c.type!=='Prefix mismatch'||approved]];
 const next=resolved?'No further action is needed.':needsFix?'Review the proposed fix first. Once approved, return here to check and match this transaction.':ready?'The records can be matched. Run the checks to confirm and close this case.':waiting?'Wait for the settlement record. Use the demo time controls in the queue to simulate its arrival.':'Send this case for human review. It cannot be matched automatically.';
 const step=resolved?4:3;
 app.innerHTML=`<button class="back ghost" id="back">${icon('back')}Back to queue</button>`
 +`<div class="heading"><div><h1>${c.id} · ${c.type}</h1><div class="heading-meta"><span class="mono">${escape(c.l.reference)}</span><span aria-hidden="true">·</span><span class="mono">${money(c.l)}</span>${badge(c)}</div></div></div>`
 +`<ol class="stepper">${['What happened','Evidence','Next action','Result'].map((t,i)=>`<li class="${i+1<step||resolved?'done':i+1===step?'current':''}">${t}</li>`).join('')}</ol>
 <section class="panel"><h2>What happened</h2>${aiPanel(c)}</section>
 <section class="panel"><div class="panel-head"><h2>Evidence</h2><p>Bank record against settlement record, field by field.</p></div>${comparison(c.l,s)}
 ${rs.length>1?`<div class="notice warn">${icon('alert')}<p>There are ${rs.length} possible matches: <span class="mono">${rs.map(s=>escape(s.settlement_id)).join(', ')}</span>. A person must investigate which is correct.</p></div>`:''}
 <details><summary>Supporting logs and record IDs</summary><p class="footer">Ledger <span class="mono">${escape(c.l.ledger_id)}</span>${rs.map(s=>` · Settlement <span class="mono">${escape(s.settlement_id)}</span>`).join('')}</p>${logs.filter(l=>l.reference===c.l.reference||(c.type==='Prefix mismatch'&&l.event_type==='EXPORT_CONFIG_CHANGE')).map(l=>`<div class="notice">${icon('log')}<p><span class="mono">${escape(l.event_id)} · ${escape(l.timestamp)}</span><br>${escape(l.message)}</p></div>`).join('')||'<p>No supporting log is available for this case.</p>'}</details></section>
 <section class="panel"><h2>Next action</h2><p>${next}</p>
 ${needsFix?`<button class="primary" id="go-rules">Review proposed fix ${icon('arrow')}</button>`:ready?`<button class="primary" id="resolve">${icon('shield')}Check &amp; match transaction</button>`:''}
 ${!resolved?`<details><summary>Matching checks</summary><ul class="checks">${checks.map(([label,ok])=>`<li class="${ok?'pass':'fail'}">${icon(ok?'check':'circle')}<span>${label}</span></li>`).join('')}</ul><p class="footer">Before linking, the system also checks that neither record is linked elsewhere and that the settlement has only one eligible bank record.</p></details>
 <details ${!ready&&!needsFix&&!waiting?'open':''}><summary>Human review options</summary><p>Record a review decision. The case stays open for follow-up; this does not change transaction amounts.</p><label for="reason">Why are you taking this action?</label><textarea id="reason" placeholder="Enter your reason and the next step"></textarea><div class="actions"><button data-decision="KEEP_OPEN">Keep open for investigation</button><button data-decision="ESCALATE">Send for review</button></div></details>`:''}</section>
 <section class="panel"><h2>Result</h2>${resolved?`<div class="notice ok">${icon('check')}<p><strong>Matched and verified.</strong> <span class="mono">${escape(c.l.ledger_id)}</span> has a saved resolution: <span class="mono">${escape(c.raw.resolution)}</span>. See the backend audit history below for the verification record.</p></div>`:`<p>${c.status==='Escalated'?'Sent for review. The discrepancy is still unresolved.':waiting?'Waiting for settlement. This case is not resolved yet.':'This case is not resolved yet. Complete the next action above.'}</p>`}
 <details ${resolved?'open':''}><summary>Action history${resolved?' and resolution receipt':''}</summary>${resolved?`<p class="footer">Approved comparison: <span class="rule-id">${c.type==='Prefix mismatch'?RULE:'EXACT-V1'}</span> · Verification passed</p>`:''}<ol class="timeline">${c.events.map(e=>`<li><small>${escape(e.time)} · ${escape(e.actor)}</small>${escape(e.text)}</li>`).join('')}</ol></details></section>`;
 document.querySelector('#back').onclick=()=>{selected=null;view='queue';render()};
 document.querySelector('#ai-rerun')?.addEventListener('click',()=>ensureInvestigation(c,true));
 document.querySelector('#resolve')?.addEventListener('click',()=>resolve(c));
 document.querySelector('#go-rules')?.addEventListener('click',()=>{returnCase=c;selected=null;view='rules';render()});
 document.querySelectorAll('[data-decision]').forEach(b=>b.onclick=()=>{const reason=document.querySelector('#reason').value.trim();if(!reason)return toast('Add a reason before recording a decision.');act(()=>api('/cases/'+encodeURIComponent(c.id)+'/review',{decision:b.dataset.decision,reason,actor:'DEMO-ANALYST'}),'Review saved by the backend.');});
}

// Actions are authoritative backend operations; never mutate case status optimistically.
function resolvePayload(c){return {actor:'DEMO-ANALYST',...(c.type==='Prefix mismatch'?{rule_approved:approved}:{} )};}
function resolve(c){act(()=>api('/cases/'+encodeURIComponent(c.id)+'/resolve',resolvePayload(c)),'Resolution saved and verified by the backend.');}
function resolveGroup(){
 act(async()=>{let done=0;const failures=[];
 for(const c of prefixCases().filter(readyToResolve)){try{await api('/cases/'+encodeURIComponent(c.id)+'/resolve',resolvePayload(c));done++;}catch(e){failures.push(c.id+': '+e.message);}}
 if(failures.length)throw new Error(`${done} saved; ${failures.length} blocked. ${failures[0]}`);
 },'Eligible cases processed by the backend.');
}
// Re-seeds the backend so the whole walkthrough can be run again. Two clicks to confirm.
function resetDemo(btn){
 if(!btn.classList.contains('confirm')){btn.classList.add('confirm');btn.innerHTML=`${icon('reset')}Click again to reset`;clearTimeout(resetDemo.t);resetDemo.t=setTimeout(()=>{if(btn.isConnected){btn.classList.remove('confirm');btn.innerHTML=`${icon('reset')}Reset demo`}},4000);return;}
 clearTimeout(resetDemo.t);
 act(async()=>{await api('/demo/reset',{});selected=null;returnCase=null;latestTestReport=null;ruleEditing=false;for(const k in investigations)delete investigations[k];groupInv=null;view='queue';page=1;query='';filter='All statuses';type='All types';},'Demo reset. All cases, the clock and rule approvals are back to the start.');
}
function advance(){if(clock==='10:00')return;act(()=>api('/simulation/advance',{to:clock==='09:00'?'09:15':'10:00'}),'Backend simulation advanced.');}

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
const STATUS_LABEL={PROPOSED:'Proposed · not tested',TESTED_PASS:'Tests passed · awaiting approval',TESTED_FAIL:'Tests failed',APPROVED:'Approved · in use',SUPERSEDED:'Replaced by a newer version',WITHDRAWN:'Withdrawn',REVOKED:'Approval revoked',REJECTED:'Rejected'};
const statusChip=s=>`<span class="rule-status s-${String(s).toLowerCase()}">${escape(STATUS_LABEL[s]||s)}</span>`;
function scopeText(r){
 if(!r)return '';
 return `Remove one leading <code>${escape(r.prefix)}</code> from references · ${r.source_system?escape(r.source_system)+' only':'<strong class="wide">every source system</strong>'} · ${r.format_version?'format version '+escape(r.format_version)+' only':'<strong class="wide">every format version</strong>'}`;
}
function ruleForm(base,{editing,revising}){
 const opt=(vals,cur,any)=>vals.map(v=>`<option value="${v}" ${v===String(cur??'')?'selected':''}>${v||any}</option>`).join('');
 return `<div class="rule-form">
  <div class="form-grid">
   <label>Prefix to ignore<input id="f-prefix" value="${escape(base.prefix??'')}" autocomplete="off"></label>
   <label>Source system<select id="f-source">${opt(['SETTLEMENT_B','SETTLEMENT_A',''],base.source_system,'Any source system')}</select></label>
   <label>Format version<select id="f-version">${opt(['2','1',''],base.format_version,'Any format version')}</select></label>
  </div>
  <label for="f-note">${editing||revising?'What changed and why':'Notes for the reviewer'}</label>
  <textarea id="f-note" placeholder="${editing||revising?'e.g. Narrowed the scope after reviewing the test results':'Optional'}"></textarea>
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
  const base=mode==='new'?(entry?.rule||RULE_DEFAULT):entry.rule;
  body=`<h2>${mode==='new'?(entry?'Propose a new version':'Ignore one leading OCBC- prefix'):mode==='edit'?`Edit version ${entry.version}`:`Revise approved version ${live.version}`}</h2>
  <p>${mode==='new'&&!entry?'ROOTSHIFT suggests this fix for the 40 prefix cases. Adjust the scope if needed, then register it for testing. Original references are never changed.':mode==='new'?`Version ${entry.version} was ${escape((STATUS_LABEL[entry.status]||entry.status).toLowerCase())}. Start from it and register a new version.`:'Change the scope below.'}</p>
  ${ruleForm(base,{editing:mode==='edit',revising:mode==='revise'})}`;
 }else if(mode==='open'){
  body=`<div class="rule-head"><h2>Version ${entry.version}</h2>${statusChip(entry.status)}</div>
  <p class="scope-line">${scopeText(entry.rule)}</p>
  ${entry.evidence?`<p class="footer">Note: ${escape(entry.evidence)}</p>`:''}
  ${live?`<div class="notice">${icon('info')}<p>Version ${live.version} stays in use until this version is approved.</p></div>`:''}
  <div class="actions"><button id="test-rule" class="${entry.status==='PROPOSED'?'primary':''}">Run counterexamples &amp; replay</button><button id="edit-rule" class="ghost">Edit proposal</button><button id="withdraw-rule" class="ghost danger">Withdraw</button></div>
  <div id="test-result" aria-live="polite">${report?renderTestReport(report,false):entry.status==='TESTED_FAIL'?'<div class="notice warn"><p>This version failed its tests. Edit the scope or withdraw it.</p></div>':''}</div>
  ${entry.status==='TESTED_PASS'?`<label for="rule-reason">Approval reason</label><textarea id="rule-reason" placeholder="Explain your approval after reviewing the tests"></textarea>
  <div class="actions"><button class="primary" id="approve-rule">Approve tested fix</button></div><p class="footer">Approved by DEMO-APPROVER, a different person from the proposer.</p>`:''}`;
 }else{
  const usable=sameScope(entry.rule);
  body=`<div class="rule-head"><h2>Version ${entry.version}</h2>${statusChip(entry.status)}</div>
  <p class="scope-line">${scopeText(entry.rule)}</p>
  <div class="notice ${usable?'ok':'warn'}">${icon(usable?'check':'alert')}<p>${usable?'This fix is approved. Return to the queue to check and match eligible cases.':'This version is approved, but this prototype\'s matching engine only supports the original scope (OCBC- · SETTLEMENT_B · format version 2), so no cases will be matched with it.'}</p></div>
  <div class="actions"><button id="revise-rule">Propose a revised version</button></div>
  <details class="revoke"><summary>Revoke approval</summary>
   <p>Matching stops using this fix. Cases already matched stay matched and keep their audit trail. To undo those too, use Reset demo in the queue.</p>
   <label for="revoke-reason">Why are you revoking it?</label><textarea id="revoke-reason" placeholder="e.g. Settlement B confirmed the prefix was a temporary export error"></textarea>
   <div class="actions"><button class="danger" id="revoke-rule">Revoke approval</button></div></details>`;
 }
 const history=ruleEvents.filter(e=>e.rule_id===RULE).slice().reverse();
 app.innerHTML=heading('Proposed fixes','Propose, test and approve the shared prefix fix. Every version and decision is recorded.')+`
 <section class="panel">${body}
 <div class="notice"><p>Validation tests use a separate synthetic snapshot. Approvals survive page refresh but reset when the backend restarts.</p></div>
 <button id="return-case">${returnCase?'Return to your case':'Back to queue'}</button></section>
 ${versions.length?`<section class="panel"><h2>Version history</h2><div class="table-wrap"><table><thead><tr><th>Version</th><th>Scope</th><th>Status</th><th>Proposed by</th></tr></thead><tbody>${versions.slice().reverse().map(v=>`<tr><td class="mono">v${v.version}</td><td class="scope-cell">${scopeText(v.rule)}</td><td>${statusChip(v.status)}</td><td class="mono">${escape(v.proposed_by)}</td></tr>`).join('')}</tbody></table></div>
 ${history.length?`<details><summary>Decision log (${history.length})</summary><ol class="timeline">${history.map(e=>`<li><small>${escape(String(e.at).slice(11,16))} · ${escape(e.actor)} · v${e.version} ${escape(e.action)}</small>${escape(e.detail||'')}</li>`).join('')}</ol></details>`:''}</section>`:''}`;
 const on=(id,fn)=>document.querySelector(id)?.addEventListener('click',fn);
 on('#save-proposal',()=>{
  const {rule,note}=readForm();if(!rule.prefix)return toast('Enter the prefix to ignore.');
  if((mode==='edit'||mode==='revise')&&!note)return toast('Say what changed and why.');
  const agent=mode==='new'&&!entry&&sameScope(rule);
  act(async()=>{
   if(mode==='edit')await api('/validation/rules/'+RULE+'/withdraw',{actor:'DEMO-ANALYST',reason:'Replaced by an edited version: '+note});
   await api('/validation/rules/propose',{rule,actor:agent?'ROOTSHIFT-AGENT':'DEMO-ANALYST',evidence:note||'Scoped prefix comparison for the shared root cause.'});
   ruleEditing=false;latestTestReport=null;
  },mode==='edit'?'Edit saved as a new version. Run the tests again.':'Proposal registered. Run the tests before approving.');
 });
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
 on('#approve-rule',()=>{const reason=document.querySelector('#rule-reason').value.trim();if(!reason)return toast('Enter an approval reason.');act(()=>api('/validation/rules/'+RULE+'/approve',{approver:'DEMO-APPROVER',reason}),'Tested fix approved.');});
 on('#revoke-rule',()=>{const reason=document.querySelector('#revoke-reason').value.trim();if(!reason)return toast('Enter a reason for revoking.');act(()=>api('/validation/rules/'+RULE+'/revoke',{reviewer:'DEMO-APPROVER',reason}),'Approval revoked. New matches will no longer use this fix.');});
 on('#return-case',()=>{selected=returnCase?cases.find(c=>c.id===returnCase.id):null;returnCase=null;view='queue';render();});
}

function metrics(){
 const n=counts(),rate=cases.length?n.resolved/cases.length*100:0;
 app.innerHTML=heading('Performance','Saved reconciliation results from the backend database.')+composition()
 +`<div class="split"><section class="panel"><h2>Exception resolution rate</h2><div class="big-rate">${rate.toFixed(1)}%</div><div class="metric-bar"><span style="width:${rate}%"></span></div><p><span class="mono">${n.resolved} of ${cases.length}</span> initial exceptions verified as resolved.</p>
  <dl class="facts"><div><dt>Audit events</dt><dd>${audit.length}</dd></div><div><dt>Escalated</dt><dd>${n.escalated}</dd></div><div><dt>Awaiting settlement</dt><dd>${n.pending}</dd></div></dl></section>
 <section class="panel"><h2>About these numbers</h2><p>These counts reflect saved backend cases. Accuracy and time saved are not measured here.</p><h3>Refresh saved results</h3><p>Reload the latest database state without clearing cases or review history.</p><div class="actions"><button id="reset">Refresh from backend</button><button id="reset-demo" class="ghost">${icon('reset')}Reset demo</button></div><p class="footer">Reset demo restores every case, the clock and rule approvals to the 09:00 starting state.</p></section></div>`;
 document.querySelector('#reset').onclick=()=>act(async()=>{},'Latest backend state loaded.');
 document.querySelector('#reset-demo').onclick=e=>resetDemo(e.currentTarget);
}

async function init(){
 document.querySelector('.demo').textContent='Connecting…';
 app.innerHTML='<section class="panel"><p>Loading saved cases from the backend…</p></section>';
 try{await refreshData();render();}
 catch(e){document.querySelector('.demo').textContent='Backend offline';app.innerHTML=`<section class="panel"><h1>Backend unavailable</h1><p>${escape(e.message)}</p><p>Run <code>npm start</code> inside the backend folder, then retry. The website expects http://localhost:3000.</p><button id="retry">Retry connection</button></section>`;document.querySelector('#retry').onclick=init;}
}
document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>{view=b.dataset.view;selected=null;returnCase=null;ruleEditing=false;render()});document.querySelector('.brand').onclick=e=>{e.preventDefault();view='queue';selected=null;render()};init();
