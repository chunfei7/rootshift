import express from "express";

import {
  getCases,
  getCaseById,
  getAuditEvents,
  resolveCase,
  reviewCase,
  recheckCase,
  recordSpotCheck
} from "../services/reconciliationService.js";

import {
  getSavedInvestigation,
  getCaseInvestigationJob,
  startCaseInvestigation,
  investigateCase
} from "../services/aiInvestigationService.js";

const router = express.Router();


/*
  =========================================================
  GET ALL RECONCILIATION CASES
  =========================================================
*/

router.get("/", (req, res) => {
  try {
    const cases = getCases();

    res.json({
      cases
    });
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Failed to retrieve reconciliation cases."
    });
  }
});


/*
  =========================================================
  GET AUDIT TRAIL FOR ONE CASE

  Example:
  GET /cases/CASE-0001/audit
  =========================================================
*/

router.get("/:id/audit", (req, res) => {
  try {
    const caseRecord =
      getCaseById(req.params.id);

    if (!caseRecord) {
      return res.status(404).json({
        error: "Case not found"
      });
    }

    const auditEvents =
      getAuditEvents(req.params.id);

    res.json({
      case_id: req.params.id,
      audit_events: auditEvents
    });
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Failed to retrieve audit trail."
    });
  }
});


/*
  =========================================================
  GET ONE CASE

  Example:
  GET /cases/CASE-0001
  =========================================================
*/

/*
  =========================================================
  AI INVESTIGATION (advisory only)

  GET  /cases/:id/investigation       saved result and latest job status
  POST /cases/:id/investigate/start  start or join a background job (202)
  POST /cases/:id/investigate        synchronous API for existing clients
                                  ?use_qwen=false for rules only
  =========================================================
*/

router.get("/:id/investigation", (req, res) => {
  try {
    const investigation = getSavedInvestigation(req.params.id);
    res.set("Cache-Control", "no-store").json({
      investigation,
      job: getCaseInvestigationJob(req.params.id, investigation)
    });
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Failed to load the AI investigation."
    });
  }
});

router.post("/:id/investigate/start", (req, res) => {
  try {
    const job = startCaseInvestigation(req.params.id, {
      useQwen: req.query.use_qwen !== "false",
      deskIntent: req.body?.desk_intent
    });
    res.status(202).json({ job });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

router.post("/:id/investigate", async (req, res) => {
  try {
    const investigation =
      await investigateCase(
        req.params.id,
        {
          useQwen:
            req.query.use_qwen !== "false"
        }
      );

    res.json({
      investigation
    });
  } catch (error) {
    console.error(error.message);

    res.status(error.status || 500).json({
      error: error.message
    });
  }
});


router.get("/:id", (req, res) => {
  try {
    const caseRecord =
      getCaseById(req.params.id);

    if (!caseRecord) {
      return res.status(404).json({
        error: "Case not found"
      });
    }

    res.json(caseRecord);
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Failed to retrieve reconciliation case."
    });
  }
});


/*
  =========================================================
  RESOLVE CASE

  Example:
  POST /cases/CASE-0001/resolve
  =========================================================
*/

router.post("/:id/resolve", (req, res) => {
  try {
    const result =
      resolveCase(
        req.params.id,
        req.body
      );

    res.json({
      message:
        "Case resolved and verified successfully.",

      case:
        result
    });
  } catch (error) {
    console.error(error);

    res
      .status(error.status || 500)
      .json({
        error:
          error.message ||
          "Failed to resolve case."
      });
  }
});


/*
  =========================================================
  HUMAN REVIEW

  Example:
  POST /cases/CASE-0041/review
  =========================================================
*/

router.post("/:id/review", (req, res) => {
  try {
    const result =
      reviewCase(
        req.params.id,
        req.body
      );

    res.json({
      message:
        "Review decision recorded successfully.",

      case:
        result
    });
  } catch (error) {
    console.error(error);

    res
      .status(error.status || 500)
      .json({
        error:
          error.message ||
          "Failed to record review decision."
      });
  }
});


/*
  =========================================================
  SPOT-CHECK AN AUTOMATIC FIX

  Example:
  POST /cases/CASE-0010/spot-check
  { "result": "confirmed", "actor": "Mei Ling" }
  =========================================================
*/

router.post("/:id/spot-check", (req, res) => {
  try {
    const result = recordSpotCheck(req.params.id, req.body);

    res.json({
      message: "Spot-check recorded.",
      case: result
    });
  } catch (error) {
    console.error(error);

    res
      .status(error.status || 500)
      .json({
        error: error.message || "Failed to record the spot-check."
      });
  }
});


/*
  =========================================================
  RECHECK DELAYED SETTLEMENT

  Example:
  POST /cases/CASE-0051/recheck
  =========================================================
*/

router.post("/:id/recheck", (req, res) => {
  try {
    const result =
      recheckCase(
        req.params.id
      );

    res.json({
      message:
        "Case recheck completed.",

      case:
        result
    });
  } catch (error) {
    console.error(error);

    res
      .status(error.status || 500)
      .json({
        error:
          error.message ||
          "Failed to recheck case."
      });
  }
});


export default router;