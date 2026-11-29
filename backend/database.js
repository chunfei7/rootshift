import Database from "better-sqlite3";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/*
  ROOTSHIFT_DB_PATH lets tests use a throwaway database
  instead of the working demo database.
*/
const dbPath =
  process.env.ROOTSHIFT_DB_PATH ||
  path.join(__dirname, "rootshift.db");

const db = new Database(dbPath);

/*
  Enable foreign key enforcement.
*/
db.pragma("foreign_keys = ON");

export function initialiseDatabase() {
  db.exec(`
    /*
      ==========================================
      INTERNAL BANK LEDGER
      ==========================================
    */
    CREATE TABLE IF NOT EXISTS ledger_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,

      reference TEXT NOT NULL UNIQUE,

      amount_minor INTEGER NOT NULL,

      currency TEXT NOT NULL,

      account_id TEXT NOT NULL,

      transaction_date TEXT NOT NULL,

      direction TEXT NOT NULL,

      expected_settlement_system TEXT NOT NULL
    );

    /*
      ==========================================
      SETTLEMENT TRANSACTIONS
      ==========================================

      available_at controls when a settlement
      becomes visible in the demonstration.

      Example:
      09:00 = available immediately
      09:15 = delayed settlement
    */
    CREATE TABLE IF NOT EXISTS settlement_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,

      reference TEXT NOT NULL,

      amount_minor INTEGER NOT NULL,

      currency TEXT NOT NULL,

      account_id TEXT NOT NULL,

      transaction_date TEXT NOT NULL,

      direction TEXT NOT NULL,

      source_system TEXT NOT NULL,

      format_version TEXT NOT NULL DEFAULT '1',

      available_at TEXT NOT NULL DEFAULT '09:00'
    );

    /*
      ==========================================
      PROCESSING LOGS
      ==========================================

      Supporting evidence for delayed
      settlement cases.
    */
    CREATE TABLE IF NOT EXISTS processing_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,

      ledger_reference TEXT NOT NULL,

      status TEXT NOT NULL,

      message TEXT,

      event_time TEXT NOT NULL,

      deadline TEXT
    );

    /*
      ==========================================
      RECONCILIATION CASES
      ==========================================
    */
    CREATE TABLE IF NOT EXISTS reconciliation_cases (
      id TEXT PRIMARY KEY,

      ledger_id INTEGER NOT NULL UNIQUE,

      type TEXT NOT NULL,

      status TEXT NOT NULL,

      proposed_action TEXT,

      next_action TEXT,

      resolution TEXT,

      reviewer_decision TEXT,

      reviewer_reason TEXT,

      reviewer_actor TEXT,

      created_at TEXT DEFAULT CURRENT_TIMESTAMP,

      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,

      FOREIGN KEY (ledger_id)
        REFERENCES ledger_transactions(id)
    );

    /*
      ==========================================
      RECONCILIATION LINKS
      ==========================================

      These link a ledger transaction to a
      settlement transaction.

      Original transaction values are never
      overwritten.
    */
    CREATE TABLE IF NOT EXISTS reconciliation_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,

      ledger_id INTEGER NOT NULL UNIQUE,

      settlement_id INTEGER NOT NULL UNIQUE,

      case_id TEXT,

      linked_at TEXT DEFAULT CURRENT_TIMESTAMP,

      FOREIGN KEY (ledger_id)
        REFERENCES ledger_transactions(id),

      FOREIGN KEY (settlement_id)
        REFERENCES settlement_transactions(id),

      FOREIGN KEY (case_id)
        REFERENCES reconciliation_cases(id)
    );

    /*
      ==========================================
      AUDIT EVENTS
      ==========================================
    */
    CREATE TABLE IF NOT EXISTS audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,

      case_id TEXT NOT NULL,

      event_time TEXT NOT NULL,

      actor TEXT NOT NULL,

      event_type TEXT NOT NULL,

      details TEXT NOT NULL,

      FOREIGN KEY (case_id)
        REFERENCES reconciliation_cases(id)
    );

    /*
      ==========================================
      AI INVESTIGATIONS (advisory, AI service / Qwen)
      ==========================================
    */
    CREATE TABLE IF NOT EXISTS ai_summaries (
      summary_key TEXT PRIMARY KEY,
      result_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_investigations (
      case_id TEXT PRIMARY KEY,
      result_json TEXT NOT NULL,
      ai_enabled INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    /*  Read-only specialist learning. The matching-rule registry is separate. */
    CREATE TABLE IF NOT EXISTS mom_patterns (
      id TEXT PRIMARY KEY,
      scope_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('OBSERVING', 'TESTED_PASS', 'TESTED_FAIL', 'APPROVED')),
      report_json TEXT,
      approval_reason TEXT,
      approved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS mom_observations (
      case_id TEXT PRIMARY KEY REFERENCES reconciliation_cases(id) ON DELETE CASCADE,
      pattern_id TEXT NOT NULL REFERENCES mom_patterns(id) ON DELETE CASCADE,
      settlement_id INTEGER NOT NULL REFERENCES settlement_transactions(id),
      routed_to_specialist INTEGER NOT NULL DEFAULT 0 CHECK (routed_to_specialist IN (0, 1))
    );

    CREATE INDEX IF NOT EXISTS mom_observations_pattern ON mom_observations(pattern_id);

    /*
      ==========================================
      SIMULATION CLOCK
      ==========================================

      IMPORTANT:
      This is NOT the computer's actual time.

      ROOTSHIFT's demo always starts at 09:00.
    */
    CREATE TABLE IF NOT EXISTS simulation_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),

      current_time TEXT NOT NULL
    );

    /*
      Create the starting simulation time only
      if the row does not already exist.
    */
    INSERT OR IGNORE INTO simulation_state (
      id,
      current_time
    )
    VALUES (
      1,
      '09:00'
    );
  `);

  /*
    Older local databases were created before
    format_version existed. Add the column so
    they keep working (re-run the seed to fill it).
  */
  const settlementColumns =
    db.prepare(
      "PRAGMA table_info(settlement_transactions)"
    ).all();

  if (
    !settlementColumns.some(
      (column) =>
        column.name === "format_version"
    )
  ) {
    db.exec(`
      ALTER TABLE settlement_transactions
      ADD COLUMN format_version TEXT NOT NULL DEFAULT '1'
    `);
  }

  // The instructions Qwen wrote for a drafted specialist, when it wrote them.
  if (!db.prepare("PRAGMA table_info(mom_patterns)").all().some((column) => column.name === "draft_json")) {
    db.exec("ALTER TABLE mom_patterns ADD COLUMN draft_json TEXT");
  }
}

export default db;
