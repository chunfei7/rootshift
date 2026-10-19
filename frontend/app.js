import {fields,normalise,candidates,classify,canLink} from './engine.mjs';
const app=document.querySelector('#app');
const escape=s=>String(s??'—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=l=>new Intl.NumberFormat('en-SG',{style:'currency',currency:l.currency}).format(l.amount_minor/100);
let ledger=[],settlements=[],logs=[],cases=[],links={},approved=false,view='queue',selected=null,query='',filter='All statuses',type='All types',clock='09:00',arrived=false;
const audit=[];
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
 const segs=CHART.map(([k,l])=>[k,l,k==='matched'?Object.keys(links).length:open.filter(c=>TYPES[c.type]===k).length]);
 const n=counts();
 return `<section class="panel composition" aria-label="Reconciliation status of all transactions">
  <div class="composition-top"><span class="composition-total"><strong>${ledger.length}</strong>transactions in today's batch</span>
  <span class="tally"><span><b>${n.resolved}</b>resolved</span><span><b>${n.pending}</b>pending</span><span><b>${cases.length-n.resolved-n.pending}</b>need attention</span></span></div>
  <div class="bar" role="img" aria-label="${segs.map(([,l,v])=>`${l} ${v}`).join(', ')}">${segs.map(([k,,v])=>`<span class="k-${k}" style="flex-grow:${v}"></span>`).join('')}</div>
  <ul class="legend">${segs.map(([k,l,v])=>`<li><span class="swatch k-${k}"></span>${l} <b>${v}</b></li>`).join('')}</ul></section>`;
}

function heading(title,sub,actions=''){return `<div class="heading"><div><h1>${title}</h1>${sub?`<p>${sub}</p>`:''}</div>${actions}</div>`}

function render(){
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
 const eligible=group.filter(c=>c.status!=='Resolved'&&canLink(c.l,settlements,ledger,links,approved)).length;
 const side=!approved
  ?`<span class="state">${icon('shield')}Fix waiting for approval</span><p>One reviewed rule could clear all ${total} cases. Nothing is matched until a person approves it.</p><button class="primary" id="cause-review">Review proposed fix ${icon('arrow')}</button>`
  :done===total
  ?`<span class="state ok">${icon('check')}All ${total} matched and verified</span><div class="progress"><span style="width:100%"></span></div><p>Every link passed the matching controls under ${RULE}. Original records are unchanged.</p>`
  :`<span class="state ok">${icon('check')}${RULE} approved</span><div class="progress"><span style="width:${done/total*100}%"></span></div><p><span class="mono">${done} of ${total}</span> matched. Each case is still checked individually before it is linked.</p><button class="primary" id="cause-run" ${eligible?'':'disabled'}>Check &amp; match ${eligible} cases</button>`;
 return `<section class="cause" aria-label="Shared root cause">
  <div class="cause-main">
   <div class="cause-count"><span class="n">${total}</span><h2>exceptions share one root cause</h2></div>
   <p>Settlement B's export (format version 2) adds an <code>${PREFIX}</code> prefix to references. Amount, currency, account, date and direction all still match.</p>
   ${s?`<div class="transform"><span class="ref">${prefixRef(s.reference)}</span>${icon('arrow')}<span class="ref">${escape(example.l.reference)}</span></div>`:''}
   <div class="scope"><span class="chip">SETTLEMENT_B only</span><span class="chip">Format v2 only</span><span class="chip">Stored references unchanged</span></div>
   ${log?`<div class="evidence-line">${icon('log')}<span><span class="mono">${escape(log.event_id)}</span> · ${escape(log.message)}</span></div>`:''}
  </div>
  <div class="cause-side">${side}</div></section>`;
}

function nextAction(c){return c.status==='Resolved'?'View receipt':c.status==='Escalated'?'Analyst follow-up':c.type==='Delayed settlement'?(related(c).length?'Check & match':'Wait for settlement'):c.type==='Prefix mismatch'?(approved?'Check & match':'Review proposed fix'):'Review evidence'}

