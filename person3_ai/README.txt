ROOTSHIFT Person 3 Node/Express adapter (add files, don't overwrite existing code)
Copy backend_adapter.py and api_service.py and test_backend_adapter.py to your repo's person3_ai folder.
Your existing ai_investigation.py, evidence_tools.py, qwen_agent.py stay unchanged.
Install: python -m pip install fastapi uvicorn pydantic
From repo root: python -m uvicorn person3_ai.api_service:app --host 127.0.0.1 --port 8001
Check: http://127.0.0.1:8001/health
API endpoint: POST http://127.0.0.1:8001/investigate
For deterministic debugging: POST http://127.0.0.1:8001/investigate?use_qwen=false
Use JSON request body containing Person 2's case data (GET /api/cases/:id response).
Do not send real customer data. Never commit .env. Backend should enforce safety independently.
One issue to agree: Person 2 uses NORMALISE_APPROVED_PREFIX for proposed_action; Person 3 returns PROPOSE_REFERENCE_LINK. Treat the Person 3 field as advisory, do not directly execute it; backend maps to its own action vocabulary after controls.
