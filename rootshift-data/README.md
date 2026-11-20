# ROOTSHIFT synthetic dataset

Entirely fictional hackathon data. No real customers, accounts, payments or OCBC policies. `OCBC-` is only a demonstration prefix. This is a controlled scenario fixture, not a statistically representative banking dataset.

## Quick start

Load the three record files and rules in `input/`. Begin at simulated time **19 October 2026, 09:00 UTC+08:00**. All timestamps have explicit offsets. JSON files contain arrays except rules and the validation summary, which contain objects.

Keep `evaluation/` inaccessible to the investigating agent. Its labels and expected outcomes are for developers and scoring only. Keep future `simulation/arrival_events.json` records hidden until their `available_at` timestamp; otherwise the delayed-settlement demonstration leaks future evidence.

Run `python generate.py` from this folder to regenerate the same fixtures and execute validation. It overwrites the generated JSON files in this folder. Python standard library only; fixed seed 20261019.

## Contents

| File | Purpose |
| --- | --- |
| input/internal_ledger.json | 204 ledger transactions: the original 200 in shuffled order, then 4 added mixed cases |
| input/settlement_records.json | 189 initially visible settlement records, including 5 extra ambiguous candidates |
| input/processing_logs.json | 20 processing events and one export configuration change supporting the shared root cause |
| input/rules.json | Approved exact-match baseline, proposed scoped prefix rule and demonstration controls |
| simulation/arrival_events.json | 16 future settlement arrivals to inject at 09:15 |
| simulation/challenges.json | 9 isolated challenge fixtures for rule testing; do not merge into the main batch |
| evaluation/answer_key.json | Per-ledger scenario, expected actions and correct target where applicable |
| evaluation/challenge_answers.json | Expected outcomes of isolated challenges |
| evaluation/validation_summary.json | Generated counts and validation result |

## Scenario breakdown

| Scenario | Count | Expected handling |
| --- | ---: | --- |
| Exact match | 119 | Match under approved baseline |
| Mixed reference + amount | 5 | Two specialist investigations; human review; never link automatically |
| Prefix mismatch | 40 | Investigate common cause; approve scoped rule before matching |
| Delayed settlement | 20 | Pending initially; 16 arrive at 09:15, 4 escalate at 10:00 |
| Amount mismatch | 15 | Escalate; settlement is 5,000 minor units greater than ledger |
| Ambiguous match | 5 | Escalate; each has two equally eligible settlement records |

The initial baseline produces 119 unique matches and 85 exceptions. With the scoped rule approved, the same initial snapshot yields 159 unique matches and 45 exceptions. After the 16 arrivals, 175 transactions can match; 29 remain unresolved (15 amount, 5 ambiguity, 4 overdue, 5 mixed). These are dataset expectations, not measured AI accuracy or time savings. Measure your application's output against them.

The prefix rule starts **unapproved**. To demonstrate immediate automatic prefix resolution instead, explicitly initialise a separate demo run with that rule approved. Never present an unapproved rule change as automatic low-risk matching.

## New mixed-exception fixture

`L0120` was one of the original exact-match transactions. It is now a single mixed case: `SETTLEMENT_B` v2 prepends `OCBC-` **and** the settlement amount differs by 5,000 minor units (50.00 in that row's currency). The same case may receive a Reference Agent and an Amount Agent investigation, but **neither partial explanation authorises reconciliation**. This is one case, not two separate ledger transactions. Four more mixed cases (`L0201` to `L0204`, amount gaps of 50.00, 120.00, 25.00 and 800.00) were added at the end of the batch from their own random sequence, so the first 200 transactions and their case numbers are unchanged. The backend and agent handoff implementations are owned by other team members.

## Record schema and matching semantics

- `ledger_id`, `settlement_id`, `event_id`: unique identifiers within their record type. IDs do not provide a valid cross-system match; use business fields. Account tokens are fictional identifiers.
- `reference`: original source text, preserved unchanged. References are randomly generated and unique on the ledger. Duplicate settlement references deliberately exist for ambiguity tests.
- `amount_minor`: integer cents for SGD, USD and AUD. For example, 10000 means 100.00 in that row's currency. Never compare cross-currency amounts or sum currencies into a single monetary total.
- `currency`, `account_token`, `business_date`, `direction`: must match exactly in this demo. The date window and amount tolerance are both zero.
- `source_system`: producer of a record. Ledger `expected_settlement_system` must equal settlement `source_system`.
- `format_version`: settlement export version. The proposed rule removes exactly one leading literal `OCBC-` only for SETTLEMENT_B version 2. It must not strip arbitrary prefixes, apply to another source or version, or modify stored references.
- `booked_at`, `received_at`: source timestamps. `available_at` gates future event visibility. Advance a simulated clock; no real waiting is required.
- `candidate_settlement_ids` in the answer key lists intended related records, including mismatching or future records; it is not a list of approved matches. `expected_match_id` is null when no final automatic match is valid.

Before creating a reconciliation link, require exactly one eligible settlement candidate and exactly one eligible ledger candidate, with neither already linked to a conflicting record. Store links separately from source records. Repeating a completed action must be a no-op. A pending case is not resolved. Reviewer approval alone does not repair conflicting amounts.

## Challenge cases

The isolated fixtures test a valid scoped prefix, currency mismatch, amount mismatch, account mismatch, date mismatch, wrong source, wrong version, prefix collision and replay of an existing link. Evaluate them with the scoped rule approved. The collision fixture has two references that normalise to the same value. The existing-link fixture expects a no-op, not another link.

## Suggested demonstration

1. Load only initial inputs and show the exact-match baseline.
2. Investigate the prefix cluster using the export configuration log.
3. Propose the scoped rule and run isolated counterexamples plus a before/after replay.
4. Record human approval, apply the rule, verify and create resolution receipts.
5. Advance to 09:15 and append arrival records once using event IDs for deduplication.
6. Recheck pending cases; advance to 10:00 to escalate the four remaining delays.
7. Show amount and ambiguity cases still awaiting human resolution.

The generator validates fixture counts, identifier uniqueness, initial and final matching outcomes, target IDs and challenge expectations. It does not implement the AI agent, reviewer interface, audit persistence or production reconciliation system.
