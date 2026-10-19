import Database from "better-sqlite3";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const dbPath = path.join(__dirname, "rootshift.db");

const db = new Database(dbPath);

db.pragma("foreign_keys = ON");

export function initialiseDatabase() {
  db.exec(`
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

    CREATE TABLE IF NOT EXISTS settlement_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reference TEXT NOT NULL,
      amount_minor INTEGER NOT NULL,
      currency TEXT NOT NULL,
      account_id TEXT NOT NULL,
      transaction_date TEXT NOT NULL,
      direction TEXT NOT NULL,
      source_system TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reconciliation_cases (
      id TEXT PRIMARY KEY,
      ledger_id INTEGER NOT NULL UNIQUE,
      type TEXT NOT NULL,
      status TEXT NOT NULL,
      proposed_action TEXT,
      next_action TEXT,
      resolution TEXT,

      FOREIGN KEY (ledger_id)
        REFERENCES ledger_transactions(id)
    );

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
  `);
}

export default db;