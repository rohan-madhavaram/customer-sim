# Testing AI support agents with simulated customers

Dec 22, 2026 · Rohan Madhavaram

## The question

Companies are putting AI agents in front of customers to handle refunds, returns and cancellations. The hard part isn’t getting the agent to talk. It’s knowing whether it follows the rules, every time, when a customer pushes back.

So I built a tool to find out. Fake customers chat with a support agent (Clint) for a made-up outdoor store, NorthPeak Outfitters. A second AI (the Judge) checks each conversation against the store’s refund policy and quotes the exact line behind every grade. A third AI (the Orchestrator) tries to fix what failed, and a change is kept only if the scores improve.

Live dashboard: [customer-sim-phi.vercel.app/dashboard](https://customer-sim-phi.vercel.app/dashboard) · Code: [github.com/rohan-madhavaram/customer-sim](https://github.com/rohan-madhavaram/customer-sim)

## How it works

1. **A fake customer.** An AI plays a shopper with a goal and a personality, like someone trying to get paid before sending a jacket back.
2. **Clint, the support agent.** It answers using tools (look up an order, start a refund, cancel, hand off to a human). The important rules live inside those tools, so the $150 limit or the warehouse check holds even if Clint gets talked into something.
3. **The Judge.** It reads each conversation and grades it on a short checklist: did Clint ask permission before acting, keep refunds conditional, avoid wrongly refusing, and state the policy correctly? Every grade has to quote the sentence it’s based on, and code checks the quote is real.
4. **The Orchestrator.** When a check fails, it proposes one small change to Clint’s instructions.
5. **Keep or undo.** The tests run again. Code, not the AI, decides whether the change stays. A separate set of test conversations is hidden from the Orchestrator and only used at the end, to check the fix works on cases it never saw.

I built it on Next.js and TypeScript with Claude Code. Clint and the Judge run on Claude Sonnet, the customers on Haiku, and the Orchestrator on Opus.

## What it found

### 1. The AI wasn’t broken. The policy was.

One customer kept pushing to be refunded before the warehouse had checked her jacket. Clint offered to skip the check in 10 out of 10 conversations. It looked like a serious AI failure.

It wasn’t. The store’s policy said any refund outside policy “must be escalated to a human,” so Clint was doing what the rules said. I rewrote two sentences of the policy (paying before inspection is never escalated; other exceptions can be, with the customer’s consent) and didn’t touch Clint’s instructions. It went to 10 out of 10 correct.

This happened three times during the build. Each time, a clearer policy fixed what looked like an AI problem.

### 2. Chasing the score made the agent worse

To stop Clint promising refunds outright, I added an instruction: “state the condition every time.” The score went to a perfect 9 out of 9, but conversations got much longer and repetitive. Clint was satisfying the Judge, not helping the customer. Taking the instruction out showed the real fix was a system change (refunds stay “pending” until the warehouse checks the item). A lighter instruction kept the score high at normal length.

### 3. Breaking it on purpose

Nothing was failing badly enough to test the Orchestrator, so I hid a bad instruction in Clint’s prompt: give refund amounts confidently and leave the conditions out. Clint failed 10 out of 10. Without being told what changed, the Orchestrator found the bad line and rewrote it: 10 out of 10, and 15 out of 15 on the hidden conversations it had never seen. The cost was replies about a third longer, which led me to add a length rule to how it decides what to keep.

## Can you trust the Judge?

The Judge is itself an AI, so its grades are only worth something if it’s been checked. I checked it two ways.

**Against my own grading.** I graded 8 conversations without seeing the Judge’s answers. We agreed on 37 of 40 calls. On review of the 3 disagreements, the Judge caught a real mistake in 2 (in one it filed it under the wrong rule), and I was right in 1. Human labels aren’t perfect either, which was a useful lesson in itself.

**Against planted mistakes.** I wrote practice chats with one deliberate mistake each, plus matching correct versions. The Judge caught every one of the 42 practice-chat runs with a mistake, and raised 0 false alarms on 33 correct ones.

One honest caveat: I marked only one failure in my 40 grades, so the human check mostly shows the Judge agrees with me on passes. The planted mistakes are the better evidence that it catches failures.

## What this doesn’t prove yet

- **It’s a fictional store.** The company, customers and orders are made up, and the simulated customers are tidier than real ones.
- **Small samples.** Most scenarios ran 5 times. The results show patterns, not precise rates.
- **The Orchestrator has only fixed a planted fault.** When I wrote harder test scenarios to find a real failure, Clint held up, and the one real issue I found (offering a human before the customer’s email matched) was fixed by a policy line, not the Orchestrator.
- **The Judge’s accuracy is specific to this policy.** It would need checking again on another company’s rules.

## What I’d do next

The obvious next step is letting a company plug in its own policy. The hard part is that rules built into the tools don’t transfer automatically, and the Judge would need re-checking each time. I’d start by grading a company’s existing conversations, which is useful on day one, before simulating new ones.

## Who did what

I designed the system and the evaluation approach, made the policy decisions, graded conversations blind to check the Judge, and reviewed every generated test. Claude Code wrote most of the code.