function queue(){
 app.innerHTML=heading('Exception queue','Records that did not reconcile automatically. Open a case to see the evidence and the next step.',`<button id="advance">${icon('clock')}Advance demo to ${arrived?'10:00':'09:15'}</button>`)
 +composition()+rootCause()
 +`<section class="panel"><div class="toolbar"><input id="search" type="search" aria-label="Search cases" placeholder="Search case or transaction reference" value="${escape(query)}"><select id="status" aria-label="Filter by status">${['All statuses','New','Pending','Resolved','Escalated'].map(x=>`<option ${x===filter?'selected':''}>${x}</option>`).join('')}</select><select id="type" aria-label="Filter by type">${['All types',...Object.keys(TYPES)].map(x=>`<option ${x===type?'selected':''}>${x}</option>`).join('')}</select><span class="spacer"></span><span id="result-count" class="footer" style="margin:0"></span></div>
 <div class="table-wrap"><table><thead><tr><th>Case / reference</th><th>Exception type</th><th class="num">Amount</th><th>Status</th><th>Next action</th></tr></thead><tbody id="rows"></tbody></table></div></section>
 <p class="footer">120 exact matches reconciled at load · Simulated clock, session resets on refresh</p>`;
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

function related(c){return settlements.filter(s=>normalise(s,true)===c.l.reference&&s.source_system===c.l.expected_settlement_system)}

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
 const resolved=c.status==='Resolved',ready=canLink(c.l,settlements,ledger,links,approved);
 const needsFix=c.type==='Prefix mismatch'&&!approved;
 const waiting=c.type==='Delayed settlement'&&!rs.length&&c.status==='Pending';
 const checks=[['Settlement record received',rs.length>0],['Amount, currency, account, date and direction match',!!s&&fields.every(f=>s[f]===c.l[f])],['One eligible settlement match',found.length===1],['Reference comparison is approved',!!s&&normalise(s,approved)===c.l.reference]];
 const next=resolved?'No further action is needed.':needsFix?'Review the proposed fix first. Once approved, return here to check and match this transaction.':ready?'The records can be matched. Run the checks to confirm and close this case.':waiting?'Wait for the settlement record. Use the demo time controls in the queue to simulate its arrival.':'Send this case for human review. It cannot be matched automatically.';
 const step=resolved?4:3;
 app.innerHTML=`<button class="back ghost" id="back">${icon('back')}Back to queue</button>`
 +`<div class="heading"><div><h1>${c.id} · ${c.type}</h1><div class="heading-meta"><span class="mono">${escape(c.l.reference)}</span><span aria-hidden="true">·</span><span class="mono">${money(c.l)}</span>${badge(c)}</div></div></div>`
 +`<ol class="stepper">${['What happened','Evidence','Next action','Result'].map((t,i)=>`<li class="${i+1<step||resolved?'done':i+1===step?'current':''}">${t}</li>`).join('')}</ol>
 <section class="panel"><h2>What happened</h2><p>${explanation(c)}</p><span class="badge plain ai-note">Sample explanation · AI not connected</span></section>
 <section class="panel"><div class="panel-head"><h2>Evidence</h2><p>Bank record against settlement record, field by field.</p></div>${comparison(c.l,s)}
 ${rs.length>1?`<div class="notice warn">${icon('alert')}<p>There are ${rs.length} possible matches: <span class="mono">${rs.map(s=>escape(s.settlement_id)).join(', ')}</span>. A person must investigate which is correct.</p></div>`:''}
 <details><summary>Supporting logs and record IDs</summary><p class="footer">Ledger <span class="mono">${escape(c.l.ledger_id)}</span>${rs.map(s=>` · Settlement <span class="mono">${escape(s.settlement_id)}</span>`).join('')}</p>${logs.filter(l=>l.reference===c.l.reference||(c.type==='Prefix mismatch'&&l.event_type==='EXPORT_CONFIG_CHANGE')).map(l=>`<div class="notice">${icon('log')}<p><span class="mono">${escape(l.event_id)} · ${escape(l.timestamp)}</span><br>${escape(l.message)}</p></div>`).join('')||'<p>No supporting log is available for this case.</p>'}</details></section>
 <section class="panel"><h2>Next action</h2><p>${next}</p>
 ${needsFix?`<button class="primary" id="go-rules">Review proposed fix ${icon('arrow')}</button>`:ready?`<button class="primary" id="resolve">${icon('shield')}Check &amp; match transaction</button>`:''}
 ${!resolved?`<details><summary>Matching checks</summary><ul class="checks">${checks.map(([label,ok])=>`<li class="${ok?'pass':'fail'}">${icon(ok?'check':'circle')}<span>${label}</span></li>`).join('')}</ul><p class="footer">Before linking, the system also checks that neither record is linked elsewhere and that the settlement has only one eligible bank record.</p></details>
 <details ${!ready&&!needsFix&&!waiting?'open':''}><summary>Human review options</summary><p>Record a review decision. The case stays open for follow-up; this does not change transaction amounts.</p><label for="reason">Why are you taking this action?</label><textarea id="reason" placeholder="Enter your reason and the next step"></textarea><div class="actions"><button data-decision="Approved investigation plan">Approve investigation</button><button data-decision="Override requested — further investigation required">Request a different action</button><button data-decision="Escalated to analyst">Send for review</button></div></details>`:''}</section>
 <section class="panel"><h2>Result</h2>${resolved?`<div class="notice ok">${icon('check')}<p><strong>Matched and verified.</strong> <span class="mono">${escape(c.l.ledger_id)}</span> is linked to <span class="mono">${escape(links[c.l.ledger_id])}</span>. Original transaction records are unchanged.</p></div>`:`<p>${c.status==='Escalated'?'Sent for review. The discrepancy is still unresolved.':waiting?'Waiting for settlement. This case is not resolved yet.':'This case is not resolved yet. Complete the next action above.'}</p>`}
 <details ${resolved?'open':''}><summary>Action history${resolved?' and resolution receipt':''}</summary>${resolved?`<p class="footer">Approved comparison: <span class="rule-id">${c.type==='Prefix mismatch'?RULE:'EXACT-V1'}</span> · Verification passed</p>`:''}<ol class="timeline">${c.events.map(e=>`<li><small>${e.time} SGT · Demo session</small>${escape(e.text)}</li>`).join('')}</ol></details></section>`;
 document.querySelector('#back').onclick=()=>{selected=null;view='queue';render()};
 document.querySelector('#resolve')?.addEventListener('click',()=>resolve(c));
 document.querySelector('#go-rules')?.addEventListener('click',()=>{returnCase=c;selected=null;view='rules';render()});
 document.querySelectorAll('[data-decision]').forEach(b=>b.onclick=()=>{const reason=document.querySelector('#reason').value.trim();if(!reason)return toast('Add a reason before recording a decision.');event(c,b.dataset.decision+': '+reason);c.status='Escalated';render();toast('Decision recorded. Case remains open for review.')});
}

