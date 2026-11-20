import express from "express";

import {
  getRecall,
  decideRecall,
  confirmRemaining,
  retestFix
} from "../services/recallService.js";

const router = express.Router();

/*
  =========================================================
  RECALL

  GET  /          the open or last recall, or null
  POST /decision  a manager upholds or overrules the report
  POST /confirm   a person confirms the remaining matches (after uphold)
  POST /retest    test the suspended fix again, with its learned test
  =========================================================
*/

const send = (res, error) => {
  console.error(error.message);
  res.status(error.status || 500).json({ error: error.message });
};

router.get("/", (req, res) => {
  try {
    res.json({ recall: getRecall() });
  } catch (error) {
    console.error(error.message);
    res.status(error.status || 500).json({ error: error.message });
  }
});

router.post("/decision", (req, res) => {
  try { res.json(decideRecall(req.body)); } catch (error) { send(res, error); }
});

router.post("/confirm", (req, res) => {
  try { res.json(confirmRemaining(req.body)); } catch (error) { send(res, error); }
});

router.post("/retest", (req, res) => {
  try { res.json(retestFix()); } catch (error) { send(res, error); }
});

export default router;
