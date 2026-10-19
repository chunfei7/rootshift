import db, { initialiseDatabase } from "./database.js";
import { runReconciliation } from "./services/reconciliationService.js";

initialiseDatabase();

/*
  Reset Round 1 demo data
*/

db.exec(`
  DELETE FROM reconciliation_links;
  DELETE FROM reconciliation_cases;
  DELETE FROM settlement_transactions;
  DELETE FROM ledger_transactions;
`);

const insertLedger = db.prepare(`
  INSERT INTO ledger_transactions (
    reference,
    amount_minor,
    currency,
    account_id,
    transaction_date,
    direction,
    expected_settlement_system
  )
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);

const insertSettlement = db.prepare(`
  INSERT INTO settlement_transactions (
    reference,
    amount_minor,
    currency,
    account_id,
    transaction_date,
    direction,
    source_system
  )
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);

/*
  ==========================================
  CASE 1: EXACT MATCH
  Should reconcile automatically.
  ==========================================
*/

insertLedger.run(
  "TRX-0001",
  100000,
  "SGD",
  "ACC-1001",
  "2026-10-19",
  "OUT",
  "SETTLEMENT_A"
);

insertSettlement.run(
  "TRX-0001",
  100000,
  "SGD",
  "ACC-1001",
  "2026-10-19",
  "OUT",
  "SETTLEMENT_A"
);

/*
  ==========================================
  CASE 2: PREFIX MISMATCH
  Should create an exception case.
  ==========================================
*/

insertLedger.run(
  "TRX-1001",
  250000,
  "SGD",
  "ACC-2001",
  "2026-10-19",
  "OUT",
  "SETTLEMENT_A"
);

insertSettlement.run(
  "OCBC-TRX-1001",
  250000,
  "SGD",
  "ACC-2001",
  "2026-10-19",
  "OUT",
  "SETTLEMENT_A"
);

console.log("Round 1 synthetic data inserted successfully.");

runReconciliation();

console.log("Round 1 reconciliation completed successfully.");