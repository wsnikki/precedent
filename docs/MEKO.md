# Meko: what was learned and tested (15 Nov 2026)

Sources: docs.mekodata.ai (full text read), github.com/yugabyte/meko, mekodata.ai/pricing, the talk "Agent Memory Is Solved. Agent Learning Isn't." (Yugabyte co-CEO, AI Engineer World's Fair 2026), and test runs on a laptop.

## What Meko's makers say is missing in agent systems
Their talk names three things. This project is built around all three:
1. **Shared context**: the next agent gets the reasoning and the dead ends, not only the output.
2. **Supervised promotion**: a person decides which private memory becomes shared knowledge. "Producing a contribution and accepting it into the team's working knowledge are separate decisions."
3. **Decision traces with a source**: every shared fact can be traced back to a person, conversation or data source.

They also name two open questions: how a shared lesson expires or is updated, and a measured before and after for token savings. This project gives one answer to each (replacement by name; the token table in `EVALUATION.md`).

Their own docs use an invoice agent ("hold rather than reject") as the trace example.

## How Meko works, in the terms the build needs
| Part | Tool calls | Notes |
|---|---|---|
| Datapack | `datapack_*` | One isolated workspace. Free plan: 10 datapacks |
| Conversation | `conversation_create`, `conversation_add_message`, `conversation_get` | A message carries `input`, `output`, `reasoning`, `plan` (list), `metadata`. `reasoning` and `plan` are what the portal shows as the "Decision trace" card |
| Memory | `memory_add`, `memory_search`, `memory_update`, `memory_get_all` | Private to the user; the writing agent is recorded. All of one user's agents can search it |
| Promotion (learning) | `memory_promote` | One-way. Moves a memory into shared knowledge; only an owner or maintainer. The promoted item keeps `source: memory`, the memory id and the agent id |
| Knowledge base | `knowledgebase_upload_document`, `knowledgebase_search` | PDF, TXT, MD, JSON, CSV, XML, HTML. Hybrid search, reranked |
| One search | `context_search` | Returns three buckets (memory, knowledge base, conversations), a match band (high 0.75+, mid 0.5+, low), and token savings |
| Self-learning | `selflearning_status`, `_shortfalls`, `_query_log`, `_verify` | Cloud only. Shows which searches came back short, and replays a search after a fix: `improved`, `no_change`, `worse` |
| Artifacts | `artifact_put`, `artifact_get` | Whole files by hash. Free plan hides them 30 days after last access |
| Token tracking | `track_token_usage` | Cloud only. Records model tokens against a conversation |
| Postgres | AMP database in a datapack, or the datapack's own YSQL connection string | Cloud only. pgvector included. A public endpoint needs an allow list of addresses no wider than /24 |
| Traces | Portal: Conversations tab (Decision trace card) and Observe (embedded Langfuse) | **There is no API to read a trace.** Agents read back what they stored with `conversation_get` and memory tools |

## Limits on the free plan
- As the portal's Usage page showed on 5 Dec 2026: 1,000 conversations, 1,000 knowledge-base searches and 1,000 memory searches a month; 10,000 memory adds; 10 datapacks; 100 MB knowledge; 5 MB a file. One recorded cloud run of the desk used about 500 knowledge-base searches.
- Sharing a datapack with other people is a paid feature. So "several agents" means several agent ids under one account, which is how Meko's own examples work.
- No released Python SDK. Everything goes over MCP (JSON-RPC over HTTPS) or REST (`api.mekodata.ai/openapi.json`).

## Two places to run it
| | Local Meko (open source) | Meko Cloud |
|---|---|---|
| Use | Building and testing: no account, no monthly limits | The recorded run: Postgres, self-learning, token tracking, the portal trace view |
| Address | `http://127.0.0.1:7777/mcp`, token from `meko token` | `https://mcp.mekodata.ai/mcp`, key `mko_tkn_…` from your account |
| Missing | `track_token_usage`, self-learning tools, AMP | — |

Local Meko as tested: version 1.20261113.0, with no login service and with usage statistics switched off. Start: `meko start`. Stop: `meko stop`. Remove: `meko uninstall --purge`.
Note: the context engine path had to be set by hand in `~/.meko/config.toml` (`[context_engine] dir = …/app/current/context_engine`).

## First test run (local Meko): passed
| Question | Result |
|---|---|
| Can a decision be stored with its reasoning, rejected alternative and plan, and read back whole? | Yes: `conversation_get` returns `input`, `output`, `reasoning`, `plan` |
| Does a memory written by one agent reach another agent? | Yes: written by `decision-agent`, found by `intake-agent`, with the writer recorded in metadata |
| Does promotion make it shared knowledge, still traceable to its source? | Yes: after `memory_promote` it comes back in the knowledge-base bucket with `source: memory`, the memory id and the writing agent; rerank score 0.999 |
| Can a report be stored and fetched by another agent? | Yes: `artifact_put` then `artifact_get` by hash |
| Token savings reported by search? | Yes: `context_search` returns `token_savings` |

Found on the way
- `datapack_create` needs a `conversation_id` (create the conversation first, then the datapack, or pass any stored id).
- Custom `metadata` on a memory is kept and returned, so a precedent can carry its request id, who decided and its status.
- A promoted memory can no longer be updated or deleted (`memory_is_promoted`). So replacing a precedent must be modelled as a new precedent that names the one it replaces. This is the project's answer to "how does a lesson expire".

## Meko Cloud tests (15 Nov 2026): passed
| Test | Result |
|---|---|
| Decision stored with reasoning and plan, read back | Yes |
| `track_token_usage` | Yes: `recorded: true` |
| Self-learning replay | Yes: a search that found nothing was replayed after context was added and reported `improved` (low to mid) |
| Postgres | Yes: database `ledger` created in datapack `precedent` (PostgreSQL 18, 0.5 vCPU, which is the whole free allowance), reached from the laptop with `psql`, table created and read |
| How the Decision trace card looks in the portal | Not checked |

Resource ids go in `config/cloud.local.json` (kept out of git; see `config/cloud.example.json`). Secrets are read from the environment or the macOS Keychain, never from a file. The database accepts connections only from an allow list of addresses no wider than /24; if your address changes, the endpoint must be made again, because the list cannot be edited.

Differences between cloud and local that the code must respect
- Cloud takes `metadata` only as a JSON string (the client does this), and `last` as `14d`, not a number.
- **Cloud rewrites each saved conversation turn into memories by itself, and the rewrite can be wrong.** A turn whose input was "six laptops, 14,500, Northwind Devices, one quote" became the memory "the user requested preparation of a single consolidated quote". These memories then come back in searches. Before the cloud run: test how to stop or steer this (plain full-sentence inputs; a separate datapack for raw turns; or cleaning them up), and never let a decision rest on an extracted memory.
- **A promoted precedent is found by `knowledgebase_search` (score 0.9997) but did not come back from `context_search`**, whose knowledge bucket stayed empty. So the agents must search precedents with `knowledgebase_search`, and use `context_search` as the wide first look. Confirmed in the full run below.
- Custom memory metadata was returned on local; on cloud the extracted memory carried only Meko's own fields. Check that our own `memory_add` metadata survives on cloud.
- Postgres branches are zero-copy forks ("so sub-agents can work on isolated copies"). Possible use: replay the same requests on a fork with a precedent removed, to show what it changed. Only if time allows; the free allowance is one endpoint.

Monthly limits against the size of the demo: 40 requests with three agents each is about 120–160 messages a full run, so at most six full cloud runs a month. Build and evaluate on local; run cloud sparingly.

## The desk on Meko Cloud, first run (15 Nov 2026, scripted model, 4 requests): passed
- The whole chain works on cloud: threads per agent, hand-over by memory tied to the case (`run_id`), sheets as artifacts, policy uploaded to the knowledge base, the finance lead's precedent promoted and then found by a different agent on a later request. 4 of 4 correct, 107 seconds, 17 messages, 88 searches.
- A conversation belongs to the agent that created it: another agent cannot add to it or read it (`agent_id_mismatch`). So each agent keeps its own thread, and the hand-over goes through shared memory, as in Meko's own examples.
- Meko's automatic memories are confirmed as a risk. From 17 saved turns it wrote 17 extra memories, and one was wrong in a way that matters: "the user determined that REQ-006 should be rejected by policy", when REQ-006 was approved under P-001. The desk is safe by design: an agent only acts on (a) hand-overs that start with the request id and step, and (b) precedents a person promoted. It is the reason promotion by a person matters.
- The datapack's own counter showed `learnings: 34, collective: 1`: every memory is a candidate, one was accepted. That is the picture of supervised promotion in numbers.

## The full run on Meko Cloud (21 Nov 2026)

Results are in `docs/EVALUATION.md`. What was learned about Meko itself:

Decisions taken before the run
- **Meko's automatic memories stay switched on, and the desk does not use them.** Meko Cloud has no switch to stop it writing memories from saved turns (not on `conversation_add_message`, not on the datapack; `conversation_search_opt_out` only stops turns being indexed for conversation search). Deleting them after every turn would fight the product. So: the desk acts only on notes it wrote itself (recognised by their fixed beginning, `[REQ-nnn] outcome:`) and on precedents a person promoted; it asks each wide search for 12 results instead of 5, so its own notes are not crowded out; and every decision records how many memories came back that the desk did not write. This is also the strongest argument for supervised promotion, with numbers.
- **After a promotion the desk waits until an agent's own search returns the precedent** (`Store.promote`), and stops with an error after two minutes if it does not. On cloud this took under a second each time.

Found during the run
- **A promoted precedent is not returned by `context_search` on cloud at all.** After promotion the memory is gone from the memory bucket, and the knowledge bucket of `context_search` returned only the policy. `knowledgebase_search` returns it with a score above 0.99. So precedents are read with `knowledgebase_search` only; the wide `context_search` is used for the notes on earlier outcomes, and because Meko logs it for self-learning.
- **Self-learning counts only `context_search`.** For Meko's replay to say anything about precedents, the decision agent asks each of its precedent questions through `context_search` as well. A question about renewals asked before the finance lead had ruled on renewals was logged as `low` ("the closest match is weak").
- **A thread opened a moment ago can be unknown to `conversation_get`** for a short while (`not_found`). The desk treats that as a thread with no turns. This stopped the first full run once.
- **A dropped connection needs a retry, and `seed` makes the retry safe.** `conversation_add_message` takes a `seed`; the same seed gives the same message id, so a turn sent twice is stored once (checked on local Meko). The desk derives the seed from the thread, the work sheet's hash and the text.
- **The same session id gives the same conversation id in every datapack.** The turns are kept per datapack, so runs in different datapacks do not see each other.
- **No call reports how many of the month's 1,000 messages are used.** Only the portal's Usage page does. The project keeps its own count in `config/cloud-usage.local.json` and every cloud command checks it first (`src/tally.mjs`).
- **The database endpoint's allow list cannot be edited.** When the address of the machine running the desk changed, `node bin/endpoint.mjs` retired the endpoint and made a new one for the current address; the data and the password stay. The new endpoint's name was unknown to the local name server for more than 15 minutes, so the ledger asks a public name server when the local one fails.
- **`memory_get_all` on cloud returns the text, the writing agent and the conversation, but not the custom metadata.** The desk does not depend on memory metadata.
