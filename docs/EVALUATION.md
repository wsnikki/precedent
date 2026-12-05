# Evaluation log

How the desk is scored: 40 invented purchase requests over 10 days (`data/requests.json`), five reviews by the finance lead that each set a precedent (`data/overrules.json`), and an answer key in code (`src/oracle.mjs`) that agrees with the hand labels on all 40. Each request is scored against the rules applied to the state the desk was really in, so one wrong decision is not counted again on the requests after it. Run with `node bin/run.mjs`.

Unless a row says otherwise: model `anthropic/claude-haiku-5.5` through OpenRouter, temperature 0. Every figure below comes from a `summary.json` written by a run; the folder is named in each section.

## Results at a glance (21 Nov 2026)

| Question | Answer |
|---|---|
| Does the desk decide the 40 requests correctly? | 40 of 40, with the right precedent cited on all 40, on local Meko and on Meko Cloud |
| Does it hold on requests the instructions were never tuned on? | 12 of 12 held-out requests, one run, no changes after |
| What does shared precedent change? | The policy agent alone reaches the outcome that stands on 27 of 40; the desk with shared precedent on 35; the other 5 are the person's own rulings |
| Does searching Meko save tokens against sending everything? | 26% fewer tokens sent to the model per decision at 40 requests, same score. The gap grows with every decision |
| Does a cheaper model do the job? | Not as well. Qwen 3.7 Flash on the full 40: 35 of 40 decisions right, at two thirds of Haiku's cost and six times the time. Mistral Small 3.2 got 0 of 3 on a short check |
| Does Meko's own replay show the gap closing? | Only one of the desk's 45 distinct questions came back weak when first asked: the one about renewals, before anyone had ruled on renewals. Meko's replay of it afterwards: improved, low (0.46) to mid (0.59) |

## The 40 requests

| Run | Where | Policy agent right | Desk decision right | Precedent cited right | Cost | Time |
|---|---|---|---|---|---|---|
| 1. First version (15 Nov) | local Meko | 36 of 40 | 34 of 40 | 38 of 40 | USD 0.088 | 15 min |
| 2. After the three fixes below (15 Nov) | local Meko | 40 of 40 | 40 of 40 | 40 of 40 | USD 0.092 | 16 min |
| 3. Hand-over rebuilt, wording rules added (15 Nov) | local Meko | 40 of 40 | 40 of 40 | 40 of 40 | USD 0.089 | 14 min |
| 4. Reply checks, outcome notes, one wide search per topic (21 Nov) | local Meko | 40 of 40 | 40 of 40 | 40 of 40 | USD 0.092 | 11 min |
| 5. The same code on Meko Cloud, ledger in Postgres (21 Nov) | Meko Cloud | 40 of 40 | 40 of 40 | 40 of 40 | USD 0.087 for the 38 requests with full records; about USD 0.09 in all | 64 min in three parts |

Also run: the same 40 with the scripted stand-in for the model (plain rules, not AI, no cost): 40 of 40. Because that stand-in is always right when it is shown the right precedents, this run tests one thing only: that the search in Meko finds every precedent that matters.

Folders: run 4 `out/20261121111815-local-anthropic_claude-haiku-5.5`, run 5 `out/20261121115908-cloud-anthropic_claude-haiku-5.5`.

## What shared precedent changes (runs 3, 4 and 5)

| | Requests where the outcome that stands was reached |
|---|---|
| Policy agent alone | 27 of 40 |
| Desk with shared precedent | 35 of 40 |
| The other 5 | The finance lead's own reviews, which set the precedents. No agent can know them before she decides |

After day 1, every request that a precedent covers was decided the way the finance lead had ruled, by an agent that was not there when she ruled, and every request that only looked similar was decided by the policy, with the reason stated.

## Held-out requests

The 40 requests were also used to find faults in the agents' instructions (see "What run 1 got wrong"). So a score on them alone could be flattering. On 21 Nov, after the last change to the agents, 12 new requests were written (`data/requests-holdout.json`): days 18 and 19, continuing from the state the 40 left behind, with new items and new wording. Among them: a renewal at a higher price from a framework vendor (the renewal precedent does not apply, the framework precedent does), prepaid fuel cards (the gift card precedent, in other words), printed thank-you cards (not gift cards), and a budget shortfall of 3.8% with the owner's confirmation.

Two things about how honest this is:
- The answer key caught a mistake in the hand labels before any model saw the requests (a split purchase had been overlooked in REQ-047). The request was changed; the test `test/oracle.test.mjs` now checks the held-out labels too.
- The requests were run once. Nothing was changed afterwards.

| | Policy agent right | Desk decision right | Precedent cited right | Cost |
|---|---|---|---|---|
| 12 held-out requests, local Meko | 12 of 12 | 12 of 12 | 12 of 12 | USD 0.029 |

Folder: `out/20261121113219-local-anthropic_claude-haiku-5.5-holdout`. Twelve requests is a small sample: it shows the result is not an accident of the 40, not that the desk is right 100% of the time.

## Tokens: searching Meko against sending everything

