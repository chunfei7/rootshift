# Integrated ROOTSHIFT demo

From the repository root run `python run.py`. It starts the backend (3000), website (8000) and Python AI service (8001). Open http://localhost:8000/frontend/. Use `python run.py --no-ai` for backend/website only. Qwen credentials stay in Person 3's server configuration.

## Operational rules and validation

Case decisions, audit history and the rule registry share the backend SQLite database. Approvals survive process restarts. Revoke an approval to block new matches; old matches remain for audit. Reset demo or `npm run seed` intentionally clears cases, AI results and rules.

The resolver ignores client approval flags. It selects the server's approved rule version and uses the same matching implementation as validation, including both-direction uniqueness and existing links. Edited prefix scopes are executed as stored, not substituted with a hardcoded scope. Unsupported transform types are rejected.

Validation reads the current operational records and simulation time. Tests compare full replay outcomes rather than counting already-saved links as new fixes. A proposal must be retested if the snapshot changes before approval. Injection and clock endpoints update the operational database; unknown injected ground truth is excluded from accuracy scoring.

## AI behavior

The case workspace starts investigations with `POST /cases/:id/investigate/start` and polls `GET /cases/:id/investigation`. The short requests do not wait for the model. In-progress jobs are tracked by the backend and can be rejoined after a page reload. Once complete, the report and its advisory audit event are saved together in SQLite. A reset cancels active jobs. An in-flight report is discarded if its case snapshot changes, and advancing the demo clock clears previous saved reports.

The background job has a five-minute default deadline (`AI_CASE_JOB_TIMEOUT_MS`). The existing synchronous investigation API retains its separate timeout for script compatibility. If the AI service fails, the desk shows the rule-based evidence and a retry control. Qwen credentials never reach the browser. Restarting the Node backend interrupts active jobs, but does not delete completed results.

## Verification

Run from the repository root:

```
node frontend/api.test.mjs
node frontend/engine.test.mjs
node --test frontend/case-investigation.test.mjs
node --test validation/test/*.test.mjs
node --test backend/test/integration.test.mjs backend/test/caseInvestigationBackground.test.mjs
```

The backend integration test creates its own temporary database and uses a fake AI transport: it does not seed your demo database or spend Qwen credits. It checks forged approval rejection, persistent approvals, revocation, snapshot changes, injections, dynamic rules, collisions and stale AI results.

Actor names remain demo identities, not authenticated access control. Restart the running services after code updates. No reseeding is required to activate these fixes.
