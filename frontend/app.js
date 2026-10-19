import {createApi,loadWorkspace} from './api.mjs';
import {fields,normalise,candidates,classify,canLink} from './engine.mjs';
const app=document.querySelector('#app');
const escape=s=>String(s??'â€”').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=l=>new Intl.NumberFormat('en-SG',{style:'currency',currency:l.currency}).format(l.amount_minor/100);
let ledger=[],settlements=[],logs=[],cases=[],links={},approved=false,view='queue',selected=null,query='',filter='All statuses',type='All types',clock='09:00',arrived=false;
const audit=[];
const api=createApi();
let backendMetrics={},ruleEntries=[],busy=false,ruleLoadError='';
async function refreshData(){
 const state=await loadWorkspace(api);
 cases=state.cases;backendMetrics=state.metrics;clock=state.metrics.simulation_time;arrived=clock!=='09:00';
 ledger=cases.map(c=>c.l);settlements=[...new Map(cases.flatMap(c=>c.settlements).map(s=>[s.settlement_id,s])).values()];
 logs=cases.flatMap(c=>(c.raw.evidence?.processing_logs||[]).map(l=>({...l,event_id:l.id,timestamp:l.event_time,reference:c.l.reference})));
 audit.splice(0,audit.length,...cases.flatMap(c=>c.events));
 try{ruleEntries=await api('/validation/rules');ruleLoadError='';}catch(e){ruleEntries=[];ruleLoadError=e.message;}
 approved=ruleEntries.some(r=>r.rule_id===RULE&&r.status==='APPROVED');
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
 if(selected)return detail();if(view==='rules')return rules();if(view==='metrics')return metrics();queue();
}

// The shared root cause behind the prefix cases, shown at the top of the queue.
function rootCause(){
 const group=prefixCases();if(!group.length)return '';
 const done=group.filter(c=>c.status==='Resolved').length,total=group.length;
 const example=group[0],s=related(example)[0];
 const log=logs.find(l=>l.event_type==='EXPORT_CONFIG_CHANGE');
 const eligible=group.filter(c=>c.status!=='Resolved'&&readyToResolve(c)).length;
 const side=!approved
  ?`<span class="state">${icon('shield')}Fix waiting for approval</span><p>One reviewed rule could clear all ${total} cases. Nothing is matched until a person approves it.</p><button class="primary" id="cause-review">Review proposed fix ${icon('arrow')}</button>`
  :done===total
  ?`<span class="state ok">${icon('check')}All ${total} matched and verified</span><div class="progress"><span style="width:100%"></span></div><p>Every link passed the matching controls under ${RULE}. Original records are unchanged.</p>`
  :`<span class="state ok">${icon('check')}${RULE} approved</span><div class="progress"><span style="width:${done/total*100}%"></span></div><p><span class="mono">${done} of ${total}</span> matched. Each case is still checked individually before it is linked.</p><button class="primary" id="cause-run" ${eligible?'':'disabled'}>Check &amp; match ${eligible} cases</button>`;
 return `<section class="cause" aria-label="Shared root cause">
  <div class="cause-main">
   <div class="cause-count"><span class="n">${total}</span><h2>exceptions share one root cause</h2></div>
   <p>Settlement B's export (format version 2) adds an <code>${PREFIX}</code> prefix to references. Review the comparison evidence and backend controls before matching each case.</p>
   ${s?`<div class="transform"><span class="ref">${prefixRef(s.reference)}</span>${icon('arrow')}<span class="ref">${escape(example.l.reference)}</span></div>`:''}
   <div class="scope"><span class="chip">SETTLEMENT_B only</span><span class="chip">Format v2 only</span><span class="chip">Stored references unchanged</span></div>
   ${log?`<div class="evidence-line">${icon('log')}<span><span class="mono">${escape(log.event_id)}</span> Â· ${escape(log.message)}</span></div>`:''}
  </div>
  <div class="cause-side">${side}</div></section>`;
}

