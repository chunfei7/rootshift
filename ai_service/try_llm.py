from dotenv import load_dotenv
from ai_investigation import investigate_case, explain_with_llm

load_dotenv()

case = {
    "case_id": "EX-001",
    "ledger": {
        "reference": "TRX001",
        "amount": 1000,
        "currency": "SGD",
        "account_id": "A100",
        "date": "2026-10-19"
    },
    "settlement": {
        "reference": "OCBC-TRX001",
        "amount": 1000,
        "currency": "SGD",
        "account_id": "A100",
        "date": "2026-10-19"
    },
    "logs": ["Settlement export format changed"]
}

result = investigate_case(case)

print("\nDETERMINISTIC INVESTIGATION:")
print(result["explanation"])

print("\nAI-GENERATED EXPLANATION:")
print(explain_with_llm(result))