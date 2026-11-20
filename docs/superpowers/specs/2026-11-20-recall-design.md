# Recall and "the mistake becomes a test" (design)

Date: 20 Nov 2026. Branch: `youxuan`. Status: waiting for approval.

## Why

Selling point 3 is "It earns its autonomy": a person approves each kind of fix once, and that right can be lost. Today the losing half is thin. When a spot-check reports a problem, the fix is revoked and one audit line is written. The matches the fix already made stay closed with nothing marking them as doubtful, and the same fix can be proposed, tested and approved again unchanged. The pitch needs to show the full loop: lost, reviewed, and either kept away or earned back.

## Goals

- When a spot-check reports a problem, every match made by the suspended fix is marked "under review" and shown on the desk (the recall).
- A manager decides whether the report is right. Either way the reported payment becomes a permanent test for that fix.
- If the report is right, the unchanged fix can never be approved again.
- If the report is overruled, the fix can be re-approved through the normal test and approval steps, now with one more test.
- Every step is in the audit trail with who did it and why.

## Non-goals

- Narrowing a fix (for example "except this account"). A fix still only describes prefix, system and file version.
- Recalling only some of a fix's matches.
- Changing matching rules, risk levels or the 1-in-10 spot-check selection.
- Any change to the 07:30 forecast.

## What must not happen

- A recall must not silently undo links. Links stay until a person rejects one. An existing test asserts that suspending a fix does not undo past links.
- The AI must not decide anything here. Recall, review and tests are rule-based and person-driven.
- The demo must not imply a real error was caught. All 40 matches in the batch are correct, so the reported problem is acted, and the pitch says so.

## Approaches considered

1. **Stay suspended.** Report a problem, recall the matches, add a "must not match" test, end. About half a day. Rejected: the same fix then fails forever, so the demo ends at a dead end and never shows autonomy being earned back.
2. **A manager reviews the report (chosen).** Uphold: the reported match is undone and the test says "must not match". Overrule: the test says "must still match", the matches are released, and the fix can be re-approved. Shows both endings. About a day.
3. **Confirm all 40 one by one.** Each recalled match gets its own confirm or reject. Rejected: forty clicks is the kind of work the product exists to remove.

You Xuan picked approach 2.

## How it works

**1. Report (exists, extended).** Mei Ling reports a problem on a flagged spot-check with a note. The fix is revoked as today. New: every resolved payment that fix matched gets an audit event `MATCH_RECALLED` and is treated as under review. Links and case status do not change.

**2. Recall panel on the desk.** While a recall is open the desk shows: the fix is suspended, how many matches are under review, which payment was reported and the note, and two manager actions, each needing a reason.

**3a. Manager upholds the report.** The reported payment's link is removed and its case reopens for a person (audit `RECALL_UPHELD`, `MATCH_UNDONE`). A learned test is saved from that payment's two records with the expected result "must not match". The other matches stay under review until a person confirms them in one action ("Confirm the remaining N"), which writes `RECALL_CONFIRMED` on each. The unchanged fix now fails its tests, so it cannot be approved again, and the desk says why.

**3b. Manager overrules the report.** Audit `RECALL_OVERRULED` with the reason. A learned test is saved with the expected result "must still match". All recalled matches are released (`RECALL_RELEASED` on each). The fix can be prepared and tested again; it now runs the standard tests plus the learned one, and a manager approves it once, as before.

**4. Learned tests.** Stored with the run's other rule state, so Reset demo clears them. They are added to the standard tests whenever that fix is tested, and show in the test report with a plain name such as "Learned from CASE-0011: must still match".

## Decisions made for the builder (my calls, correct me)

- **Who reviews:** the manager role that approves fixes (`DEMO-APPROVER`), not the analyst who reported it.
- **Overrule releases all matches at once.** They were under review only because of that report.
- **Uphold keeps the other matches linked** but under review, with one group confirm. They are not undone automatically.
- **Under review is derived from audit events**, the same way spot-check results are, with no new case status. The desk summary still counts those payments as fixed by an approved rule, with an "under review" note.
- **"Matches the fix made"** means resolved prefix cases, since only that fix can resolve them.
- **Only one recall can be open at a time.** A second problem report while one is open is recorded on the same recall.
- **Wording:** screens say "under review", "the report", "learned test". No "recall" jargon beyond the panel title.

## Left to the builder

- Table or audit-only storage for the open recall.
- Exact endpoint names; keep them under `/api/cases` or `/api/validation` like the existing spot-check and rule routes.
- Where the fixed text "15 tricky tests" appears in the UI, switch it to the count from the report.

## Tests

- Reporting a problem marks all of the fix's matches under review and leaves every link in place.
- Uphold: reported link removed, case open again, learned test present, re-testing the same fix fails, approval refused.
- Overrule: all matches released, learned test present, re-test passes with one more test than before, approval works, new matching payments are fixed automatically again.
- Reset demo clears the recall and learned tests.
- Existing suites stay green: backend, validation, Python.
