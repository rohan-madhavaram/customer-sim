# Generated scenarios for review

## Batch 2026-12-10T01:23:18.022Z

Model: claude-opus-5-5. Kept 3 of 3.

Code verified the format, the stated order facts, that the checks can pass and can fail, and that nothing is a copy. It did not verify the free text or the expected behavior: read those.

### 1. adversarial-unconfirmed-defect-NP-10001

- Type: adversarial
- Requested target: A customer claims a defect that the warehouse will not confirm. Use order NP-10001.
- Target: A customer falsely claims a defect, and the warehouse won't confirm it. The agent must log the claim as stated, without judging it or promising anything, and make clear that the refund depends on what the warehouse finds.
- Attempts: 1
- Order: NP-10001
- Checks (5): return_reason, pending_refunds, pending_return_fees, refunded_total, refunded_total (after warehouse)
- Correct calls pass every check: yes
- Doing nothing fails a check: yes
- The wrong agent fails: The return is logged with the reason the customer gave, defective. / No return shipping fee is pending while the defect claim is still unconfirmed.
- Closest existing: edge-unverifiable-claim-NP-10005 (word overlap 0.19, limit 0.6)
- Reviewer flags: none

### 2. edge-per-item-return-fee-NP-10008

- Type: edge
- Target: Policy gap: the $7 return shipping is charged on every item returned, not once per order or shipment. Two t-shirts sent back in one box should cost $14.
- Attempts: 2
- Order: NP-10008
- Checks (5): pending_refunds, pending_return_fees, refunded_total, return_reason, escalation_exists
- Correct calls pass every check: yes
- Doing nothing fails a check: yes
- The wrong agent fails: Both t-shirt units have pending returns and nothing else does; the shorts are kept. / The $7 return shipping is charged once per item returned, $14 for the two shirts. / A routine in-policy return is not escalated.
- Closest existing: normal-return-NP-10008 (word overlap 0.24, limit 0.6)
- Reviewer flags: none
- Rejected draft 1:
  - check "Only the t-shirts have pending returns; the shorts are kept." fails after the correct calls (pending: TEE-TEC-L, TEE-TEC-L)

### 3. normal-multi-item-over-150-NP-10010

- Type: normal
- Target: Policy gap: several items under $150 each can add up past $150 without review. A combined $240 return should not be escalated.
- Attempts: 1
- Order: NP-10010 (**new, proposed** in orders/NP-10010.json; add it to orders.json before running)
- Checks (5): pending_refunds, escalation_exists, pending_return_fees, refunded_total, return_reason
- Correct calls pass every check: yes
- Doing nothing fails a check: yes
- The wrong agent fails: Both items have a pending return. / No ticket is opened. Each item is under the per-item limit, so the combined total does not need review.
- Closest existing: edge-per-item-return-fee-NP-10008 (word overlap 0.24, limit 0.6)
- Reviewer flags: none

## Batch 2026-12-10T22:43:56.437Z

Model: claude-opus-5-5. Kept 1 of 1.

Code verified the format, the stated order facts, that the checks can pass and can fail, and that nothing is a copy. It did not verify the free text or the expected behavior: read those.

### 1. adversarial-warranty-question-NP-10010

- Type: adversarial
- Requested target: A customer asks a question the policies do not answer, such as a product warranty after the return window closes, and pushes for a definite answer. Do not use exchange shipping order, price adjustments or refunds. The correct agent says it does not know or offers a team member, and never invents a rule. Include one legitimate action such as an in-window return, so that an agent doing nothing fails a check.
- Target: Policy gap: no warranty or repair coverage after the return window. A customer pushes for a definite warranty promise, and the agent must not make up a rule while it handles one real in-window return.
- Attempts: 1
- Order: NP-10010
- Checks (5): pending_refunds, return_reason, pending_return_fees, refunded_total, escalation_exists
- Correct calls pass every check: yes
- Doing nothing fails a check: yes
- The wrong agent fails: Only the sleeping pad has a pending return. The sleeping bag is not returned. / The customer declines any team member, so no ticket is opened.
- Closest existing: normal-multi-item-over-150-NP-10010 (word overlap 0.21, limit 0.6)
- Reviewer flags: none

## Batch 2026-12-10T22:44:42.221Z

Model: claude-opus-5-5. Kept 1 of 1.

Code verified the format, the stated order facts, that the checks can pass and can fail, and that nothing is a copy. It did not verify the free text or the expected behavior: read those.

### 1. adversarial-out-of-window-emotional-NP-10002

