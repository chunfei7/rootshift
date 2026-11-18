# ROOTSHIFT Mom agent prototype

The feature follows detection → grouping → draft → replay → manager approval → routing to a read-only specialist. It runs separately from the prefix-fix registry and does not call Qwen, change the morning batch, or create payment links. The Mom agent currently uses a deterministic template for unfamiliar reference suffixes. It does not generate code or discover arbitrary exception types.

- The Generalist looks at unmatched cases not handled by an existing specialist. A finding needs one same-system candidate, an unfamiliar literal suffix, and agreement on amount, currency, account, date, and direction.
- Group keys include the suffix, source and file version. An observation is counted once by case ID. Duplicates, conflicting references and already linked evidence are not enrolled.
- Five distinct cases in one group trigger one draft. The replay must reproduce each observed case and produce zero unexpected routes across the other ledger records. It also checks amount, account, source, version, suffix, duplicates, exact references, already linked records, and ledger reference conflicts.
- The demo manager enters a reason and approves only after a fresh replay passes. Approval creates a read-only specialist configuration. The orchestrator can then route newly observed same-scope cases to that configuration. Past observations retain their original Generalist route. All cases stay with human review. This approval uses the existing prototype's simulated manager identity, not production authentication.

## Walkthrough

1. Start ROOTSHIFT and open the Orchestrator desk. The original 200-payment morning starts unchanged. There is no New patterns panel before an observation.
2. In **More → Demo tools**, use **Unfamiliar reference suffix (Mom agent)** in the existing **Inject exception** dropdown. Repeat until five distinct synthetic cases appear under **New patterns**. Each adds a separate ledger record and real case. The panel is on the Orchestrator desk.
3. Check **Tested · needs manager approval**, 5 of 5 reproduced, and 0 unexpected routes across the other 200 records. Enter a reason, then **Approve specialist**.
4. Inject one more suffix case. The panel reports **1 later case routed**. Open that case to see the specialist finding and the evidence, or check **Audit trail** for the route and manager approval. The payment is not matched.
5. Use **Reset demo** to remove the synthetic observations and specialist. Keep the injection outside the standard 200-payment pitch if reporting the baseline benchmark.

For a quicker setup with the backend running on port 3000, the following PowerShell injects five independent fixtures. Refresh the desk after it runs.

```powershell
1..5 | ForEach-Object {
    Invoke-RestMethod -Method Post -Uri 'http://localhost:3000/api/simulation/inject' -ContentType 'application/json' -Body '{"type":"NOVEL_REFERENCE_SUFFIX"}' | Out-Null
}
```