function nextAction(c){return c.status==='Resolved'?'View receipt':c.status==='Escalated'?'Analyst follow-up':c.type==='Delayed settlement'?(related(c).length?'Check & match':'Wait for settlement'):c.type==='Prefix mismatch'?(approved?'Check & match':'Review proposed fix'):'Review evidence'}

function queue(){
 app.innerHTML=heading('Exception queue','Records that did not reconcile automatically. Open a case to see the evidence and the next step.',`<button id="advance" ${clock==='10:00'?'disabled':''}>${icon('clock')}Advance demo to ${arrived?'10:00':'09:15'}</button>`)
 +composition()+rootCause()
 +`<section class="panel"><div class="toolbar"><input id="search" type="search" aria-label="Search cases" placeholder="Search case or transaction reference" value="${escape(query)}"><select id="status" aria-label="Filter by status">${['All statuses','New','Pending','Resolved','Escalated'].map(x=>`<option ${x===filter?'selected':''}>${x}</option>`).join('')}</select><select id="type" aria-label="Filter by type">${['All types',...Object.keys(TYPES)].map(x=>`<option ${x===type?'selected':''}>${x}</option>`).join('')}</select><span class="spacer"></span><span id="result-count" class="footer" style="margin:0"></span></div>
 <div class="table-wrap"><table><thead><tr><th>Case / reference</th><th>Exception type</th><th class="num">Amount</th><th>Status</th><th>Next action</th></tr></thead><tbody id="rows"></tbody></table></div></section>
 <p class="footer">${backendMetrics.exact_matches_reconciled} exact matches Â· Cases and actions saved in the backend database</p>`;
 rows();
 document.querySelector('#search').oninput=e=>{query=e.target.value;rows()};
 document.querySelector('#status').onchange=e=>{filter=e.target.value;rows()};
 document.querySelector('#type').onchange=e=>{type=e.target.value;rows()};
 document.querySelector('#advance').onclick=advance;
 document.querySelector('#cause-review')?.addEventListener('click',()=>{view='rules';render()});
 document.querySelector('#cause-run')?.addEventListener('click',resolveGroup);
}

