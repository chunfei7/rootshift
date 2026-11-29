# ROOTSHIFT

**Find the one cause behind many failed payment matches, and fix it once, before the morning run.**

ROOTSHIFT is a hackathon prototype for daily payment reconciliation, built by a team of four for the OCBC Ignite hackathon.

> Prototype only. Every payment, account and company in this repo is made up. A student hackathon project, not an official OCBC product.

---

## The problem

Every morning, a bank checks its own payment records against the files sent by outside payment companies. When the two records don't agree, an analyst has to check that payment by hand.

Often, many of those failures share **one cause**. In the demo, a card payment company changes its file format and adds `OCBC-` to the front of every reference. Forty payments stop matching at once, and an analyst would normally work through them one by one.

## What ROOTSHIFT does

| | |
| --- | --- |
| **Spots the cause early** | At 07:30, before the 9:00 run, it rehearses the run on the file that has already arrived. It forecasts 85 problems and shows that 40 of them share one cause. |
| **One tested fix, approved once** | It proposes a narrow fix, tests it on trick cases and on today's file, then waits for a manager to approve it. Approving early cuts the list from **85 to 45**. |
| **AI that advises, never acts** | A lead agent passes each problem to a specialist (reference, amount, late payment, missing or duplicate). The agents run on Qwen and explain the evidence. They cannot change a record or approve anything. |
| **Who decides depends on risk** | Low risk: the system acts. Medium risk: a manager signs off once. High risk (money differs, or more than one record could match): a person decides every time. |
| **Checks itself** | One in ten automatic fixes comes back to a person. If a check finds a problem, the fix is suspended until a manager reviews it. |
| **Full audit trail** | Every action records who did it (a person, the AI or the rules), when, and why. |

---

## How it fits together

```
 Browser  ──►  Website        http://localhost:8000/frontend/   (plain HTML/JS)
                  │
                  ▼
              Backend          http://localhost:3000/api        (Node.js, Express, SQLite)
                  │            matching rules, approvals, audit trail
                  ▼
              AI service       http://localhost:8001            (Python, FastAPI, Qwen)
                               explains cases, never changes data
```

One command, `python run.py`, starts all three.

---

## Run it on your computer

### 1. Install these first

- [Node.js](https://nodejs.org) 22 or newer
- [Python](https://www.python.org) 3.12 or newer
- Git

### 2. Get the code

```bash
git clone https://github.com/chunfei7/rootshift.git
cd rootshift
```

### 3. Install the packages

```bash
cd backend
npm install
npm run seed
cd ..
python -m pip install -r ai_service/requirements.txt
```

`npm run seed` fills the database with the demo's 204 made-up payments.

### 4. Start it

**Without an AI key** (rule-based explanations only, which is enough to try the whole demo):

```bash
python run.py --no-ai
```

**With Qwen**: first create the file `ai_service/.env` with these four lines, using your own DashScope details:

```
DASHSCOPE_API_KEY=your_key_here
DASHSCOPE_BASE_URL=your_base_url_here
QWEN_MODEL=your_model_name_here
QWEN_REASONING_EFFORT=
```

Then run:

```bash
python run.py
```

`.env` is already in `.gitignore`, so your key is never committed.

### 5. Open it

Go to **http://localhost:8000/frontend/**. Press **Ctrl+C** in the terminal to stop everything.

---

## Try the demo (about 5 minutes)

You play Mei Ling, an operations analyst. The presenter buttons are under **Demo tools** on the **Today** page.

1. **Demo tools → Start the day at 07:30.** The forecast shows 85 payments would open at 9:00.
2. **Prepare and test fix.** ROOTSHIFT builds the `OCBC-` fix and tests it.
3. Type a reason, then **Approve as manager.** Now only 45 will open at 9:00, not 85.
4. **Start the 9:00 run.** The 40 covered payments match on their own. 25 need you, and 20 wait for late records.
5. Open any payment to see the two records side by side, the agents' reasoning and the evidence. The agents' reasoning needs Qwen. Without a key, use the saved reviews (see below).
6. **Demo tools → Advance clock to 09:15.** Late records arrive and close on their own.
7. Check **Results** for the numbers and **Audit trail** for who did what.

**Demo tools → Reset demo** puts everything back to the start.

To jump straight to 09:00 with the Qwen reviews already saved, stop the app and run `python demo_state.py restore`, then `python run.py`.

---

## Run the tests

From the repo root:

```bash
# Backend: approvals, safety rules, forecast, recall (needs npm install first)
cd backend && npm test && cd ..

# Validation: dataset, matching and trick-case tests
node --test --test-concurrency=1 validation/test/*.test.mjs

# AI service: Qwen is mocked, so no key is needed
python -m unittest discover -s ai_service -p "test_*.py"
```

GitHub Actions runs the same checks on every push, with no API keys (see `.github/workflows/rootshift-ci.yml`).

---

## What's in each folder

| Folder | What it holds |
| --- | --- |
| `frontend/` | The website: Today, All payments, Fixes, Results, Audit trail |
| `backend/` | Node.js API, SQLite database, matching rules, approvals and audit trail |
| `ai_service/` | Python AI service: the lead agent, specialists and Qwen calls |
| `validation/` | Tests a fix on trick cases and replays it on today's file before approval |
| `rootshift-data/` | The made-up dataset (204 payments) and its answer key |
| `demo-state/` | A saved database snapshot for a quick demo start |
| `docs/` | Design notes |
| `run.py` | Starts the whole app with one command |

---

## Built with

- **Frontend:** HTML, CSS, JavaScript (no framework)
- **Backend:** Node.js, Express, SQLite (better-sqlite3)
- **AI:** Python, FastAPI, Qwen via DashScope and Qwen-Agent
- **Testing:** Node test runner, Python unittest, GitHub Actions

---

## Team

| Person | Area |
| --- | --- |
| Youxuan ([@ON4ROLL](https://github.com/ON4ROLL)) | Frontend |
| Pei Ling ([@PeiLing725](https://github.com/PeiLing725)) | Backend |
| Yun Fei ([@tyunfei](https://github.com/tyunfei)) | AI service, tests and CI |
| Chun Fei ([@chunfei7](https://github.com/chunfei7)) | Validation and simulation, agent orchestration, risk levels |

---

## Limits

- This is a prototype that runs on made-up data.
- It calls Qwen in the cloud. Running the model inside the bank would be a pilot step.
- Sign-in and roles are simulated. In the demo, one person plays both analyst and manager.

## Licence

No licence. All rights reserved by the authors.
