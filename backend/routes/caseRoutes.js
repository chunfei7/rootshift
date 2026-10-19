import express from "express";

import {
  getCases,
  getCaseById,
  resolveCase
} from "../services/reconciliationService.js";

const router = express.Router();

/*
  ==========================================
  GET /cases
  Return all reconciliation exception cases
  ==========================================
*/
router.get("/", (req, res) => {
  try {
    const cases = getCases();

    res.json({
      cases
    });
  } catch (error) {
    res.status(500).json({
      error: error.message
    });
  }
});

/*
  ==========================================
  GET /cases/:id
  Return one case with:
  - ledger record
  - related settlement record
  - control results
  - proposed action
  ==========================================
*/
router.get("/:id", (req, res) => {
  try {
    const caseData = getCaseById(
      req.params.id
    );

    if (!caseData) {
      return res.status(404).json({
        error: "Case not found"
      });
    }

    res.json(caseData);
  } catch (error) {
    res.status(500).json({
      error: error.message
    });
  }
});

/*
  ==========================================
  POST /cases/:id/resolve

  Round 1:
  Resolve an approved prefix mismatch.

  Example request body:

  {
    "actor": "ROOTSHIFT",
    "rule_approved": true
  }
  ==========================================
*/
router.post(
  "/:id/resolve",
  (req, res) => {
    try {
      const result = resolveCase(
        req.params.id,
        req.body
      );

      res.json({
        message:
          "Case resolved and verified successfully.",

        case: result
      });
    } catch (error) {
      res
        .status(error.status || 500)
        .json({
          error: error.message
        });
    }
  }
);

export default router;