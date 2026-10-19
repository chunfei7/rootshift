# ROOTSHIFT validation & simulation (Person 4)

This module checks a proposed fix before anyone approves it, and proves what it changes. It has no dependencies; Node 18+ is enough. Run every command from the **repository root**.

```bash
node validation/report.mjs            # full walkthrough in the terminal (good for rehearsing the demo)
node --test validation/test/validation.test.mjs   # 17 tests
node validation/server.mjs            # standalone API on http://127.0.0.1:3004/api/validation
```

## What it does

| Piece | File | Result on the dataset |
| --- | --- | --- |
| Dataset validation | `datasetValidation.mjs` | 17/17 checks: counts, unique IDs, valid fields, future arrivals, answer-key coverage |
| Counterexample engine | `counterexamples.mjs` | Broad rule `PREFIX-ANY` **rejected** on `wrong_version`; scoped `PREFIX-B-V2` passes 15/15 (9 dataset + 6 generated) |
| Before/after replay | `replay.mjs` | 120 → 160 matches, 0 wrong matches, 0 regressions; 176 after arrivals |
| Rule approval & versioning | `ruleRegistry.mjs` | PROPOSED → TESTED_PASS → APPROVED; blocks untested rules, empty reasons and self-approval; new versions supersede old ones |
| Exception injection | `injection.mjs` | 6 types: prefix, amount, delay, ambiguous, prefix collision, wrong version |
| Metrics | `metrics.mjs` | Cases needing attention 80 → 40 at 09:00 (40 avoided); every rate shows numerator/denominator |

`matching.mjs` holds the shared matching controls. Stored references are never modified. Only the comparison key changes.

## Demo moments

1. **The system rejects its own first fix.** `GET /rules/challenge-story` shows the broad rule failing on a version-1 export and the narrowed rule passing.
2. **Approval is gated.** Approving before `POST /rules/:id/test` passes returns 400. So does an approval by the proposer (`ROOTSHIFT-AGENT`).
3. **Injecting a prefix collision** (`POST /simulation/inject {"type":"PREFIX_COLLISION"}`) makes the replay report a **regression**, so the approved rule needs review again.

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
| GET | `/replay/current` | |
| GET | `/simulation/injection-types` | |
| POST | `/simulation/inject` | `{ "type": "PREFIX_MISMATCH" }` |
| POST | `/simulation/advance` | `{ "to": "2026-10-19T09:15:00+08:00" }` |
| GET | `/metrics` | |

## Integration

- **Person 2 (backend):** mount on the Express app:
  ```js
  import { ValidationService } from '../validation/service.mjs';
  import { mountValidationRoutes } from '../validation/routes.mjs';
  mountValidationRoutes(app, new ValidationService());
  ```
  The backend matcher must also enforce `format_version`. Without it, `wrong_version` passes and the scoped rule turns into the broad one.
- **Person 3 (AI):** propose rules through `POST /rules/propose` with evidence. Extra AI-suggested fixtures go in the same shape as `simulation/challenges.json` with an `expected` field. Only the executable checks decide pass or fail.
- **Person 1 (frontend):** the Rule lab can call `challenge-story`, `test`, `approve`, `replay` and `metrics` in place of its local preview.

`evaluation/` answer keys are used only for scoring here. Never pass them to the AI agent.
