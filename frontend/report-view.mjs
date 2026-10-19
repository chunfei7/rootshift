const escape=value=>String(value??'Unavailable').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function renderTestReport(result, approved=false){
 const challenges=result.challenges||{}, replay=result.replay||{};
 const regressions=Array.isArray(replay.regressions)?replay.regressions.length:replay.regressions;
 const wrong=replay.candidate?.wrong_matches??replay.candidate?.score?.wrong_matches;
 const passed=challenges.pass===true&&replay.safe===true;
 const cards=[
  [`${escape(challenges.passed)} / ${escape(challenges.total)}`,'Tests passed','Checks include incorrect amounts, currencies and duplicate matches.'],
  [escape(replay.newly_matched),'Additional matches','Transactions that could match using the proposed fix.'],
  [escape(wrong),'Incorrect matches','Wrong links found in the synthetic replay.'],
  [escape(regressions),'Previously correct results broken','Checks whether the fix makes existing results worse.']
 ];
 return `<section class="test-summary" aria-label="Test results summary"><h3>${passed?'Tests passed':'Fix needs further review'}</h3><div class="test-summary-grid">${cards.map(([value,label,description])=>`<div class="test-summary-card"><strong>${value}</strong><h4>${label}</h4><p>${description}</p></div>`).join('')}</div><div class="notice ${passed?'ok':'warn'}"><p>${passed?(approved?'This fix is approved. Return to the queue to check and match eligible cases.':'The fix passed these tests, but has not been approved or applied by this test. Review the results, enter your approval reason below, then approve the fix.'):'The fix did not pass every required check. Do not approve it until the failed checks are investigated.'}</p></div><p class="footer">Results are from the synthetic validation dataset. Running tests does not change transaction records.</p><details><summary>View technical test report</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${escape(JSON.stringify(result,null,2))}</pre></details></section>`;
}
