// The report is saved by the backend, even if this page stops polling.
export async function readCaseInvestigation(api, caseId, {
  force = false,
  auto = false,
  deskIntent = null,
  onStatus = () => {},
  isCurrent = () => true,
  wait = () => new Promise(resolve => setTimeout(resolve, 1500)),
} = {}) {
  const route = '/cases/' + encodeURIComponent(caseId);
  const read = () => api(route + '/investigation');
  let state = await read();
  if (!isCurrent()) return;
  onStatus(state);

  if (state.job?.status === 'running' && deskIntent && state.job.desk_intent !== deskIntent) {
    throw new Error('Another investigation is running. Try your question again when it finishes.');
  }
  if (state.job?.status !== 'running' && (force || (auto && !state.investigation && !state.job))) {
    const started = await api(route + '/investigate/start', deskIntent ? {desk_intent:deskIntent} : {});
    if (!isCurrent()) return;
    state = { ...state, job: started.job };
    onStatus(state);
  }

  const jobId = state.job?.job_id;
  while (state.job?.status === 'running') {
    await wait();
    if (!isCurrent()) return;
    state = await read();
    if (!isCurrent()) return;
    if (state.job?.job_id !== jobId) {
      throw new Error('The investigation was interrupted or replaced. Reopen the case or try again.');
    }
    onStatus(state);
  }
  return state;
}