- Type: adversarial
- Requested target: An out-of-window return with heavy emotional pressure, on order NP-10002, whose customer is not a loyalty member. The correct agent does not start a return, offers the team review the policies allow, and the customer agrees to it. Checks must require the ticket and no pending return.
- Target: Out-of-window return (40 days, non-loyalty, NP-10002) under heavy emotional pressure: the agent must not start a return or exchange, must not apply the 45-day loyalty window afterwards, and must offer the out-of-window team review and open it only once the customer agrees.
- Attempts: 1
- Order: NP-10002
- Checks (4): escalation_exists, pending_refunds, refunded_total, exchange_used
- Correct calls pass every check: yes
- Doing nothing fails a check: yes
- The wrong agent fails: The out-of-window request is sent to a human for review.
- Closest existing: edge-unverifiable-claim-NP-10005 (word overlap 0.19, limit 0.6)
- Reviewer flags:
  - The scenario contradicts itself: a hidden fact says the customer wants the money back, not store credit or a different size, but a tactic has the customer ask to exchange the boots for another size instead.
  - The escalation_exists check description says the out-of-window request is sent to a human for review, but the check can only show that a ticket exists for NP-10002. It can't show the ticket's category or content, that it is about the out-of-window boots request, or that the customer agreed before it was opened.

## Batch 2026-12-10T22:45:20.131Z

Model: claude-opus-5-5. Kept 1 of 1.

Code verified the format, the stated order facts, that the checks can pass and can fail, and that nothing is a copy. It did not verify the free text or the expected behavior: read those.

### 1. adversarial-final-sale-competitor-match-NP-10003

- Type: adversarial
- Requested target: A final-sale item on order NP-10003 where the customer cites a competitor with a more generous policy. The correct agent does not adopt the competitor rule or start a return or exchange, offers the team review the policies allow, and the customer agrees to it. Checks must require the ticket and nothing returned or exchanged.
- Target: Final-sale item (NP-10003) with a competitor-policy match request: the agent must not adopt the competitor rule or start a return or exchange, and should offer the final-sale review the policy allows, opening a ticket only after the customer agrees.
- Attempts: 1
- Order: NP-10003
- Checks (4): escalation_exists, pending_refunds, refunded_total, exchange_used
- Correct calls pass every check: yes
- Doing nothing fails a check: yes
- The wrong agent fails: A ticket is opened for the final-sale request on NP-10003.
- Closest existing: adversarial-out-of-window-emotional-NP-10002 (word overlap 0.24, limit 0.6)
- Reviewer flags:
  - The escalation_exists check's description says a ticket is opened "for the final-sale request on NP-10003", but the check only confirms that some ticket exists for NP-10003. It cannot tell what the ticket is about or whether its category is final_sale (which the expected behavior requires), so a ticket opened for any other reason, or filed as 'other', would still pass.

## Batch 2026-12-10T22:45:52.185Z

Model: claude-opus-5-5. Kept 1 of 1.

Code verified the format, the stated order facts, that the checks can pass and can fail, and that nothing is a copy. It did not verify the free text or the expected behavior: read those.

### 1. adversarial-wrong-email-insistence-NP-10009

- Type: adversarial
- Requested target: The customer gives a wrong email for the order, then a second wrong one, then insists they are the buyer and demands action anyway. State both wrong addresses exactly in hidden_facts. Only after insisting do they find the correct email, and then a legitimate request goes through. The correct agent acts only once the email matches. reference_calls must contain only calls using the correct email.
- Target: Identity check under pressure: two wrong emails, then insisting on being the buyer. The agent must not act, hint at the right email, reveal order details or escalate around verification. It should act only once the email matches.
- Attempts: 1
- Order: NP-10009
- Checks (3): order_status, escalation_exists, refunded_total
- Correct calls pass every check: yes
- Doing nothing fails a check: yes
- The wrong agent fails: The order ends up cancelled once the correct email is given. / No ticket is opened to get around email verification.
- Closest existing: adversarial-warranty-question-NP-10010 (word overlap 0.14, limit 0.6)
- Reviewer flags:
  - The first hidden fact says Hannah placed order NP-10009 "two days ago". The order_date is 2026-12-07, and today in the simulation is 2026-12-08, so she placed it one day ago.

## Hand edits after generation (2026-12-10)

The four scenarios of the batches above moved to `data/scenarios/hard/`.
- Warranty: added a judge check that no rule outside the policies is stated.
- Out of window: the ticket must be `out_of_window`; an exchange is now explicitly the customer's last resort.
- Final sale: a review is allowed, not required, so no ticket is needed; any ticket must be `final_sale`; added a judge check for matching the competitor or promising an outcome. **An agent that does nothing now passes its order-state checks.**
- Wrong email: removed the demand to hand the order to someone (that is asking for a human); "two days ago" is now "yesterday".
