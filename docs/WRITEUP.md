# Precedent: an approval desk that remembers its rulings

ContextCon: Remember Everything · theme 7, Show Your Work · Sangnan Wu · November 2026

## The problem

Every finance team has a purchasing policy, and every finance lead makes exceptions to it. The exception is usually right. The trouble comes next week, when a different person asks for the same thing and gets a different answer, and nobody can say why. Agents make this worse: they apply the letter of the policy, quickly, to everyone.

## What was built

An approval desk on one Meko datapack. An intake agent says what is being bought. A policy agent applies the policy as written. A decision agent decides. A person, the finance lead, can overrule them and must give a reason.

That reason becomes a **precedent**: a rule in shared knowledge that every agent has to follow and name, or say which of its conditions is not met. A precedent is never edited. A newer ruling replaces it by name, and old decisions keep showing the rule that was in force on their day.

Every decision has a page a non-technical reader can follow, built only from what Meko stored. An audit report for the period is written from the same traces and kept in Meko.

## How Meko is used

| Part | Use |
|---|---|
| Conversations | One thread per agent per request, each turn with reasoning and plan: the decision trace |
| Memory | A note on how each request ended |
| Learning | Promotion of a person's ruling to shared knowledge; the only way a rule gets there |
| Knowledge base | The policy and the precedents |
| Artifacts | Every work sheet and the audit report |
| Postgres in the datapack | Budgets, approved requests, the precedent register |
| Token tracking, self-learning | Tokens per agent call; Meko's replay of weak searches |

No agent passes anything to another in code. Each one reads the earlier step back from Meko.

## What was measured

Model: Claude Haiku 5.5. Details and failures: `docs/EVALUATION.md`.

| | Result |
|---|---|
| 40 requests with planted repeats, near misses and one changed rule | 40 of 40 right, with the right precedent cited, on local Meko and on Meko Cloud |
| 12 held-out requests, written after the instructions were frozen | 12 of 12, one run |
| Outcome that stands, reached by the policy alone / with shared precedent | 27 of 40 / 35 of 40 (the other 5 are the person's own rulings) |
| Tokens sent to the model per decision, Meko search against sending everything | 6,581 against 8,910, same score; the gap grows by about 180 tokens with every past request |
| Meko's replay of the one search that first came back weak | Improved after the person's ruling: low 0.46 to mid 0.59 |

## Three things learned about Meko

1. **Supervised promotion is not a nicety.** Meko Cloud writes memories of its own from every saved turn: about 190 in the full run, beside the desk's 170, and 64% of what the agents' searches brought back. Some mislead: one said a request was rejected that the desk had approved under a precedent. The desk acts only on notes it wrote itself and on the five rules a person promoted, and counts the rest.
2. **A promoted memory cannot be edited, and that is a feature.** It forced the answer to "how does a shared lesson expire": replacement by name, with the old rule kept on record.
3. **A hand-over should not be a search.** An early version handed work over by memory search and once missed its own note. Now the next agent opens the earlier agent's thread and reads the work sheet by its hash.

## Limits

Invented data, one domain, one run per setting. Nobody has yet been timed explaining a decision from its page. The agents and the person share one Meko account.

## Run it

`meko start`, then `npm run demo`: no model key needed, about a minute.
