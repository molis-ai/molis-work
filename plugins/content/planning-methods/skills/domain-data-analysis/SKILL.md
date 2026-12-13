---
name: domain-data-analysis
summary: "Move from a decision, definitions and data quality to reproducible conclusions."
description: "Move from a decision, definitions and data quality to reproducible conclusions. Domain; for: Metrics analysis, Causal exploration, Forecasting and segmentation. Use it when breaking this kind of goal into results with dependencies and completion evidence."
when_to_use: "You want a goal of the kind “Data analysis” broken into results that can be delivered and accepted on their own, with what depends on what and what proves each is done."
applies_to: assistant
---

# Data analysis

Move from a decision, definitions and data quality to reproducible conclusions.

For: Metrics analysis, Causal exploration, Forecasting and segmentation.

## Planning path

1. Define the decision and unit of analysis
2. Fix definitions, time window and sources
3. Clean data and check bias
4. Analyze, test sensitivity and deliver reproducible work

## Required coverage

| area | label | question |
| --- | --- | --- |
| data_question | Question | What decision will the result inform? |
| data_quality | Data and definitions | What are the sources, gaps, biases and definitions? |
| analysis_validity | Validity | Which assumptions, comparisons and sensitivities require checking? |
| decision_delivery | Delivery | How will the conclusion be used and reproduced? |

## Dependency rules

| rule_id | statement | direction_hint |
| --- | --- | --- |
| analysis-after-quality | Formal analysis depends on fixed definitions and checked data. | analysis depends_on validated data |
| decision-delivery-after-analysis | Conclusions and recommendations need completed analysis, counterevidence and sensitivity checks. | decision delivery depends_on validated analysis |

## Completion evidence

- Sources and definitions
- Reproducible query or script
- Quality and sensitivity checks

## Closeout checks

- Conclusion answers the original decision
- Limits and extrapolation boundaries are explicit

## Common mistakes

- Charting before defining the question
- Mixing definitions
- Treating correlation as causation

## How to use this method

Use the path to plan independently verifiable outcomes. Address relevant questions and flag unknowns. Link only work that needs a predecessor’s output. Keep unrelated work independent. Give evidence for each outcome and check completion. A request to discuss a plan authorizes no writes. When asked to act, stay within the scope granted by the person and the host.
