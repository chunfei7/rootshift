import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const DEFAULT_DATA_DIR = fileURLToPath(new URL('../rootshift-data/', import.meta.url));

const readJson = (dir, file) => JSON.parse(readFileSync(path.join(dir, file), 'utf8'));

// The candidate rule on its own, for code that must not load the whole dataset.
// rules.json is the single source: the validation service proposes from it and the
// backend's matching helpers read their prefix scope from it.
export function loadCandidateRule(dir = DEFAULT_DATA_DIR) {
  return readJson(dir, 'input/rules.json').candidate_rule;
}

// Agent-visible inputs only. Evaluation files are loaded separately on purpose.
export function loadInputs(dir = DEFAULT_DATA_DIR) {
  return {
    ledger: readJson(dir, 'input/internal_ledger.json'),
    settlements: readJson(dir, 'input/settlement_records.json'),
    logs: readJson(dir, 'input/processing_logs.json'),
    rules: readJson(dir, 'input/rules.json'),
  };
}

export function loadSimulation(dir = DEFAULT_DATA_DIR) {
  return {
    arrivals: readJson(dir, 'simulation/arrival_events.json'),
    challenges: readJson(dir, 'simulation/challenges.json'),
  };
}

// Developer and scoring use only. Never pass this to the investigating agent.
export function loadEvaluation(dir = DEFAULT_DATA_DIR) {
  return {
    answerKey: readJson(dir, 'evaluation/answer_key.json'),
    challengeAnswers: readJson(dir, 'evaluation/challenge_answers.json'),
    summary: readJson(dir, 'evaluation/validation_summary.json'),
  };
}

export function loadAll(dir = DEFAULT_DATA_DIR) {
  return { ...loadInputs(dir), ...loadSimulation(dir), ...loadEvaluation(dir) };
}
