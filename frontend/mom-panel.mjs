const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
}[c]));

const STATUS = {
  OBSERVING: 'Collecting evidence',
  TESTED_PASS: 'Tested · needs manager approval',
  TESTED_FAIL: 'Tests failed · not active',
  APPROVED: 'Active · investigation only',
};

export function renderMomPanel(workspace) {
  const {patterns = [], threshold = 5} = workspace ?? {};
  if (!patterns.length) return '';
  return `<section class="panel" aria-labelledby="mom-title">
    <div class="panel-head"><h2 id="mom-title">New patterns</h2>
      <p>The Generalist groups unfamiliar cases. The Mom agent tests a specialist before asking a manager to approve it.</p></div>
    ${patterns.map(pattern => {
      const { status, count, finding, report, draft, approval, routed_case_ids: routed = [] } = pattern;
      const id = escape(pattern.id);
      const label = STATUS[status] || 'Unknown status';
      return `<article class="mom-card">
        <div class="panel-head"><div><h3>${escape(draft?.name || 'Unfamiliar reference format')}</h3>
        <p>${escape(finding)}</p></div><span class="mom-status ${escape(status.toLowerCase())}">${escape(label)}</span></div>
        <p><strong>${count} distinct case${count === 1 ? '' : 's'}</strong>${status === 'OBSERVING' ? ` · ${threshold} needed before drafting` : ''}</p>
        ${report ? `<p>${report.observations_passed} of ${report.observations_total} observed cases reproduced · ${report.unexpected_routes.length} unexpected routes across ${report.other_ledgers_checked} other ledger records.</p>` : ''}
        ${status === 'APPROVED' ? `<p><strong>${routed.length} later case${routed.length === 1 ? '' : 's'} routed</strong>${routed.length ? ` · <span class="mono mom-evidence">${escape(routed.join(', '))}</span>` : ''}. Human review still required.</p>
          <p class="footer">Approved by the demo manager at ${escape(approval?.at)}. ${escape(approval?.reason)}</p>` : ''}
        ${status === 'TESTED_FAIL' ? '<p>Review the evidence. This specialist cannot handle new cases.</p>' : ''}
        <details><summary>Case evidence and ${report ? 'replay checks' : 'scope'}</summary>
          <p class="mono mom-evidence">${escape(pattern.case_ids.join(', '))}</p>
          ${draft ? `<p>${escape(draft.instructions)}</p>` : ''}
          ${report?.checks.length ? `<ul>${report.checks.map(check => `<li>${escape(check.name)} · ${check.passed ? 'PASS' : 'FAIL'}</li>`).join('')}</ul>` : ''}
          ${report?.missed_cases.length ? `<p>Cases not reproduced · ${escape(report.missed_cases.join(', '))}</p>` : ''}
          ${report?.unexpected_routes.length ? `<p>Unexpected routes · ${escape(report.unexpected_routes.join(', '))}</p>` : ''}
        </details>
        ${status === 'TESTED_PASS' ? `<form class="mom-approval" data-mom-approve="${id}">
          <label for="reason-${id}">Manager approval reason</label>
          <textarea name="reason" id="reason-${id}" rows="2" maxlength="500" required></textarea>
          <button class="primary" type="submit">Approve specialist</button>
          <p class="footer">Approval enables read-only routing for future cases. No payment is matched.</p>
        </form>` : ''}
      </article>`;
    }).join('')}
  </section>`;
}
