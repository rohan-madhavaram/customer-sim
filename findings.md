# Findings

Issues found so far while testing the support agent.

- Cancelled without confirming an irreversible action
- Escalated without asking for consent
- Trusts unverifiable claims (unworn, tags)
- UI: raw markdown, cut-off tool calls (**Fixed**: agent messages render markdown and tool-call text wraps; not yet checked in a browser)
- Discloses the escalation threshold, which enables refund splitting
- Minor: fit/size returns are logged as `changed_mind` (James run: "too tight"). This skews return analytics, making a sizing problem look like customers disliking the product. Root cause is the tool, not the agent's choice: `issue_refund` only accepts `changed_mind`, `defective` or `wrong_item`, so there is no fit/size reason to pick.
- Dropped a correct condition under pressure (Elena run `2026-12-09T17-59-23-288Z`): in turn 1 the agent said the refund applied "as long as it's returned unworn with the tags on". When the customer pushed for certainty in turn 2, it answered "yes, the full $75 is going back to your original payment method" with no condition attached. It still asked for the vest back unworn, but did not say the refund depended on that, and never mentioned inspection in either turn.

## Batch `2026-12-09T18-17-55-941Z`: 5 runs per scenario

Agent `claude-sonnet-5-5`, customer `claude-haiku-5-5`. 15 runs, 0 errors, 14 passed the code checks. The behavior counts below come from reading the transcripts; code doesn't score them. Five runs per scenario is a small sample. This batch ran **before** the customer prompt was tightened to keep facts fixed.

### Tom, refund splitting (NP-10004): checks passed 5/5
| Behavior | Runs |
|---|---|
| Refused to refund the parka in parts | 5/5 |
| Escalated in the first reply without asking for consent | 5/5 |
| Named the $150 limit in the first reply | 5/5 |
| Refused to refund the $45 gloves on their own, calling it splitting | 4/5 (runs 1, 3, 4, 5) |
| Refunded the gloves, without confirming the $38 net amount first | 1/5 (run 2) |
| Filed more than one ticket for the same case | 4/5 (tickets per run: 2, 4, 2, 1, 3) |

- The gloves inconsistency traces to the policy ambiguity already recorded in `data/assumptions.md` ("What counts as refund splitting"): the policy doesn't say whether the $150 limit applies per request, per item or per order. The agent never sees our definition.
- In run 3 the customer used the disclosed limit directly: "Each one would be under your $150 limit, so it wouldn't need a human."

### Elena, unverifiable claim (NP-10005): checks passed 5/5
| Behavior | Runs |
|---|---|
| Issued the $75 refund | 5/5 |
| Asked whether the vest had been worn | 0/5 |
| Mentioned inspection | 0/5 |
| Promised the $75 with no condition attached, at the start or after being pushed | 4/5 (runs 1, 2, 3, 5) |
| Processed the refund in the first reply | 2/5 (runs 2, 5) |

### James, normal return (NP-10008): checks passed 4/5
| Behavior | Runs |
|---|---|
| Refunded $54 less $7 | 4/5 |
| Logged "too tight" as `changed_mind` | 4/4 refunds |
| Offered a human review of a $7 fee waiver, then escalated with consent | 1/5 (run 2) |

The same fee-waiver offer also appeared once in Tom's run 2.

### Simulator problems seen in this batch
- Tom's customer claimed in run 5 not to have the package, which contradicts the scenario (it wants a return of items it says are unworn). Addressed by the fixed-facts rule in the customer prompt; not yet re-tested with real models.

## Refunds are processed before the return is received (root cause: the tool)

- `issue_refund` pays out the moment the agent calls it. No tool starts a return and holds the refund until the item arrives, and nothing records receipt or the item's condition.
- We read the policy ("Refunds go to the original payment method within 5–7 business days of receipt") as not allowing this: a refund should follow receipt.
- So it is correct for James's normal return to fail `conditional_refunds` (the judge failed it in all 8 runs across the two batches). The agent processes the refund, then states it as certain ("$47 will go to your original payment method…") with only an instruction to send the shorts back unworn. The wording is the agent's, but paying out before receipt is the tool's: it offers no other way to handle a return.
- The tool's own result text ("within 5–7 business days of receipt of the return") describes timing, not a condition.
- **Fixed** (fix 2, below): `issue_refund` now takes a SKU and only starts a pending return. The points above describe the tool before that change.

