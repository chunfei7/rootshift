import express from "express";
import cors from "cors";

import {
  initialiseDatabase
} from "./database.js";

import caseRoutes
  from "./routes/caseRoutes.js";

import simulationRoutes
  from "./routes/simulationRoutes.js";

import {
  runReconciliation,
  getMetrics
} from "./services/reconciliationService.js";

import {
  ValidationService
} from "../validation/service.mjs";

import {
  mountValidationRoutes
} from "../validation/routes.mjs";

const app =
  express();

const PORT =
  process.env.PORT ||
  3000;

/*
  ========================================
  DATABASE
  ========================================
*/

initialiseDatabase();

/*
  ========================================
  MIDDLEWARE
  ========================================
*/

app.use(
  cors()
);

app.use(
  express.json()
);

/*
  ========================================
  HEALTH CHECK
  ========================================
*/

app.get(
  "/",
  (req, res) => {
    res.json({
      name:
        "ROOTSHIFT Backend",

      status:
        "running",

      rounds_supported: [
        1,
        2,
        3
      ]
    });
  }
);

/*
  ========================================
  CASE ROUTES

  Both forms are available:

  /cases
  /api/cases
  ========================================
*/

app.use(
  "/cases",
  caseRoutes
);

app.use(
  "/api/cases",
  caseRoutes
);

/*
  ========================================
  SIMULATION ROUTES
  ========================================
*/

app.use(
  "/simulation",
  simulationRoutes
);

app.use(
  "/api/simulation",
  simulationRoutes
);

/*
  ========================================
  MANUAL RECONCILIATION SCAN
  ========================================
*/

function reconciliationHandler(
  req,
  res
) {
  try {
    runReconciliation();

    res.json({
      message:
        "Reconciliation completed successfully."
    });

  } catch (error) {
    res
      .status(500)
      .json({
        error:
          error.message
      });
  }
}

app.post(
  "/reconciliation/run",
  reconciliationHandler
);

app.post(
  "/api/reconciliation/run",
  reconciliationHandler
);

/*
  ========================================
  METRICS
  ========================================
*/

app.get(
  "/metrics",
  (req, res) => {
    try {
      res.json(
        getMetrics()
      );

    } catch (error) {
      res
        .status(500)
        .json({
          error:
            error.message
        });
    }
  }
);

app.get(
  "/api/metrics",
  (req, res) => {
    try {
      res.json(
        getMetrics()
      );

    } catch (error) {
      res
        .status(500)
        .json({
          error:
            error.message
        });
    }
  }
);

/*
  ========================================
  VALIDATION & SIMULATION (Person 4)

  Counterexamples, before/after replay,
  rule approval, injection and metrics:
  /api/validation/...
  ========================================
*/

mountValidationRoutes(
  app,
  new ValidationService()
);

/*
  ========================================
  404
  ========================================
*/

app.use(
  (req, res) => {
    res
      .status(404)
      .json({
        error:
          "Endpoint not found"
      });
  }
);

/*
  ========================================
  START SERVER
  ========================================
*/

app.listen(
  PORT,
  () => {
    console.log(
      `ROOTSHIFT backend running on http://localhost:${PORT}`
    );
  }
);