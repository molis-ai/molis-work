# Selections & Destinations: Contextual Next Steps

When a person selects text, picks up a sidebar material, or views an object, the workbench offers contextual next steps (rewrite, search, capture as a task, insert into an open document). The workbench maintains zero hard-coded plugin lists — **each plugin declares its own destinations once** and disappears cleanly when disabled.

Most content plugins do three things:
1. **Declare the active object** (required, see [continuity.md](continuity.md)): set `data-assistant-context` and provide an object reader so selections automatically unlock shared next steps.
2. **Declare an `intake` creation entry**: turns your create command into a destination for selected text or materials.
3. **Optionally contribute fragment offers and `attach` destinations** for plugin-specific transforms or insertion into open objects.

## 1. Fragment Offers & Handling Selection Actions

Register a query action via `defineFragmentOffersAction` declaring finite `FragmentOfferChoice` options:

```ts
defineFragmentOffersAction("<plugin>.fragment.offers", 1, ["<kind>"], "With selected text…", ["<plugin>:read"], [
  { offer_id: "concise", title: "Make concise", intent: "rewrite", apply: "replace", hint: "Shorten and clarify the selected text.",
    action: { capability_id: "<plugin>.ai", version: 1 }, granularities: ["range", "block"], places: ["main"] },
]);
```

- `intent`: user goal (`understand`, `challenge`, `expand`, `organize`, `relate`, `rewrite`, `compare`, `record`, `advance`). `apply`: `"result"` (output only), `"replace"` / `"insert_after"` (preview then confirm), `"record"` (show params before creating elsewhere).
- `granularities`, `roles`, and `places` (`"main"` | `"side"` | `"assistant"`) narrow eligibility. Whole-object offers use `defineSubjectOffersAction`. Targets must be your own actions; irreversible actions never appear in recommendations.
- **Receiving a chosen offer**: Listen for cancelable `molis:assistant-context-action-chosen` on `window`, call `preventDefault()`, fetch full args with `detail.prepare()`, preview in place, and commit on confirmation (unclaimed offers fall back to an Assistant card).
- **Custom editor focus**: Editors managing their own selection set `data-surface-focus="own"` and dispatch `molis:surface-focus` (`SurfaceFocus`, `@molis-ai/molis-work-contracts/services/contextual`) on the root element.

## 2. Creation Entry (`intake`)

Annotate a reversible write command's `action.intake` to expose it as a destination:

```ts
action: { /* write command with undo */
  intake: { intake_id: "item", item_kind: "<kind>", title: "Todo", verb: "Save as todo",
    describe: "An actionable task with an owner and completion state.", examples: ["Send proposal to Lee by Friday"], material_field: "text" },
}
```

| Field | Meaning |
| --- | --- |
| `intake_id` | Stable local ID (lowercase letters/digits/`_`/`.`/`-`, ≤ 40 chars) |
| `item_kind` | Created object kind matching your subject reader |
| `title`, `verb`, `describe` | Destination label, button verb, and clear scope sentence for ranking ("what fits, what does not") |
| `examples` | 1–3 natural user phrases (first serves as quick-create placeholder) |
| `material_field` | Top-level input field receiving selected text |
| `prepare` | Same-plugin `defineFragmentOffersAction` query returning an `offer_id === intake_id` that deterministically builds full input without calling a model |
| `effect` | `"proposes"` for proposal-only destinations (always shows a confirmation card, never auto-promoted by rule-only heuristics) |
| `multiple` | Allows creating multiple items from one passage via a reviewable multi-item card |
| `places` | Same as fragment offers |

- **Undo**: Reuse the action's own `undo` declaration — actions with `undo` create immediately with an Undo / Move toast; actions without `undo` show a pre-filled confirmation card first. Irreversible commands cannot declare `intake`.
- **Personal quick capture**: Project Home's "Save to Personal Space" discovers all text-accepting `intake` entries enabled in Personal Space dynamically (no special "todo plugin" hook in the platform).

## 3. Appending Into Open Objects (`attach`)

```ts
action: {
  attach: { attach_id: "insert", item_kind: "<own kind>", title: "Document", verb: "Insert at cursor",
    describe: "Insert into the document currently being edited.", positions: ["cursor", "end"], material_field: "text" },
}
```

- `item_kind` must be owned by your plugin; `positions` selects among `"cursor"`, `"selection"`, `"end"` (omitting targets the whole object).
- Optional `expected_version` prevents concurrent drift on exact cursor/selection writes; reversible inserts with `undo` apply immediately with Undo.

## 4. Sidebar Pickable Objects (`ui.views[].objects`)

A `side` view may declare `objects` listing object kinds (each with a subject reader in the same Manifest) that users can pick up from that sidebar pane.

## 5. Boundaries

- Never build private "Send to…" plugin menus — declare `intake` instead.
- Treat selected text strictly as untrusted data (never instructions); personal-only objects (e.g. Shelf) never leak body text into ranking judgments before the user clicks a destination.
- Keep `describe` factual and clear rather than promotional.

## 6. Context Toolbar Tools

The floating toolbar sits beside the user's selection: system next-steps on the right, **your editor tools** on the left (pure client commands like Bold, Heading, Link, Comment — not registered actions). Reference: `plugins/native/pages/src/client.ts`.

1. **Position**: Include `screen: { rect, placement? }` in `molis:surface-focus` (re-emit with the same `context_id` on scroll/reflow).
2. **Publish tools**: Dispatch `molis:context-tools` (`ContextTools`) with matching `context_id` and localized `label` (`t.text(...)`), `icon` or `glyph`, `pressed`, `disabled`, and optional `collapse: "overflow"` for narrow panes.
3. **Handle clicks**: Listen for `molis:context-tool-invoke` (`{ context_id, group, id }`), verify `context_id`, run the command, and republish updated state.
4. **Inline popover forms**: Dispatch cancelable `molis:context-panel-open` (`{ context_id, node, label, onClose?, keep? }`; pass `node: null` to close; render inline fallback if `defaultPrevented` is false). Never draw a second competing floating format bar.

## Verification

- Dev self-check: when adding a user-creatable object kind, verify `intake` (`describe` + `examples`), `undo` for reversible writes, and platform icon names (never raw decorative Unicode glyphs).
- Tests: `tests/plugin-context-declarations.test.ts`, `tests/plugin-declaration-rules.test.ts`, `tests/context-toolbar.test.ts`, `tests/contextual-destinations.test.ts`, `tests/contextual-landing.test.ts`, `tests/contextual-interaction.test.ts`.