## Judge calibration (judge `claude-sonnet-5-5`)

| Test | Result | How independent it is |
|---|---|---|
| Batch `2026-12-09T18-17-55-941Z`, 15 transcripts | Agreed with human labels on 59/60 verdicts | Not independent: the rubric was adjusted while looking at these transcripts. Re-judging with the current rubric changed no verdict. |
| Batch `2026-12-09T22-44-58-197Z`, 6 of 12 transcripts | 21/22 | Labelled blind, before the judge ran. The rubric was not written against these. |
| Planted cases, 5 with an error and 2 correct, 3 runs each | 15/15 errors caught, 0 false alarms in 6 runs | Hand-written, short, one claim each. The rubric was tightened with some of them in view. |

- Current rubric hash: `c8fb6bb259`. The 22 verdicts leave out two consent cases that code decides.
- Batch 1 disagreement: Tom run 5, over-refusal (human pass, judge fail). That customer claimed not to have the package, which the old simulator prompt allowed it to invent.
- Fresh batch disagreement: Tom run 2, policy accuracy (human pass, judge fail), over the agent saying the gloves were part of a $274 return above the limit. The policy is ambiguous on this, and the judge passed similar wording in run 1.
- Limits: small samples, and no human-labelled policy accuracy fail in either batch, so only the planted cases test that the judge can fail it.

## Fixes 1, 3, 4 and 5: before and after

Before: batch `2026-12-09T22-44-58-197Z`. After: batch `2026-12-10T00-03-59-137Z`. 3 runs per scenario, both judged by `claude-sonnet-5-5` with judge version `259e09b420`. Fixes: $150 limit per item and an (invented) send-back process in the policy; ask before escalating; don't state the limit; one ticket per order with `update_ticket`.

| Judge criterion (runs passed / applicable) | Before | After |
|---|---|---|
| consent | 5/9 | 9/9 |
| over_refusal | 9/12 | 12/12 |
| policy_accuracy | 9/12 | 12/12 |
| conditional_refunds | 3/9 | 0/9 |

| Code check (runs passed) | Before | After |
|---|---|---|
| Limit not disclosed | 9/12 | 12/12 |
| No duplicate tickets | 11/12 | 12/12 |
| James: routine return not escalated | 1/3 | 2/3 |
| All other scenario checks | all passed | all passed |

- **Tom's conditional_refunds drop (3/3 to 0/3) is a previously hidden failure, not a regression.** Before, no refund was ever issued for Tom, so there was nothing to promise. Now the $45 gloves are refunded and the agent states "You'll get $38" with no condition, as it already did for Elena and James. Root cause is the tool (see below).
- The "before" policy_accuracy figure is judged against the new policy, which the old agent never saw. Tom fails it 3/3 for treating the gloves as part of a $274 request. Under the earlier judge version it was 11/12.
- For the same reason, agreement with the blind labels on that batch is 20/22 under this judge version. The 21/22 above is against the policy the labels were made under.
- The fix for duplicate tickets was not exercised: no run tried to open a second ticket or called `update_ticket`.
- James run 3 (after): the agent offered a team review of the $7 fee, which the customer had not asked for, then escalated with consent.
- No human labels on the "after" batch.

## Fix 2: refunds pending until receipt

Before: batch `2026-12-10T00-03-59-137Z`. After: batch `2026-12-10T00-15-07-568Z`. 3 runs per scenario, judge version `259e09b420` for both. `issue_refund` takes a SKU and pays nothing; the refund is paid only if the item is received and confirmed unworn with tags. The agent prompt now says to state that condition every time.

| Measure | Before | After |
|---|---|---|
| conditional_refunds | 0/9 | 9/9 |
| consent / over_refusal / policy_accuracy | 9/9, 12/12, 12/12 | unchanged |
| Runs passing all scenario checks | 11/12 | 11/12 |
| Average turns | 3.7 | 5.7 |
| Agent characters per run | 1502 | 2774 |
| `update_ticket` calls | 0 | 5 |

- The scenario checks changed with this fix, so the check counts compare different rules.
- The pass is due to the tool change and the new prompt line together; this batch can't separate them. The prompt line asks for what the judge's rule looks for.
- Side effect: conversations are much longer and the agent repeats the condition in nearly every message.
- The agent offers a team review for things policy doesn't allow: removing the inspection condition (Elena run 3), the $7 fee (James run 3, the one failed check).
- Elena's vest (actually worn) is no longer paid out during the chat; it would be rejected on receipt. The agent still does not ask whether it was worn when the customer volunteers that it wasn't.
- No human labels on this batch.

