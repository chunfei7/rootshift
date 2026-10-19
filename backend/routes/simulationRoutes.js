import express from "express";

import {
  advanceSimulation
} from "../services/reconciliationService.js";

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
      const result =
        advanceSimulation(
          req.body?.to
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

export default router;