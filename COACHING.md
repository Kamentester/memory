# Work with your agent

You can start with an ordinary request. Tell the agent the result you want, what it must preserve, and how you will know the result is ready. If you want the same method next time, say so. The agent can help you [make it a playbook](PLAYBOOKS.md).

## Set your preferences

You can try setup and change preferences in the [reference operator client](OPERATOR-CLIENT.md).

When the user is open to a short setup, the host calls `session_profile` with `action: "setup"`. If it returns `offer_setup`, show the example request, the coaching choices, and the two ways of saying the same thing. Ask what the user would change. Let them skip. Offer setup once per session while it remains new. Do not interrupt assigned work for a setup that the user did not request.

- **Off:** Offer no coaching tips. Continue to ask questions needed for the task.
- **Occasional:** Offer a tip when a substantive task lacks a finish condition, a correction recurs, or an independent first pass could help.
- **Guided:** Also teach the user to name what must stay the same when those constraints are unclear.

Keep chat voice separate from the writing voice for drafts in the user's name. Chat voice can use the `direct` or `warm` preset and a plain-language style note. Draft voice uses a style note and up to two short excerpts the user approved for retention. Keep private originals and credentials out of the profile. Clearing a current field does not erase prior revisions.

Read the current profile with `session_profile` and `action: "read"`. Show the proposed changes and ask the user to confirm. Prepare the payload below with `memory_prepare` and `operation: "session-profile"`. Follow [Operator review over MCP](MCP-REVIEW.md) to save the confirmed settings.

```json
{
  "expected_revision": 0,
  "confirmation": "The user approved these preferences.",
  "onboarding": "complete",
  "coaching": "occasional",
  "chat": { "preset": "direct", "style": "Lead with the result. Keep routine replies short." },
  "draft": { "style": "Write a warm opening and end with a clear next step." }
}
```

Use revision 0 for an unset profile. Later writes use the current revision. Send only the fields to change. Set `onboarding` to `skipped` to remember a skip, or `new` to offer setup again. Use `chat: null` or `draft: null` to clear that setting. For a stale revision, reread and review the change before retrying.

## Apply the preferences

Call `session_profile` with `action: "voice"` and `use: "chat"` for conversation, or `use: "draft"` when writing in the user's name. Use the current revision. Apply voice to wording and presentation. The current request, evidence, and approval rules still govern. Use [working rules](COLLABORATION.md) for preferences about how the agent works with the user.

After checking `work_context`, call `work_coach` at task start or after a material change when a tip could help. Send the same task ID, revision, event, and applicable briefing fields. Add only observed conditions:

- `missing-acceptance`: The result lacks a usable acceptance condition in the active request and task.
- `repeated-correction`: The user has corrected the same method more than once.
- `independent-judgment`: Hearing the agent's view first could influence a consequential user judgement.
- `unclear-constraints`: A missing constraint could cause unnecessary changes.

When the result is `coach`, offer its single lesson and question if they still fit. Send the displayed tip ID as `seen_tip` on later calls for that task in the session. If the user asks not to see a tip again, use the confirmed profile update with `dismiss: "<tip-id>"`. Use `restore` with its ID if the user wants it back. When the result is `quiet`, continue without coaching. Task checks, blockers, and adopted guidance take precedence over tips.

The host presents the setup and applies the settings. Memory supplies the choices, confirmed preferences, and tips over CLI and MCP. It does not watch the conversation, write in the user's name on its own, or infer a personality.
