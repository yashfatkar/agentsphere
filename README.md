# AgentSphere

A website where companies make **AI helpers (agents)**. An agent reads the company's documents, answers questions, and asks a person before it does anything important.

## Start it on your computer

You need Docker Desktop, open and running.

```
docker compose up --build
```

Open **http://localhost:4009**. To stop, press Ctrl + C. To erase all data, run `docker compose down -v`.

## Practice accounts

The password for all of them is `Demo@1234`.

| Email | Role | What they can do |
|---|---|---|
| owner@quickcart.test | Owner | Everything in their organization |
| builder@quickcart.test | Builder | Make agents, write prompts, add documents |
| operator@quickcart.test | Operator | Run agents, approve actions |
| auditor@quickcart.test | Auditor | Only look |
| owner@greentrail.test | Owner of another organization | Shows that data stays separate |
| admin@agentsphere.test | Platform admin | Suspend organizations |

## How it works

```mermaid
flowchart LR
  U[Browser<br>Next.js website] --> A[Main app<br>Node + Express]
  A --> D[(PostgreSQL<br>all data)]
  A --> P[AI service<br>Python + FastAPI]
  P --> M[Demo model or OpenAI]
```

```mermaid
flowchart TD
  Q[Question] --> B{Budget left?}
  B -- no --> S[Stop]
  B -- yes --> M[Ask the model]
  M --> V{Final answer?}
  V -- yes --> F[Hide secrets, show answer]
  V -- no, wants a tool --> T{Allowed?}
  T -- no --> X[Block and write it down] --> B
  T -- yes --> H{Needs a person?}
  H -- no --> R[Use the tool] --> B
  H -- yes --> W[Wait for approval] --> R
```

| Folder | What is inside |
|---|---|
| `web` | The screens (Next.js, TypeScript, Tailwind, TanStack Query) |
| `api` | The rules (Express, TypeScript). `engine.ts` is the agent loop. `sql/schema.sql` is the database |
| `ai` | Reads documents and talks to models (FastAPI) |

## Main tables

```mermaid
erDiagram
  tenants ||--o{ users : has
  tenants ||--o{ agents : has
  tenants ||--o{ documents : has
  documents ||--o{ chunks : "is cut into"
  agents ||--o{ prompt_versions : has
  agents ||--o{ runs : does
  runs ||--o{ run_steps : has
  runs ||--o{ approvals : "waits for"
  runs ||--o{ usage_events : uses
  approvals ||--o| tool_actions : makes
```

## Safety rules and where they are

| Rule | Where |
|---|---|
| An organization never sees another's data | Every query uses `tenant_id`, which comes from the session, not from the browser |
| An agent uses only tools it was given | `engine.ts`, checked again at approval |
| One approval acts only once | Unique `approval_id` in `tool_actions` |
| Spending never goes over the limit | `reserve()` takes tokens from the budget before calling the model |
| No endless loops | Step, token and time limits |
| Secrets are locked | AES-256-GCM in `security.ts`; the screen shows only the last 2 letters |
| Orders hidden in documents | Unsafe parts are marked and not given to the agent. This finds common phrases only, so permissions and approval are the real protection |

## API

A page to read and try every API call: http://localhost:4009/api/docs

Use an agent from another program (make a key in **Keys**):

```
curl -X POST http://localhost:4009/api/v1/agents/1/runs -H "Authorization: Bearer YOUR_KEY" -H "Content-Type: application/json" -d "{\"input\":\"How many days for refunds?\"}"
```

## Tests

They run by themselves on GitHub after each push (**Actions** tab). They cover sign in, roles, separate organizations, blocked tools, approvals, endless loops, broken answers, spending limits and more.

To run them on your computer you need Node 22, Python 3.12 and a PostgreSQL database named `agentsphere_test`. The commands are in `.github/workflows/ci.yml`.

## Put it online (Render)

1. Push this folder to GitHub.
2. In Render: **New > Blueprint**, then choose the repository.
3. For `DATABASE_URL`, paste the **Internal Database URL** of your Render database. It can be one you already use: AgentSphere keeps its tables in its own space, named `agentsphere`.

## What is real and what is practice

- **Demo model:** simple rules, not real AI. It does not follow the prompt text. It is free and always works.
- **OpenAI:** the connection is written, but it was not tested with a real key. Save `OPENAI_API_KEY` in **Keys**, then choose OpenAI in the agent settings.
- **Search:** matches words, not meaning. The numbers are stored in PostgreSQL, not in a separate vector database.
- **Emails, tickets and bills:** saved in the database only. Nothing is sent and no money is used.
- **Not included:** Redis and background jobs, live streaming of answers, browser (Playwright) tests, and monitoring.
- The practice accounts are public. Set `SEED_DEMO=false` before the first start if you do not want them.
