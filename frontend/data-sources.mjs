// "Data sources used": which data each agent actually read for one case.
// Built from the agents' own trace (the tool steps they ran) plus the knowledge they were given.
// Read-only and pure: no network, no DOM, so it can be unit-tested on its own.

export const SOURCES = {
  ledger: {label: 'Bank ledger', detail: "The bank's own record of the payment"},
  settlement: {label: 'Settlement records', detail: 'What the payment network reported'},
  arrivals: {label: 'Settlement arrivals', detail: 'Which settlement records have arrived, against the 10:00 deadline'},
  exportlogs: {label: 'Export logs', detail: 'Settlement file and format-change events'},
  processing: {label: 'Processing logs', detail: 'What the payment network did with the payment'},
  fees: {label: 'Fee schedule', detail: 'Fees each settlement system may deduct'},
  past: {label: 'Past decisions', detail: 'Earlier reviewer decisions on this case'},
  knowledge: {label: 'Bank knowledge', detail: 'Facts the agent was given before it started', by: 'Provided to'},
};

// Which sources each tool step reads. Steps that only write a draft read nothing, so they are not listed.
export const STEP_SOURCES = {
  look_up_records: ['ledger', 'settlement'],
  inspect_reference: ['ledger', 'settlement'],
  inspect_amount: ['ledger', 'settlement'],
  search_both_files: ['ledger', 'settlement'],
  inspect_candidates: ['ledger', 'settlement'],
  check_arrivals: ['arrivals'],
  inspect_arrival: ['arrivals'],
  read_export_logs: ['exportlogs'],
  read_processing_logs: ['processing'],
  read_fee_schedule: ['fees'],
  read_past_decisions: ['past'],
};

const ORDER = Object.keys(SOURCES);

/**
 * @param {Array<{agent: string, step: string}>} trace the agents' tool steps for one case
 * @param {Record<string, {title?: string}>} knowledge the knowledge given to each agent, by agent key
 * @returns {Array<{key: string, label: string, detail: string, by: string, readBy: string[], lookups: number}>}
 * `by` is 'Read by' for lookups the agents ran, and 'Provided to' for knowledge handed to them.
 */
export function dataSourcesUsed(trace = [], knowledge = {}) {
  const found = new Map();
  const add = (key, agent, lookups, detail) => {
    if (!SOURCES[key]) return;
    const entry = found.get(key) || {key, by: 'Read by', ...SOURCES[key], readBy: [], lookups: 0};
    if (agent && !entry.readBy.includes(agent)) entry.readBy.push(agent);
    entry.lookups += lookups;
    if (detail) entry.detail = detail;
    found.set(key, entry);
  };
  for (const step of Array.isArray(trace) ? trace : []) {
    for (const key of STEP_SOURCES[step?.step] || []) add(key, step.agent, 1);
  }
  const given = Object.entries(knowledge && typeof knowledge === 'object' ? knowledge : {});
  if (given.length) {
    const titles = [...new Set(given.map(([, k]) => k?.title).filter(Boolean))];
    given.forEach(([agent]) => add('knowledge', agent, 0, titles.length ? `Given to the agent: ${titles.join(', ')}` : undefined));
  }
  return ORDER.filter(key => found.has(key)).map(key => found.get(key));
}
