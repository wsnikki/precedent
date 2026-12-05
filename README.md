# Precedent

An approval desk where AI agents decide purchase requests from shared past rulings, a person's overrule becomes a rule every agent has to follow or openly argue with, and anyone can read why a request was approved or rejected in under two minutes.

Built on the [Meko](https://github.com/yugabyte/meko) context engine for ContextCon: Remember Everything (Yugabyte, 2026–27), theme 7, "Show Your Work". By Sangnan Wu.

Everything in this repository is invented for a demonstration: the company, the policy, the vendors, the people and every request.

![One decision as a reader sees it](docs/img/REQ-006.png)

**See 40 decisions without installing anything:** the reader pages of the recorded Meko Cloud run are in [`docs/demo/`](docs/demo/index.html), served at https://wsnikki.github.io/precedent/. Start with [REQ-006](https://wsnikki.github.io/precedent/demo/case/REQ-006.html).

**Watch the four-minute walkthrough:** https://youtu.be/_lcfEXE4lUE

## What it does

- **Three agents, one person, one Meko datapack.** An intake agent says what is being bought, a policy agent applies the policy as written, a decision agent decides. A finance lead can overrule them and has to give a reason.
- **An overrule becomes a precedent.** The person's ruling is stored in Meko and promoted to shared knowledge. From then on every agent that meets a similar request has to follow it and name it, or say which of its conditions is not met.
- **A precedent is replaced, never edited.** A newer ruling names the one it replaces. Old decisions keep showing the rule that was in force on their day.
- **Every decision can be read.** One page per request, built only from what Meko stored: what each agent was given, what it wrote, its reasoning, the precedents it considered and why one did or did not apply.
- **An audit report** for the period is written from the stored traces and kept in Meko as an artifact.
- **A run that stops continues** from what is stored. No request is decided twice.

## See it in two minutes

You need Node.js 22 or newer and a local Meko (free, open source).

```sh
curl -fsSL https://mekodata.ai/install.sh | sh    # installs Meko; see https://github.com/yugabyte/meko
meko start
npm run demo
```

`npm run demo` needs no model key. A scripted stand-in (plain rules, not AI) takes the place of the model, so what you see is the whole path through Meko: 40 requests decided, five rulings promoted to precedents, every case read back, the reader pages built, the audit report stored. It takes about a minute and ends with the path of `index.html` to open.

Start with REQ-006: a request the policy alone rejects, approved because a person had ruled on a case like it the day before. Then REQ-007, which only looks similar.

## With a real model

```sh
export OPENROUTER_API_KEY=...                           # or, on a Mac, Keychain item "openrouter-api-key"
node bin/demo.mjs --model anthropic/claude-haiku-5.5    # about USD 0.09 and 11 minutes
```

## A person rules

The 40-request run takes the finance lead's five rulings from `data/overrules.json`, and every page says so. To rule yourself:

```sh
node bin/run.mjs --scripted --days 1 --no-reviews       # day 1, no rulings; prints the datapack id
node bin/review.mjs --datapack <id> --request REQ-003   # shows the desk's decision, asks for yours
node bin/run.mjs --scripted --datapack <id>             # the rest; REQ-006 now follows your ruling
```

## On Meko Cloud

Meko Cloud adds the three parts a local Meko does not have: a Postgres database inside the datapack (the ledger), token tracking, and the self-learning log with its replay.

```sh
export MEKO_API_KEY=mko_tkn_...        # or Keychain item "meko", account "api"
export MEKO_AMP_PASSWORD=...           # or Keychain item "meko-amp", account "cloud_admin"
cp config/cloud.example.json config/cloud.local.json    # then fill in your datapack and database ids
node bin/endpoint.mjs                  # opens the database to your current address
MEKO_TARGET=cloud node bin/run.mjs --model anthropic/claude-haiku-5.5 --ledger postgres
MEKO_TARGET=cloud node bin/replay.mjs --datapack <id>   # Meko replays the searches that came back weak
```

A full run writes about 165 conversation messages; the free plan allows 1,000 a month. Every cloud command counts what it uses and refuses to start if the month would pass 700.

## How Meko is used

| Meko part | What the desk keeps there |
|---|---|
| Conversations | One thread per agent per request; every turn with its reasoning and plan (the decision trace) |
| Memory | A note on how each request ended, found by later requests |
| Learning | A person's ruling, promoted from a private memory to shared knowledge. Nothing else becomes a rule |
| Knowledge base | The purchasing policy and the promoted precedents |
| Artifacts | The full work sheet of every step, and the audit report |
| Postgres in the datapack | Budgets, approved requests and the precedent register |
| Token tracking | The model tokens of every agent call, against the turn that used them |
| Self-learning | Meko's own log of weak searches, and its replay after people have ruled |

More in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). What was learned about Meko on the way, including two things that surprised us, is in [docs/MEKO.md](docs/MEKO.md).

