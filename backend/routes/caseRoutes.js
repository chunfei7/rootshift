import express from "express";
import db from "../database.js";
import { randomUUID } from "node:crypto";
import { executionContext } from "../services/operationalValidation.js";
import { openRecall } from "../services/recallService.js";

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


// One request for one analyst click. Each case still runs its normal
// backend checks and writes its own audit and verification records.
function processCaseBatch(items, execute) {
  return db.transaction(() => {
    const saved = [], failures = [];
    const one = db.transaction(execute);
    for (const item of items) {
      try { one(item); saved.push(item.id); }
      catch (error) { failures.push({id:item.id, error:error.message}); }
    }
    return {saved, failures};
  })();
}

const validId = id => typeof id === "string" && /^CASE-[0-9]+$/.test(id);
function validBatch(items) {
  return Array.isArray(items) && items.length > 0 && items.length <= 250 &&
    items.every(x => validId(x?.id)) && new Set(items.map(x => x.id)).size === items.length;
}

router.post("/batch/resolve-prefix", (req, res) => {
  const ids = req.body?.case_ids;
  const items = Array.isArray(ids) && ids.map(id => ({id}));
  if (!validBatch(items)) return res.status(400).json({error:"Provide distinct prefix case IDs."});
  const batch_id = "APPLY-" + randomUUID().replaceAll("-", "");
  const typeOf = db.prepare("SELECT type FROM reconciliation_cases WHERE id = ?");
  const result = db.transaction(() => {
    const context = executionContext();
    return processCaseBatch(items, ({id}) => {
      if (typeOf.get(id)?.type !== "Prefix mismatch") throw new Error("Not a prefix mismatch case.");
      resolveCase(id, {actor:"DEMO-ANALYST", batch_id}, false, context);
    });
  })();
  res.json(result);
});

router.post("/batch/review", (req, res) => {
  const items = req.body?.reviews;
  if (!validBatch(items)) return res.status(400).json({error:"Provide distinct cases to review."});
  res.json(processCaseBatch(items, ({id, decision, reason}) => {
    reviewCase(id, {decision, reason, actor:"DEMO-ANALYST"}, false);
  }));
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
    let result = recordSpotCheck(req.params.id, req.body);

    // A reported problem suspends the fix; its matches then go under review.
    if (req.body?.result === "problem") {
      openRecall(req.params.id, req.body);
      result = getCaseById(req.params.id);
    }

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