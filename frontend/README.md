# ROOTSHIFT frontend (backend connected)

**Current setup:** the default frontend now requires the Express backend on port 3000. See [BACKEND-INTEGRATION.md](BACKEND-INTEGRATION.md) for current startup, API contracts, persistence and limitations. The notes below describe the earlier standalone prototype and are retained as implementation history.

Local, dependency-free frontend milestone for Person 1. Serve the **repository root**, not this folder:

```powershell
python -m http.server 8000 --bind 127.0.0.1
```

Open http://localhost:8000/frontend/ . No npm install or API key is required. External fonts are optional; system fonts work offline.

## Implemented

- Searchable/filterable exception queue using actual synthetic inputs.
- Side-by-side records, highlighted differences, source logs, matching checks.
- Simulated approved-prefix resolution, analyst review with mandatory reason, delayed arrivals and overdue escalation.
- In-memory audit timeline and resolution receipt.
- Rule proposal, demo approval and before/after candidate replay.
- Basic session metrics, reset and responsive keyboard-accessible controls.

This is a browser-local demonstration. AI explanations are deterministic, actions are not persisted, and refresh resets the session. No evaluation answer keys are fetched. The arrival file is fetched only when the simulation advances. This is not a real permission/security boundary; a local user can inspect all static files.

## Demo path

1. Open a prefix case. Inspect evidence and blocked controls.
2. Open Rule lab, enter an approval reason, approve the session rule.
3. Return to that case and choose Run checks & resolve; inspect receipt.
4. Open an amount or ambiguity case; record an analyst decision. It stays unresolved.
5. Advance to 09:15; 16 delayed records arrive. Open one and resolve it.
6. Advance to 10:00; four missing settlements escalate.

## Integration contract to agree with team

Replace local state and action handlers with the backend adapter when available. Proposed endpoints, not implemented APIs:

| Endpoint | Required response/operation |
| --- | --- |
| GET /cases | Case ID, type, status, ledger reference, amount/currency, next action |
| GET /cases/:id | Ledger, related settlements, evidence, missing information, proposed action, control results, audit events |
| POST /cases/:id/resolve | Authoritative checks, idempotent action, verification, updated case |
| POST /cases/:id/review | Decision, reason, actor; updated case without automatic financial correction |
| GET /rules/proposals | Scope, version, evidence, replay and counterexample results |
| POST /rules/:id/approve | Authorised approval and persistent version activation |
| GET /metrics | Measured counts, accuracy and time with denominators |
| POST /simulation/advance | Server-controlled synthetic arrivals and time |

Person 2 owns authoritative controls/persistence; Person 3 supplies investigation output; Person 4 supplies challenge/replay evaluation. Keep frontend labels honest until these are integrated. Production rule activation should be gated on completed tests and appropriate permission; the present local approval is only a UI simulation.

Run meaningful engine checks from the repository root: `node frontend/engine.test.mjs`.

