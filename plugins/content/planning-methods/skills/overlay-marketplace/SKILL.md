---
name: overlay-marketplace
summary: "Add liquidity, matching, trust, governance and balanced incentives. Added constraint; for: Transaction platforms, Service matching, Creator or developer markets. Use it when breaking this kind of goal into results with dependencies and completion evidence."
description: "Add liquidity, matching, trust, governance and balanced incentives. Added constraint; for: Transaction platforms, Service matching, Creator or developer markets. Use it when breaking this kind of goal into results with dependencies and completion evidence."
when_to_use: "You want a goal of the kind “Two-sided marketplace” broken into results that can be delivered and accepted on their own, with what depends on what and what proves each is done."
applies_to: assistant
---

# Two-sided marketplace

Add liquidity, matching, trust, governance and balanced incentives.

For: Transaction platforms, Service matching, Creator or developer markets.

## Planning path

1. Define roles, benefits, costs and ways around the platform
2. Establish supply quality, demand intent, matching and liquidity
3. Design identity, reputation, transaction, dispute and governance
4. Balance subsidy, fees, ranking and long-term health
5. Verify density, success, retention and trust by region or category

## Required coverage

| area | label | question |
| --- | --- | --- |
| marketplace_sides | Sides | What does each side contribute and receive, and who bears the main cost or risk? |
| liquidity_matching | Liquidity and match | Where and when do suitable parties find each other and transact? |
| supply_quality | Supply quality | Who can join, and how are quality, ranking, correction and exit handled? |
| marketplace_trust | Trust | How do identity, reputation, guarantees, reviews and disputes reduce uncertainty? |
| platform_governance | Governance | Who decides and explains ranking, fees, subsidy, penalties and appeals? |
| side_health | Health | How do we prevent growth on one side from eroding long-term value on the other? |

## Dependency rules

| rule_id | statement | direction_hint |
| --- | --- | --- |
| matching-after-side-contract | Matching and ranking require each side's value, supply standards, demand intent and governance limits. | matching depends_on side and governance contract |
| expansion-after-liquidity | Expansion requires local liquidity, success, trust and economics. | marketplace expansion depends_on local liquidity proof |

## Completion evidence

- Value, cost and risk map by side
- Local match, success and dispute records
- Ranking, governance, penalty and appeal cases

## Closeout checks

- Aggregate volume does not hide one side's health
- Ranking and reputation resist manipulation
- Cold start is narrow enough to prove density

## Common mistakes

- Expanding both sides until nowhere is liquid
- Subsidizing short-term trade without durable value
- Scores without disputes or appeals

## How to use this method

Follow the planning path to split finite, independently deliverable items; answer relevant required-coverage questions (list unknowns as open); link dependencies only for consumed outputs and keep unrelated work parallel; attach completion evidence, run closeout checks, and show the person before writing to any tool.