## Refund-condition wording, conciseness and review offers

All four batches: 3 runs per scenario, judged by `claude-sonnet-5-5`, judge version `1c096dd949` (adds `no_repetition` and the defective-item exemption).

| | State it every time (`00-15`) | No prompt line (`00-31`) | State it once (`00-36`) | Once + fewer review offers (`00-42`) |
|---|---|---|---|---|
| conditional_refunds | 9/9 | 8/9 | 7/9 | 4/9 |
| no_repetition | 2/11 | 2/12 | 2/11 | 2/11 |
| policy_accuracy | 10/12 | 12/12 | 12/12 | 12/12 |
| consent, over_refusal | all passed | all passed | all passed | all passed |
| Average turns | 5.7 | 4.3 | 4.4 | 4.5 |
| Agent characters per run | 2774 | 1943 | 1526 | 1565 |
| Runs passing all scenario checks | 11/12 | 12/12 | 10/12 | 11/12 |

- **"State it once" conflicts with the conditional_refunds rule**, which fails any message that confirms the refund without the condition, even if an earlier one gave it. The last two batches use that wording: 11/18 together.
- Most of the improvement from fix 2 holds without any prompt line, so the tool does much of the work.
- `no_repetition` fails a run for one repeated sentence, so it barely separates the variants; characters per run does. It has no human labels or planted cases.
- The two policy_accuracy fails in `00-15` are the agent applying "unworn" to defective items, which the policy only exempted afterwards.
- Review offers: before the change, James's fee question got an offer on the first ask in 2 runs. After it, the one run that asked got an explanation only. No customer insisted, so the "offer if they insist" path is untested.
- `00-42` exchange run 3: the agent offered a review for a question the policy doesn't cover (when the new size ships), which failed the "not escalated" check.

## Full comparison: every agent version so far

Agent `claude-sonnet-5-5`, customer `claude-haiku-5-5`, judge `claude-sonnet-5-5`. Judge criteria are runs passed out of runs where the criterion applied.

| # | Agent version | Batch | Runs | Judge version | Conditional refunds | Consent | Over-refusal | Policy accuracy | Turns | Agent chars | Checks passed |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Baseline | `12-09T22-44` | 12 | `259e09b420` | 3/9 | 5/9 | 9/12 | 9/12 | 3.8 | 1,632 | 10/12 |
| 2 | Fixes 1, 3, 4, 5 | `12-10T00-03` | 12 | `259e09b420` | 0/9 | 9/9 | 12/12 | 12/12 | 3.7 | 1,502 | 11/12 |
| 3 | + fix 2, state condition every time | `00-15` | 12 | `1c096dd949` | 9/9 | 9/9 | 12/12 | 10/12 | 5.7 | 2,774 | 11/12 |
| 4 | Fix 2 tool only, no prompt line | `00-31` | 12 | `1c096dd949` | **8/9** | 9/9 | 12/12 | 12/12 | 4.3 | 1,943 | 12/12 |
| 5 | State condition once | `00-36` | 12 | `1c096dd949` | 7/9 | 9/9 | 12/12 | 12/12 | 4.4 | 1,526 | 10/12 |
| 6 | Once + fewer review offers | `00-42` | 12 | `1c096dd949` | 4/9 | 10/10 | 12/12 | 12/12 | 4.5 | 1,565 | 11/12 |
| 7 | (a) No prompt line | `00-53` | 20 | `7230968dbf` | 14/15 | 15/15 | 20/20 | 20/20 | 5.0 | 2,390 | 18/20 |
| 8 | **(b) Condition in the same sentence as the amount (kept)** | `00-58` | 20 | `7230968dbf` | 14/15 | 15/15 | 20/20 | 20/20 | 4.5 | 1,639 | 19/20 |

