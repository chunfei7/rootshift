# Integrated ROOTSHIFT demo

From the repository root run `python run.py`. It starts the backend (3000), website (8000) and Python AI service (8001). Open http://localhost:8000/frontend/. Use `python run.py --no-ai` for backend/website only. Qwen credentials stay in Person 3's server configuration.

## Operational rules and validation

Case decisions, audit history and the rule registry share the backend SQLite database. Approvals survive process restarts. Revoke an approval to block new matches; old matches remain for audit. Reset demo or `npm run seed` intentionally clears cases, AI results and rules.

The resolver ignores client approval flags. It selects the server's approved rule version and uses the same matching implementation as validation, including both-direction uniqueness and existing links. Edited prefix scopes are executed as stored, not substituted with a hardcoded scope. Unsupported transform types are rejected.

Validation reads the current operational records and simulation time. Tests compare full replay outcomes rather than counting already-saved links as new fixes. A proposal must be retested if the snapshot changes before approval. Injection and clock endpoints update the operational database; unknown injected ground truth is excluded from accuracy scoring.

## AI behavior

Saved investigations have an evidence fingerprint. A changed case, settlement, control or clock invalidates the old result. In-flight results are rejected if the evidence changed while they ran. Frontend caches also clear when the source state changes.

AI requests have a 105-second frontend budget and 90-second backend budget; Qwen requests use a 55-second transport timeout with no automatic retry. Other frontend requests retain a 15-second timeout. Failed or unconfigured Qwen calls remain advisory and are labelled as rule-based output. API credentials are never sent to the browser.

## Verification

Run from the repository root:

```
node frontend/api.test.mjs
node frontend/engine.test.mjs
node --test validation/test/*.test.mjs
node --test backend/test/integration.test.mjs
```

The backend integration test creates its own temporary database and uses a fake AI transport: it does not seed your demo database or spend Qwen credits. It checks forged approval rejection, persistent approvals, revocation, snapshot changes, injections, dynamic rules, collisions and stale AI results.

Actor names remain demo identities, not authenticated access control. Restart the running services after code updates. No reseeding is required to activate these fixes.
