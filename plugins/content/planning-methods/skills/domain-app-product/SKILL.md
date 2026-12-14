---
name: domain-app-product
summary: "Product completeness checks for the established app task context."
description: "Check end-to-end user journeys, core features, interaction feedback and information architecture. Domain; for: General application products. Use when breaking this kind of goal into deliverable results with dependencies and evidence."
when_to_use: "You want a goal of the kind “General application” broken into results that can be delivered and accepted on their own, with what depends on what and what proves each is done."
applies_to: assistant
---

# General application

Product completeness checks for the established app task context.

For: General application products.

## Planning path

1. Define the main function
2. Walk the end-to-end journey
3. Complete interactions and information
4. Verify quality and delivery

## Required coverage

| area | label | question |
| --- | --- | --- |
| core_function | Main function | What job is the app for? |
| user_journey | End-to-end journey | How does a person complete the main job? |
| interaction_ui | Interaction and UI | How does the interface guide and respond? |
| content_information | Content and information | What is shown and retained? |

## Dependency rules

| rule_id | statement | direction_hint |
| --- | --- | --- |
| implementation-after-product-flow | Implementation needs confirmed product goals, main path and key states. | implementation depends_on product flow |
| release-after-feature | Verification and release need working features and failure recovery. | validation and release depend_on working feature |

## Completion evidence

- End-to-end main path

## Closeout checks

- Main function and journey both work

## Common mistakes

- Listing pages only
- Features exist without a usable path

## How to use this method

Use the path to plan independently verifiable outcomes. Address relevant questions and flag unknowns. Link only work that needs a predecessor’s output. Keep unrelated work independent. Give evidence for each outcome and check completion. A request to discuss a plan authorizes no writes. When asked to act, stay within the scope granted by the person and the host.
