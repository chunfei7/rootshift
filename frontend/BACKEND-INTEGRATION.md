# Backend-connected frontend

The default page now reads cases, metrics, evidence and audit history from the Express backend at `http://localhost:3000/api`. It does not load fixture JSON or silently fall back to a local simulation. Backend failures show a retry screen or action error.

## Run

Terminal 1, in `backend/`: `npm start`.

Terminal 2, in the repository root: `python -m http.server 8000 --bind 127.0.0.1`.

Open `http://localhost:8000/frontend/`. Install backend dependencies first if necessary. Seed only when intentionally initialising/resetting your demo database; do not seed just to refresh the website.

## Connected operations

- GET `/cases`, `/cases/:id`, `/metrics`: authoritative case state, source evidence, controls, audit and metrics. Initial detail requests have a concurrency limit of six.
- POST `/cases/:id/resolve`: backend rechecks and saves resolution. UI changes only after a successful response and reload.
- POST `/cases/:id/review`: supported decisions `KEEP_OPEN` and `ESCALATE`, with reason and demo actor.
- POST `/simulation/advance`: releases settlement arrivals and updates pending cases on the backend. Advance is disabled after 10:00.
- `/validation/rules`: list/register, test and approve the scoped candidate via the validation service. Approval is enabled only for TESTED_PASS. Test reports are shown from server responses.

## Persistence and boundaries

Case decisions and verification/audit events are stored in the backend SQLite database and survive page reloads. The current validation registry is in memory: its rule approvals survive page refresh, but not a backend restart. Validation replay uses its own synthetic snapshot, separate from the operational database/clock. The UI states that distinction.

The current backend authorises prefix resolution using a client-supplied `rule_approved` flag. This frontend sends it only after reading APPROVED from validation, but this is **not server-enforced authorisation**. Person 2 should have resolveCase consult the authoritative registry itself before production-style testing. Demo actor labels are not authenticated identities.

AI investigation: opening a case calls POST `/api/cases/:id/investigate` (once; the result is saved in `ai_investigations` and logged as an `AI_INVESTIGATION` audit event). The backend forwards the case to the Person 3 service (`AI_SERVICE_URL`, default http://127.0.0.1:8001), which uses Qwen when `person3_ai/.env` is configured. The page labels the result "AI investigation · Qwen" or "Rule-based investigation" and falls back to the scripted text if the service is offline. The output is advisory only and never changes case status. Approval and override variants beyond KEEP_OPEN/ESCALATE are not offered because the backend does not implement them. **Reset demo** (queue header and Performance page, two clicks to confirm) calls POST `/api/demo/reset`, which re-seeds the database from the shared dataset (clock back to 09:00, all cases reopened, audit cleared) and clears validation rule proposals/approvals, so the walkthrough can be run again. Performance also offers a read-only refresh.

The backend currently skips the global export configuration log during seeding. Detailed source records and per-transaction processing evidence are loaded; adding global root-cause evidence requires a backend endpoint/schema extension.

## Checks

From the repository root:

```
node frontend/api.test.mjs
node frontend/engine.test.mjs
```

`backend-integration.test.mjs` is a mutating integration test. Use only a disposable seeded backend on port 3107, with ROOTSHIFT_DISPOSABLE_TEST=YES. It exercises actual API loading, rule testing/approval, resolution, rejection of amount mismatches, review persistence after fresh load, repeated-resolution idempotency and delayed settlement. Never aim it at the working database.
