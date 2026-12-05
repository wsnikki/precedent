# Architecture

Precedent is an approval desk for purchase requests. Three agents and one person work on the same Meko datapack. Nothing passes between them in code: every hand-over is written to Meko and read back from Meko.

All data is invented: the company, the policy, the vendors and the requests.

## The picture

```mermaid
flowchart TB
  request([Purchase request]) --> intake
  subgraph desk [The desk]
    intake[Intake agent<br/>says what is being bought,<br/>looks up vendor, budget, earlier requests]
    policy[Policy agent<br/>applies the policy as written]
    decision[Decision agent<br/>tests precedents against the facts,<br/>decides]
    person([Finance lead, a person<br/>reviews, overrules, gives a reason])
  end
  subgraph meko [One Meko datapack]
    conv[Conversations<br/>one thread per agent per request,<br/>each turn with reasoning and plan]
    art[Artifacts<br/>work sheets, audit report]
    mem[Memory<br/>a note on how each request ended]
    kb[Shared knowledge<br/>the policy, and the precedents<br/>a person promoted]
    pg[(Postgres<br/>budgets, approved requests,<br/>precedent register)]
    obs[Self-learning log<br/>and token tracking]
  end
  intake <--> meko
  policy <--> meko
  decision <--> meko
  person -- ruling becomes a precedent --> kb
  meko --> pages[Reader pages and audit report<br/>built only from what Meko holds]
```

## Who does what

| Who | Agent id in Meko | What it does | What it may not do |
|---|---|---|---|
| Intake agent | `intake-agent` | Says in plain words what is being bought. Looks up the vendor, the budget left and earlier requests from the same team to the same vendor | Decide anything |
| Policy agent | `policy-agent` | Reads the policy from the knowledge base and makes every check in the policy's order | Use precedents |
| Decision agent | `decision-agent` | Looks for precedents and earlier outcomes, tests each precedent against the facts, decides, and names what it relied on | Follow a precedent it was not shown, or one that has been replaced |
| Finance lead | `finance-lead` | A person. Reviews a decision, rules on it and gives a reason. The ruling becomes a precedent | — |
| The desk | `approval-desk` | Records the outcome that stands and keeps the ledger | — |

## What is kept where in Meko

| Meko part | What the desk keeps there | Code |
|---|---|---|
| Conversations | One thread per agent per request. Each turn carries what the agent was given, what it wrote, its reasoning and its plan. This is what the Meko portal shows as the decision trace | `Store.turn`, `Store.pickUp` in `src/store.mjs` |
| Artifacts | The full work sheet of every step (facts, checks, basis, what was considered and not applied), and the audit report | `Store.putSheet`, `Store.fileReport` |
| Memory | One short note per step. Later requests find the outcome notes when they look for similar earlier requests | `Store.handOver`, `Store.searchContext` |
| Learning (promotion) | The finance lead's ruling is written as a memory and promoted to shared knowledge. Promotion is the only way a rule gets there | `Desk.review`, `Store.promote` |
| Knowledge base | The purchasing policy, and every promoted precedent | `Store.uploadKnowledge`, `Store.searchKnowledge` |
| Postgres inside the datapack | The ledger: vendors, budgets, approved requests (for the 7-day split-purchase rule) and the precedent register with its "replaced by" column | `src/ledger-postgres.mjs` |
| Token tracking | The model tokens of every agent call, recorded against the turn it paid for (Meko Cloud) | `Store.trackTokens` |
| Self-learning | Meko logs every wide search with how good the match was. `bin/replay.mjs` has Meko replay the weak ones after people have ruled | `bin/replay.mjs` |

## How one request moves

1. **Intake.** The intake agent reads the request and the ledger, and stores three things: its work sheet (artifact), its turn with reasoning and plan (conversation), and a short note (memory).
2. **Policy.** The policy agent opens the intake agent's thread for this request, reads its last turn and fetches the work sheet by its hash. It then searches the policy in the knowledge base, once per check, and stores its own sheet, turn and note.
3. **Decision.** The decision agent picks up both earlier steps the same way. For each thing a precedent could be about it asks Meko twice: a search of shared knowledge (where precedents live) and a wide search (which brings back notes on how earlier requests ended). It tests each precedent against the facts, decides, and stores its sheet, turn and note.
4. **Review, when a person steps in.** The finance lead rules and gives a reason. The ruling is stored, promoted to shared knowledge, and the desk waits until an agent's own search returns it.
5. **Outcome.** The desk records the outcome that stands, in Meko and in the ledger.