function rows(){
 const list=cases.filter(c=>(filter==='All statuses'||c.status===filter)&&(type==='All types'||c.type===type)&&(c.id+' '+c.l.reference).toLowerCase().includes(query.toLowerCase()));
 document.querySelector('#rows').innerHTML=list.map(c=>`<tr><td><button class="case-link" data-case="${c.id}">${c.id}</button><span class="sub-ref">${escape(c.l.reference)}</span></td><td><span class="type"><span class="swatch k-${TYPES[c.type]}"></span>${c.type}</span></td><td class="num">${money(c.l)}</td><td>${badge(c)}</td><td><span class="next">${nextAction(c)}${icon('chevron')}</span></td></tr>`).join('')||'<tr><td colspan="5" class="empty">No cases match these filters. Clear the search or choose another status.</td></tr>';
 document.querySelector('#result-count').textContent=`${list.length} of ${cases.length} exceptions`;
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
 +`<div class="heading"><div><h1>${c.id} Â· ${c.type}</h1><div class="heading-meta"><span class="mono">${escape(c.l.reference)}</span><span aria-hidden="true">Â·</span><span class="mono">${money(c.l)}</span>${badge(c)}</div></div></div>`
 +`<ol class="stepper">${['What happened','Evidence','Next action','Result'].map((t,i)=>`<li class="${i+1<step||resolved?'done':i+1===step?'current':''}">${t}</li>`).join('')}</ol>
 <section class="panel"><h2>What happened</h2><p>${explanation(c)}</p><span class="badge plain ai-note">Rule-based explanation Â· AI not connected</span></section>
 <section class="panel"><div class="panel-head"><h2>Evidence</h2><p>Bank record against settlement record, field by field.</p></div>${comparison(c.l,s)}
 ${rs.length>1?`<div class="notice warn">${icon('alert')}<p>There are ${rs.length} possible matches: <span class="mono">${rs.map(s=>escape(s.settlement_id)).join(', ')}</span>. A person must investigate which is correct.</p></div>`:''}
 <details><summary>Supporting logs and record IDs</summary><p class="footer">Ledger <span class="mono">${escape(c.l.ledger_id)}</span>${rs.map(s=>` Â· Settlement <span class="mono">${escape(s.settlement_id)}</span>`).join('')}</p>${logs.filter(l=>l.reference===c.l.reference||(c.type==='Prefix mismatch'&&l.event_type==='EXPORT_CONFIG_CHANGE')).map(l=>`<div class="notice">${icon('log')}<p><span class="mono">${escape(l.event_id)} Â· ${escape(l.timestamp)}</span><br>${escape(l.message)}</p></div>`).join('')||'<p>No supporting log is available for this case.</p>'}</details></section>
 <section class="panel"><h2>Next action</h2><p>${next}</p>
 ${needsFix?`<button class="primary" id="go-rules">Review proposed fix ${icon('arrow')}</button>`:ready?`<button class="primary" id="resolve">${icon('shield')}Check &amp; match transaction</button>`:''}
 ${!resolved?`<details><summary>Matching checks</summary><ul class="checks">${checks.map(([label,ok])=>`<li class="${ok?'pass':'fail'}">${icon(ok?'check':'circle')}<span>${label}</span></li>`).join('')}</ul><p class="footer">Before linking, the system also checks that neither record is linked elsewhere and that the settlement has only one eligible bank record.</p></details>
 <details ${!ready&&!needsFix&&!waiting?'open':''}><summary>Human review options</summary><p>Record a review decision. The case stays open for follow-up; this does not change transaction amounts.</p><label for="reason">Why are you taking this action?</label><textarea id="reason" placeholder="Enter your reason and the next step"></textarea><div class="actions"><button data-decision="KEEP_OPEN">Keep open for investigation</button><button data-decision="ESCALATE">Send for review</button></div></details>`:''}</section>
 <section class="panel"><h2>Result</h2>${resolved?`<div class="notice ok">${icon('check')}<p><strong>Matched and verified.</strong> <span class="mono">${escape(c.l.ledger_id)}</span> has a saved resolution: <span class="mono">${escape(c.raw.resolution)}</span>. See the backend audit history below for the verification record.</p></div>`:`<p>${c.status==='Escalated'?'Sent for review. The discrepancy is still unresolved.':waiting?'Waiting for settlement. This case is not resolved yet.':'This case is not resolved yet. Complete the next action above.'}</p>`}
 <details ${resolved?'open':''}><summary>Action history${resolved?' and resolution receipt':''}</summary>${resolved?`<p class="footer">Approved comparison: <span class="rule-id">${c.type==='Prefix mismatch'?RULE:'EXACT-V1'}</span> Â· Verification passed</p>`:''}<ol class="timeline">${c.events.map(e=>`<li><small>${escape(e.time)} Â· ${escape(e.actor)}</small>${escape(e.text)}</li>`).join('')}</ol></details></section>`;
 document.querySelector('#back').onclick=()=>{selected=null;view='queue';render()};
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

function rules(){
 const entry=ruleEntries.filter(r=>r.rule_id===RULE).at(-1);
 app.innerHTML=heading('Proposed fixes','Test and approve the shared prefix fix through the validation service.')+`
 <section class="panel"><h2>Ignore one leading OCBC- prefix</h2><p>Applies only to SETTLEMENT_B format version 2. Original references are preserved. Amount, currency, account, date and uniqueness checks remain required.</p>
 <p>Status: <strong>${escape(entry?.status||'Not proposed')}</strong>${entry?' Â· Version '+entry.version:''}</p>
 ${ruleLoadError?`<p role="alert">Validation unavailable: ${escape(ruleLoadError)}</p>`:''}
 <div class="notice"><p>Validation tests use a separate synthetic snapshot. Approvals survive page refresh but currently reset when the backend process restarts.</p></div>
 <div class="actions"><button id="propose" ${ruleLoadError||entry?'disabled':''}>Register proposal</button><button id="test-rule" ${!entry||!['PROPOSED','TESTED_PASS','TESTED_FAIL'].includes(entry.status)?'disabled':''}>Run counterexamples & replay</button></div>
 <div id="test-result" aria-live="polite"></div>
 <label for="rule-reason">Approval reason</label><textarea id="rule-reason" placeholder="Explain your approval after reviewing the tests"></textarea>
 <button class="primary" id="approve-rule" ${entry?.status!=='TESTED_PASS'?'disabled':''}>Approve tested fix</button>
 <p>Test result: ${entry?.tests_passed===true?'Passed':entry?.tests_passed===false?'Failed':'Not yet tested'}</p>
 <button id="return-case">${returnCase?'Return to your case':'Back to queue'}</button></section>`;
 document.querySelector('#propose').onclick=()=>act(()=>api('/validation/rules/propose',{actor:'ROOTSHIFT-PROPOSAL',evidence:'Review scoped prefix comparison on shared synthetic dataset.'}),'Proposal registered. Run tests before approving.');
 document.querySelector('#test-rule').onclick=async()=>{
  if(busy)return;busy=true;document.querySelector('#test-rule').disabled=true;
  try{const result=await api('/validation/rules/'+RULE+'/test');await refreshData();render();const box=document.querySelector('#test-result');box.innerHTML=`<h3>Validation results</h3><p>${escape(result.challenges.passed)} / ${escape(result.challenges.total)} counterexamples passed. Replay: ${result.replay.safe?'safe':'blocked'}.</p><details open><summary>Full test report</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${escape(JSON.stringify(result,null,2))}</pre></details>`;}catch(e){toast(e.message);}finally{busy=false;const button=document.querySelector('#test-rule');if(button)button.disabled=false;}
 };
 document.querySelector('#approve-rule').onclick=()=>{const reason=document.querySelector('#rule-reason').value.trim();if(!reason)return toast('Enter an approval reason.');act(()=>api('/validation/rules/'+RULE+'/approve',{approver:'DEMO-ANALYST',reason}),'Tested fix approved by the validation service.');};
 document.querySelector('#return-case').onclick=()=>{selected=returnCase?cases.find(c=>c.id===returnCase.id):null;returnCase=null;view='queue';render();};
}

function metrics(){
 const n=counts(),rate=cases.length?n.resolved/cases.length*100:0;
 app.innerHTML=heading('Performance','Saved reconciliation results from the backend database.')+composition()
 +`<div class="split"><section class="panel"><h2>Exception resolution rate</h2><div class="big-rate">${rate.toFixed(1)}%</div><div class="metric-bar"><span style="width:${rate}%"></span></div><p><span class="mono">${n.resolved} of ${cases.length}</span> initial exceptions verified as resolved.</p>
  <dl class="facts"><div><dt>Audit events</dt><dd>${audit.length}</dd></div><div><dt>Escalated</dt><dd>${n.escalated}</dd></div><div><dt>Awaiting settlement</dt><dd>${n.pending}</dd></div></dl></section>
 <section class="panel"><h2>About these numbers</h2><p>These counts reflect saved backend cases. Accuracy and time saved are not measured here.</p><h3>Refresh saved results</h3><p>Reload the latest database state without clearing cases or review history.</p><button id="reset">Refresh from backend</button></section></div>`;
 document.querySelector('#reset').onclick=()=>act(async()=>{},'Latest backend state loaded.');
}

async function init(){
 document.querySelector('.demo').textContent='Connecting…';
 app.innerHTML='<section class="panel"><p>Loading saved cases from the backendâ€¦</p></section>';
 try{await refreshData();render();}
 catch(e){document.querySelector('.demo').textContent='Backend offline';app.innerHTML=`<section class="panel"><h1>Backend unavailable</h1><p>${escape(e.message)}</p><p>Run <code>npm start</code> inside the backend folder, then retry. The website expects http://localhost:3000.</p><button id="retry">Retry connection</button></section>`;document.querySelector('#retry').onclick=init;}
}
document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>{view=b.dataset.view;selected=null;returnCase=null;render()});document.querySelector('.brand').onclick=e=>{e.preventDefault();view='queue';selected=null;render()};init();
