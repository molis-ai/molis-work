# Generated Plugins: Experience and Visual Standards

Lead design, whole-page UI, and visual review all use these standards. The person's explicit task and preferences come first. Molis controls, themes, and the current capability catalog define what can be built. Make their work effortless enough that they want to keep using it.

## Design for the Task

Decide whether the person mainly acts, reads, or compares; in mixed workflows, decide what matters most right now. Quiet notes come from generous reading room and rhythm; brisk task lists from compact rows with nearby actions; financial comparisons from consistent units and aligned columns. Renaming a heading never justifies stamping one layout onto every task, and decoration never creates real distinction.

Before freeze, the experience stage may reorganize draft parts and supply `scenarios` with concrete material and observable outcomes without altering operations or permissions. Lead design uses these to bind parts and author real acceptance: `journey` explains where to start, act, see results, and continue or return; `purpose` explains which step each part serves. Starting a first-time journey with creation does not mean the creation form should dominate every populated visit. The UI stage uses `summary` to name main content, primary action, layout tradeoff, and narrow-screen order. Return only the current stage's requested JSON—no extra reports, scores, or undeclared keys.

## Journey and States

- On first open, surface core content and the clearest next action immediately. Empty states point to a real working control—never force feature lectures or irrelevant configuration first.
- Keep actions close to their objects: filters next to the list, record actions on the record, feedback beside the trigger. Skip extra selection, disclosure, or confirmation steps when an action can be direct; reserve catalog confirmation dialogs for genuinely risky actions.
- Match container weight to frequency and input burden: one or two frequent fields inline, occasional multi-field forms in a side Sheet, Dialog only for focused interruptions requiring judgment. Neither dump every form onto the first screen nor bury every form in overlays.
- Close every task cleanly: saving displays the result, failures explain what happened and preserve input with a next step, and returning restores prior scroll/selection context. Use existing result, prefill, and selection bindings; never promise autosave, undo, or navigation that the contract lacks.
- Cover empty, loading, failure, success, and long-content states. Host controls handle theme, keyboard focus, disabled states, and error recovery. The UI stage cannot add operations or rewrite acceptance to cover functional gaps.

## Information and Hierarchy

- Give primary space to what the person reads, acts on, or compares most; demote source, date, and explanatory chrome. A prominent primary button does not justify making its form the largest block. Risky and infrequent actions stay quiet.
- Build clarity through grouping, alignment, spacing, and typography: tight within groups, open between them. Hold one clean left edge and column axis per page, align tabular numbers, and communicate status with icons and semantic tokens before verbose prose. Prefer a continuous work surface with separators only where needed instead of wrapping every field or paragraph in equal-weight cards. Density serves the task—blank space alone is not elegance.
- Reading surfaces need complete bodies, recognizable sections, and comfortable line measure without metadata crowding the text. Scanning lists keep only decision-making fields (internal IDs stay in bindings). Comparisons use aligned rows/columns and shared units (use Table where justified; never slice prose into metric cards).
- A directory summary helps locate a record while detail helps read it; having both on screen is not automatically redundant. Remove repetition serving the same purpose in the same spot, and choose either a standalone body or collection detail—never both, and never treat a summary as full body text.
- Reuse Host controls, fonts, colors, radii, states, and motion. Express personality through layout rhythm and content rather than inventing new fonts, gradients, shadows, or icon sets. Use `measure: reading` for long text, appropriate `density` for actions, and `gap` / `ratio` for sections using exact vocabulary values.

## Copy and Responsive Layout

- Write warm, restrained, neutral everyday copy ([text-and-appearance.md](text-and-appearance.md)): headings name content, buttons use specific verbs (never "OK / Submit"), US English uses Sentence case and natural contractions (`isn’t` / `hasn’t`), Japanese uses polite `です・ます`. Skip filler ("you can…", "are you sure…") and all internal/AI jargon (`host`, `projection`, `cursor`, `provider`, `caller`, `stand-in`, `runtime`, `agent`, `prompt`, raw error codes, or field names). Reassure the person that existing content remains safe on failure. Empty states pair "No <items> yet" with one plain sentence and a real control.
- The Host renderer provides Scheme A **Help** (from `contract.help` or a truthful summary of declared pages and `effects`) and `.mw-facts` pre-action facts before operations that call models, generate images, contact external services, or delete irreversibly. Keep first screens focused on work and never claim capabilities absent from the contract.
- Narrow layouts reorder by priority: keep core content and primary action first, secondary info after, linking directory and body with the existing return path. Design for narrow embedded Workbench panes as well as full windows, and never shrink text to force desktop layouts.
- Long titles, long bodies, crowded rows, and narrow actions must remain readable and reachable; reflow preserves filters, selection, and return context. Verify behaviors invisible in static screenshots through live browser interaction.

## Motion Explains a Change

Every motion must confirm an action, explain a state change, or preserve spatial continuity. Show real arrivals after saving, completion feedback, or opening detail; never animate initial loaded data as newly arrived, stagger regions sequentially, or slow frequent actions with decorative bounce.

The Host controls motion timing, easing, and reduced-motion preferences. Choose supported components rather than outputting animation configs, CSS, or scripts. Never make the person wait on animation to keep working, preserve clear feedback under reduced motion, and name missing behavior rather than faking it.

## Review from Evidence

Review core task completion, hierarchy, reading/scanning/comparison, spacing, and copy. Report at most five useful issues ordered by task impact—never pad quotas with personal style tastes or output an aesthetic score.

Format each finding as: `screenshot label · page/part: observable evidence → impact on the task → specific change`. Verify actual part purpose, bindings, field mappings, and rendered kind. Keep every change inside the current catalog and frozen contract—never remove required parts, add capabilities, or invent options. Apply these standards with judgment, not as a checklist forcing defects.

Interpret screenshots accurately: previews omit the Workbench tab strip; a Sheet opener and its inner submit can share one command; unselected, expanded, light, and dark are separate states. Shared words between summary and body do not prove redundancy, and an uncaptured dialog, loading, or error state is not missing. Static images cannot verify motion timing, reduced motion, focus restoration, keyboard navigation, or touch targets—mark those `unverified` when evidence is absent.

Return only the structured issues JSON requested for review, distinguishing `presentation` (adjustable now), `design` (revisit design), `host` (platform capability), and `unverified`. Auto-revise only `presentation` findings grounded in an actual screenshot target and supported property; hold all others for confirmation. Perform one concentrated revision with at most one confirmation round, keeping disputed suggestions rather than looping toward zero issues.