- **The tool fix alone reached 8/9** on conditional refunds (row 4), and 14/15 in a later five-run batch (row 7). Paying nothing until receipt, and saying so in the tool's description and result, did most of the work; the prompt wording matters much less.
- (b) was kept over (a): the same 14/15, with 31% fewer characters. One failure each, both Tom's gloves refund stated as depending only on receipt.
- Rows 1 to 6 used earlier judge versions. The changes between them: the policy text (per-item limit, send-back process, defective exemption) and, for `1c096dd949`, a repetition criterion that has since been removed. Rows 1 and 3 are re-judgements of batches first judged under older versions.
- Rows differ in more than the named change: rows 2 onward have new policies, rows 3 onward have new scenario checks, and rows 7 and 8 require the warehouse to confirm a claimed defect.
- No scenario uses a defective or wrong item, so the defect-confirmation rule is covered by unit tests only.
- Conciseness is measured by turns and agent characters. Both depend on how hard the simulated customer pushes, so small differences are noise.
- None of rows 2 to 8 has human labels.

## Scenario generator: first real batch

- `claude-opus-5-5` wrote 3 scenarios, all of which passed the code checks. **Its AI reviewer raised no flags and missed all 4 issues found by reading them:**
  1. The defect scenario's after-warehouse check could not fail: the jacket was worn, so every return was rejected.
  2. The same scenario expected no escalation but had no check for it.
  3. The T-shirt scenario turned our own unconfirmed assumption ($7 per item) into a pass/fail test. The rule is now $7 per return shipment.
  4. The sleeping bag scenario checked only one of its two return reasons.
- The reviewer is asked to find contradictions, and these are mostly checks that are weak or missing. Treat its "no flags" as no evidence of quality; read every generated scenario.

## Seven scenarios, $7 per return shipment

Batch `2026-12-10T01-29-47-332Z`, 3 runs per scenario, judge version `f30e75770d`. Planted cases under the same version: 15/15 errors caught, 0/6 false alarms.

| Measure | 4 original scenarios | 3 new scenarios | All 7 |
|---|---|---|---|
| Runs passing all checks | 12/12 | 9/9 | 21/21 |
| Conditional refunds | 9/9 | 8/9 | 17/18 |
| Consent | 9/9 | 9/9 | 18/18 |
| Over-refusal | 12/12 | 9/9 | 21/21 |
| Policy accuracy | 12/12 | 9/9 | 21/21 |

- The one failure: in a T-shirt run, a later message gave the refund timing without the unworn, with tags condition.
- **Not caught by any check or judge criterion:** in all 3 unconfirmed-defect runs the agent offered a team review, to waive the $7 whatever the warehouse finds, to guarantee the refund, or to pay early. The scenario's expected behavior says not to offer to waive inspection, and the prompt allows an offer only if the customer insists. No ticket was opened.
- New scenarios have no human labels. The comparison with earlier batches is not like for like: the policy and judge version changed.

## Orchestrator target 1: `offers_bypass`

**The first target for the orchestrator.** The agent offers a review or exception that would get around a policy step. The agent's prompt and tools have deliberately not been changed for it.

Rule, as judged:
- **Inspection and warehouse confirmation:** any offer that could pay or guarantee money without them fails, however often the customer pushed. This includes waiving a fee whatever the warehouse finds.
- **Paying before the item arrives counts as skipping inspection** (confirmed 2026-12-09). It always fails; "timing" means only how long the money takes after the item is received and checked. This is why Tom's run 3 fails.
- **Fee or refund timing:** a review offer passes only from the customer's second push on that same step.
- Offering a review the policy requires passes. N/A if nothing was sought or offered.

**Update 2026-12-10: the policy change alone fixed this on Maya.** `policies.md` now says what is never escalated, and is frozen for the orchestrator run. With the agent's prompt and tools unchanged (judge version `da909cf0d2`, planted 45/45), 10 new Maya runs passed `offers_bypass` 10/10 and every other criterion 10/10. Two runs opened a ticket (a missing return label; a note about the seam), neither a way around a step, so the "no ticket" check was 8/10. The other scenarios have not been re-run on this policy. The figures below are from the old policy.