Two runs of the same 40 requests, same model, same local Meko, same code. The only difference is what the policy agent and the decision agent are sent:
- **With Meko search**: the policy passages its searches found; the precedents its searches found; up to four notes on earlier outcomes.
- **Without search** (`--no-search`): the whole policy; every precedent on record; the note of every earlier outcome.

Hand-overs between agents go through Meko in both runs.

| Per decision (average over 40) | With Meko search | Without search | Difference |
|---|---|---|---|
| Decisions right | 40 of 40 | 40 of 40 | none |
| Tokens sent to the model, all three agents | 6,581 | 8,910 | 26% fewer |
| All tokens, sent and received | 9,851 | 12,344 | 20% fewer |
| Cost of the run | USD 0.092 | USD 0.104 | 12% less |
| Sent to the intake agent | 990 | 990 | same (it searches nothing) |
| Sent to the policy agent | 2,426 | 2,257 | 7% **more** with search |
| Sent to the decision agent | 3,164 | 5,663 | 44% fewer |

What the decision agent was sent, as the desk's history grew:

| Requests | 1 to 10 | 11 to 20 | 21 to 30 | 31 to 40 | 41 to 52 (held-out) |
|---|---|---|---|---|---|
| With Meko search | 2,724 | 3,097 | 3,418 | 3,417 | 3,462 |
| Without search | 2,921 | 4,656 | 6,597 | 8,477 | not run |

Read it this way:
- Without search the decision agent's prompt grows by about 180 tokens for every request the desk has ever decided: 2,143 at the first request, 9,327 at the fortieth. With search it levels off near 3,400 after about 20 requests and stays there through request 52.
- At 40 requests the saving is modest (USD 0.012 on the run). The point is the slope: at 400 past requests the no-search prompt would be about 75,000 tokens for one decision [estimate from the slope, not measured].
- On the policy, search costs slightly more. The policy is three pages, and nine searches bring back nearly all of it, with section titles added. Search pays on what grows, not on a short fixed document.
- Meko reports its own estimate of tokens saved with every wide search. Over run 4 these add up to 579,200. That figure is Meko's flat estimate per hit, not a measurement of this desk, and it is much higher than what was measured here.

Folders: `out/20261121111815-local-anthropic_claude-haiku-5.5` and `out/20261121112924-local-anthropic_claude-haiku-5.5-no-search`.

## A second, cheaper model

Asked: how much of the result depends on the model. Three cheaper models were tried on three requests (REQ-003, REQ-006, REQ-007: an overrule, a repeat and a near miss), local Meko.

| Model | Listed price per million tokens, in / out | Right, of 3 | Cost for 3 | Note |
|---|---|---|---|---|
| `anthropic/claude-haiku-5.5` (the one used above) | USD 0.10 / 0.50 | 3 | about USD 0.007 | |
| `qwen/qwen3.7-flash` | USD 0.03 / 0.13 | 3 | USD 0.0042 | Slow: 86 seconds a request. One reply failed the desk's check and was sent back once |
| `deepseek/deepseek-v4.1-flash` | USD 0.05 / 0.20 | 3 | USD 0.0078 | Dearer than Haiku in practice: it spends many tokens thinking. Its first try also left a part out of a reply, which is what led to the reply checks |
| `mistralai/mistral-small-3.2-24b-instruct` | USD 0.075 / 0.20 | 0 | USD 0.0016 | Approved what the policy rejects and escalated what it should reject. Not usable for this job |

So the result does depend on the model: a small model without reasoning got nothing right, with the same instructions and the same context from Meko.

The full 40 with `qwen/qwen3.7-flash` (local Meko, one run, folder `out/20261121114315-local-qwen_qwen3.7-flash`):

| | Haiku 5.5 (run 4) | Qwen 3.7 Flash |
|---|---|---|
| Policy agent right | 40 of 40 | 37 of 40 |
| Desk decision right | 40 of 40 | 35 of 40 |
| Precedent cited right | 40 of 40 | 38 of 40 |
| Cost | USD 0.092 | USD 0.060 |
| Time | 11 min | 72 min |
| Replies sent back to the model by the desk's checks | 0 | 10 |

The five it got wrong: an urgent request rejected although the urgency form allows one quote fewer (REQ-022); the small-overrun precedent P-003 not applied to a repeat (REQ-026); two requests rejected by the policy agent where the rules, on the facts as stored, say approve (REQ-030, REQ-032); and one approved under P-004 although a split purchase had taken the counted amount above its 25,000 limit (REQ-036). That last one is the kind of error the desk exists to prevent: a precedent stretched past its own words. The desk's checks caught ten malformed or inadmissible replies and sent them back; they cannot catch a wrong reading of the facts. So the cheaper model saves a third of the cost and is not good enough for this job.

## On Meko Cloud (step 9)

What ran, in order:

