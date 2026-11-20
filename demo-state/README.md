# Prepared demo states

Snapshots of the ROOTSHIFT database, so every laptop can open the same prepared state.
They hold synthetic payments and saved Qwen reviews only. No API key is stored in them.

| File | State |
| --- | --- |
| `rootshift-0900-85-reviewed.db` | Clock at 09:00, the fix NOT approved early, 85 exceptions open (65 need a decision, 20 waiting), Qwen review finished for all 85. |

To load one: stop the app, run `python demo_state.py restore`, then `python run.py`.

Pressing **Reset demo** in the app clears the restored state, including the saved Qwen reviews.
Everyone must be on the same commit as the snapshot, or the database may not match the code.
