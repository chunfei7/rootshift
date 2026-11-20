import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

import db, {
  initialiseDatabase
} from "./database.js";

import {
  runReconciliation,
  getMetrics
} from "./services/reconciliationService.js";


/*
  =========================================================
  PATH SETUP
  =========================================================
*/

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const projectRoot = path.resolve(__dirname, "..");

const dataRoot = path.join(
  projectRoot,
  "rootshift-data"
);


/*
  =========================================================
  JSON HELPER
  =========================================================
*/

function readJson(relativePath) {
  const fullPath = path.join(
    dataRoot,
    relativePath
  );

  if (!fs.existsSync(fullPath)) {
    throw new Error(
      `Shared ROOTSHIFT dataset file not found: ${fullPath}`
    );
  }

  const raw = fs.readFileSync(
    fullPath,
    "utf8"
  );

  return JSON.parse(raw);
}


/*
  Convert an ISO timestamp such as:

  2026-10-19T09:15:00+08:00

  into:

  09:15

  The simulation backend works using HH:MM.
*/
function extractTime(
  value,
  fallback = "09:00"
) {
  if (!value) {
    return fallback;
  }

  const match = String(value).match(
    /T(\d{2}:\d{2})/
  );

  return match
    ? match[1]
    : fallback;
}


/*
  Sort shared records by their external ID so
  repeated seed runs are deterministic.
*/
function sortById(
  records,
  field
) {
  return [...records].sort(
    (a, b) =>
      String(a[field] ?? "").localeCompare(
        String(b[field] ?? ""),
        undefined,
        {
          numeric: true
        }
      )
  );
}