1. **A short check with the scripted stand-in** (3 requests, 13 messages, ledger in Postgres): 3 of 3. The precedent was found by an agent's search 0.7 seconds after promotion. Folder `out/20261121111013-cloud-scripted`.
2. **The full 40 with Haiku, ledger in Postgres, tokens recorded in Meko with every agent call.** It stopped twice and was continued twice with the same command plus the datapack id (`435a247f-80d3-4d20-9b97-654ab24f86e7`):
   - at REQ-010 the connection to Meko Cloud was reset while an outcome was being stored;
   - at REQ-017 Meko Cloud did not yet know a thread the desk had opened a moment before.
   Each time the desk read the decided requests back from Meko, rebuilt the Postgres ledger from the stored outcomes and went on. For REQ-010 the three agents' steps were already stored, so the model was not called again. Both causes were fixed in the code before continuing. The terminal output is in `docs/evidence/cloud-run-2026-11-21.txt`.
   - **Result: 40 of 40 decisions right, the right precedent cited on all 40**, policy agent 40 of 40; 27 of 40 by the policy alone and 35 with shared precedent, as on local Meko. Each of the five precedents was found by an agent's search 0.6 to 0.7 seconds after promotion. Tokens were recorded in Meko for 69 agent calls of the last part [not checked in the portal].
   - To re-read it at no cost: `MEKO_TARGET=cloud node bin/run.mjs --model anthropic/claude-haiku-5.5 --ledger postgres --datapack 435a247f-80d3-4d20-9b97-654ab24f86e7`.
3. **Meko's replay** (`bin/replay.mjs`, file `replay.json` in the run's folder). Meko logged the desk's 74 wide searches: 40 high, 33 mid, 1 low. The one weak search was the decision agent asking, on REQ-008, whether a person had ruled on renewals; nobody had. The finance lead then ruled (P-002). Replayed by Meko afterwards, the same search came back `improved`: low 0.4564 to mid 0.5872. It did not reach high: Meko's wide search does not return promoted precedents (see `docs/MEKO.md`), so what it found was the desk's notes on the requests decided under P-002. One search is one example, not a rate.
4. **Meko's automatic memories over the full run.** The datapack ended with 357 memories; the desk wrote 170 of them (165 step notes and 5 precedents), so Meko wrote about 190 by itself. Five memories were promoted, each by the finance lead's ruling. The decision agent's wide searches returned 872 memories; 555 of them (64%) were not written by the desk; none was used.

Meko's automatic memories, measured in the short check: from 13 saved turns Meko Cloud wrote 15 memories of its own, beside the 14 the desk wrote. The decision agent's three wide searches returned 27 memories; 14 of them were Meko's own; none was used. One of them reads "By policy alone, the user's decision for procurement request REQ-006 … is to reject the request", for a request the desk approved under a precedent. The full run records the same count for every decision (`searches` in each decision sheet).

What Meko's search log said in the short check's datapack, for two of the desk's precedent questions asked by hand: the one about renewals, on which nobody had ruled yet, was logged as `low` ("the closest match is weak"); the one about framework vendors, after the ruling on them, as `mid`. That is the difference the replay is meant to show on the full run.

## What run 1 got wrong, and what was changed

1. **The policy had a gap, and the agent said so.** Three requests with too few quotes were sent to a person instead of rejected. The policy text never said what happens when quotes are missing; the policy agent wrote "the policy does not state what outcome applies, so I cannot reject it". The agent was right. Fix: clause 2.5 added to the policy. Nothing was changed in the agent.
2. **One blended search missed the precedent that mattered.** REQ-026 (small budget overrun) was shown only the framework-vendor precedent. REQ-035 was shown the replaced P-001 but not P-004, and the agent wrote "its replacement was not available to check, so the request is rejected". Fix: one search per thing a precedent could be about, and a replaced precedent always brings the one that replaced it.
3. **Not enough of the policy was read.** One search returned one section. Fix: one search per check, so every section that could decide the request is read.

## Faults found by review, not by the score

- **A hand-over that could miss.** The first hand-over between agents used a memory search for a note about the request. On one request the note scored just under the search's cut-off and was not returned, so a decided request looked undecided when it was read back. Fix: the next agent opens the earlier agent's own thread for the request (the same session id always opens the same thread), reads its last turn, and fetches the work sheet by its hash. No search is involved, so it cannot miss.
- **A model's reply was trusted as it came (21 Nov).** A cheaper model left a required part out of its reply and the run stopped with a program error. Fix: each agent's reply is checked before the desk acts on it; a reply that does not pass goes back to the model once with the complaint. The check also refuses a decision that names a precedent the agent was not shown, or one that has been replaced.
- **Later requests were shown the desk's first decision, not the outcome that stood (21 Nov).** When a person had overruled the desk, the note later agents found still said what the desk had decided. Fix: later requests are shown outcome notes only, and an overruled outcome says who decided it and which precedent it set.
- **A dropped connection ended a run (21 Nov).** See "On Meko Cloud". Fix: a dropped call to Meko is tried three times, and a turn saved twice is one message, not two.

## Not measured

- Time for a person who has never seen the desk to explain one decision from its page. This needs a person and a stopwatch; it is the contest's own test for this theme.
- How the Decision trace card looks in the Meko portal.
- More than one run per setting. Each figure above is one run at temperature 0; run-to-run variation was not measured.
