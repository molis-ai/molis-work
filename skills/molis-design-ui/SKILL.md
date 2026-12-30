---
name: molis-design-ui
description: Design, prototype, implement or refine Molis Work interfaces and interactions in this repository. Use for workbench flows, plugin views, the work line, shared controls, themes, catalog samples, form-heavy layouts, scrolling and responsive fixes. Skip backend-only tasks, standalone marketing pages and generic charts.
---

# Molis Work interface design

Layer: Guidance. Design choices are craft the Host does not check; the design rules themselves live in [the design guide](../../docs/design/DESIGN.md), and this Skill says where to start and how to work. What a plugin view must do is in the [plugin view chapter](../molis-plugin-dev/ui.md).

Identify the person's task, the point of friction and the requested deliverable. For discussion, explain tradeoffs. For a prototype, mark simulated behavior. For an authorized change, follow through to verification. Keep a local fix local. For a shared choice, explain the user need, the tradeoff and how to verify it. Keep sample dimensions and page-specific arrangements in the example.

## Start in the right place

Open the design guide at the relevant section. Outside a checkout, use the installed SDK's public `/ui` and `/page-drafts` exports, and the [plugin view chapter](../molis-plugin-dev/ui.md) if bundled. Neither the repository nor the catalog is required to design a plugin view.

- **A page feels like a form.** Read [Composition](../../docs/design/DESIGN.md#composition) and [Components](../../docs/design/DESIGN.md#components). Identify what people read, compare, decide or enter, then try a different arrangement of the same content before restyling controls.
- **Buttons, tags, borders or themes.** Read [Appearance](../../docs/design/DESIGN.md#appearance). Compare rest, focus and selection, then apply its edge test to each layer. For buttons, compare the visible fill and outline with the [compact actions](../../docs/design/DESIGN.md#focus-and-accessibility) on the board. Check the touch area separately.
- **Editing, navigation, the work line or scrolling.** Read [Interaction](../../docs/design/DESIGN.md#interaction) and [Surfaces](../../docs/design/DESIGN.md#surfaces). Trace the trigger to the state change. Inspect where the person lands after failure and return. For a plugin, try the main task with the directory closed. Keep placement and layout local to the view.
- **A write lost its reply.** Follow the "Write interrupted" row of [Interaction](../../docs/design/DESIGN.md#interaction): try a lost reply after a successful save.
- **Something moves between areas, plugins or tabs.** Read [Motion](../../docs/design/DESIGN.md#motion) (spatial transfer). Use the platform channel or `host.transfer`, never a flight of your own.
- **New shared behavior.** Read [Components](../../docs/design/DESIGN.md#components) and [Verification](../../docs/design/DESIGN.md#verification). Inspect a real caller and its catalog counterpart before deciding whether to compose existing parts, extend a shared behavior or keep a specialized interaction local.

## Match the method to the change

Use a working high-fidelity slice for a substantial change, as [Verification](../../docs/design/DESIGN.md#verification) describes. Explore beyond the current specimen while keeping what the design guide says to keep: accessibility, permissions, recovery and product semantics.

If `design-taste-frontend` is requested, borrow relevant typography and spacing ideas while keeping the product stack and controls. Use `visualize` for an in-conversation comparison when that is the deliverable, following its display protocol. For a page or catalog change work in its source. Neither tool sets product typography, layout quotas or an extra approval step.

Verify and review as [Verification](../../docs/design/DESIGN.md#verification) describes: run the affected path in isolation, say what was exercised and what remains simulated, and in a review describe the step and its consequence.

Follow a shared control from its renderer to real pages, including buttons inserted when a view opens. Check how the same task reads in a 600px pane and on a 390px touch screen. Keep the action reachable with the directory and another panel open. Try long labels, keyboard focus, a failed save and returning to the draft. Use shared menus and themed date and time controls for visible choices. A hidden native control may hold the value. Follow the design guide for system exceptions.

<!-- end-public-skill -->

## In this repository

- Open the current checkout's `docs/design/DESIGN.md` and confirm the product behavior against the owning task and implementation.
- Words on a design belong to their owner: a platform sentence that names a plugin takes the name from that plugin, so a mock-up never bakes a plugin name into shared copy ([code-quality §9](../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#9-ui-text-ownership-decision-97)).
- Maintain shared design choices only in `docs/design/DESIGN.md`.
