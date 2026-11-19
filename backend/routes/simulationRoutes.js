import express from "express";

import {
  advanceSimulation,
  runReconciliation,
  getCases
} from "../services/reconciliationService.js";

import {
  injectOperational,
  syncValidation
} from "../services/operationalValidation.js";

import {
  INJECTION_TYPES
} from "../../validation/injection.mjs";

const router =
  express.Router();

/*
  ========================================
  POST /simulation/advance

  Optional body:

  {
    "to": "09:15"
  }
  ========================================
*/

router.post(
  "/advance",
  (req, res) => {
    try {
      /*
        Accept "09:15" or a full timestamp such as
        "2026-10-19T09:15:00+08:00" (the validation API's format).
      */
      const to =
        req.body?.to
          ? String(req.body.to).match(/\d{2}:\d{2}/)?.[0]
          : undefined;

      const result =
        advanceSimulation(
          to
        );

      res.json(
        result
      );

    } catch (error) {
      res
        .status(
          error.status ||
          500
        )
        .json({
          error:
            error.message
        });
    }
  }
);

/*
  ========================================
  GET /simulation/injection-types

  The exceptions a presenter can inject live,
  with a one-line description of each.
  ========================================
*/

router.get(
  "/injection-types",
  (req, res) => {
    res.json(
      INJECTION_TYPES
    );
  }
);

/*
  ========================================
  POST /simulation/inject

  Body:

  {
    "type": "PREFIX_MISMATCH"
  }

  Adds a fresh synthetic transaction (and its
  settlement / log records) to the database,
  runs normal reconciliation for that payment so it
  becomes a real case, and returns that case.
  The case goes through exactly the same
  controls as every other case.
  ========================================
*/

router.post(
  "/inject",
  (req, res) => {
    const type =
      req.body?.type;

    if (!INJECTION_TYPES[type]) {
      return res
        .status(400)
        .json({
          error:
            `Unknown injection type. Use one of: ${Object.keys(INJECTION_TYPES).join(", ")}`
        });
    }

    try {
      const injection =
        injectOperational(
          type
        );

      const reference = injection.ledger[0].reference;
      runReconciliation(reference);
      syncValidation();

      res.json({
        injection_id:
          injection.injection_id,

        type,

        description:
          injection.description,

        ledger_reference:
          reference,

        /*
          null when the new transaction matched
          straight away (no exception case created).
        */
        case:
          getCases().find(
            (c) =>
              c.ledger_reference === reference
          ) || null
      });

    } catch (error) {
      res
        .status(
          error.status ||
          500
        )
        .json({
          error:
            error.message
        });
    }
  }
);

export default router;