// Link one case if every control passes. Returns whether it was linked.
function link(c){
 if(!canLink(c.l,settlements,ledger,links,approved))return false;
 const s=candidates(c.l,settlements,approved)[0];links[c.l.ledger_id]=s.settlement_id;
 event(c,`Linked ${c.l.ledger_id} to ${s.settlement_id} under ${c.type==='Prefix mismatch'?RULE:'EXACT-V1'}. Verification passed; original records preserved.`);c.status='Resolved';return true;
}
function resolve(c){if(!link(c))return toast('Resolution blocked by matching controls.');render();toast('Resolution verified and recorded.')}
// Run the same per-case checks across the whole root-cause group.
function resolveGroup(){
 const group=prefixCases().filter(c=>c.status!=='Resolved');
 const linked=group.filter(link).length,blocked=group.length-linked;
 render();toast(`${linked} cases matched and verified under ${RULE}.${blocked?` ${blocked} blocked by controls and left open.`:''}`);
}

async function advance(){try{if(!arrived){const events=await read('simulation/arrival_events.json');for(const e of events)if(!settlements.some(s=>s.settlement_id===e.record.settlement_id))settlements.push(e.record);clock='09:15';arrived=true;cases.filter(c=>c.type==='Delayed settlement'&&related(c).length&&c.status!=='Resolved').forEach(c=>{event(c,'Settlement arrived. Ready for verification.');c.status='New'});}else{clock='10:00';cases.filter(c=>c.type==='Delayed settlement'&&!related(c).length&&c.status!=='Resolved').forEach(c=>{c.status='Escalated';event(c,'Settlement deadline reached. Escalated for investigation.')});}render();toast('Simulation clock advanced; queue updated.')}catch(e){toast('Could not load arrival events: '+e.message)}}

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
 const before=ledger.filter(l=>candidates(l,settlements,false).length===1).length,after=ledger.filter(l=>candidates(l,settlements,true).length===1).length;
 const total=ledger.length||1,bd0=breakdown(false),bd1=breakdown(true);
 app.innerHTML=heading('Proposed fixes','Approve a shared comparison method before it is used on individual cases.')
 +`<section class="panel"><div class="fix-hero"><div>
   <div class="cause-count" style="margin-bottom:6px"><h2>Ignore an extra prefix when comparing references</h2></div>
   <p><span class="rule-id">${RULE}</span> · <span class="badge plain">${prefixCases().length} related cases</span></p>
   <p>One source system adds <code>${PREFIX}</code> to its transaction references, so otherwise matching records are not recognised. The fix removes exactly one leading <code>${PREFIX}</code>, only while comparing, and only for the affected source and format. Amount, currency, account, date and uniqueness checks still apply.</p>
   <div class="scope"><span class="chip">SETTLEMENT_B only</span><span class="chip">Format v2 only</span><span class="chip">Case-sensitive</span><span class="chip">Stored references unchanged</span></div>
  </div><div>
   <div class="transform"><span class="ref">${prefixRef('OCBC-TRX001')}</span>${icon('arrow')}<span class="ref">TRX001</span></div>
   <div class="notice accent" style="margin-top:16px">${icon('shield')}<p>Approving allows the comparison method only. It does not close cases or change transaction amounts.</p></div>
  </div></div>
  <details><summary>Source evidence and technical scope</summary><p>LOG-EXPORT-B-CHANGE reports that SETTLEMENT_B export version 2 adds the prefix. Rule ${RULE} removes exactly one leading OCBC- during comparison, only for that source and version. Stored references remain unchanged.</p></details></section>
 <section class="panel"><div class="panel-head"><h2>What would change?</h2><p>Same ${ledger.length} records, before and after the fix.</p></div>
  <div class="donuts">${donut('Without the fix',bd0)}<span class="donut-arrow">${icon('arrow')}</span>${donut('With the fix',bd1)}<div class="chart-tip" hidden></div></div>
  <table class="shift"><thead><tr><th>Category</th><th class="num">Without</th><th class="num">With</th><th class="num">Change</th></tr></thead><tbody>${CHART.map(([k,l])=>{const d=bd1[k]-bd0[k];return `<tr><td><span class="type"><span class="swatch k-${k}"></span>${l}</span></td><td class="num">${bd0[k]}</td><td class="num">${bd1[k]}</td><td class="num ${d>0?'up':d<0?'down':''}">${d>0?'+':''}${d||'—'}</td></tr>`}).join('')}</tbody></table>
  <div class="delta"><span class="up"><b>+${after-before}</b>transactions with one eligible match</span><span><b>${total-after}</b>still need review or settlement</span></div>
  <details><summary>Testing limitations</summary><p>This is a local comparison preview and does not execute matches. Full counterexample results and persistent approvals run in the validation service and are not connected to this screen yet.</p></details></section>
 <section class="panel"><h2>${approved?'Fix approved for this demo':'Your decision'}</h2>${approved?`<p class="decision-done">${icon('check')}${RULE} is approved. Prefix cases can now be checked and matched from the queue.</p>`:'<p>This approval lasts until you refresh or reset the demo.</p><label for="rule-reason">Why do you approve this fix?</label><textarea id="rule-reason" placeholder="Enter your review reason"></textarea><div class="actions"><button class="primary" id="approve-rule">Approve fix for demo</button></div>'}<div class="actions"><button class="ghost" id="return-case">${icon('back')}${returnCase?'Return to your case':'Back to exception queue'}</button></div></section>`;
 chartTip(document.querySelector('.donuts'));
 document.querySelector('#return-case').onclick=()=>{selected=returnCase;returnCase=null;view='queue';render()};
 document.querySelector('#approve-rule')?.addEventListener('click',()=>{const reason=document.querySelector('#rule-reason').value.trim();if(!reason)return toast('Enter an approval reason.');approved=true;prefixCases().forEach(c=>event(c,`Demo reviewer approved ${RULE}: `+reason));render();toast('Fix approved. Return to the queue to check and match the cases.')});
}

