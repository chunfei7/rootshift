
# ROOTSHIFT — AI Investigation & Root-Cause Analysis

## 1. Overview

This module is Person 3's AI Investigation component for the
ROOTSHIFT OCBC IGNITE prototype.

ROOTSHIFT is an AI-powered transaction reconciliation system
designed to identify operational exceptions, investigate their
root causes, recommend corrective actions, and support safe
resolution workflows.

The AI investigation component uses:

- Python for deterministic investigation
- Qwen (DashScope API) for AI-generated explanations
- FastAPI for communication with the Node.js backend
- Evidence validation for transaction comparison
- Root-cause grouping for recurring exception patterns

The AI module is advisory-only. It does not directly modify
transactions or authorise financial operations.

## 2. Supported Exception Scenarios

### Reference Formatting Mismatch

Example:
- Ledger reference: PFX-0001
- Settlement reference: OCBC-PFX-0001

The system identifies the reference-format difference,
validates available evidence, and proposes a controlled
reference-linking action.

Automatic resolution requires independent backend safety checks.

### Delayed Settlement

A ledger transaction exists, but its settlement record
has not arrived.

The system identifies the pending settlement condition
and recommends a recheck.

The backend manages scheduling, settlement arrival,
and case status updates.

### Amount Mismatch

Example:
- Ledger amount: SGD 1,000.00
- Settlement amount: SGD 1,050.00

The investigation identifies the monetary discrepancy
and recommends escalation to a human reviewer.

The AI cannot automatically change transaction amounts.

## 3. Project Files

- ai_investigation.py
  Deterministic classification and investigation logic.

- evidence_tools.py
  Validates transaction fields and collects evidence.

- qwen_agent.py
  Generates evidence-grounded explanations using Qwen.

- root_cause_grouping.py
  Groups recurring exception patterns and proposes
  narrowly scoped rule changes.

- backend_adapter.py
  Converts Node.js backend cases into the format expected
  by the Python investigation module.

- api_service.py
  FastAPI service exposing the investigation endpoint.

- check_qwen.py
  Tests the Qwen API connection.

- try_qwen_investigation.py
  Tests Qwen-powered investigation scenarios.

- test_*.py
  Automated unit and integration tests.

## 4. Requirements

Python 3.12 or another compatible Python 3 version is recommended.

Install dependencies from the repository root:

    python -m pip install -r person3_ai/requirements.txt

Required libraries:

- fastapi
- uvicorn
- openai
- python-dotenv

The Qwen integration uses an OpenAI-compatible API client.

An OpenAI API key is not required when using the configured
DashScope-compatible Qwen endpoint.

## 5. Qwen API Configuration

Create a .env file inside the person3_ai directory:

    person3_ai/.env

Configure the following environment variables:

    DASHSCOPE_API_KEY=your_api_key_here
    DASHSCOPE_BASE_URL=your_api_base_url_here
    QWEN_MODEL=your_model_name_here
    QWEN_REASONING_EFFORT=your_reasoning_setting_here

Use the actual base URL, model, and supported settings
provided by the team's Qwen API provider.

QWEN_REASONING_EFFORT is optional unless required by
the selected model or integration.

Important security requirements:

- Never commit .env to GitHub.
- Never hardcode API credentials in Python files.
- Never share secret keys in documentation.
- Ensure .env and **/.env are included in .gitignore.
- Each demo environment must have valid credentials.

## 6. Starting the AI Service

Open a terminal in the repository root.

Run:

    python -m uvicorn person3_ai.api_service:app --host 127.0.0.1 --port 8001

The FastAPI service will be available at:

    http://127.0.0.1:8001

API documentation:

    http://127.0.0.1:8001/docs

Keep the terminal running while using the application.

## 7. API Endpoints

### GET /health

Checks whether the FastAPI service is running.

Example response:

    {
      "status": "ok",
      "service": "rootshift-person3"
    }

### POST /investigate

Investigates transaction reconciliation exceptions.

Endpoint:

    http://127.0.0.1:8001/investigate

Query parameters:

    use_qwen=true
    use_qwen=false

When use_qwen=true, the service attempts to generate
an AI-powered investigation explanation.

When use_qwen=false, the service uses deterministic
investigation without calling Qwen.

## 8. Backend Integration

The ROOTSHIFT Node.js backend sends complete case JSON
to the Python investigation service.

