# ROOTSHIFT final demo

Target 3:45 to 4:30, including one live payment. Keep the slides numbered and the technical logs for Q&A.

## 01 / 04 — A morning at the reconciliation desk (0:00–0:35)

**On screen:** Cover, then Orchestrator desk at 09:00. The workspace prepares the saved 200-payment batch and scoped test report automatically. The 09:00 Qwen advisory review starts in the background, with no button. Reset only if you need a fresh demo. Leave the rule unapproved.

“Mei Ling checks that the bank's ledger and the settlement system agree on each payment. At 9 a.m., the existing rules matched 119 of 200 payments in our synthetic batch. That leaves 81 exceptions, but a missing record, a format change and an amount discrepancy need different responses.”

## 02 / 04 — The same prefix, two decisions (0:35–1:35)

**On screen:** All cases → CASE-0001. Point to What happened and the Amount row. Then CASE-0002 and its Evidence. When the Qwen report arrives, open **Qwen specialist findings from the morning run** to show the actual hand-offs. Investigation details remains available for deeper case review.

“In the first case, the settlement reference has an extra OCBC- prefix and the amount is US$50 higher. Mei Ling sees that difference and what to do next immediately. A reference fix cannot make those amounts agree. Now look at CASE-0002. Both records say US$1,292.01. Here, the prefix is the only issue. Forty cases in this batch share that pattern. We kept the explanation short because Mei Ling needs to decide on one payment at a time. The read-only Qwen findings will appear in the case when the background review finishes.”

## 03 / 04 — What ROOTSHIFT can do on its own (1:35–3:15)

**On screen:** Desk → Go to the fix → See the full fix and test report. The test report is already prepared. Click Compare broad and scoped fixes to show REJECTED then PASS, then 40 potential additional matches and zero incorrect matches in the replay. Approve the tested rule, then apply it to the 40 existing cases from the desk. Advance to 09:15. Open Demo tools → Send one synthetic payment *after* checking the 200-payment baseline, or do this injection as the last live proof after slide 4.

“The broad rule would match a payment from the wrong file version, so we rejected it. The narrower rule applies only to Settlement B version 2. On our demo data it found 40 extra matches and no incorrect matches. A manager approves the rule once. Mei Ling applies it to the existing group, and the backend verifies each link. When the simulation receives settlement records at 9:15, another 16 matches can close on their own. Here's the difference for the next payment. I can send one synthetic payment with the same known format. The backend recognises the approved pattern, checks that the match is unique and verifies the link without another person approving it. Qwen reads and explains. It doesn't move money, approve rules, or write matches.”

## 04 / 04 — Results on the 200-payment batch (3:15–4:15)

**On screen:** If time, return to CASE-0001 and record Send for review. Optionally advance to 10:00 and point to zero waiting. Use Results and Audit trail afterwards if time or in Q&A.

“On the original 200-payment batch, we reached 175 matches and resolved 56 of the 81 original exceptions. That figure excludes the extra synthetic payment I just sent. The US$50 discrepancy still goes to a person. At the cutoff, records that never arrived also go to Mei Ling. Each decision is recorded, so a reviewer can tell what the AI recommended, what a person approved and what the system actually matched.”

## Questions to prepare for

- **Why not run everything on a timer?** The opening snapshot is static, so the backend prepares it once without Qwen. New or changed records trigger checks for their own cases. A scheduled job can pick up a feed that cannot push events and handle the 10:00 cutoff. It does not need to rerun Qwen over unchanged transactions.
- **Are arrivals real?** No. The demo uses synthetic data and a simulated clock. The extra transaction goes through the same backend reconciliation controls as the seeded records. The demo shortcut sends one at a time. Production feed ingestion and scheduling are outside this prototype.
- **What does the Qwen investigator do?** Qwen starts reviewing the opening exception queue in the background. It proposes a route, evidence rules check it, and the relevant specialists use read-only lookups. Evidence rules remain the source of the payment outcome and review actions.
- **When does it stop?** An amount mismatch, ambiguous candidate or missing record past the cutoff takes a human decision. A new rule needs tests and human approval. No rule rewrites the original records.
- **What if an approved rule is wrong?** Show the scoped challenge and the out-of-scope failure. Tests are evidence on the synthetic fixtures, not a production guarantee. Show verification and the spot-check / suspend controls if available on the team's build.
- **What if Qwen is slow?** Mei Ling sees the case brief, tested proposal and review actions without waiting for Qwen. Completed Qwen hand-offs appear case by case, and refreshing the browser does not rerun the same snapshot. If Qwen is unavailable, the evidence-based reasoning stays visible. Existing findings are shown only while their case evidence and decisions are still current.
- **Why do Results change after injection?** The original benchmark is 56/81 exceptions resolved. The extra payment is a separate event and increases the live dataset and the resolved exception count when it auto-matches.
