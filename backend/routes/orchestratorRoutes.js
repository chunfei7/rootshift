import express from "express";

import {
  beginOrchestratorRun,
  getOrchestratorProgress,
  getOrchestratorRun,
  getDeskWorkspace,
  prepareDesk,
  prepareScopedFix,
  runFixAgent,
  startOrchestratorRun
} from "../services/orchestratorService.js";
import { morningStatus } from "../services/morningReasoning.js";
import { approveMomSpecialist } from "../services/momAgentService.js";
import { askQwenForSpecialist } from "../services/orchestratorService.js";

const router = express.Router();

router.get("/morning-ai", (req, res) => {
  res.set("Cache-Control", "no-store").json(morningStatus());
});

// Demo manager action. The candidate and replay inputs are server-owned.
router.post("/mom/:id/approve", (req, res) => {
  try {
    res.json(approveMomSpecialist(req.params.id, req.body?.reason));
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

// Qwen may write the drafted specialist's instructions. Its scope, replay and approval do not change.
router.post("/mom/:id/ask-qwen", async (req, res) => {
  try {
    res.json(await askQwenForSpecialist(req.params.id));
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

/*
  =========================================================
  ORCHESTRATOR DESK

  POST /run   start Mei Ling's morning run (?use_qwen=true to
              let Qwen route every case; slow, off by default)
  GET  /run   re-read the last run with live case outcomes
  =========================================================
*/

router.get("/workspace", (req, res) => {
  try {
    res.set("Cache-Control", "no-store").json(getDeskWorkspace());
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

router.post("/prepare", (req, res) => {
  try {
    res.set("Cache-Control", "no-store").json(prepareDesk());
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

router.post("/prepare-fix", (req, res) => {
  try {
    res.json(prepareScopedFix());
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

router.post("/run", async (req, res) => {
  try {
    res.json(
      await startOrchestratorRun({
        useQwen: req.query.use_qwen === "true"
      })
    );
  } catch (error) {
    console.error(error.message);
    res.status(error.status || 500).json({ error: error.message });
  }
});

router.get("/run", (req, res) => {
  try {
    const run = getOrchestratorRun();
    if (!run) {
      return res.status(404).json({ error: "No morning run yet." });
    }
    res.json(run);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Failed to load the morning run." });
  }
});

// Qwen morning run in the background (orchestrator routes every case,
// specialists investigate the ones a person decides). ?use_qwen=false for rules only.
router.post("/start", async (req, res) => {
  try {
    res.json(
      await beginOrchestratorRun({
        useQwen: req.query.use_qwen !== "false",
        full: req.query.full === "true"
      })
    );
  } catch (error) {
    console.error(error.message);
    res.status(error.status || 500).json({ error: error.message });
  }
});

router.get("/progress", async (req, res) => {
  try {
    res.json(await getOrchestratorProgress());
  } catch (error) {
    console.error(error.message);
    res.status(error.status || 500).json({ error: error.message });
  }
});

// The Late-payment agent rechecks the late payments after the clock moves.
router.post("/recheck", async (req, res) => {
  try {
    res.json(await beginOrchestratorRun({ recheck: true, useQwen: req.query.use_qwen !== "false" }));
  } catch (error) {
    console.error(error.message);
    res.status(error.status || 500).json({ error: error.message });
  }
});

// The Reference agent suggests a fix; the tests decide; at most two tries.
router.post("/fix", async (req, res) => {
  try {
    res.json(await runFixAgent({ useQwen: req.query.use_qwen !== "false" }));
  } catch (error) {
    console.error(error.message);
    res.status(error.status || 500).json({ error: error.message });
  }
});

export default router;
