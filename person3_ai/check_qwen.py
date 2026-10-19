
import os
from pathlib import Path

from dotenv import load_dotenv
from openai import OpenAI

# Load credentials
load_dotenv(Path(__file__).with_name(".env"))

api_key = os.getenv("DASHSCOPE_API_KEY")
base_url = os.getenv("DASHSCOPE_BASE_URL")
model = os.getenv("QWEN_MODEL")

if not all([api_key, base_url, model]):
    raise RuntimeError(
        "Missing API key, base URL, or model name in .env"
    )

client = OpenAI(
    api_key=api_key,
    base_url=base_url,
    timeout=30.0,
    max_retries=0
)

print("Connecting to Qwen...")
print("Model:", model)

response = client.chat.completions.create(
    model=model,
    messages=[
        {
            "role": "user",
            "content": "Say ROOTSHIFT AI CONNECTED"
        }
    ],
    max_tokens=100
)

print("\nQwen response:")
print(response.choices[0].message.content)
