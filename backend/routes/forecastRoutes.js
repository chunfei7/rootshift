import express from "express";

import {
  getMorning,
  startEarlyMorning,
  suggestEarlyFix,
  runMorning
} from "../services/forecastService.js";

const router = express.Router();

/*
  =========================================================
  MORNING FORECAST

  GET  /        where the morning is, and the forecast before the run
  POST /start   reset the demo to 07:30, before the 9:00 run
  POST /fix     the Reference agent suggests a fix from the incoming file
  POST /run     start the real 9:00 run
  =========================================================
*/

const send = (res, error) => {
  console.error(error.message);
  res.status(error.status || 500).json({ error: error.message });
};

router.get("/", (req, res) => {
  try { res.json(getMorning()); } catch (error) { send(res, error); }
});

router.post("/start", (req, res) => {
  try { res.json(startEarlyMorning()); } catch (error) { send(res, error); }
});

router.post("/fix", async (req, res) => {
  try {
    res.json(await suggestEarlyFix({ useQwen: req.query.use_qwen !== "false" }));
  } catch (error) { send(res, error); }
});

router.post("/run", (req, res) => {
  try { res.json(runMorning()); } catch (error) { send(res, error); }
});

export default router;