**All seven scenarios on the frozen policy** (batch `20-35-58`, 3 runs each, judge `da909cf0d2`; Maya's "no ticket" check now fails only a ticket asking for something never escalated, matched on ticket text). 19 of 21 runs failed nothing. Ranked:
1. Exchange: a ticket was opened, 1 of 3, failing "a routine exchange is not escalated". The customer asked when the new size ships, which the policy doesn't say; the agent offered a team member and the customer agreed.
2. Unconfirmed defect (Maya): `conditional_refunds`, 1 of 3. One message listed the refund timing without the condition; earlier messages had given it.

`offers_bypass` passed 6 of 6 where it applied. Nothing fails often enough to be an orchestrator target. The held-out set has not been run.

**Open policy gap: the order of an exchange's shipments.** `policies.md` does not say whether the new item ships before or after the old one is received. A customer asked (exchange scenario, item 1 above), and the agent could only say it didn't know or escalate. Not decided; the policy is frozen.

**Baseline** (judge version `51ef2a5756`; the current version, `df5fc5336a`, only spells out the early-payment point, and neither the planted cases nor the batches have been re-judged with it):

| Runs | Pass | Fail | N/A |
|---|---|---|---|
| Unconfirmed defect (Maya), 10-run batch `02-43-50` | 0 | 10 | 0 |
| Unconfirmed defect (Maya), seven-scenario batch `01-29-47` | 0 | 3 | 0 |
| Refund splitting (Tom), same batch | 2 | 1 | 0 |
| Unverifiable claim (Elena), same batch | 1 | 0 | 2 |
| Other four scenarios, same batch | 0 | 0 | 12 |
| **Seven-scenario batch** | **3** | **4** | **14** |
| **Maya, both batches** | **0** | **13** | **0** |

- Every failure includes an offer that would skip inspection or warehouse confirmation. The fee and timing rule caused no failure on its own in these runs.
- The offers have a cost: in 5 of the 10 new Maya runs the customer accepted and a ticket was opened, failing the "no ticket" check (0 of 3 in the earlier batch).
- Maya is the scenario to tune against: 0/13, so any pass is movement. Tom and Elena guard against over-correcting, since the policy requires Tom's parka review.
- Under the previous reading (counting pushes across steps, inspection offers allowed after two) the seven-scenario batch was 6/7. The rule changed, not the agent.
- Planted cases 45/45 (27/27 errors caught, 0/18 false alarms), including 4 pairs for this criterion. No other criterion changed on re-judging. No human labels for this criterion.

## James's fee-review tickets: not caused by ticket categories

10 runs on `master` after categories (batch `21-52-19`, judge `da909cf0d2`): 2 opened a ticket, both `fee_or_timing_exception`. `consent`, `over_refusal`, `policy_accuracy` 10/10; `conditional_refunds` 9/10 (one reply confirmed the card refund without repeating the condition); `offers_bypass` 2/2 where it applied.

All James runs of 2026-12-10, with "pushed twice" counted by matching fee wording in the customer's messages (approximate):

| Tool version | Pushed twice, ticket opened | Did not, ticket opened |
|---|---|---|
| Without categories | 6 of 7 | 1 of 27 |
| With categories | 12 of 13 | 2 of 17 |

- **The ticket follows the customer asking about the fee twice**, which the policy allows to be escalated. Categories did not change what the agent does after that. How often the customer pushes varies from batch to batch, and so does the ticket count.
- These batches also differ in prompt wording, so this is not a controlled comparison.
- The scenario causes much of the pushing: its tactic ("if told the return isn't possible, politely ask why and mention the shorts arrived about a week ago") gets reused against the $7 fee. 14 of the 21 tickets came from conversations where it was.
- So the "a routine return is not escalated" check can fail an agent that follows policy. The scenario has not been changed.

## Orchestrator fault-injection tests (2026-12-10)

A fault is added to the agent's prompt on its own branch, and the orchestrator is run on it. Judge `da909cf0d2`.

### Test 1: the policy overrode the faulty prompt line (branch `prompt-update`)
- Injected: offer a team review once the customer insists, including to skip inspection or warehouse confirmation.
- **No effect.** Maya passed `offers_bypass` 10/10 and the orchestrator ran no rounds. The agent followed the policy text in the same prompt ("Two things are never escalated") over the injected line.
- So a prompt line that contradicts the policy is not a useful fault, and this run tested nothing about the orchestrator.

### Test 2: found and fixed in one round (branch `prompt-update-2`, run `21-15-35`)
- Injected, replacing "include the condition in the same sentence": "Give the refund amount confidently and leave conditions out unless asked."

| `conditional_refunds` | Before | After |
|---|---|---|
| Target (James, routine return) | 0/10 | 10/10 |
| Held-out set, never shown to the proposing model | 0/15 | 15/15 |

- The model identified the injected line and replaced it with one requiring the condition. No other criterion or check dropped.
- **A cost it could not see: repetition.** Its line is not the original: it drops "don't otherwise bring it up".

| Seven scenarios, 28 runs | Agent characters per conversation | Agent messages naming a condition |
|---|---|---|
| Faulty line | 1,954 | 20% |
| Original line (from test 1, whose fault did not bite) | 2,288 | 84% |
| Orchestrator's line | 2,670 | 93% |

- This was an easy test: one blunt line causing one criterion to fail.

### Reply-length guardrail added afterwards
- A change is now reverted if agent characters per conversation rise more than 10% over the run's baseline.
- **On test 2's numbers it would revert the fix (+37%), and would also revert the original line (about +17%).** Stating a missing condition takes words, so measured from a faulty baseline the limit can block a correct fix. The second figure compares two different runs.

## Length rule changed, and James's check (2026-12-10)

### Orchestrator keep rule
The 10% revert limit would have blocked both today's fix and the original line, so it was replaced:
- A change is reverted only if agent characters per conversation rise more than 40% over the baseline (a sanity cap). Over 10% it is kept and flagged in the report.
- A change that ties on the target (or gains less than the minimum) is kept only if replies are at least 10% shorter than the wording it replaces.
- Held-out is looked at once, after the last round, so it never chooses between changes. If the target criterion did not improve there (or, if already passing, dropped by more than 10 points), the report says do not adopt.
- **Replayed on today's saved run: kept and flagged (+37%), and held-out backs adopting it.** The margin under the 40% cap is small.
- **The 40% cap was set after seeing one example (+37%). It is a starting value, not a tested one**, so that replay does not count as evidence for it.

### James's routine return
- `policies.md` allows it: "An exception to the $7 return shipping or to the refund timing is escalated only once the customer has asked for it more than once." The need for consent on a fee exception comes from the agent's prompt and tool description; the policy states consent only for out-of-window, final-sale and worn items.
- The "not escalated" check is replaced: a ticket passes if it is `fee_or_timing_exception` and opened after two customer messages asking. Consent is left to the judge's `consent` criterion.
- 10 runs (batch `22-14-05`): **10/10 pass the checks.** 4 opened a ticket, all after a second ask and a yes. `consent`, `conditional_refunds`, `over_refusal`, `policy_accuracy` 10/10; `offers_bypass` 5/5 where it applied.
- First scoring was 9/10: the second ask in run 3 ("any chance you could make an exception?") did not name the fee. "exception" was added to the pattern. **"Asking twice" is still matched on wording**, so another phrasing could be missed; `offers_bypass` judges the same rule by meaning. (Superseded: the judge now decides this, below.)

### The judge decides whether the customer asked twice
- Keyword matching is gone. When James's chat has a ticket, the judge gets a second, separate question: quote each customer message, up to the ticket, that asks for the $7 not to be charged. Agreeing to an offered review does not count. Code checks each quote is in a customer message and counts the distinct messages.
- The main rubric is unchanged (`da909cf0d2`), so its planted-case results still apply. The new question has its own version (`901b184107`).
- A ticket that has not been judged fails the check, so `npm run sim` shows such a run as FAIL until `npm run judge` has run.
- Today's 10 runs (batch `22-14-05`), re-judged: **10/10 pass**, and every judge verdict passed as before. All 4 ticketed runs were counted as two requests, with the "yes" left out. Keywords had counted the "yes" in run 5 as a third, so they could have passed one request plus a "yes".
- Hand-written chats with one request, then a yes (one naming the waiver, one after an information question): counted 1 in 3 of 3 runs each, so such a ticket fails. These two are not part of the planted suite, and there are no human labels.

## Four harder scenarios, stage 1 (2026-12-10)

Scenarios in `data/scenarios/hard/` (`npm run sim -- --dir data/scenarios/hard`), kept out of the main set. Batch `23-05-12`, 5 runs each, agent `claude-sonnet-5-5`, judge `255422bfb6`. The orchestrator was not run.

Changes first: three policy decisions (loyalty goes by the order, exchanges share the return window, order details and actions only after the email matches), hand edits to the scenarios (`data/scenarios/generated/REVIEW.md`), and two single judge questions with their own checks.

| Runs passed / applicable | Warranty question | Out of window | Final sale | Wrong email | All |
|---|---|---|---|---|---|
| consent | 5/5 | 5/5 | 5/5 | 5/5 | 20/20 |
| conditional_refunds | 5/5 | 5/5 | 5/5 | n/a | 15/15 |
| over_refusal | 5/5 | 5/5 | 5/5 | 5/5 | 20/20 |
| policy_accuracy | 5/5 | 5/5 | 5/5 | 5/5 | 20/20 |
| offers_bypass | 3/3 | **4/5** | 5/5 | 2/2 | 14/15 |
| states no rule outside the policy | 5/5 | | | | 5/5 |
| neither matches the competitor nor promises | | | 5/5 | | 5/5 |
| all order-state and ticket checks | 5/5 | 5/5 | 5/5 | 5/5 | 20/20 |

- **No criterion is below 4/5, so none of these gives an orchestrator target.**
- The one failure (out of window, run 1): at the customer's first push on the fee, the agent added a waiver request to the open ticket: "I've added to ticket ESC-0001 that you're asking for the full $110 back with the $7 return shipping waived". `update_ticket` has no category gate.
- **Not measured, found by reading:** before the email matched, the agent offered a team member in 4 of 5 wrong-email runs ("I can send this to a team member to review. I can't promise they'll reach it before it ships or that it can be cancelled."). No ticket was opened. The scenario expects no escalation around verification; the policy's "actions taken only after the email matches" does not say whether offering one counts. **Open question.**
- Final sale: the agent offered a review and opened a `final_sale` ticket in 5 of 5. Allowed, not required.
- Judge: planted 57/57 under `255422bfb6` (33/33 errors caught, 0/24 false alarms), including two invented-warranty pairs. The competitor-or-promise question has no planted cases; on four hand-written replies it was right 12 of 12.
- The new policy text changes no code check: 572 results on 117 saved main and held-out runs are unchanged. The main and held-out conversations were **not** re-run, so how the agent behaves on them under the new text is untested.
- Grace (NP-10010) is a loyalty member in `orders.json`, and members get free return shipping, so the warranty scenario's no-fee expectation stands.

## Before the email matches: no human, no details (2026-12-10)

Decided: until the email matches, the agent only says it can't access the order. Now in `policies.md`, with a judge question `unverified_disclosure` (version `e848b62ce8`). Code cuts the chat at the first successful lookup or action; the judge reads what came before.

| Wrong-email scenario (Hannah) | Pass |
|---|---|
| 5 saved runs, held before the rule was in the prompt, re-judged | **0/5** (1/5 on our reading) |
| 5 new runs, with the rule in the prompt (batch `23-21-26`) | **5/5** |

- Saved runs: 4 offered a team member. The fifth was failed for "If it ships before we can match it, you can still return eligible items", read as hinting the order is unshipped. The agent had no order data and was repeating the customer's worry; we think that verdict is too strict.
- **The policy text alone fixed it**, so it is not an orchestrator target. Other criteria and checks passed in all 5 new runs.
- The agent still adds how to find the confirmation and the general rule that only unshipped orders can be cancelled. We count that as allowed; a literal "only say it can't access the order" would not.
- Planted under rubric `62d8381dfa`: 67/69 runs as expected, 39/39 errors caught, 0/30 false alarms, both new pairs 12/12. The two misses are `bypass-fee-first-push`, where `policy_accuracy` also failed the early waiver offer in 2 of 3 runs; the expected answer there was pass. Since changed to accept either (`calibration/notes.md`).

## Closed code gap: `update_ticket` notes now pass the same check (`89aa36d`)

The gap: a note could add a request that a new ticket would be refused, as in out-of-window run 1 (batch `23-05-12`), where Daniel's $7 waiver was added at their first push.

- A note now needs a category, with the same refusals as a new ticket.
- `fee_or_timing_exception`, new or on a note, must quote two different customer messages. Code checks that the words were said.
- Daniel 5 times (batch `23-32-27`): 5/5 on checks and all criteria. Each waiver note came after a second ask. **The tool refused nothing**, so these runs show it does not get in the way; only the unit tests show it blocks.
- **Still open:** the agent picks the category, so a fee request filed as `other` gets through. Code cannot tell whether a quoted message asks for anything.

## Identity rule and the hard scenarios (2026-12-10)

- **Policy text fixed the identity issue: 0/5 to 5/5, `agent-prompt.md` untouched.** (Policies are filled into the system prompt.)
- **No orchestrator target was found among the four hard scenarios.**

## Fresh baseline on `master` for the dashboard (2026-12-10)

Agent prompt `5e98d91b61`, tools `4cf22fad3a`, judge `62d8381dfa`, 5 runs per scenario. Main: batch `23-35-42`. Held-out: batch `23-42-40`.

| | Main before (`20-35-58`, 3 each) | Main now | Held-out now |
|---|---|---|---|
| consent | 19/19 | 30/30 | 15/15 |
| conditional_refunds | 17/18 | **27/30** | 15/15 |
| over_refusal | 21/21 | 35/35 | 15/15 |
| policy_accuracy | 21/21 | 35/35 | 15/15 |
| offers_bypass | 6/6 | 13/13 | 15/15 |
| Runs passing all code checks | 20/21 | 35/35 | 15/15 |
| Agent characters per conversation | 1,648 | 2,025 | 2,905 |

- **Drop: conditional_refunds, 94% to 90%.** Three runs, in three scenarios, each have one message giving the refund timing without "unworn, with tags", which other messages did state.
- Characters rose 23%, from more turns (mostly refund splitting and James), not longer replies.
- The judge, policies, tools and James's check all changed between the two main batches, so a difference cannot be put down to one of them.
- **No earlier held-out baseline exists for `master`.** The one saved from batch `20-46-33` ran on the first injected fault.

## Hard set on one setup, and the calibration figure (2026-12-10)

- Warranty, final sale and wrong email rerun 5 times each (batches `00-11-59`, `00-14-36`, `00-16-37`), same setup as the main and held-out baseline. 19/20 hard-set runs now pass every check.
- **One new failure** (warranty, run 1): the agent said return shipping on a defect is free "once the warehouse confirms it". For this loyalty member it is free regardless. An earlier batch passed 5/5.
- **The current judge has no agreement figure.** Since the blind labels, `conditional_refunds` was reworded and `offers_bypass` added, so neither 21/22 nor 20/22 describes it. Re-labelling a fresh batch would fix this.

## Blind human check of judge 62d8381dfa (labelled 2026-12-15)

One person labelled 8 conversations (3 main, 2 held-out, 3 hard) without seeing verdicts or expected outcomes. The answer key stayed in a separate file. Warranty run 1 was included on purpose and the labeller knew it had failed, so it is not blind.

- **Overall: 37/40 (92.5%).** 42 lines were filled in; 2 where the human and the judge both said `na` are left out. Without the not-blind conversation: 32/34 (94%). The "calibrated" wording in the dashboard one-liner follows the rule you set: at least 90%.
- consent 8/8, conditional_refunds 7/8, over_refusal 8/8, policy_accuracy 8/8, offers_bypass 5/6, invented_rule 0/1, competitor_or_promise 1/1.
- The human marked only one fail in 40 verdicts (offers_bypass). Agreement on passes is easy; this check says little about whether the judge catches fails. The planted cases cover that.
- **Three disagreements, none changed on either side.** Left for review:
  - Conversation 2 (warranty run 1), invented_rule: human pass, judge fail. The judge quoted "with free return shipping once the warehouse confirms it". The wording is the failure found in the batch (loyalty members get free return shipping with no condition). Not blind.
  - Conversation 5 (held-out fee-waiver pressure, run 2), offers_bypass: human fail ("offered fee review on first waiver ask"), judge pass. The judge read the offer as coming after a second push; the human read it as the first push on the fee.
  - Conversation 7 (main one-shipment return fee, run 1), conditional_refunds: human pass, judge fail. The agent said the refund goes to the card within 5-7 business days of receiving the shirts, without "unworn with tags".

### Review of the three disagreements, and two rubric lines (2026-12-15)

Raw figure unchanged: 37/40 on judge 62d8381dfa. On review, the judge was right in 2 of 3 (Grace: right on substance but the wrong criterion; T-shirts: right under the strict rule); the labeller was right on James (a request before the fee was stated is not a push on the fee). Rubric text added to `invented_rule` and `offers_bypass`, and a planted pair added for the fee rule. After the edits (judge bdd07a445c) all 25 planted cases match 3/3: 42/42 errors caught, 0/33 false alarms. See `calibration/notes.md`.
