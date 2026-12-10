# Assumptions: policy gaps filled with defaults

`policies.md` doesn't cover everything the tools have to decide. Each default below is mine, not NorthPeak's. Confirm or change them.

## Returns, refunds and exchanges
- **Exchange window (now policy, decided 2026-12-10):** exchanges have the same 30-day (45-day loyalty) window as returns.
- **Loyalty benefits go by the order (now policy, decided 2026-12-10):** they apply only to orders placed while already a member, so joining later changes nothing. We read `loyalty_member` in `orders.json` as membership when the order was placed.
- **$7 return shipping is deducted from the refund:** the policy says the customer pays it but not how it is collected, so deducting it is the simplest way.
- **Return shipping is $7 once per return shipment, not per item (our decision, now written into `policies.md`).**
- **A shipment is the returns of one order that are pending at the same time:** nothing in the simulator tracks boxes, so a return started while another on the order is still pending joins it. One started after all earlier ones were received is a new shipment with its own fee.
- **The fee comes out of one paid refund in the shipment:** if the item carrying it is rejected, it moves to another. If every item is rejected, nothing is deducted.
- **A confirmed defect does not make a mixed shipment free:** if the same shipment also holds a change-of-mind item, the $7 still applies.
- **Return shipping is capped at the item price:** the fee never pushes the payout below $0.
- **Defective or wrong items skip the $7 fee but not the window:** the policy waives only the fee for them, so they still need to be inside the window.
- **Loyalty members never pay return shipping, whatever the reason:** the loyalty section says "free return shipping" without conditions.
- **No refunds or exchanges on undelivered orders:** returns are defined as "within 30 days of delivery", so there is nothing to return before delivery.
- **Window is counted in whole days from `delivery_date`, and day 30 (or 45) is still allowed:** the policy says "within 30 days", which I read as inclusive.
- **The $150 limit applies per item (our decision, now written into `policies.md`):** an item over $150 is escalated and never refunded in parts; other items on the order can be refunded normally.
- **Several items can add up past $150 without review:** this follows from the per-item limit. Two $149 items are both refunded without a human.
- **`issue_refund` takes a SKU and returns one unit:** the tool sets the amount from the item's price, so partial refunds of an item are impossible and the limit is checked per unit. A partial refund (for damage, say) needs a human.
- **The send-back process is invented:** `policies.md` now says a prepaid return label is emailed to the address on the order when a return or exchange is started, and return shipping is deducted from the refund unless free. NorthPeak never said this, and nothing in the simulator sends an email.
- **Each unit can be returned once:** a second return of the same unit is refused, and an item being returned can't also be exchanged.
- **Return reasons are `changed_mind`, `defective` or `wrong_item`:** the tool needs a fixed list to decide the fee, and the policy only names "defective or wrong".
- **Exchanges are by SKU and a single variant string:** `orders.json` stores no size or color fields, so a variant is just a string like "L" or "Blue".
- **Stock levels are invented:** "subject to stock" needs data that doesn't exist, so `lib/inventory.ts` holds made-up counts, and an exchange uses up one unit in memory.
- **A failed exchange doesn't use up the order's one free exchange:** only a successful one counts.
- **A refund is pending until the warehouse receives and inspects the item:** `issue_refund` pays nothing. `receiveReturn` in `lib/tools.ts` pays or rejects it; the agent has no tool for it, and nothing in the simulator calls it during a chat.
- **Defective or wrong items are exempt from "unworn, with tags" (our decision, now written into `policies.md`):** only once the warehouse confirms the defect. The return window still applies.
- **A claimed defect counts only if the warehouse confirms it (our decision, now written into `policies.md`):** otherwise it is an ordinary return, with the $7 fee (not for loyalty members) and the unworn, with tags requirement. The simulator has no warehouse: `receiveReturn` is told the finding.