function metrics(){
 const n=counts(),rate=cases.length?n.resolved/cases.length*100:0;
 app.innerHTML=heading('Performance','Session activity from the synthetic demonstration.')+composition()
 +`<div class="split"><section class="panel"><h2>Exception resolution rate</h2><div class="big-rate">${rate.toFixed(1)}%</div><div class="metric-bar"><span style="width:${rate}%"></span></div><p><span class="mono">${n.resolved} of ${cases.length}</span> initial exceptions verified as resolved.</p>
  <dl class="facts"><div><dt>Audit events</dt><dd>${audit.length}</dd></div><div><dt>Escalated</dt><dd>${n.escalated}</dd></div><div><dt>Awaiting settlement</dt><dd>${n.pending}</dd></div></dl></section>
 <section class="panel"><h2>About these numbers</h2><p>These counts reflect actions in this demo session. Accuracy and time saved are not measured yet.</p><h3>Reset demonstration</h3><p>Reset clears local demo actions and reloads the original snapshot.</p><button id="reset">Reset session</button></section></div>`;
 document.querySelector('#reset').onclick=()=>{if(confirm('Clear this demo session and return to the initial snapshot?'))location.reload()};
}

async function read(path){const response=await fetch('../rootshift-data/'+path);if(!response.ok)throw new Error(`${path}: HTTP ${response.status}`);return response.json()}
async function init(){try{[ledger,settlements,logs]=await Promise.all([read('input/internal_ledger.json'),read('input/settlement_records.json'),read('input/processing_logs.json')]);ledger.sort((a,b)=>a.ledger_id.localeCompare(b.ledger_id));for(const l of ledger){const t=classify(l,settlements);if(t==='Exact match'){links[l.ledger_id]=candidates(l,settlements,false)[0].settlement_id;continue}const c={id:'EX-'+l.ledger_id.slice(1),l,type:t,status:t==='Delayed settlement'?'Pending':'New',events:[]};event(c,'Exception detected: '+t);cases.push(c)}render()}catch(e){app.innerHTML=`<section class="panel"><h1>Unable to load demo data</h1><p>${escape(e.message)}</p><p>Run the HTTP server from the repository root so rootshift-data is accessible.</p><button id="retry">Retry</button></section>`;document.querySelector('#retry').onclick=()=>location.reload()}}
document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>{view=b.dataset.view;selected=null;returnCase=null;render()});document.querySelector('.brand').onclick=e=>{e.preventDefault();view='queue';selected=null;render()};init();
