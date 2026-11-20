const escape=value=>String(value??'Unavailable').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function renderTestReport(result, approved=false){
 const challenges=result.challenges||{}, replay=result.replay||{};
 const regressions=Array.isArray(replay.regressions)?replay.regressions.length:replay.regressions;
 const wrong=replay.candidate?.wrong_matches??replay.candidate?.score?.wrong_matches;
 const passed=challenges.pass===true&&replay.safe===true;
 const cards=[
  [`${escape(challenges.passed)} / ${escape(challenges.total)}`,'Tests passed','Checks include incorrect amounts, currencies and duplicate matches.'],
  [escape(replay.newly_matched),'Potential additional matches','Transactions that could match using the proposed fix.'],
  [escape(wrong),'Incorrect matches','Wrong links found in the synthetic replay.'],
  [escape(regressions),'Previously correct results broken','Checks whether the fix makes existing results worse.']
 ];
 const charts=[['baseline','Before the fix'],['candidate','With the fix (simulation)']].flatMap(([key,title])=>{
  const r=replay[key];
  return r?[renderPie(title,[['Matched',r.matched,'#188453'],['Waiting for a record',r.pending,'#326bc2'],['Still needs attention',r.exceptions,'#c90024']])]:[];
 });
 const replayComparison=charts.length?`<div class="replay-pair${charts.length===2?' replay-pair--both':''}">${charts.join('')}</div><p class="footer replay-caption">This shows the batch at test time. It does not change the current queue.</p>`:'';
 return `<section class="test-summary" aria-label="Test results summary"><h3>Test simulation · ${passed?'tests passed':'review needed'}</h3><div class="notice"><p><strong>Preview only — no cases were resolved by this test.</strong> Test → approve → manually apply in the queue. Only applying the fix can resolve cases.</p></div>${replayComparison}<div class="test-summary-grid">${cards.map(([value,label,description])=>`<div class="test-summary-card"><strong>${value}</strong><h4>${label}</h4><p>${description}</p></div>`).join('')}</div><div class="notice ${passed?'ok':'warn'}"><p>${passed?(approved?'This fix is approved. Return to the queue to check and match eligible cases.':'The fix passed these tests, but has not been approved or applied by this test. Review the results, enter your approval reason below, then approve the fix.'):'The fix did not pass every required check. Do not approve it until the failed checks are investigated.'}</p></div><p class="footer">Results are from the synthetic validation dataset. Running tests does not change transaction records.</p><details><summary>View technical test report</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${escape(JSON.stringify(result,null,2))}</pre></details></section>`;
}

export function renderPie(title, segments, note=''){
 const values=segments.map(([label,value,color])=>({label,value:Number.isFinite(value)&&value>0?value:0,color}));
 const total=values.reduce((sum,s)=>sum+s.value,0);let angle=0;
 const stops=values.map(s=>{const start=angle;angle+=total?s.value/total*360:0;return `${s.color} ${start}deg ${angle}deg`;});
 return `<figure class="replay-chart"><figcaption>${escape(title)}</figcaption><div class="pie-layout"><div class="report-pie" role="img" aria-label="${escape(values.map(s=>`${s.label}: ${s.value}`).join(', '))}" style="background:${total?`conic-gradient(${stops.join(',')})`:'#e5e7eb'}"></div><ul class="pie-legend">${values.map(s=>`<li><span class="pie-key" style="background:${s.color}"></span><span>${escape(s.label)}</span><strong>${s.value} <small>(${total?Math.round(s.value/total*100):0}%)</small></strong></li>`).join('')}</ul></div>${note||!total?`<p class="footer">${escape(note)}${total?'':' No records available.'}</p>`:''}</figure>`;
}
export function renderCaseDistribution(cases,type){
 const same=cases.filter(c=>c.type===type),open=same.filter(c=>c.status!=='Resolved').length;
 return `<section class="issue-kpis" aria-label="Same issue summary"><h3>${escape(type)} across cases</h3><div class="test-summary-grid">${[[same.length,'Cases with this issue'],[open,'Still unresolved'],[same.length-open,'Resolved'],[cases.length?Math.round(same.length/cases.length*100)+'%':'0%','Share of all exception cases']].map(([value,label])=>`<div class="test-summary-card"><strong>${value}</strong><h4>${label}</h4></div>`).join('')}</div><p class="footer">Includes this case and resolved cases. Same issue type does not by itself confirm a shared root cause.</p></section>`;
}
