---
name: work-diagnose-fix
summary: "Reproduce and identify the cause, then fix, check regressions and restore confidence."
description: "Reproduce and identify the cause, then fix, check regressions and restore confidence. Type of work; for: Incident diagnosis, Bug fixes, Quality problems. Use it when breaking this kind of goal into results with dependencies and completion evidence."
when_to_use: "You want a goal of the kind “Diagnose and fix” broken into results that can be delivered and accepted on their own, with what depends on what and what proves each is done."
applies_to: assistant
---

# Diagnose and fix

Reproduce and identify the cause, then fix, check regressions and restore confidence.

For: Incident diagnosis, Bug fixes, Quality problems.

## Planning path

1. Record symptoms and reproduction
2. Narrow impact and propose a falsifiable cause
3. Implement a minimum complete fix
4. Recheck the failure and nearby boundaries

## Required coverage

| area | label | question |
| --- | --- | --- |
| symptom | Symptoms | Which input, environment and action reproduce it? |
| root_cause | Cause | Which contract or transition produces it? |
| regression | Regression | How do we show the fix and protect adjacent paths? |

## Dependency rules

| rule_id | statement | direction_hint |
| --- | --- | --- |
| fix-after-cause | A fix needs a verified cause, not guesswork. | fix depends_on root-cause evidence |
| regression-after-fix | Regression needs the completed fix and original failing baseline. | regression depends_on fix and failure baseline |

## Completion evidence

- Failure before fix
- Passing evidence after fix
- Checks of adjacent paths

## Closeout checks

- The cause explains all key symptoms
- No patches compensating for one another

## Common mistakes

- Adding a condition for each error
- Removing only the visible symptom
- No before/after comparison

## How to use this method

Use the path to plan independently verifiable outcomes. Address relevant questions and flag unknowns. Link only work that needs a predecessor’s output. Keep unrelated work independent. Give evidence for each outcome and check completion. A request to discuss a plan authorizes no writes. When asked to act, stay within the scope granted by the person and the host.
