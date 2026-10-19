import db, {
  initialiseDatabase
} from "./database.js";

import {
  runReconciliation
} from "./services/reconciliationService.js";

/*
  Create the database tables first.
*/
initialiseDatabase();

/*
  ==========================================
  RESET DEMO DATA
  ==========================================

  This makes npm run seed always start from
  the exact same demo state.

  Most importantly, the simulation time is
  reset to exactly 09:00.
*/
db.exec(`
  DELETE FROM audit_events;

  DELETE FROM reconciliation_links;

  DELETE FROM reconciliation_cases;

  DELETE FROM processing_logs;

  DELETE FROM settlement_transactions;

  DELETE FROM ledger_transactions;

  DELETE FROM simulation_state;

  INSERT INTO simulation_state (
    id,
    current_time
  )
  VALUES (
    1,
    '09:00'
  );
`);

/*
  ==========================================
  PREPARED INSERT STATEMENTS
  ==========================================
*/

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
    source_system,
    available_at,
    format_version
  )
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const insertLog = db.prepare(`
  INSERT INTO processing_logs (
    ledger_reference,
    status,
    message,
    event_time,
    deadline
  )
  VALUES (?, ?, ?, ?, ?)
`);

/*
  ==========================================
  HELPER FUNCTIONS
  ==========================================
*/

function amountFor(
  index,
  base = 10000
) {
  return (
    base +
    index * 137
  );
}

function accountFor(
  index
) {
  return (
    `ACC-${String(index).padStart(4, "0")}`
  );
}

/*
  ==========================================
  INSERT THE FULL 200-TRANSACTION DATASET
  ==========================================
*/

const seedData =
  db.transaction(() => {

    /*
      ========================================
      120 EXACT MATCHES
      ========================================

      These should reconcile automatically.

      No exception case should be created.
    */

    for (
      let i = 1;
      i <= 120;
      i++
    ) {
      const reference =
        `EXACT-${String(i).padStart(4, "0")}`;

      const amount =
        amountFor(
          i,
          20000
        );

      const account =
        accountFor(i);

      insertLedger.run(
        reference,
        amount,
        "SGD",
        account,
        "2026-10-19",
        "OUT",
        "SETTLEMENT_A"
      );

      insertSettlement.run(
        reference,
        amount,
        "SGD",
        account,
        "2026-10-19",
        "OUT",
        "SETTLEMENT_A",
        "09:00",
        "1"
      );
    }

    /*
      ========================================
      40 PREFIX MISMATCHES
      ========================================

      Ledger:
        PFX-0001

      Settlement:
        OCBC-PFX-0001

      All other required fields match.
    */

    for (
      let i = 1;
      i <= 40;
      i++
    ) {
      const reference =
        `PFX-${String(i).padStart(4, "0")}`;

      const amount =
        amountFor(
          i,
          50000
        );

      const account =
        accountFor(
          200 + i
        );

      insertLedger.run(
        reference,
        amount,
        "SGD",
        account,
        "2026-10-19",
        "OUT",
        "SETTLEMENT_B"
      );

      /*
        Settlement B export version 2 adds
        the OCBC- prefix (the shared root cause).
      */
      insertSettlement.run(
        `OCBC-${reference}`,
        amount,
        "SGD",
        account,
        "2026-10-19",
        "OUT",
        "SETTLEMENT_B",
        "09:00",
        "2"
      );
    }

    /*
      ========================================
      10 AMOUNT MISMATCHES
      ========================================

      Reference and identifying fields match,
      but the settlement amount differs.
    */

    for (
      let i = 1;
      i <= 10;
      i++
    ) {
      const reference =
        `AMT-${String(i).padStart(4, "0")}`;

      const amount =
        amountFor(
          i,
          90000
        );

      const account =
        accountFor(
          300 + i
        );

      insertLedger.run(
        reference,
        amount,
        "SGD",
        account,
        "2026-10-19",
        "OUT",
        "SETTLEMENT_A"
      );

      /*
        Settlement is deliberately $5.00
        different.

        500 minor units = SGD 5.00
      */
      insertSettlement.run(
        reference,
        amount + 500,
        "SGD",
        account,
        "2026-10-19",
        "OUT",
        "SETTLEMENT_A",
        "09:00",
        "1"
      );
    }

    /*
      ========================================
      16 DELAYED SETTLEMENTS
      ========================================

      At 09:00:
        not available

      At 09:15:
        settlement becomes available
    */

    for (
      let i = 1;
      i <= 16;
      i++
    ) {
      const reference =
        `DELAY-${String(i).padStart(4, "0")}`;

      const amount =
        amountFor(
          i,
          120000
        );

      const account =
        accountFor(
          400 + i
        );

      insertLedger.run(
        reference,
        amount,
        "SGD",
        account,
        "2026-10-19",
        "OUT",
        "SETTLEMENT_A"
      );

      insertSettlement.run(
        reference,
        amount,
        "SGD",
        account,
        "2026-10-19",
        "OUT",
        "SETTLEMENT_A",

        /*
          Delayed until 09:15.
        */
        "09:15",
        "1"
      );

      insertLog.run(
        reference,
        "PROCESSING",
        "Settlement batch is still processing.",
        "09:00",
        "10:00"
      );
    }

    /*
      ========================================
      4 MISSING SETTLEMENTS
      ========================================

      These never receive a settlement record.

      They remain pending until 10:00,
      then escalate.
    */

    for (
      let i = 1;
      i <= 4;
      i++
    ) {
      const reference =
        `MISSING-${String(i).padStart(4, "0")}`;

      const amount =
        amountFor(
          i,
          160000
        );

      const account =
        accountFor(
          500 + i
        );

      insertLedger.run(
        reference,
        amount,
        "SGD",
        account,
        "2026-10-19",
        "OUT",
        "SETTLEMENT_A"
      );

      insertLog.run(
        reference,
        "PROCESSING",
        "Settlement record has not yet been received.",
        "09:00",
        "10:00"
      );
    }

    /*
      ========================================
      10 AMBIGUOUS MATCHES
      ========================================

      Two settlement records match the same
      ledger transaction.

      ROOTSHIFT must refuse automatic linking.
    */

    for (
      let i = 1;
      i <= 10;
      i++
    ) {
      const reference =
        `AMB-${String(i).padStart(4, "0")}`;

      const amount =
        amountFor(
          i,
          200000
        );

      const account =
        accountFor(
          600 + i
        );

      insertLedger.run(
        reference,
        amount,
        "SGD",
        account,
        "2026-10-19",
        "OUT",
        "SETTLEMENT_A"
      );

      /*
        Candidate 1
      */
      insertSettlement.run(
        reference,
        amount,
        "SGD",
        account,
        "2026-10-19",
        "OUT",
        "SETTLEMENT_A",
        "09:00",
        "1"
      );

      /*
        Candidate 2
      */
      insertSettlement.run(
        reference,
        amount,
        "SGD",
        account,
        "2026-10-19",
        "OUT",
        "SETTLEMENT_A",
        "09:00",
        "1"
      );
    }
  });

/*
  Insert everything.
*/
seedData();

console.log(
  "Synthetic data inserted: 200 ledger transactions."
);

/*
  Run the initial reconciliation at 09:00.
*/
runReconciliation();

console.log(
  "Reconciliation scan completed."
);

console.log(
  "Expected at 09:00: 120 exact links and 80 exception cases."
);