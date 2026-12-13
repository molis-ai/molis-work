---
name: overlay-ugc-trust-safety
summary: "Add lifecycle, moderation, appeals and victim protection to user content and social interaction. Added constraint; for: Content communities, Comments and messaging, User uploads. Use it when breaking this kind of goal into results with dependencies and completion evidence."
description: "Add lifecycle, moderation, appeals and victim protection to user content and social interaction. Added constraint; for: Content communities, Comments and messaging, User uploads. Use it when breaking this kind of goal into results with dependencies and completion evidence."
when_to_use: "You want a goal of the kind “UGC and trust and safety” broken into results that can be delivered and accepted on their own, with what depends on what and what proves each is done."
applies_to: assistant
---

# UGC and trust and safety

Add lifecycle, moderation, appeals and victim protection to user content and social interaction.

For: Content communities, Comments and messaging, User uploads.

## Planning path

1. Identify content and interaction surfaces, participants and harms
2. Establish policy, detection, reporting, review and enforcement
3. Design distribution controls, protection, appeal and recovery
4. Provide reviewer tooling, quality, access and wellbeing
5. Calibrate against adversarial cases, misses, false positives and transparency data

## Required coverage

| area | label | question |
| --- | --- | --- |
| ugc_surface | Surfaces | What can people create, upload, comment, message, stream or share? |
| harm_taxonomy | Harms | Which behavior harms individuals, groups, the platform or public safety? |
| moderation_lifecycle | Moderation lifecycle | How do prevention, detection, reporting, review, enforcement and re-review connect? |
| victim_protection | Victim protection | How do we stop ongoing harm, preserve evidence and provide recovery? |
| appeals_transparency | Appeals and transparency | How can people understand and appeal, and how does the platform see bias and mistakes? |
| moderator_operations | Moderation operations | How are reviewer authority, quality, capacity and health risks managed? |

## Dependency rules

| rule_id | statement | direction_hint |
| --- | --- | --- |
| distribution-after-policy | Distribution and interaction need clear rules, risk tiers and enforcement contracts. | distribution depends_on policy and harm model |
| launch-after-safety-operations | Release needs reports, review, appeals, victim protection and incident response ready. | ugc launch depends_on safety operations |

## Completion evidence

- Surface, harm and moderation-state map
- Report, review, appeal and urgent escalation drill
- Mistakes, misses, response times and victim outcomes

## Closeout checks

- Safety is designed with publication
- Automation does not own the final decision and has escalation
- Enforcement, appeal and recovery are traceable

## Common mistakes

- Opening a community with only keyword filters
- Protecting metrics instead of victims
- Optimizing speed without accuracy or reviewer burden

## How to use this method

Follow the planning path to split finite, independently deliverable items; answer relevant required-coverage questions (list unknowns as open); link dependencies only for consumed outputs and keep unrelated work parallel; attach completion evidence, run closeout checks, and show the person before writing to any tool.