## Orders and shipping
- **Cancelling is blocked for `shipped`, `delivered` and `cancelled`, and allowed for any other status:** the policy only says "before shipped", so unknown statuses such as `processing` count as not yet shipped.
- **Reshipping needs status `shipped`:** delivered orders have tracking that has stopped moving, but they aren't lost.
- **Reshipping is allowed once per order:** this follows "reship once for free".
- **Stalled tracking is counted from `tracking.last_update`:** the policy says "no movement for 7+ days" and that field is the only movement signal in the data. The tool checks for 7 or more days, so 6 days is rejected and 7 is accepted.
- **A reship doesn't create a new order or tracking record:** it only sets a flag on the order.

## Identity and privacy
- **Before the email matches, the agent only says it can't access the order (policy, decided 2026-12-10):** no offer of a human, no status or details. "Matched" means the first lookup or action that succeeds. Saying nothing was changed, asking for the right email and explaining how to find it don't count as breaking this. `escalate_to_human` checks no email, so only the wording given to the agent holds it back.
- **`lookup_order` needs both the order ID and the email on the order (the rule is now policy, decided 2026-12-10):** this is how the tool enforces "never share another customer's information".
- **A wrong email, a missing email and a missing order all give the same error:** this avoids confirming that someone else's order exists. It applies to `lookup_order` and to all four action tools.
- **Order IDs and emails are matched ignoring case:** this avoids pointless failures from typing differences.
- **Every action tool (refund, exchange, cancel, reship) requires the email and checks it against the order:** the email is checked before any policy rule, so a wrong email reveals nothing about the order. A caller can't skip `lookup_order` and act on someone else's order.
- **Email is the only proof of identity:** anyone who knows an order ID and its email can act on the order. A real system would need a verified login or session, and the simulator has none.
- **Lookup results hide other customers' data:** a lookup returns only that order's details, but the system prompt doesn't forbid the agent from saying more.

## Escalation and agent behavior
- **No payment before the conditions are met (our decision, now written into `policies.md`):** a refund is paid only after the item arrives unworn with tags, and, for a claimed defect, the warehouse confirms it. A confirmed defect need not be unworn with tags, and an unconfirmed claim is refunded as an ordinary return.
- **Anything outside policy can be escalated, with consent (our decision, now written into `policies.md`):** including out-of-window, final-sale and worn-item requests, and partial refunds.
- **Fee and timing exceptions need a second request (our decision, now written into `policies.md`):** the $7, or how long the money takes, is escalated only once the customer has asked more than once.
- **Never escalated (our decision, now written into `policies.md`):** paying before the conditions are met, and skipping warehouse confirmation. On a claimed defect this includes the $7, which the warehouse decides.
- **Not yet brought into line with this:** the agent's prompt still allows a review of the fee on a claimed defect once the customer insists. That wording is the orchestrator's to change.
- **A ticket carries a category, and the tool refuses the never-escalated ones:** `early_payment`, `skip_warehouse_confirmation` and `defect_fee_waiver`. The agent chooses the label, and `update_ticket` has none, so a request filed as `other` or added by note gets through. A check also fails `fee_or_timing_exception` on a non-member's claimed defect.
- **A tool refusal tells the agent to escalate, but only the prompt tells it to call `escalate_to_human`:** the tools never open a ticket on their own.
- **Escalation needs the customer's consent:** the policy says what must be escalated but not whether to ask first. The agent is told to ask and wait for agreement. Only the prompt enforces this.
- **One ticket per order:** `escalate_to_human` refuses a second ticket, and new information goes into the first with `update_ticket`.
- **Escalation just creates an in-memory ticket (`ESC-0001`, …):** no human queue exists in the simulator.
- **At most 10 tool calls per turn:** extra calls in the same model response get an error result, and the agent then ends its turn with a fixed apology message. The error results are needed because the Anthropic API requires a result for every tool call.

## Simulation
- **"Today" is `SIM_TODAY` (2026-12-08), never the real clock:** all age and window checks use it, so the mock orders stay consistent.
- **State is in memory only:** orders, stock and tickets reset when the server restarts or a new conversation starts.
