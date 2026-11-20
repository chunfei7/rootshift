// "New kinds of problem" on Today. The Generalist spots a pattern no specialist covers; once it has
// been seen often enough the Mom agent drafts a read-only specialist; rules replay it; a manager
// approves it. Pure rendering: every fact comes from the backend.
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
}[c]));

const STATUS = {
  OBSERVING: ['Collecting evidence', ''],
  TESTED_PASS: ['Tested · needs a manager', 'note'],
  TESTED_FAIL: ['Failed its tests · not active', 'warn'],
  APPROVED: ['On the team · read-only', 'ok'],
};

const list = (title, lines, ordered = false) => lines?.length
  ? `<div class="mom-part"><b>${title}</b><${ordered ? 'ol' : 'ul'}>${lines.map(line => `<li>${escape(line)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}></div>` : '';

// Who did what, in order. Qwen is named only when Qwen wrote the instructions.
function trail(status, writtenBy) {
  const steps = [['Generalist spotted it', 'done']];
  if (status === 'OBSERVING') return [...steps, ['Mom agent drafts at 5', 'todo']];
  steps.push(['Mom agent drafted it', 'done']);
  steps.push(writtenBy === 'qwen' ? ['Qwen wrote its instructions', 'done'] : ['Instructions from a template', 'done']);
  if (status === 'TESTED_FAIL') return [...steps, ['Failed its tests', 'bad']];
  steps.push(['Rules tested it', 'done']);
  steps.push(status === 'APPROVED' ? ['Manager approved', 'done'] : ['Waiting for a manager', 'now']);
  return steps;
}

export function renderMomPanel(workspace) {
  const {patterns = [], threshold = 5} = workspace ?? {};
  if (!patterns.length) return '';
  return `<section class="td-card td-mom" id="mom-panel" aria-labelledby="mom-title">
    <div class="td-panel-head"><h2 id="mom-title">New kinds of problem</h2><span class="td-head-end"><span class="td-chip">The team grows only with a manager's approval</span></span></div>
    <div class="td-panel-body">
    <p class="td-lead">The Generalist looks at payments no specialist covers. When the same new pattern has been seen ${escape(threshold)} times, the Mom agent drafts a specialist for it and the rules test it. It joins the team only when a manager approves, and it never matches a payment.</p>
    ${patterns.map(pattern => {
      const { status, count, finding, report, draft, approval, routed_case_ids: routed = [] } = pattern;
      const id = escape(pattern.id);
      const [label, tone] = STATUS[status] || ['Unknown status', ''];
      const card = draft?.card;
      return `<article class="mom-card">
        <div class="mom-card-head"><div><h3>${escape(draft?.name || 'Unfamiliar reference format')}</h3>
        <p>${escape(finding)}</p></div><span class="td-chip ${tone}">${escape(label)}</span></div>
        <p class="td-fixline">${status === 'OBSERVING'
          ? `<span><b>${escape(count)} of ${escape(threshold)}</b> seen so far</span>`
          : `<span><b>${escape(count)}</b> payment${count === 1 ? '' : 's'} seen</span>`}
          ${report ? `<span><b>${escape(report.observations_passed)} of ${escape(report.observations_total)}</b> reproduced</span><span><b>${escape(report.unexpected_routes.length)}</b> unexpected across ${escape(report.other_ledgers_checked)} other payments</span>` : ''}</p>
        <ol class="td-trail" aria-label="Who did what">${trail(status, draft?.written_by).map(([text, state]) => `<li class="${state}">${escape(text)}</li>`).join('')}</ol>
        ${status === 'APPROVED' ? `<p><strong>${routed.length} later case${routed.length === 1 ? '' : 's'} routed</strong> to this specialist${routed.length ? `: <span class="mono mom-evidence">${escape(routed.join(', '))}</span>` : ''}. A person still reviews each one.</p>
          <p class="td-note">Approved by the demo manager at ${escape(approval?.at)}. ${escape(approval?.reason)}</p>` : ''}
        ${status === 'TESTED_FAIL' ? '<p>This draft failed its tests, so it cannot take any payments. Review the evidence below.</p>' : ''}
        ${card ? `<details class="td-more mom-instructions" ${status === 'TESTED_PASS' ? 'open' : ''}><summary>The specialist's instructions</summary><div class="td-more-body mom-parts">
          <div class="mom-part"><b>Covers</b><p>${escape(card.covers)}</p></div>
          <div class="mom-part"><b>Job</b><p>${escape(card.job)}</p></div>
          ${list('Check first', card.check_first, true)}${list('Never', card.never)}${list('Hand to a person when', card.hand_to_person)}
        </div></details>` : ''}
        <details class="td-more"><summary>The payments and the ${report ? 'tests' : 'pattern'}</summary><div class="td-more-body">
          <p class="mono mom-evidence">${escape(pattern.case_ids.join(', '))}</p>
          ${report?.checks.length ? `<ul class="mom-checks">${report.checks.map(check => `<li class="${check.passed ? 'ok' : 'bad'}">${escape(check.name)} · ${check.passed ? 'passed' : 'failed'}</li>`).join('')}</ul>` : ''}
          ${report?.missed_cases.length ? `<p>Not reproduced: ${escape(report.missed_cases.join(', '))}</p>` : ''}
          ${report?.unexpected_routes.length ? `<p>Unexpected: ${escape(report.unexpected_routes.join(', '))}</p>` : ''}
        </div></details>
        ${status === 'TESTED_PASS' ? `<form class="mom-approval" data-mom-approve="${id}">
          <div class="td-signoff-head"><b>Manager sign-off</b><span class="td-chip note">Demo role: Manager</span><span class="td-note">Approval lets the lead agent send future payments of this kind to the specialist. No payment is matched.</span></div>
          <label for="reason-${id}">Manager's reason</label>
          <input name="reason" id="reason-${id}" type="text" maxlength="500" placeholder="e.g. It reproduced all five and touched nothing else">
          <div class="td-actions"><button class="primary" type="submit">Approve specialist</button>
          ${draft?.written_by === 'qwen' ? '' : `<button type="button" data-mom-qwen="${id}" title="Optional. Qwen writes the instructions. The scope and the tests do not change.">Ask Qwen to write its instructions</button>`}</div>
        </form>` : ''}
      </article>`;
    }).join('')}
    </div>
  </section>`;
}
