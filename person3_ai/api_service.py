"""Run: uvicorn person3_ai.api_service:app --host 127.0.0.1 --port 8001
Start from the repository root. Synthetic records only.
"""
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from typing import Any
from .backend_adapter import investigate_backend_case
from .group_investigation import investigate_groups

app = FastAPI(title='ROOTSHIFT Person 3 Investigation API')

class InvestigationRequest(BaseModel):
    case_id: str
    ledger: dict[str, Any] | None = None
    related_settlements: list[dict[str, Any]] = Field(default_factory=list)
    model_config = {'extra': 'allow'}

@app.get('/health')
def health():
    return {'status': 'ok', 'service': 'rootshift-person3'}

@app.post('/investigate')
def investigate(payload: InvestigationRequest, use_qwen: bool = True):
    try:
        return investigate_backend_case(payload.model_dump(), use_qwen=use_qwen)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e

class GroupInvestigationRequest(BaseModel):
    cases: list[dict[str, Any]] = Field(default_factory=list)
    system_logs: list[dict[str, Any]] = Field(default_factory=list)

@app.post('/investigate-group')
def investigate_group(payload: GroupInvestigationRequest, use_qwen: bool = True):
    """Shared root cause across many cases (workflow step 5). Advisory only."""
    return investigate_groups(payload.cases, payload.system_logs, use_qwen=use_qwen)