/*
  Seed (or re-seed) the demo database from the shared dataset.
  Used by `npm run seed` and by POST /api/demo/reset.
*/
export const seedDemoData = db.transaction(function seedDemoData({ reconcile = true } = {}) {
  /*
    Saved rule proposals and approvals belong to a demo run.
    A fresh seed starts with only the baseline rule approved.
  */
  db.exec(`
    CREATE TABLE IF NOT EXISTS runtime_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    DELETE FROM runtime_state;
  `);

  /*
    =========================================================
    LOAD SHARED ROOTSHIFT DATA
    =========================================================
  */

  const ledgerRecords = readJson(
    "input/internal_ledger.json"
  );

  const settlementRecords = readJson(
    "input/settlement_records.json"
  );

  const processingLogs = readJson(
    "input/processing_logs.json"
  );

  const arrivalEvents = readJson(
    "simulation/arrival_events.json"
  );

  const rules = readJson(
    "input/rules.json"
  );


  /*
    The shared dataset snapshot is currently:

    2026-10-19T09:00:00+08:00

    Therefore the backend simulation starts at 09:00.
  */
  const snapshotTime = extractTime(
    rules.snapshot_at,
    "09:00"
  );


  /*
    =========================================================
    INITIALISE DATABASE
    =========================================================
  */

  initialiseDatabase();


  /*
    =========================================================
    RESET EXISTING DEMO DATA
    =========================================================
  */

  db.exec(`
    DELETE FROM audit_events;
    DELETE FROM mom_patterns;
    DELETE FROM ai_investigations;
    DELETE FROM ai_summaries;

    DELETE FROM reconciliation_links;

    DELETE FROM reconciliation_cases;

    DELETE FROM processing_logs;

    DELETE FROM settlement_transactions;

    DELETE FROM ledger_transactions;

    DELETE FROM simulation_state;
  `);


  /*
    Reset SQLite AUTOINCREMENT counters where possible.

    This keeps generated database IDs predictable between
    repeated npm run seed executions.
  */
  try {
    db.exec(`
      DELETE FROM sqlite_sequence
      WHERE name IN (
        'ledger_transactions',
        'settlement_transactions',
        'processing_logs',
        'reconciliation_cases',
        'reconciliation_links',
        'audit_events'
      );
    `);
  } catch {
    /*
      Safe to ignore if sqlite_sequence is unavailable.
    */
  }


  /*
    =========================================================
    RESET SIMULATION CLOCK
    =========================================================
  */

  db.prepare(`
    INSERT INTO simulation_state (
      id,
      "current_time"
    )
    VALUES (
      1,
      ?
    )
  `).run(
    snapshotTime
  );


  /*
    =========================================================
    PREPARED STATEMENTS
    =========================================================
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


  const insertProcessingLog = db.prepare(`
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
    =========================================================
    SEED TRANSACTION
    =========================================================
  */

  const seedTransaction = db.transaction(() => {

    /*
      =======================================================
      1. INTERNAL LEDGER
      =======================================================

      Shared file:

      rootshift-data/input/internal_ledger.json

      Shared fields are mapped to the backend database.

      account_token -> account_id
      business_date -> transaction_date
    */

    const sortedLedgers = sortById(
      ledgerRecords,
      "ledger_id"
    );

    for (const record of sortedLedgers) {
      insertLedger.run(
        record.reference,
        record.amount_minor,
        record.currency,
        record.account_token,
        record.business_date,
        record.direction,
        record.expected_settlement_system
      );
    }


    /*
      =======================================================
      2. INITIAL SETTLEMENT SNAPSHOT
      =======================================================

      Shared file:

      rootshift-data/input/settlement_records.json

      These are settlements available as part of the
      09:00 shared-data snapshot.
    */

    const sortedSettlements = sortById(
      settlementRecords,
      "settlement_id"
    );

    for (const record of sortedSettlements) {
      insertSettlement.run(
        record.reference,
        record.amount_minor,
        record.currency,
        record.account_token,
        record.business_date,
        record.direction,
        record.source_system,

        extractTime(
          record.received_at,
          snapshotTime
        ),

        String(
          record.format_version ?? "1"
        )
      );
    }


    /*
      =======================================================
      3. DELAYED SETTLEMENT ARRIVALS
      =======================================================

      Shared file:

      rootshift-data/simulation/arrival_events.json

      These records are stored in the backend but have a
      future available_at value such as 09:15.

      The reconciliation service therefore cannot use them
      until the simulation clock reaches that time.
    */

    const sortedArrivals = [...arrivalEvents].sort(
      (a, b) =>
        String(
          a.record?.settlement_id ??
          a.event_id ??
          ""
        ).localeCompare(
          String(
            b.record?.settlement_id ??
            b.event_id ??
            ""
          ),
          undefined,
          {
            numeric: true
          }
        )
    );


    for (const event of sortedArrivals) {

      if (
        event.event_type !==
        "SETTLEMENT_ARRIVAL"
      ) {
        continue;
      }

      const record = event.record;

      if (!record) {
        continue;
      }

      insertSettlement.run(
        record.reference,
        record.amount_minor,
        record.currency,
        record.account_token,
        record.business_date,
        record.direction,
        record.source_system,

        extractTime(
          event.available_at,
          "09:15"
        ),

        String(
          record.format_version ?? "1"
        )
      );
    }


    /*
      =======================================================
      4. PROCESSING LOGS
      =======================================================

      Shared file:

      rootshift-data/input/processing_logs.json

      Most records are transaction-level processing logs.

      Example:

      LOG-L0161
      reference: TRX68116398
      event_type: PROCESSING


      One shared record is different:

      LOG-EXPORT-B-CHANGE

      It represents a SYSTEM-WIDE configuration change:

      event_type:
      EXPORT_CONFIG_CHANGE

      It does NOT contain a ledger transaction reference.

      The backend processing_logs table is transaction-level
      and requires:

      ledger_reference NOT NULL

      Therefore global configuration logs must not be inserted
      into this particular table.

      We do NOT invent a fake reference.

      The original shared JSON file remains unchanged.
    */

    const sortedLogs = sortById(
      processingLogs,
      "event_id"
    );


    for (const log of sortedLogs) {

      /*
        Skip global/system-wide logs that do not belong
        to an individual ledger transaction.
      */
      if (
        !log.reference ||
        String(log.reference).trim() === ""
      ) {
        console.log(
          `Skipping global processing log: ${log.event_id} (${log.event_type})`
        );

        continue;
      }


      insertProcessingLog.run(
        log.reference,

        log.event_type,

        log.message,

        extractTime(
          log.timestamp,
          "09:00"
        ),

        extractTime(
          log.deadline_at,
          "10:00"
        )
      );
    }

  });


  /*
    =========================================================
    EXECUTE DATA IMPORT
    =========================================================
  */

  seedTransaction();


  /*
    =========================================================
    SEED SUMMARY
    =========================================================
  */

  const transactionProcessingLogs =
    processingLogs.filter(
      log =>
        log.reference &&
        String(log.reference).trim() !== ""
    );


  const globalProcessingLogs =
    processingLogs.filter(
      log =>
        !log.reference ||
        String(log.reference).trim() === ""
    );


  console.log("");
  console.log("=========================================");
  console.log("ROOTSHIFT SHARED DATASET IMPORT");
  console.log("=========================================");

  console.log(
    `Shared ledger records loaded: ${ledgerRecords.length}`
  );

  console.log(
    `Initial settlement records loaded: ${settlementRecords.length}`
  );

  console.log(
    `Scheduled settlement arrivals loaded: ${arrivalEvents.length}`
  );

  console.log(
    `Transaction processing logs loaded: ${transactionProcessingLogs.length}`
  );

  console.log(
    `Global processing logs skipped: ${globalProcessingLogs.length}`
  );

  console.log(
    `Simulation snapshot: ${snapshotTime}`
  );

  console.log("");


  /*
    =========================================================
    BASIC SHARED-DATA VALIDATION
    =========================================================
  */

  if (ledgerRecords.length !== 204) {
    console.warn(
      `Warning: expected 204 shared ledger records but found ${ledgerRecords.length}.`
    );
  }


  if (settlementRecords.length !== 189) {
    console.warn(
      `Warning: expected 189 initial settlement records but found ${settlementRecords.length}.`
    );
  }


  if (arrivalEvents.length !== 16) {
    console.warn(
      `Warning: expected 16 settlement arrival events but found ${arrivalEvents.length}.`
    );
  }


  if (transactionProcessingLogs.length !== 20) {
    console.warn(
      `Warning: expected 20 transaction processing logs but found ${transactionProcessingLogs.length}.`
    );
  }


  /*
    =========================================================
    RUN INITIAL RECONCILIATION
    =========================================================
  */

  /*
    reconcile: false loads the data without running the
    morning reconciliation (the 07:30 forecast starts there).
  */
  if (reconcile) {
    console.log(
      "Running initial reconciliation..."
    );

    runReconciliation();
  }


  /*
    =========================================================
    RECONCILIATION RESULT
    =========================================================
  */

  const metrics = getMetrics();


  console.log("");
  console.log("=========================================");
  console.log("ROOTSHIFT RECONCILIATION RESULT");
  console.log("=========================================");

  console.log(
    `Simulation time: ${metrics.simulation_time}`
  );

  console.log(
    `Total ledger transactions: ${metrics.total_ledger_transactions}`
  );

  console.log(
    `Exact matches reconciled: ${metrics.exact_matches_reconciled}`
  );

  console.log(
    `Exceptions detected: ${metrics.exceptions_detected}`
  );

  console.log(
    `Automatically resolved exceptions: ${metrics.automatically_resolved_exceptions}`
  );


  console.log("");
  console.log("Case status counts:");

  console.log(
    `New: ${metrics.case_status_counts.new}`
  );

  console.log(
    `Pending: ${metrics.case_status_counts.pending}`
  );

  console.log(
    `Resolved: ${metrics.case_status_counts.resolved}`
  );

  console.log(
    `Escalated: ${metrics.case_status_counts.escalated}`
  );


  console.log("");
  console.log(
    "Shared dataset reconciliation completed."
  );

  return getMetrics();
});

/*
  Run directly when executed as a script (npm run seed).
*/
if (
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase() ===
    __filename.toLowerCase()
) {
  seedDemoData();
}
