"""Save or restore a prepared ROOTSHIFT demo state (synthetic data only).

Stop the app first (Ctrl+C in the window running run.py), then:

    python demo_state.py restore            # load demo-state/rootshift-0900-85-reviewed.db
    python demo_state.py restore NAME.db    # load another snapshot from demo-state/
    python demo_state.py save NAME.db       # save the current state as a snapshot

Restore keeps a copy of the database it replaces as backend/rootshift.before-restore.db.
Pressing "Reset demo" in the app clears a restored state, including saved Qwen reviews.
"""
import shutil
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
LIVE = ROOT / "backend" / "rootshift.db"
SNAPSHOTS = ROOT / "demo-state"
DEFAULT = "rootshift-0900-85-reviewed.db"


def describe(path):
    db = sqlite3.connect(path)
    try:
        clock = db.execute('SELECT "current_time" FROM simulation_state WHERE id = 1').fetchone()
        cases = db.execute("SELECT COUNT(*) FROM reconciliation_cases").fetchone()[0]
        row = db.execute("SELECT value FROM runtime_state WHERE key = 'morning-ai-reasoning'").fetchone()
    finally:
        db.close()
    import json
    saved = len(json.loads(row[0]).get("rows", {})) if row else 0
    return f"clock {clock[0] if clock else '?'}, {cases} exceptions, {saved} saved Qwen reviews"


def main(argv):
    if len(argv) < 2 or argv[1] not in ("save", "restore"):
        print(__doc__)
        return 1
    name = argv[2] if len(argv) > 2 else DEFAULT
    snapshot = SNAPSHOTS / Path(name).name
    if argv[1] == "save":
        if len(argv) < 3:
            print("Give the snapshot a name, for example: python demo_state.py save my-state.db")
            return 1
        if not LIVE.exists():
            print(f"No database at {LIVE}. Start the app once first.")
            return 1
        SNAPSHOTS.mkdir(exist_ok=True)
        shutil.copyfile(LIVE, snapshot)
        print(f"Saved {snapshot.name}: {describe(snapshot)}")
        return 0
    if not snapshot.exists():
        print(f"No snapshot called {snapshot.name} in {SNAPSHOTS}.")
        return 1
    if LIVE.exists():
        shutil.copyfile(LIVE, LIVE.with_name("rootshift.before-restore.db"))
    shutil.copyfile(snapshot, LIVE)
    print(f"Restored {snapshot.name}: {describe(LIVE)}")
    print("Now start the app with: python run.py")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
