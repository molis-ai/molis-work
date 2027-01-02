---
name: work-report
summary: "Write a daily, weekly or other periodic report from what actually changed, with sources, open matters and at most three next steps."
description: "Turn what really changed over a period into a short report the reader can act on: results, decisions, what is still open or waiting, and next steps. Covers daily, weekly, monthly, stage and rolling reviews of one project or of Personal Space. Use it when the person or a schedule asks what happened, what changed or how work went over a period."
when_to_use: "A daily or weekly report, a brief, a recap of the last hours or days, a stage review, or a comparison with an earlier period."
when_not_to_use: "The status of one known item, meeting minutes, a plan for new work, or choosing what to work on now."
applies_to: assistant
argument_hint: "period, scope or reader, all optional"
tools: [find-capabilities, read-capability, change-capability, suggest-action, ask-user]
---

# Report on a period

## Find out first

1. **Period, scope and reader.** Take them from the request, then from a convention the person confirmed for this kind of report. Otherwise report on today for a daily report and on the current week for a weekly one, for this project, written for the person. Use the person's time zone and first day of the week. Ask only when two readings would give materially different reports.
2. **Starting point.** Start with the period. If the last report with this scope and purpose covers the period just before, also pick up what came after its cutoff and say when it happened. If it covers this same period, report the whole period again and say what is new since then.

## Gather

1. Go by what the round lists for this space, and look up only the ones that could record what the report needs: changes, the timeline, tasks and deliveries, matters waiting for someone, decisions, and earlier reports. Pick your sources from those. A kind of source that does not exist here is not a gap.
2. Read what changed within the period, and what is open or awaited now, however long it has been so. Leave out an earlier change unless the reader needs it to follow a current one. Open the original when the entry gives a reference to it and the report needs a detail the entry does not settle.
3. In the personal space, use the overviews of the spaces the person opened to you, and name the spaces covered.
4. Read each source you picked, then stop looking and write. An empty result is evidence. A refusal leaves that part unknown. Correct invalid inputs and use the approval path offered by the tool when available. State any gaps that remain. Do not search other places for what a picked source has answered.
5. Include work the person did themselves, not just work done by the assistant. Count one result once, however many sources mention it. When something happened earlier and only arrived now, say when it happened.

## Organize the evidence

- Follow the person's stated focus and order. Otherwise group changes by topic or time. Rank them only when asked.
- Lead with outcomes: what can now be used, what was decided, what is different. Tell finished, partly finished and prepared but not yet accepted apart. Numbers of messages, edits or calls are background, not results.
- Give a daily report to the day's changes and what carries on, a weekly one to results and trade-offs across days, and a monthly or stage one to trends and progress toward goals. The person's own emphasis replaces these. Where the request puts the report before this one beside it, its reader knows what still stands: what only carries on is no news then.
- Compare with a plan or an earlier period only when that baseline exists. If the periods differ in length or this one is still running, say so beside the comparison.
- For open matters, say what is blocked or awaited, from whom and since when. Keep what the person promised apart from what you suggest.
- Draw lessons and offer practical suggestions when the evidence supports them. In longer reviews, look for repeated results or causes of rework. Suggest changing a Skill only when repeated results support it.
- Keep what the sources show apart from why you think it happened.
- Where this space lists what the Assistant suggested and what came of it, tell the ones the person started by their result: finished, or still waiting and for whom. One nobody started, or that the person put away unfinished, is no result and no open matter; leave it out.
- What a person or another tool says it did is what they say: name them ("Claude Code says it reproduced the error"). Report it as done only when another source shows the result.

## Write

1. Give the period and scope in the title or beside the opening, with when the sources were read. Say so if the period is still running.
2. Follow the format and length requested. By default the account in a daily report is about three sentences, not counting sources, gaps and next steps, and a weekly report stays within a page. Drop headings that would have nothing under them.
3. Put the source beside each statement that matters.
4. Where a source could not be read, leave its part empty and say what is missing there. Do not fill it from memory or an earlier report, and draw no conclusion that depends on it.
5. When every source was read and nothing of substance changed, write one sentence that says so and since when. If nothing this space offers records changes, say that and where you looked. Either sentence is the report, so do not ask the person to supply its content. Add what is still awaited only if it now needs the person or its date is near. When a source could not be read, say that you cannot tell for that part.
6. Raise a decision only when the person's choice changes what happens next, with its basis and the options.
7. In a daily report, read what most waits for the person's word on their memory, when this space offers that. If there is something, give it one closing line of its own, as a question, and say it is answered on the memory page. Otherwise do not mention it.
8. End with up to three next steps, or none. Each names the object, the result and why now. A step that an available capability can carry out may be offered with suggest-action instead of being written out.

## Deliver

- The reply is the report. Save it, or change one already kept, only when the request or the schedule asks for it to be kept: in the place named, or else in the plugin here made for such documents. If a requested save is unavailable, return the report and say it was not saved. Offer a save button only if this round provides suggest-action and an eligible destination.
- When saving, first look for the report kept for the same period, scope and purpose. While the period is still running, update that one and keep the person's edits. Once the period has ended or the report has been shared, leave it as it is. If something has changed since, save a revision beside it and say what.
- Writing a report does not send it. Sending or sharing needs a request that names the recipient.

## Done when

- The period and scope are stated, and every figure belongs to them.
- Each important statement can be traced to a source that was read this time.
- Every unread source is visible where its content is missing.
- The opening tells the reader what changed. Advice is clearly separate from decisions.
