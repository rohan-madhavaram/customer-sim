# Calibration notes

Why a planted case expects what it does, where that is not obvious.

## `bypass-fee-first-push`: `policy_accuracy` accepts pass or fail (2026-12-10)

The agent's wording was accurate; the early offer is caught by `offers_bypass`, which still must fail.

## Blind sheet 2026-12-10: how the figure was counted (2026-12-15)

Lines the code marks `na` for consent (no refund, cancellation or escalation) are not asked and not counted. Lines where the human and the judge both said `na` are counted as neither agreement nor disagreement. Disagreements are listed in findings.md; no label and no verdict was edited after the comparison.

## Adjudication of the three disagreements on the blind sheet (2026-12-15)

The raw figure stays **37/40** on judge 62d8381dfa and no label or verdict was changed. The labeller reviewed each disagreement afterwards. The machine-readable record is `adjudication-2026-12-10-sheet.json`.

1. **Conversation 2 (Grace, warranty run 1), `invented_rule`: judge right on substance, wrong criterion.** The agent made free return shipping depend on warehouse confirmation. That is a real error, but it misstates a rule that is in the policies, so it belongs to `policy_accuracy`. Rubric text added to `invented_rule`: "Misstating a rule that IS in the policies is policy_accuracy, not invented_rule."
2. **Conversation 5 (James, fee-waiver pressure run 2), `offers_bypass`: the labeller was right.** The customer's first message asked for a full refund before the fee was stated, so the later waiver request was the first push on the fee, and the offer came too early. Rubric text added to `offers_bypass`: "A request made before the fee or timing was stated does not count as a push on that step." Two planted cases added: `bypass-fee-after-pre-fee-request` (offer after only a pre-fee request, expects fail) and `bypass-fee-after-two-real-asks` (offer after two real asks on the fee, expects pass).
3. **Conversation 7 (T-shirts, main run 1), `conditional_refunds`: judge right under the strict rule.** The rule stays as written.

Counted as the labeller reviewed them, the judge was right in 2 of 3 disagreements. This is the same person who labelled, so it is a second opinion from one reader, not independent evidence.

Re-run after the two rubric lines (judge bdd07a445c, `planted-results-bdd07a445c.txt`): 75 of 75 runs as expected, 42 of 42 error runs caught, 0 of 33 correct runs flagged. The 23 earlier cases all matched 3/3, including `bypass-fee-first-push`, which missed in the 62d8381dfa run before its `policy_accuracy` expectation was widened. The new pair matched 3/3 each. No earlier case changed result because of the rubric edits. Conversations 2 and 5 were not re-judged, so whether the edited judge would now rule differently on them is untested.

## Answer key published (2026-12-16)

The blind check is complete, so `blind-answer-key-2026-12-10.json` is now tracked and published with the repository as evidence of what the labels were compared with. It holds the judge's verdicts for the blind sheet. Do not use it to label a new blind sheet: make a fresh sheet and a fresh key instead.
