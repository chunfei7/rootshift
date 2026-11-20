import express from "express";
import cors from "cors";

import {
  initialiseDatabase
} from "./database.js";

import caseRoutes
  from "./routes/caseRoutes.js";

import simulationRoutes
  from "./routes/simulationRoutes.js";

import orchestratorRoutes
  from "./routes/orchestratorRoutes.js";

import forecastRoutes
  from "./routes/forecastRoutes.js";

import {
  clearMorning
} from "./services/forecastService.js";

import recallRoutes
  from "./routes/recallRoutes.js";

import {
  clearRecall
} from "./services/recallService.js";

import {
  clearOrchestratorRun,
  forgetOrchestratorJob
} from "./services/orchestratorService.js";

import {
  runReconciliation,
  getMetrics
} from "./services/reconciliationService.js";

/*
  One validation service for the whole backend. Rule approvals made
  through /api/validation must be the same ones case matching checks.
*/
import {
  validationService,
  syncValidation,
  resetRuntime
} from "./services/operationalValidation.js";

import {
  seedDemoData
} from "./seed.js";

import {
  getSavedRootCause,
  investigateRootCause,
  forgetCaseInvestigationJobs
} from "./services/aiInvestigationService.js";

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

app.use(
  "/api/orchestrator",
  orchestratorRoutes
);

app.use(
  "/api/forecast",
  forecastRoutes
);

app.use(
  "/api/recall",
  recallRoutes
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

/*
  ========================================
  SHARED ROOT CAUSE (AI, advisory only)

  GET  /api/root-cause              saved result or null
  POST /api/root-cause/investigate  run or re-run
  ========================================
*/

app.get(
  ["/root-cause", "/api/root-cause"],
  (req, res) => {
    try {
      res.json({ root_cause: getSavedRootCause() });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  }
);

app.post(
  ["/root-cause/investigate", "/api/root-cause/investigate"],
  async (req, res) => {
    try {
      res.json({
        root_cause: await investigateRootCause({
          useQwen: req.query.use_qwen !== "false"
        })
      });
    } catch (error) {
      console.error(error.message);
      res.status(error.status || 500).json({ error: error.message });
    }
  }
);

/*
  ========================================
  DEMO RESET

  Restores the starting demo state so the
  walkthrough can be run again: re-seeds the
  database (cases, audit, clock back to 09:00)
  and clears rule proposals/approvals.
  ========================================
*/

function demoResetHandler(
  req,
  res
) {
  try {
    seedDemoData();
    clearMorning();
    clearRecall();
    forgetCaseInvestigationJobs();
    resetRuntime();
    clearOrchestratorRun();
    forgetOrchestratorJob();

    res.json({
      message:
        "Demo reset to its starting state.",

      metrics:
        getMetrics()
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
  "/demo/reset",
  demoResetHandler
);

app.post(
  "/api/demo/reset",
  demoResetHandler
);

/*
  Refresh the shared service from the database before every
  validation request, so it always sees the current cases and clock.
*/
app.use(
  "/api/validation",
  (req, res, next) => {
    syncValidation();
    next();
  }
);

/*
  Inside the backend, the validation API's simulation endpoints
  (inject, advance, injection-types) must change the real database,
  not the validation module's in-memory copy, which the next sync
  would overwrite. Serve them with the backend simulation routes.
*/
app.use(
  "/api/validation/simulation",
  simulationRoutes
);

mountValidationRoutes(
  app,
  validationService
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