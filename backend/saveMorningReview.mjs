// Keep the finished morning Qwen review, so later demo runs can show it at once.
//
//   1. Start the demo with every case sent to Qwen:  ROOTSHIFT_MORNING_LIVE=all
//   2. Reset demo, start the 9:00 run, wait for "Qwen finished".
//   3. From the project folder:  node backend/saveMorningReview.mjs
//
// Later runs load these findings and ask Qwen about only a small sample live.
// Each saved finding is tied to its case's evidence: if the data or a decision
// changes, it is not shown. Re-run this after changing prompts or the dataset.
import {mkdirSync, existsSync, readFileSync, writeFileSync} from "node:fs";
import {dirname} from "node:path";
import db from "./database.js";
import {SAVED_FILE} from "./services/morningReasoning.js";

const row = db.prepare("SELECT value FROM runtime_state WHERE key = ?").get("morning-ai-reasoning");
const state = row ? JSON.parse(row.value) : null;
if (!state) {
  console.error("No morning review found. Start the 9:00 run and wait for Qwen to finish first.");
  process.exit(1);
}
if (["queued", "running"].includes(state.status)) {
  console.error(`Qwen is still reviewing (${state.done} of ${state.total}). Wait for it to finish, then run this again.`);
  process.exit(1);
}
let rows = {};
try {
  if (existsSync(SAVED_FILE)) rows = JSON.parse(readFileSync(SAVED_FILE, "utf8")).rows || {};
} catch { /* an unreadable file is replaced */ }
let fresh = 0;
for (const [id, entry] of Object.entries(state.rows)) {
  if (entry.saved) continue; // already came from the file
  rows[id] = {evidence:entry.evidence, report:entry.report};
  fresh++;
}
if (!fresh) {
  console.error("This run has no live Qwen findings to save.");
  process.exit(1);
}
mkdirSync(dirname(SAVED_FILE), {recursive:true});
const sorted = Object.fromEntries(Object.entries(rows).sort(([a], [b]) => a.localeCompare(b)));
writeFileSync(SAVED_FILE, JSON.stringify({saved_at:new Date().toISOString(), rows:sorted}, null, 1) + "\n");
console.log(`Saved ${fresh} live Qwen findings from this run. The file now holds ${Object.keys(sorted).length} of ${state.total} cases:`);
console.log(SAVED_FILE);
if (state.status !== "done" || Object.keys(state.rows).length < state.total) {
  console.log(`Note: this review did not cover every case (${Object.keys(state.rows).length} of ${state.total}). Cases without a saved finding will show no Qwen review unless they are in the live sample.`);
}
