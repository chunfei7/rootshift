import express from "express";

import {
  getMorning,
  startEarlyMorning,
  startNextMorning,
  prepareEarlyFix,
  askQwenEarly,
  runMorning
} from "../services/forecastService.js";

const router = express.Router();

/*
  =========================================================
  MORNING FORECAST

  GET  /        where the morning is, and the forecast before the run
  POST /start   reset the demo to 07:30, before the 9:00 run
  POST /next-day  the next morning: fresh payments, approved fix and trust kept
  POST /fix     prepare and test a fix scoped from the incoming file
  POST /ask-qwen  ask Qwen to propose the fix; the tests decide and the rules fix is kept if it fails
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

router.post("/next-day", (req, res) => {
  try { res.json(startNextMorning()); } catch (error) { send(res, error); }
});

router.post("/fix", (req, res) => {
  try { res.json(prepareEarlyFix()); } catch (error) { send(res, error); }
});

router.post("/ask-qwen", async (req, res) => {
  try { res.json(await askQwenEarly({ useQwen: req.query.use_qwen !== "false" })); } catch (error) { send(res, error); }
});

router.post("/run", (req, res) => {
  try { res.json(runMorning()); } catch (error) { send(res, error); }
});

export default router;