Example case structure:

    {
      "case_id": "CASE-0001",
      "type": "Prefix mismatch",
      "ledger": {
        "reference": "PFX-0001",
        "amount_minor": 50137,
        "currency": "SGD",
        "account_id": "ACC-0201",
        "transaction_date": "2026-10-19"
      },
      "related_settlements": [
        {
          "reference": "OCBC-PFX-0001",
          "amount_minor": 50137,
          "currency": "SGD",
          "account_id": "ACC-0201",
          "transaction_date": "2026-10-19"
        }
      ],
      "evidence": {
        "processing_logs": []
      }
    }

The backend adapter handles:

- related_settlements to settlement conversion
- amount_minor to major currency units
- transaction_date to date conversion
- processing log extraction
- Backend action preservation

The AI returns investigation results containing:

- case_id
- root_cause
- explanation
- evidence_used
- missing_information
- proposed_action
- requires_human_review
- execution_authorized
- ai_report
- backend_proposed_action

The Node.js backend independently checks all required
controls before resolving an exception.

## 9. Safety and Human Oversight

The AI investigation module does not execute transactions.

Safety principles:

1. AI-generated findings are advisory.
2. No automatic changes to monetary values.
3. Missing or invalid evidence requires additional review.
4. Ambiguous matches must not be automatically resolved.
5. Reference normalisation requires independent safety checks.
6. Rule changes must be tested and approved before activation.
7. The backend owns final execution and case status changes.

The investigation response includes:

    "execution_authorized": false

This prevents AI explanations from being treated as
transaction execution authorisation.

## 10. Running Tests

From the repository root:

    cd person3_ai

Then run:

    python -m unittest discover -p "test_*.py" -v

The module previously passed 22 automated tests.

Re-run the test suite after modifications to verify
that the latest version remains functional.

## 11. Testing Qwen

From the person3_ai directory:

    python check_qwen.py

To test the three investigation scenarios:

    python try_qwen_investigation.py

These tests make actual API requests when valid Qwen
credentials are configured.

API connectivity depends on provider availability,
credentials, network access, and account limits.

## 12. AI Failure Handling

If Qwen is unavailable, the system should continue
using deterministic investigation where possible.

The response should clearly indicate when the AI
explanation could not be generated.

The application must not falsely claim that a
deterministic explanation was generated by Qwen.

No failed AI request should authorise transaction
corrections or bypass backend safety controls.

## 13. System Architecture

Frontend
    |
    v
Node.js / Express Backend
    |
    v
FastAPI AI Investigation Service
    |
    +-- Evidence Validation
    +-- Root-Cause Classification
    +-- Qwen AI Explanation
    +-- Exception Grouping
    +-- Scoped Rule Proposals
    |
    v
Advisory Investigation Report
    |
    v
Node.js Backend Safety Checks
    |
    v
Resolve / Recheck / Escalate
    |
    v
Audit Trail and Frontend Status

## 14. Limitations

ROOTSHIFT is a student prototype.

It uses synthetic transaction records and simulated
banking operations.

It is not connected to live OCBC banking systems.

AI explanations are not guaranteed to be accurate and
must be validated against available evidence.

Production deployment would require additional security,
governance, operational monitoring, and system testing.

## Mei Ling’s case question

Install the AI requirements and start the existing demo with `python run.py`.
Open `CASE-0001` and click the suggested question in **Ask ROOTSHIFT**. The
orchestrator checks the case in a background job, then gives one advisory reply.
Open the handoff details to see which specialists it consulted and what they
reported back. The extra `OCBC-` prefix does not explain the USD 50.00 amount
gap. Compare that case to a **Prefix mismatch** case from the queue, which
consults only the Reference agent and still requires the backend matching checks.

On this path, the Python orchestrator reads a case-scoped snapshot of the
backend’s ledger and settlement records through the `get_settlement_evidence`
MCP tool over stdio. The tool cannot modify a record or fetch another case.
If MCP is unavailable, the UI explicitly reports that it used backend evidence
instead. Qwen use and MCP use are separate. The Qwen-Agent routing and
specialist analysis remain advisory, while the concise answer uses verified
evidence and matching guardrails. No Qwen key is needed to test the rules
fallback and real MCP transport.

Run the focused tests with `python -m unittest person3_ai.test_desk_conversation -v`
and `node --test frontend/case-investigation.test.mjs` from the repo root.
For the full background-job test on Windows PowerShell, use
`$env:ROOTSHIFT_DESK_MCP_E2E = '1'` and run
`node --test backend/test/deskConversation.test.mjs`. The test starts its own
services with a disposable database and disables Qwen for those requests.
