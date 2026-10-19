import express from "express";
import cors from "cors";

import {
  initialiseDatabase
} from "./database.js";

import caseRoutes from "./routes/caseRoutes.js";

import {
  runReconciliation
} from "./services/reconciliationService.js";

const app = express();

const PORT = process.env.PORT || 3000;

/*
  Initialise the SQLite database
*/
initialiseDatabase();

/*
  Middleware
*/
app.use(cors());
app.use(express.json());

/*
  Simple health check
*/
app.get("/", (req, res) => {
  res.json({
    name: "ROOTSHIFT Backend",
    status: "running"
  });
});

/*
  Case routes

  These give:
  GET  /cases
  GET  /cases/:id
  POST /cases/:id/resolve
*/
app.use("/cases", caseRoutes);

/*
  Optional API-prefixed version

  This lets Person 1 use:
  /api/cases

  without us needing to rewrite the backend later.
*/
app.use("/api/cases", caseRoutes);

/*
  Manually run reconciliation

  Useful during testing.
*/
app.post("/reconciliation/run", (req, res) => {
  try {
    runReconciliation();

    res.json({
      message: "Reconciliation completed successfully."
    });
  } catch (error) {
    res.status(500).json({
      error: error.message
    });
  }
});

/*
  API-prefixed version
*/
app.post("/api/reconciliation/run", (req, res) => {
  try {
    runReconciliation();

    res.json({
      message: "Reconciliation completed successfully."
    });
  } catch (error) {
    res.status(500).json({
      error: error.message
    });
  }
});

/*
  Handle unknown endpoints
*/
app.use((req, res) => {
  res.status(404).json({
    error: "Endpoint not found"
  });
});

/*
  Start server
*/
app.listen(PORT, () => {
  console.log(
    `ROOTSHIFT backend running on http://localhost:${PORT}`
  );
});