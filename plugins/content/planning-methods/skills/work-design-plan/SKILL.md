---
name: work-design-plan
summary: "Establish goals and constraints, then develop a testable direction and implementation path."
description: "Establish goals and constraints, then develop a testable direction and implementation path. Type of work; for: Product design, System design, Project planning. Use it when breaking this kind of goal into results with dependencies and completion evidence."
when_to_use: "You want a goal of the kind “Design and plan” broken into results that can be delivered and accepted on their own, with what depends on what and what proves each is done."
applies_to: assistant
---

# Design and plan

Establish goals and constraints, then develop a testable direction and implementation path.

For: Product design, System design, Project planning.

## Planning path

1. Define goal, audience and constraints
2. Create a small set of distinct directions
3. Verify major risks in a realistic slice
4. Break into implementation work with actual dependencies

## Required coverage

| area | label | question |
| --- | --- | --- |
| design_intent | Intent | For whom and what, and what is out of scope? |
| design_constraints | Constraints | Which practical boundaries change the design? |
| validation_slice | Test slice | What small real outcome can verify the direction soonest? |

## Dependency rules

| rule_id | statement | direction_hint |
| --- | --- | --- |
| slice-after-intent | The slice needs confirmed goals, constraints and risks. | validation slice depends_on intent and constraints |
| implementation-after-direction | Broad implementation requires a tested direction and high-risk slice. | implementation depends_on validated direction |

## Completion evidence

- Visible or usable proposal
- Verification of key scenario

## Closeout checks

- Proposal guides actual behavior
- Main tradeoffs are explicit

## Common mistakes

- Only words, no real slice
- Endless divergence without choosing
- Implementing the entire design prematurely

## How to use this method

Use the path to plan independently verifiable outcomes. Address relevant questions and flag unknowns. Link only work that needs a predecessor’s output. Keep unrelated work independent. Give evidence for each outcome and check completion. A request to discuss a plan authorizes no writes. When asked to act, stay within the scope granted by the person and the host.
