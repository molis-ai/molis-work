---
name: molis-design-ui
description: Design, prototype, implement or refine Molis Work interfaces and interactions in this repository. Use for workbench flows, plugin views, the work line, shared controls, themes, catalog samples, form-heavy layouts, scrolling and responsive fixes. Skip backend-only tasks, standalone marketing pages and generic charts.
---

# Molis Work interface design

Identify the person's task, the point of friction and the requested deliverable. For discussion, explain tradeoffs. For a prototype, mark simulated behavior. For an authorized change, follow through to verification. Keep a local fix local. For a shared choice, explain the user need, the tradeoff and how to verify it. Keep sample dimensions and page-specific arrangements in the example.

## Start in the right place

Open the current checkout's `docs/design/DESIGN.md` at the relevant section. Confirm the product behavior against the owning task and implementation. Outside the checkout, use the installed SDK's public `/ui` and `/page-drafts` exports, and `molis-plugin-dev/ui.md` if bundled. Neither the repository nor the catalog is required to design a plugin view.

- **A page feels like a form.** Read `Composition` and `Components`. Identify what people read, compare, decide or enter. Try a different arrangement of the same content before restyling controls.
- **Buttons, tags, borders or themes.** Read `Appearance`. Compare rest, focus and selection. Remove a layer and check whether the object, input boundary and action are still clear.
- **Editing, navigation, the work line or scrolling.** Read `Interaction` and `Surfaces`. Trace the trigger to the state change. Inspect where the person lands after failure and return. For a plugin, try the main task with the directory closed. Keep placement and layout local to the view.
- **A write lost its reply.** Follow [Interaction](../../docs/design/DESIGN.md#interaction). Try a lost reply after a successful save. Verify the person can check the result without sending it twice or losing newer edits and attachments.
- **Something moves between areas, plugins or tabs.** Read `Motion` (spatial transfer). Use the platform channel or `host.transfer`, never a flight of your own.
- **New shared behavior.** Read `Verification`. Inspect a real caller and its catalog counterpart. Decide whether to compose existing parts, extend a shared behavior or keep a specialized interaction local.

## Match the method to the change

Use a working high-fidelity slice for a substantial change. Explore beyond the current specimen while preserving accessibility, permissions, recovery and product semantics. Verify the sample and the shipping path separately. Keep gallery-only styles, simulated data and planned APIs out of production.

If `design-taste-frontend` is requested, borrow relevant typography and spacing ideas while keeping the product stack and controls. Use `visualize` for an in-conversation comparison when that is the deliverable, following its display protocol. For a page or catalog change work in its source. Neither tool sets product typography, layout quotas or an extra approval step.

Words on a design belong to their owner: a platform sentence that names a plugin takes the name from that plugin, so a mock-up never bakes a plugin name into shared copy ([code-quality §9](../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#9-ui-text-ownership-decision-97)).

Run the affected path in isolation. Say what was exercised and what remains simulated. In a review, describe the step and consequence. Separate preferences, planned work and regressions. Maintain shared design choices only in `docs/design/DESIGN.md`.
