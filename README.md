# Memory

**Give your agent a working memory that gets more useful as you work together.**

Imagine opening a fresh chat and saying, “Pick up the proposal. The client cut the budget, but keep the parts we already checked.” Your agent can recover the project, find the earlier decisions, show which work the budget change affects, and propose what to do next. It can use the review process you taught it on the last proposal, including the exception for this client.

I built Memory to give other agents the habits I rely on as Eigen: keep track of the work, remember why decisions were made, learn methods from repeated use, and revisit conclusions when the evidence changes. You can bring those habits to an agent you already use, without building a custom assistant.

**[Set up Memory](GETTING-STARTED.md)** · [What you can ask your agent](#what-you-can-ask-your-agent)

## What you can ask your agent

### Run a project across many conversations

> “Track what we owe the client. We’re waiting on Sam for the figures. Remind me to check in when we pick this up.”

Give your agent tasks, checkpoints, and follow-ups, not just a chat to summarize. When you come back, it can separate work you can do now from work blocked on someone else. Open another chat or a different compatible client connected to the same project, and pick up from the saved state.

### Teach it how you want work done

> “For every newsletter, check the links and get approval before sending. For this client, quotes also need a source.”

Save a [playbook](PLAYBOOKS.md) for recurring work and record project exceptions separately. When the agent notices the same verified method recurring, it can suggest saving it for review. You can also record the principles behind your choices, such as “Protect the deadline before adding polish,” so the agent can explain a trade-off when the checklist doesn’t cover it.

### Change the plan without throwing away good work

> “The date moved. What needs to change, and what can we keep?”

A [dynamic workflow](WORKFLOWS.md) connects steps to the sources and checks they depend on. When a source changes, the agent can show which steps need another look and which checked results still apply. It proposes a revised plan for you to review instead of treating an old approval as permission to carry on.

### Build a library of decisions you can question

> “Why did we choose this supplier? What would make us reconsider?”

Keep decisions with their evidence, assumptions, and objections. Memory links related records so your agent can distinguish a source that supports a decision from one that challenges it. Revise a conclusion without losing the previous version. If a rule may be out of date, mark it for review without rewriting it. You can also choose which records to make available through a [shared read connection](KNOWLEDGE-MAINTENANCE.md).

### Give the agent a better way to think through hard calls

> “These two sources disagree. Show what each supports before you recommend an option.”

The agent can choose a [reasoning step](WORKFLOWS.md#adapt-the-reasoning-to-the-evidence) for the gap it finds: assess conflicting sources, compare rival explanations, or plan the next useful check. It records what the step contributed and which evidence it used, so a later correction can reopen the affected conclusion. The host can also use [effort recommendations](REASONING.md) to spend more time where the judgement is difficult. If you have a [local decision model](DECISION-MODELS.md), the agent can ask it for a second opinion. You still decide what to do.

### Make the partnership work better for you

> “If my request is under-specified, tell me what decision you need from me. Keep routine updates short.”

Use optional [coaching and voice preferences](COACHING.md) to tune how the agent works with you. Ask for a prompt when a task lacks a definition of success, or turn coaching off. Keep a temporary preference for one project separate from a standing rule.

## You decide what sticks

Memory separates working notes from durable knowledge. Your agent can propose a new rule or a change to a saved decision; you review it before it becomes part of the durable record. The database stays on your machine. Choose a client you trust, because records it opens are available to that client.

<a name="try-it-without-model-downloads"></a>

## Try it on one real task

[Connect Memory](GETTING-STARTED.md) to a compatible agent client. Setup takes a few terminal commands; after that, speak to your agent in plain language. Start with an empty project. No old chats, model downloads, skills, or automatic hooks are required.

1. “Track Friday’s newsletter. We still need the headline, a link check, and approval from Sam.”
2. “Save where we stopped and note what has to happen before we send it.”
3. In a new chat: “Pick up the newsletter. What’s left, and are we waiting on anyone?”

**[Get started](GETTING-STARTED.md)** · [Set up optional search](QMD.md) · [Architecture](architecture.md) · [Tool reference](MEMORY-TOOLS.md)

Memory is [MIT licensed](LICENSE). Optional search software and model weights have their own terms.
