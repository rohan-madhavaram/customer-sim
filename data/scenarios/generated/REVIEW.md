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
