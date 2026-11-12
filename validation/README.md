# ROOTSHIFT validation & simulation (Person 4)

This module checks a proposed fix before anyone approves it, and proves what it changes. It has no dependencies; Node 18+ is enough. Run every command from the **repository root**.

```bash
node validation/report.mjs            # full walkthrough in the terminal (good for rehearsing the demo)
node --test validation/test/validation.test.mjs validation/test/backendConformance.test.mjs
node validation/server.mjs            # standalone API on http://127.0.0.1:3004/api/validation
```

## What it does

| Piece | File | Result on the dataset |
| --- | --- | --- |
| Dataset validation | `datasetValidation.mjs` | 17/17 checks: counts, unique IDs, valid fields, future arrivals, answer-key coverage |
| Counterexample engine | `counterexamples.mjs` | Broad rule `PREFIX-ANY` **rejected** on `wrong_version`; scoped `PREFIX-B-V2` passes 15/15 (9 dataset + 6 generated) |
| Before/after replay | `replay.mjs` | 119 → 159 matches, 0 wrong matches, 0 regressions; 175 after arrivals |
| Rule approval & versioning | `ruleRegistry.mjs` | PROPOSED → TESTED_PASS → APPROVED → (REVOKED); open proposals can be WITHDRAWN. Blocks untested rules, empty reasons and self-approval; new versions supersede old ones; the baseline can't be revoked |
| Exception injection | `injection.mjs` | 6 types: prefix, amount, delay, ambiguous, prefix collision, wrong version. Inside the backend each one becomes a real case |
| Metrics | `metrics.mjs` | Cases needing attention 81 → 41 at 09:00 (40 avoided); every rate shows numerator/denominator |

`matching.mjs` holds the shared matching controls. Stored references are never modified. Only the comparison key changes.

## Mixed-exception validation (Yun Fei)

`validation/test/mixedException.test.mjs` verifies the new `L0120` scenario: one ledger transaction has a `SETTLEMENT_B` v2 prefix change **and** a 5,000-minor-unit amount gap. A prefix-only correction cannot create a match. The case must remain unresolved for human review.

## Demo moments

1. **The system rejects its own first fix.** `GET /rules/challenge-story` shows the broad rule failing on a version-1 export and the narrowed rule passing.
2. **Approval is gated.** Approving before `POST /rules/:id/test` passes returns 400. So does an approval by the proposer (`ROOTSHIFT-AGENT`).
3. **Live injection.** `POST /simulation/inject` adds a fresh transaction during the demo. It becomes a real case and goes through the same controls: a prefix case waits for an approved rule, amount and ambiguous cases go to a person, a delayed one closes itself when its settlement arrives, and a wrong-version prefix becomes an **Unmatched transaction** for review instead of being matched or lost.
4. **A prefix collision makes the replay report a regression** (standalone service), so the approved rule needs review again.

## API (prefix `/api/validation`)

| Method | Path | Body |
| --- | --- | --- |
| GET | `/status` | |
| POST | `/reset` | |
| GET | `/dataset/validate` | |
| GET | `/rules` · `/rules/events` · `/rules/challenge-story` | |
| POST | `/rules/propose` | `{ "actor": "ROOTSHIFT-AGENT", "evidence": "...", "rule": {...optional} }` |
| GET | `/rules/:id/counterexamples` · `/rules/:id/replay` | |
| POST | `/rules/:id/test` | |
| POST | `/rules/:id/approve` | `{ "approver": "analyst.tan", "reason": "..." }` |
| POST | `/rules/:id/reject` | `{ "reviewer": "...", "reason": "..." }` |
| POST | `/rules/:id/withdraw` | `{ "actor": "...", "reason": "..." }`: open proposals only (PROPOSED / TESTED_*) |
| POST | `/rules/:id/revoke` | `{ "reviewer": "...", "reason": "..." }`: turns off the latest APPROVED version; matching falls back to the baseline |
| GET | `/replay/current` | |
| GET | `/simulation/injection-types` | |
| POST | `/simulation/inject` | `{ "type": "PREFIX_MISMATCH" }` → `{ injection_id, type, ledger_reference, case }` (`case` is null if it matched straight away) |
| POST | `/simulation/advance` | `{ "to": "09:15" }` or `{ "to": "2026-10-19T09:15:00+08:00" }` |
| GET | `/metrics` | |

### Standalone vs inside the backend

- **Standalone** (`node validation/server.mjs`): everything runs on an in-memory copy of `rootshift-data/`. Good for rehearsing and tests; nothing is saved.
- **Inside the backend** (`python run.py` or `npm start` in `backend/`): the same routes are served at `http://localhost:3000/api/validation`, using **one shared service** that is refreshed from the database before each request. Approvals reach case matching and are saved. `/simulation/inject`, `/simulation/advance` and `/simulation/injection-types` are served by the backend's simulation routes (also at `/api/simulation/...`), so they change the real database, not the in-memory copy.

## Integration

- **Person 2 (backend):** `backend/app.js` mounts the shared service from `backend/services/operationalValidation.js`. Do **not** create a second `ValidationService`, or approvals won't reach matching. Matching rules live in `backend/services/matchingRules.js`; the guard tests in `validation/test/backendConformance.test.mjs` fail if the backend stops using them.
- **Person 3 (AI):** propose rules through `POST /rules/propose` with evidence. Extra AI-suggested fixtures go in the same shape as `simulation/challenges.json` with an `expected` field. Only the executable checks decide pass or fail.
- **Person 1 (frontend):** the Proposed fixes page can call `challenge-story` to show the broad rule being rejected. Inject buttons call `POST /api/simulation/inject` and open the returned `case`; the new case type **Unmatched transaction** needs a label, colour and explanation in the UI.

`evaluation/` answer keys are used only for scoring here. Never pass them to the AI agent.