A step that is already in Meko is not done again. A run that stopped halfway continues from what is stored, and a desk that starts with an empty ledger rebuilds it from the stored outcomes.

## How a precedent lives

- **Made** only by a person. `node bin/review.mjs` shows the desk's decision and asks for the ruling, the reason and the rule. In the 40-request run the five rulings come from `data/overrules.json`, and each page says so.
- **Found** by the decision agent in shared knowledge, by searching for what the request is about, not for an id.
- **Applied** only as far as its own words go. The agent has to list every precedent it was shown and did not follow, with the condition that was not met.
- **Replaced**, never edited. Meko does not let a promoted memory be changed, so a newer precedent names the one it replaces, and the register in Postgres marks the old one. A replaced precedent always brings its replacement with it, and old decisions keep showing the rule that was in force on their day.

## Six rules the design rests on

1. **A hand-over is never a search.** The next agent opens the earlier agent's thread and reads the sheet by its hash. A search can miss; this cannot.
2. **A rule comes only from promoted knowledge.** Precedents are read from the knowledge base and only when they carry the mark of a promoted memory.
3. **Meko's automatic memories are counted, never used.** Meko Cloud writes memories of its own from every saved turn, and some are misleading (see `docs/EVALUATION.md`). They come back in searches beside the desk's notes. The desk uses only the notes it wrote itself, and reports how many others it saw.
4. **A model's reply is checked before the desk acts on it.** A decision that names a precedent the agent was not shown, or one that has been replaced, goes back to the model once with the complaint. A second bad reply stops the request.
5. **The pages are built from Meko alone.** `bin/cases.mjs` reads every case back from Meko; the reader pages and the audit report are built from that file and nothing else.
6. **Numbers stay in a database.** Budgets and the 7-day window are sums over rows, so they live in Postgres, not in text memory.

## Files

| File | What it is |
|---|---|
| `src/meko.mjs` | Meko client: MCP tool calls over HTTP, one switch for local or cloud |
| `src/store.mjs` | What the desk keeps in Meko and how agents hand over through it |
| `src/agents.mjs` | The three agents: their instructions, their searches, the checks on their replies |
| `src/desk.mjs` | The flow of one request, the person's review, resuming |
| `src/ledger.mjs`, `src/ledger-postgres.mjs` | The ledger, in memory and in Postgres, with the same methods |
| `src/llm.mjs` | The model through OpenRouter, and a scripted stand-in for tests |
| `src/oracle.mjs`, `src/scripted.mjs` | The answer key in plain code, used for scoring and for the stand-in. The agents never see it |
| `src/casefile.mjs`, `src/render.mjs` | Reading a case back from Meko; the reader pages and the audit report |
| `src/tally.mjs` | A count of Meko Cloud messages used this month, checked before every cloud run |
| `bin/` | `demo` (everything in one command), `run`, `review`, `cases`, `site`, `report`, `replay`, `endpoint` |
| `data/` | The invented company, policy, 40 requests, 12 held-out requests and the five rulings |
| `test/` | 31 tests; the ones that need a local Meko skip themselves when none is running, and the Postgres one runs with `LEDGER_POSTGRES=cloud` |

## Known limits

- One account. Sharing a datapack with other people is a paid Meko feature, so the three agents and the person are agent ids under one account, as in Meko's own examples.
- No API reads a trace. The pages are built from conversations, artifacts and memory read back through the same tools the agents use.
- Local Meko has no token tracking, no self-learning and no Postgres. Those three parts run on Meko Cloud only; everything else runs on both.
- The ledger talks to Postgres through `psql`, one call at a time. That is slow (about a second a call) and fine for a desk that decides a request a minute.
