# ROOTSHIFT — Person 3 AI Investigation Module

**No external dependencies required for the deterministic baseline.** Optional OpenAI explanatory text requires `pip install openai` and `OPENAI_API_KEY` in environment, but no API is required for demo.

## Run (from this folder)

```powershell
python demo.py
python -m unittest discover -p "test_*.py" -v
```

## Integration contract

```python
from ai_investigation import investigate_case, group_exceptions, propose_rule
result = investigate_case(case, all_cases)
# result: case_id, root_cause, explanation, evidence, missing_evidence,
# proposed_action, requires_human_review, related_case_ids,
# execution_authorized=False, notice
```

Each case: `{'case_id': 'EX-001', 'ledger': {'reference','amount','currency','account_id','date'}, 'settlement': {same keys} OR None, 'logs': [str]}`.

Root causes: `REFERENCE_FORMAT_MISMATCH`, `DELAYED_SETTLEMENT`, `AMOUNT_MISMATCH`, `NO_EXCEPTION`, `UNCLASSIFIED_MISMATCH`, `INSUFFICIENT_EVIDENCE`.

Proposed actions: `PROPOSE_REFERENCE_LINK`, `RECHECK_LATER`, `ESCALATE_ANALYST`, `NO_ACTION`, `REQUEST_EVIDENCE`.

The API produces **advisory output only**. Person 2 owns actual state updates, matching/uniqueness validation and authorisation. Person 4 owns rule simulation, counterexamples, approvals and versioning. Never use real customer data.

**Important:** `requires_human_review=True` is a conservative advisory default; it does not mean every proposed reference match needs manual approval. The backend must make that decision based on actual policy checks.

`explain_with_llm(investigation)` optionally rewrites the deterministic analysis into a short narrative; it does not override root cause or permission.
