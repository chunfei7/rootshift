"""Run: uvicorn person3_ai.api_service:app --host 127.0.0.1 --port 8001
Start from the repository root. Synthetic records only.
"""
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from typing import Any
from .backend_adapter import BatchProgress, investigate_single_case, investigate_batch
from .group_investigation import investigate_groups
from .desk_conversation import DeskIntent, answer_desk_question

app = FastAPI(title='ROOTSHIFT Person 3 Investigation API')

class InvestigationRequest(BaseModel):
    case_id: str
    ledger: dict[str, Any] | None = None
    related_settlements: list[dict[str, Any]] = Field(default_factory=list)
    desk_intent: DeskIntent | None = None
    model_config = {'extra': 'allow'}

@app.get('/health')
def health():
    return {'status': 'ok', 'service': 'rootshift-person3'}

@app.post('/investigate')
def investigate(payload: InvestigationRequest, use_qwen: bool = True):
    try:
        case = payload.model_dump(exclude={'desk_intent'})
        if payload.desk_intent:
            return answer_desk_question(case, use_qwen=use_qwen)
        return investigate_single_case(case, use_qwen=use_qwen)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e

class GroupInvestigationRequest(BaseModel):
    cases: list[dict[str, Any]] = Field(default_factory=list)
    system_logs: list[dict[str, Any]] = Field(default_factory=list)

@app.post('/investigate-group')
def investigate_group(payload: GroupInvestigationRequest, use_qwen: bool = True):
    """Shared root cause across many cases (workflow step 5). Advisory only."""
    return investigate_groups(payload.cases, payload.system_logs, use_qwen=use_qwen)

class BatchRequest(BaseModel):
    cases: list[dict[str, Any]] = Field(default_factory=list)

@app.post('/orchestrate-batch')
def orchestrate_batch(payload: BatchRequest, use_qwen: bool = False):
    """The orchestrator's morning run over every mismatch. Advisory only."""
    return investigate_batch(payload.cases, use_qwen=use_qwen)


# Background morning runs, so the desk can show the agents working. One job at a time.
import threading
import uuid

JOBS: dict[str, dict] = {}
JOBS_LOCK = threading.Lock()


@app.post('/orchestrate-batch/start')
def orchestrate_batch_start(payload: BatchRequest, use_qwen: bool = True, full: bool = False):
    job_id = uuid.uuid4().hex[:12]
    progress = BatchProgress(len(payload.cases))
    job = {'status': 'running', 'progress': progress, 'result': None, 'error': None}
    with JOBS_LOCK:
        for previous in JOBS.values():
            previous['progress'].cancelled.set()
        JOBS.clear()
        JOBS[job_id] = job

    def run():
        try:
            # Small runs (the late-payment recheck) go all at once; a full investigation 16 at a time; otherwise 8.
            workers = len(payload.cases) if 0 < len(payload.cases) <= 20 else (16 if full else 8)
            job['result'] = investigate_batch(payload.cases, use_qwen=use_qwen, progress=progress, full=full,
                                              workers=workers)
            job['status'] = 'done'
        except Exception as error:
            job['error'], job['status'] = f'{type(error).__name__}: {error}', 'failed'

    threading.Thread(target=run, daemon=True).start()
    return {'job_id': job_id, 'status': 'running', 'total': len(payload.cases)}


@app.get('/orchestrate-batch/jobs/{job_id}')
def orchestrate_batch_job(job_id: str, include_completed: bool = False):
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail='No such morning run')
    out = {'status': job['status'], 'error': job['error'],
           **job['progress'].snapshot(include_completed=include_completed)}
    if job['status'] == 'done':
        out['result'] = job['result']
    return out


class FixRequest(BaseModel):
    examples: list[dict[str, Any]] = Field(default_factory=list)
    attempts: list[dict[str, Any]] = Field(default_factory=list)


@app.post('/suggest-fix')
def suggest_fix_route(payload: FixRequest, use_qwen: bool = True):
    """The Reference agent suggests one narrow fix, or narrows it after failed tests. Advisory only."""
    from .fix_agent import suggest_fix
    try:
        return suggest_fix(payload.examples, payload.attempts, use_qwen=use_qwen)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


class SpecialistDraftRequest(BaseModel):
    pattern: dict[str, Any] = Field(default_factory=dict)
    examples: list[dict[str, Any]] = Field(default_factory=list)


@app.post('/draft-specialist')
def draft_specialist_route(payload: SpecialistDraftRequest, use_qwen: bool = True):
    """The Mom agent writes a new read-only specialist's instructions. Advisory only; a manager approves."""
    from .mom_agent import draft_specialist
    return draft_specialist(payload.pattern, payload.examples, use_qwen=use_qwen)