## What was measured

All with `anthropic/claude-haiku-5.5`, 21 November 2026. Method, folders and everything that went wrong are in [docs/EVALUATION.md](docs/EVALUATION.md).

| Question | Result |
|---|---|
| 40 requests with repeats, near misses and one changed rule | 40 of 40 decided correctly, right precedent cited on all 40; the same on local Meko and on Meko Cloud with the ledger in Postgres |
| 12 held-out requests the instructions were never tuned on | 12 of 12, one run |
| Outcome that stands reached by the policy agent alone, and by the desk with shared precedent | 27 of 40, and 35 of 40. The other 5 are the person's own rulings |
| Tokens sent to the model per decision, searching Meko against sending everything | 6,581 against 8,910 (26% fewer), same score. Without search the decision agent's prompt grows by about 180 tokens per past request; with search it levels off |
| Memories Meko Cloud wrote by itself from the agents' turns, and how many the desk acted on | About 190 beside the desk's 170. Of the 872 memories the agents' searches brought back, 555 were Meko's own. None was used; 5 rules were promoted, each by a person |
| A cheaper model on the same 40 (Qwen 3.7 Flash) | 35 of 40, at two thirds of the cost and six times the time. The result depends on the model |
| Meko's own replay of the searches that first came back weak | One of 45 distinct questions was weak when first asked (renewals, before anyone had ruled on them). Replayed after the ruling: improved, low 0.46 to mid 0.59 |

## What is not proven

- **The two-minute test with a real person.** The contest asks whether someone who has never seen the system can explain one decision from its trace in two minutes. Nobody has been timed yet.
- **One domain, invented data.** 52 requests written by the author. The held-out set shows the score is not an accident of the first 40; it does not show the desk is always right.
- **One run per setting.** Run-to-run variation was not measured.
- **One account.** The agents and the person are separate agent ids under one Meko account. Sharing a datapack between people is a paid Meko feature and was not tried.

## Where things are

| Path | What |
|---|---|
| `bin/demo.mjs` | Everything in one command |
| `bin/run.mjs`, `bin/review.mjs` | The desk over the requests; a person's ruling |
| `bin/cases.mjs`, `bin/site.mjs`, `bin/report.mjs` | Read the cases back from Meko; build the pages; store the audit report |
| `bin/replay.mjs`, `bin/endpoint.mjs` | Meko Cloud: replay weak searches; open the database to this address |
| `src/` | The agents, the desk, the Meko client, the ledgers, the pages |
| `data/` | The invented company, policy, requests and rulings |
| `test/` | `npm test`: 31 tests. Those that need a local Meko skip themselves when none is running |
| `docs/` | Architecture, evaluation, what was learned about Meko, the one-page write-up, the presentation, and `docs/demo/`: the reader pages of the recorded cloud run |

## Licence

Apache 2.0. See [LICENSE](LICENSE).
