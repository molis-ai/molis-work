# Molis Work design guide

**Find the work. Read what changed. Take the next step.** Aim for a quiet, modern workspace with the clarity of Coss or Orca. Let content set the pace. A long reading session, a fast decision and a careful edit each deserve a different layout.

[Choose a layout](#composition) · [Workbench frame](#workbench-frame) · [Choose components](#components) · [Color and depth](#appearance) · [Interaction and recovery](#interaction) · [Workbench and plugin flows](#surfaces) · [Verify a change](#verification)

**Layer.** This guide is design guidance for the workbench and for plugin views: the Host does not check layouts or styling, and a custom layout alone is never a reason to reject a plugin. What a plugin view must do (the frame, host dialogs, the SDK and host API) is contract and lives in the [plugin view chapter](../../skills/molis-plugin-dev/ui.md).

**What to keep.** Preserve agreed behavior, accessible interaction, permissions and the person's data. Confirm them against the relevant task. The [SDK](../../packages/plugin-sdk/src/ui.ts) defines component behavior and [design resources](../../packages/design-system/resources) supply the active theme and density.

**What to adapt.** Choose the layout, hierarchy and level of detail for the work at hand. The catalog shows options. Compare alternatives by whether people can find the subject, understand its state and finish the task, including on a narrow screen or after a failure.

## Composition

### Start with the activity

Decide what people came to see, what they need to change and where they should land afterwards. For a redesign, compare the same realistic content, state and viewport before changing the styling. A data schema says what can be stored, not what the screen shows: avoid generating a field for every stored property.

| Activity | Starting point | When to change the layout |
| --- | --- | --- |
| Scan tasks | Lead with names, align dates and surface the next decision in place | For comparing several properties across records, use a real table with headers, sorting and selection as needed |
| Follow progress | Let events, evidence and results read in sequence. Put actions beside the event that needs them | For comparing revisions, show the two versions or an inline diff |
| Read or annotate | Give the text a comfortable measure. Move provenance and tools to the edges | Keep a list beside the article for frequent switching. On a narrow pane, move between list and article |
| Change a preference | Show the current value. Toggle a simple choice directly. Reveal related choices and preview their effect nearby | Use a labeled form when several dependent values need validation or one save |
| Write | Make the title or body directly editable. Keep materials close to the input | For structured records, give fields visible labels, units and errors in context |
| Understand data | Show connections on a canvas, change over time on a line, comparisons on a common scale | A single total may only need a number and unit. Offer details for precise inspection |

### One sheet, one lead, one continuous path

1. **Group by proximity.** Leave more space between groups than within them. A single group heading often does the work of several boxes.
2. **Pick a lead.** Give the current subject the strongest type. A reading surface may need no primary action at all.
3. **Align what people compare.** Give names, relationship labels, values and trailing actions shared columns across related rows. An optional action appearing on hover or focus must leave the text in place. Omit columns unused by the whole group. When space runs out, move secondary facts under the name across the group. Keep the full title accessible and align expanded text with its start.
4. **Say each fact once.** Remove repeated labels and obvious defaults. Keep explanations close to the decision that needs them.
5. **Give color a job.** Use emphasis where it changes what people do next. Keep healthy background activity quiet.
6. **Reveal tools in context.** Keep essential actions discoverable. Make occasional actions available on hover, keyboard focus and touch.
7. **Preserve position.** Open an object, change it and return to the same group, filters and scroll position. Make its new place clear if it moved.
8. **Use depth sparingly.** Treat a file in a conversation or a decision with its own actions as a distinct object. Ordinary rows can sit directly on the page.

**A plugin's front page starts with `renderPageHead`.** Its name and how many there are, a search, then one filled button for the main thing people do there, on one line; how the list is cut goes under it. Import, sorting rules, management and the page's help go into the menu at the end (`more`). The head is the same width as the list, and the platform sets that width for every page. A plugin does not draw its own head.

**Keep what is rarely used off the everyday page.** Evaluation, diagnostics, model settings and management have a place in Settings or in the head's menu. A menu that would hold a single rare item is not added.

With six tasks, for example, lead with "Confirm Friday's release notes". Show the change summary and "Confirm release" on the one item awaiting a decision. Keep the other five easy to scan. After the action, show the outcome and let the person continue without finding the list again. If the next task compares three quotes, switch to an aligned table inside that detail. Keep the eventual recipient, chosen quote and send action together. The same flow can use a list, a table and a decision without making the whole page a form.

When revisiting an existing page, keep its agreed interactions until the owning task changes them. A catalog example can inform a redesign without committing every other page to the same layout.

The catalog's composition examples use a reference budget per screen of 4 framed boxes, 10 shadows, 12 buttons, 420 characters, 5 text colors and 4 type sizes. Compare the same content at the same width. A higher count invites a look at repetition. Keep the detail needed for a comparison or an informed decision.

### Workbench frame

Every page, including a plugin view, sits in this frame. Try it in the catalog at `?chapter=workspace`.

- **Top: how pages are laid out.** The project's home, the tabs, "＋" and, at the right end, only the split. A split pane's tabs start over the first words of its own page, in the same strip; under another pane they are the head of its own page. The current tab of the page in use has a soft fill. A tab is a glyph and a name, without its plugin's colour.
- **Bottom: what is always at hand.** Three circles for you, the project and the plugins. In the personal space a fourth comes before them while something waits to be published: it carries how many, its panel chooses the projects, sends and says what came of it, and it goes when nothing waits. One input: a single row while the words fit, growing upward past it, with how things stand as its first circle and next steps as its first row. The tools that open a block on the right; what does not fit goes behind "More".
- **An empty project begins at the input.** While a project's home holds nothing and nothing has been said there, the bar's input stands in the middle of the page as the tall two-row input of a new maximized conversation: the project's name over it on the line its words begin at, and the ways to begin under it as one row of words (bring material, up to three ready-made setups by name, the rest behind one word), each explained in a single line under the row while it is pointed at. No button, rule or kicker stands there; the page keeps its own controls where they always are. It is the same input, moved: with the first words it goes back to the bar, seen going, and the name goes to the page's head. It stays in the bar when two pages share the window, on a narrow window and while a conversation is open, and the page then says the same ways as two quiet rows. Opened from the list of projects it is seen rising from the bar once the bar has settled; any other load finds it in place. What the conversation proposes for the project comes back as one card at the end of that conversation, with each part a tick and the person's own press to take it.
- **Keep the reading column still.** In a single pane, center the column on the window, over the input. Opening or resizing either side uses the empty margins first. Only when a side reaches the column does the page move just enough to clear it, then narrow if necessary. Restore its position as space returns. In a split, center each page in its own pane. Keep text start-aligned and give canvases, comparison views and tables their working width.
- **Left: one text directory, closed until asked for.** It lists the plugins whose pages are in front, as quiet words in groups. Grey is at rest, darker has news and a dot marks the current one. Its words stand on the same ground as the page beside it, with no line, tone or shadow between the two. Where space runs out, float the words directly over one translucent blur across the page. Let the colours underneath show through. Settings and the maximized assistant follow the same rule. A row may carry a word or two after its name and one thing to do without opening it. Both stay quiet until the row is pointed at, has the focus or is done. In a project, what was published to it is a group of its own whatever plugin is in front. When the person goes from the matters page into a plugin to do one of them, the line of matters takes this column until they put it away: the same line shrinks into place, the current matter stays at full strength while they type, and a switch above it brings the directory back. Where the column does not fit, it becomes one row above the page.
- **Right panel.** Show one tool at a time from the top edge of the tabs to just above the bar. In a maximized assistant leave the top controls clear. The panel floats a tone higher in the dark with a hairline and a faint shadow. The page gives way. Start at 320px independently of how many tools fit below. Keep manual sizing by drag and keyboard until the divider is double-clicked. Protect 320px for a visible file, expanded record, confirmation or desktop picker without changing the saved width. Keep the other views mounted and reachable through the title. Give text, actions and a writing field separate space. With pages side by side and less than 400px for each, the directory steps back and still opens over the page.
- **One ground without an edge.** In both themes the page, the directory, the tabs and the bar stand on one ground: no frame, no corner, no second tone. Two pages side by side or stacked are parted by 20px of space and one 56px line half way along it, which thickens under the pointer and is the handle. Do not draw a longer line there: a full one turns the window into a table.
- **Words go out at the bar.** A page and the directory fade over the last 40px above the bar (12px on a phone), at the same height everywhere. A page therefore paints no full-page ground of its own, and keeps what must stay readable, such as a pinned button, 36px clear of its foot. The page itself ends above the bar, so a view never reserves room for it.
- **Progress is said in one place.** A conversation's task board has one line for a task and no totals or results. Pressing a line opens its record in a tab of the same conversation, with who did the step, the files it changed and the commands it ran at the head. A step nobody has begun has no record yet: pressing it lets its words be written in its own line, where the name stood, in the line's type and with no box (Enter, or the key shown after the words while they are written, sends them), and opens what else can change right under it as quiet words, each with its menu under them: what comes first, who does it, and at the far end of the last line taking it off; on the person's own step also how it went, with an optional line. A new step is written the same way, where the way to add one stood. The changes come down from their line over `--dur-move` and give their room back over `--dur-hover`. A step that was begun and then stopped for the person opens both. No change opens a dialog.

When a plugin opens a modal, its own backdrop covers the page inside its frame. The workbench dims and blocks input only outside that frame. Check that a long dialog still scrolls with the wheel and that a click over the bar cannot open a menu. Hiding the frame, including under a preview of another view, releases the workbench. Returning to the same open dialog dims and blocks the workbench again.

## Components

| Intention | Shared behavior and choice of control |
| --- | --- |
| Act | At most one `primary` per visual plane. [`renderButton`](../../packages/plugin-sdk/src/ui/state-ring.ts) defaults to it, so choose variants explicitly. Use `ghost` for quiet tools, `secondary` for a clearly separate action, a real link for navigation, and a named danger action for destruction |
| Switch views | For a short row of labels changing what appears in one area, use text tabs or a toggle group with `data-view-switch`. Give the current label `--accent-strong` and the title weight, the others `--muted` and the body weight. Keep the hit area and keyboard focus. Leave out the track, moving chip, rule and shadow. This applies to local views and list scopes. The workbench tab strip and closable records keep their own navigation |
| Select a value | Use a segmented control for one value among a few, such as the interface language. Use a switch for an independent on/off value. Show selection with text, a check or position. Let people clear filters and leave multi-select without losing focus |
| Inspect or edit | Start from readable content. A single property can open in place. Longer edits can use a detail area. Keep the save scope clear and pair actions within that scope. A placeholder cannot replace a field label |
| Identify state | Use the owner's [state](../../packages/contracts/src/platform/ui-core-types.ts) with `renderStateRing` or `renderStatusMark` and an accessible name. Reserve tags for distinctions that affect scanning or action. Leave dates and sources as text. Never invent progress |
| Open a temporary layer | Anchor a menu to its trigger. Keep the source visible for a contextual edit. Use a modal when the person must decide before returning. Keep a way out and restore focus |
| Find a place in a long read | Use the [reading index](../../packages/plugin-sdk/src/ui/reading-index.ts) beside the scroll area. With two or more headings, open the full outline from quiet marks on the right or the current chapter at the top of a narrow pane. Conversations put the marks on the left and preview one loaded exchange at a time. Follow the reading position independently of the caret. Only a deliberate jump moves focus into the text |

**Reuse behavior, compose freely.** Check the [SDK primitives](../../packages/plugin-sdk/src/ui) and [catalog](../../tooling/design-board/README.md) for the behavior first. Recompose them when the layout gets in the way. Extend a shared part when the missing behavior belongs there. A specialized editor, canvas or timeline can own its layout and gestures. Keep common controls, themes, keyboard access and focus consistent. These are design recommendations for third-party authors. A custom layout alone is never a reason to reject a plugin at install or runtime. Add reusable variants to the catalog. A single business layout can stay local. When a shared part gets in the way, describe the missing behavior and show a working alternative. Avoid forcing the task into an ill-fitting component.

Use semantic buttons, links, labels and inputs with shared `mw-*` treatment. Use `mw-menu` for choices and themed date, color and range controls. A hidden native select or file input can hold the value. Keep native dialog semantics with product styling. Use host dialogs in place of `window.alert`, `window.confirm` and `window.prompt`.

### Tables and cards

- **Tables** work when people compare the same facts across items. Give names room, keep dates aligned and right-align tabular figures with their units. Show missing values distinctly from zero. Keep headers aligned with cells and let only the table scroll sideways. After an edit, check the value on reopening the same row. Counts must describe the visible scope.
- **Cards** suit an independent object with its own context, such as an attachment, a source preview or an approval. Show what it is, why it matters now and the relevant action. Reveal details on demand without hiding consequences. Keep a single action path when a compact card opens a fuller version.
- **Specialized tools** can keep their own structure. In a diff, show changes and context and make the selected scope match the write. In a canvas, preserve position and selection, label nodes by their purpose and keep a keyboard route to edit them. Pair a slider with precise input only for a genuinely continuous value.

### Data charts

A plugin gives figures and the platform draws them (`renderPresentationBlock`), so the same figures look alike on every page. Offer only the looks the data carries. Say what is missing in words and leave the gap open.

Name the subject, period and unit. Let a finding lead when the data supports it. Start with one scale and one ink. Highlight a comparison, exception or current period with labels or marks as well as color. Match legend entries to their readings. Name the denominator for shares. Multiple answers may overlap, so use independent bars when they do. Label the reference and observed values for an exception. Keep gaps distinct from zero. A total alone cannot establish a trend. Offer readable values on focus and touch as well as hover, with a text summary. Check what the caller must add to the [chart renderers](../../packages/plugin-sdk/src/ui/interaction.ts) for that particular interaction.

## Appearance

### Where an edge earns its place

Remove a line and look again. If the groups still read clearly and the action is easy to find, keep the space. If people lose the input boundary, a row relationship, a layer edge or the keyboard focus, make it visible. A search field inside a toolbar should read as one control, even if several elements implement it.

| Level | What to draw |
| --- | --- |
| Sheet | The window is one ground and the work stands on it without an edge, in both themes ([decision 110](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-110)): no line, corner, shadow or second tone around the text or a split. Only a card on the right adds `--sheet-shadow`, a 1px hairline with a faint drop, and stands a tone up in the dark. Where dense rows or settings need a divider, start a `--line` hairline on the text axis |
| Piece | Give a small thing on a sheet `--lift-1`: the current workspace tab, a turn key, the chosen value in a segmented control |
| In hand | Give what is being written or decided `--lift-2`: the input, a decision with its own actions |
| Well | Set a related group back with `--surface-soft` or `--rail`. A `.mw-well` needs no inner frame or shadow. Finding and jotting a line are wells too: `type="search"` draws one by itself and gains its edge with the caret. A field to fill in keeps its border |
| Group of settings | Title, space and the hairlines between its rows. No frame around it |
| Current | In a directory or a task board, mark the current row with the small accent dot before it and no ground. In a denser list, use `--nav-active`. Reserve `--amber` and `--amber-soft` for a decision, approval, question or urgent attention that needs the person. Keep it legible when the window loses focus |
| Floating | Menus, dialogs and popovers use `--lift-3`. A raised thing carries its edge in its shadow, so never add a border to it. Avoid glow and colored shadows |

**Rows at rest.** Mark a handled, archived or switched-off row with `data-dimmed`. Base styles make its text quieter and keep its buttons, links and fields at full strength, so restoring or opening it stays easy; no style feature is needed.

**Shared control defaults.** `--action` marks the primary action. Shared secondary buttons and standard inputs keep their paper fill, 1px `--control-border` and subtle depth. Icon-only ghost tools can rest bare. A text ghost button retains a fine edge. A writing surface can use a caret and focus line. The field being written in answers with one thin grey line (`--control-ring`) on its own edge, or under the words where it has no edge: no colour, no halo, no second ring. The assistant’s input keeps its accent frame. Hover changes tone without lifting the row.

**Palette.** Use semantic roles across light and dark themes. The workbench defaults to [Garden & Pottery](../../specs/garden-pottery/spec.md) (`garden-pottery`). The catalog opens in it and can follow the current workbench skin. Also check `pure-studio`, `soft-workbench`, `warm-atelier` and `folio` for shared changes. Inspect values on the palette board, reference variables in CSS. Keep hardcoded colors, custom plugin identity colors and local dark overrides out of page CSS. Let the shared object renderer handle owner tiles and bands. `--accent` carries keyboard focus on controls, links and ongoing work. Use `--accent-strong` for small text on paper. Green signals completion, red an error or destructive action. Always provide another cue. Check normal text at 4.5:1 or better on its actual background, plus focus, selection and disabled legibility. Key outlines and icons need 3:1.

**Category picker.** The workbench and catalog include the picker styles. Plugins that offer the same control include the SDK’s `categoryPickerStyles()` in their own stylesheet. The shared frame supplies the `.mw-category` surface, completed and marker roles.

**Standalone pages.** Forms, document exports and the local collaboration page can open away from the workbench. Use the SDK's `STANDALONE_PAGE_COLORS` there. It follows the viewing device's light/dark setting and keeps printing light. After a default palette change, build the design system and run `node scripts/generate-standalone-colors.mjs` before building the SDK.

**Categories.** The calendar, tab groups, component board palette and its button and document examples share the SDK's ordered `CATEGORY_COLORS`. Show the original colors in the eight-column picker with a named button, ring and check. Set `--category` on `.mw-category` to derive the marker and two sRGB fills from the page. Active items use 24% in light and 36% in dark. Completed items use 11% and 17%, keeping text opaque. Keep names, strike-throughs and status icons visible even when two colors look alike.

**Type and shape.** Use the active font scheme and its body, control and title weights. Keep CJK body tracking at zero and `text-autospace: normal`. Use native Japanese stacks for `:lang(ja)` and `.mw-num` for aligned figures. Use shared Lucide action icons in the surrounding ink, with accessible names for icon buttons. Choose `--r-tag`, `--r-control`, `--r-row`, `--r-card`, `--r-sheet` and `--r-composer` by role. Keep status tags compact with small corners. Let the active density size desktop fields. Let rows grow with their content.

## Interaction

**Keep the target steady.** Updates, counts and streaming text must leave the control under the pointer in place. Provide a keyboard route for drag actions. Preview file acceptance using the actual allowed formats. Warn before release when a mismatch is certain, defer unknown types until drop and report mixed results individually.

**Protect the edit.** Update in place. Preserve selection, scroll, focus, in-progress input and drafts through refresh. Keep what the person typed after a submit, and never ask them to resend once a write is confirmed. Restore drafts after a language change or reload. Never flash another account's or project's content. Send chat and comments on Enter, insert a line on Shift+Enter and respect IME composition, including candidate confirmation. Keep the agreed ⌘/Ctrl+Enter shortcut for editing dialogs. Preserve the person's text in storage, transmission and display, with only optional outer trimming. Keep generated titles separate and editable.

| State | Result people can see and act on |
| --- | --- |
| First use or no matches | Offer a real first action for a new collection. Keep active filters visible and easy to change or clear when nothing matches. Leave out optional suggestions when none fit |
| Unavailable | Explain missing access. Mark stale offline content. If a requested action fails, show what happened and offer a safe retry when it can help |
| Write interrupted | Keep the draft, attachments and later edits in place. If the result is unknown, offer a way to check it before resending. When only saving failed and the answer is still available, offer to save that answer again. Label the button with the exact step it repeats |
| Saving | Acknowledge the action immediately. Use [`molisBusy`](../../packages/design-system/src/browser/feedback.ts) on the affected action. It delays the spinner for short writes. Prevent duplicate submission, keep the rest usable and distinguish saved from saving |
| Reversible change | Apply directly. Offer Undo when restoration is real, then verify it restores the original object |
| Irreversible or external action | Show the target, destination and impact. Keep required confirmation, with Cancel on the left and the specific action on the right. Use danger treatment for destructive actions. Cancellation writes nothing. For file approval keep the complete change review available |
| Failure or partial success | Preserve the draft and any successful results. Identify what remains. Retry only unfinished work. Resolve uncertain external outcomes before resending. Show an interrupted turn or operation with [`renderOutcomes`](../../packages/plugin-sdk/src/ui/outcomes.ts): what is not known first, what is known apart from it, then what may be done, which never includes doing it again |
| Assistant activity | Identify the current object, relevant material and what the person can interrupt or decide. Distinguish accepted, running, waiting, generated and adopted. Recover from actual state after interruption, timeout or reopening. Keep usable results and a way to continue. Let optional AI display slots collapse when absent instead of forcing the model to fill them just to balance a layout |

### Motion

**Let new words flow into view.** Send a live AI reply through [`molisStreamText`](../../packages/design-system/src/browser/stream-text.ts) with `reveal: true`. A soft edge moves through even a single character for 320 ms. Neighbouring words overlap and clear together. Render the final reply, restored history, code, controls and the person's own messages immediately. The shared renderer handles reduced motion and hidden pages.

Give each change one legible response. Let a menu open from its trigger, a selection slide to its new position and back navigation preserve direction. Interrupt a transition when the person changes course. Avoid replaying page entrances as text arrives. Use `transform` and `opacity` for movement and reveal with `--dur-hover`, `--dur-move`, `--dur-arrive` and `--ease-quint`. Reserve `--ease-spring` for small marks no larger than 32px on either axis. A trigger opening a layer stays still. Respect `prefers-reduced-motion` and keep the outcome visible without motion.

**The frame moves as the prototype does** ([whole-product prototype](whole-product/README.md)). A block coming into the right column rises in from the right while the others glide to their places; one that goes leaves its neighbours closing up. As the column comes and goes, the edge of the sheet beside it glides aside and back with `--dur-move` (the one layout property that moves, and only then: dragging the column's width or resizing the window follows at once). Where the directory floats over the page, the page blurs in place. The top strip and bottom controls fade together, leaving only the close key where the directory switch stood. The directory lines come clear in sequence and scroll independently. On dismissal the list fades, the page clears and the controls return. Keep hidden controls out of reach and let reduced motion switch directly. This is the one blur besides fresh text and the names of the project list.

**The project list takes its time** ([how it is set](whole-product/README.md#project-entry)). It is where a person arrives, before any work is on screen to hold up. Its names are set like a film's credits on one plain ground: the one in focus comes clear and its letters open up over most of a second, the others stand back by how far they are, and one line under them says how that project stands. The first look in a window plays an opening of about a second and a half that never blocks a press. Plugin Studio is set the same way (`horizontal/plugin-studio/src/workbench.ts`): each of its screens has one thing in full ink, which comes up first and by itself (the question, what the person said, the way in view, what is being made), and the rest stands back behind it, small at the left and the name at the right on one axis. These durations, the blur and the type set in two facing columns belong to these two only; everything else keeps the tokens above.

**What went somewhere is seen going there** (spatial transfer, [`molisCraft.transfer`](../../packages/design-system/src/browser/transfer-client.ts)). Onto the Shelf, into the side column, into the input, to a tab opened behind, to another plugin: the thing lifts as it is (a wide row gathers into a card around the pressed point), crosses on `--ease-quint` while it rises and falls in one arc, gathers into a token on the way (its paper narrows with `clip-path`, the one property besides transform and opacity it moves) and is taken in where it went. The place answers once: a mark no larger than 32px springs, a control a little larger springs only its glyph, anything larger washes as `land` does, and the person's turn rings. Several to one place fly as one with a count; at most four fly at once. Nothing flies for work done out of sight: what the Assistant reads is shown only while its conversation is open, once for each plugin in a turn; what it writes always is; a value passing between two plugins flies only with one of them in front, else the tab it reached answers. The flight never stands for the outcome: the page still says what happened. Try the feel on the board (`?chapter=motion#transfer`).

**Step back, do not shout.** A window not in front lets its accent and primary action recede (`html[data-window-active="false"]`, set by the workbench and passed to plugin frames); amber, which means "your turn", keeps its strength. A bar that stays while content scrolls under it gains a hairline only once something is under it (the scroll-driven seam in [workflows.ts](../../packages/design-system/src/styles/workflows.ts)). A page shows one first-visit tip at a time; the next comes once that one is skipped ([`renderHelpFirstVisitTip`](../../packages/plugin-sdk/src/ui/on-demand-help.ts) `priority`).

### Focus and accessibility

Complete the main path by keyboard. Keep `:focus-visible` and the shared `--focus-stroke` clear of clipping and overlays. Support Escape for dismissal, contain focus in modal dialogs and return it to the trigger or a sensible neighbor. Reflect real state through appropriate names, `aria-pressed`, `aria-expanded`, `aria-busy` and `role="status"`. Explain a disabled action when the remedy is unclear.

**Compact actions.** Paint single-line buttons 28px high at every width, density and input type, from onboarding to plugin pages. Keep the fill and outline of primary, secondary, ghost, danger, danger-outline and icon actions on the same center line. The SDK sizes `sm`, `md` and `lg` vary horizontal spacing. A wide page can show more actions. Allow larger text and long labels to wrap, or move a secondary action into the menu. Keep menu rows, content cards, text links and fields sized for their own content. Keep wrapped metadata aligned with the first item and reserve the same trailing column for related rows.

**Touch windows.** Use `--compact-h` for the space a button occupies in its toolbar, including the width of square tools. It measures 28px for a mouse and 44px for a coarse pointer. A narrow pane alone changes layout. On touch, keep the native hit target at least 44 × 44px. Include links styled as actions and the controls that close pickers. The extra space above and below the painted face remains transparent and belongs to that button. Check the top and bottom edges for accidental taps on neighbors. Preserve keyboard focus, pressed, busy, disabled and high-contrast states. Use the shared button styles on dynamically inserted actions too.

The Assistant’s composer keeps a short message on the same center line as the status circle. The expanded header names the conversation. A destination other than the Assistant, and the matter the words are about, stand above the input as tags, never inside it. Expand and ＋ have no resting background. At every width ＋ offers files, references and conversation actions. While the person speaks the bar is one row with Cancel and Done. Send and its optional delivery arrow form one pill with two independent targets. Keep 44px touch targets and room for the message from 320px. See [the input specification](../../specs/unified-input-voice/spec.md#1041-工作台助理输入栏2026-12-19-一骏看过交互稿后确认).

**Exception: the desktop window's chrome.** In a fine-pointer window the titlebar, tabs and compact chrome keep desktop dimensions because touch sizing goes by the input, not by the width.

### Copy

Keep copy warm, restrained, precise, neutral and discreet about internal details. Distinguish stopping from undoing, disabling from deleting and an unknown outcome from failure. Keep raw diagnostic codes in diagnostics. Use the person's words for the object and a specific verb for the action. Prefer "Save filter" or "Delete source" over "Confirm". If a failed edit is actually preserved, say "Not saved yet. Your changes are still here, and you can try again." Remove duplicate headings and explanatory labels. Keep architecture terms out of everyday screens. Familiar developer terms such as Git and MCP belong on technical surfaces.

Name the action the control performs and the state that follows it separately. For example, a Chinese task button says 「完成」 and the resulting state says 「已完成」. Once an import succeeds, a button that dismisses the result says 「关闭」. Check the handler before reusing a status label on a control. Review each locale with matching sample content, including narrow panes and dark mode. Preserve the person's words in the product.

Use 「」 for Chinese and Japanese quotes and › for menu paths. Use sentence case, US spelling and "turn" in English, and natural です・ます in Japanese. Format numbers, dates and lists for the active locale. Keep the user's language intact. See [localization mechanics](../../skills/molis-plugin-dev/text-and-appearance.md).

## Surfaces

**Size each part where it lives.** A 600px plugin pane inside a wide desktop window can show one side of its list and detail while the host still shows a three-part work line. The pane reads its container. The host reads the window.

**Give scrolling an owner.** The workbench shell stays in its window. Keep the title and tools reachable while the list, editor or document scrolls. Let intermediate containers shrink so the content can overflow. In an embedded preview on a longer page, hand scrolling back to the parent at the boundary. A modal keeps its background still. Test from inside the controls, preview and sidebar in both directions and reach the last action.

| Surface | Product relationship to keep |
| --- | --- |
| Settings | Standalone and overlay settings share the same sections and rows. Distinguish global and project scope, title each section outside a single shared group and reveal details where needed. Avoid a box for each row. Use `renderSettingsSection`, `renderSettingRow` and `renderObjectRow` for this pattern. The page owns the inset and places help beside its title, including while data loads. Align controls to the same trailing edge, even when a selector needs its own line. Let long actions wrap before their labels overflow. Management views that browse objects can keep their list and detail relationship |
| Workbench directory | The workbench draws [optional group controls](../platform/PLUGIN-DEVELOPMENT.md#optional-controls-on-a-directory-group) beside the group title. Search opens below that title. Active filters and their clear action stay with that group. Keep the current page and the search selection in place on refresh. A partial result keeps the rows and offers retry in place of a total or an empty message. Plugins may keep their own navigation. |
| List and detail | For a full list, use the optional [directory page](../platform/PLUGIN-DEVELOPMENT.md#a-full-directory-in-the-page). It shares the page head, search and view choices. Carry the group's search and filters into the page. A board or editor can offer the same list from its page head. Keep a single list in the page, including when the left column is closed. Opening a row replaces the list with the record and Back returns to the list. Choose a layout for the task. The optional [`renderListDetailStage`](../../packages/plugin-sdk/src/ui/boards.ts) takes `mode: "focus"` for one item or `"split"` for comparison. Its [container rules](../../packages/design-system/src/styles/workflows.ts), loaded with the `list-stage` style feature, show one side when space runs out. The caller owns navigation, tab state, selection and return. Keep the main view usable with the [directory](../platform/PLUGIN-DEVELOPMENT.md#workbench-directory) closed |

## Verification

1. **Match the deliverable.** For a major interaction, try a working high-fidelity slice with realistic content first. For a narrow fix, reproduce the affected state directly. Label simulated actions and fixture data. Keep gallery-only styles, simulated data and planned APIs out of production. [Prototype kit](kit/README.md) · [Design explorations](README.md)
2. **Check the owner.** Before changing a shared part, inspect `/__ui/catalog` in developer mode. Try `?chapter=workspace`, `?chapter=composition` and `?chapter=language#palette`. [Plugin views](../../skills/molis-plugin-dev/ui.md) use the SDK and host bridge.
3. **Exercise the path.** Find the object, act, cancel or fail, recover, leave and return. Check relevant locales, long text, empty states, light and dark themes, density, keyboard and touch. Test where the layout actually changes, including short windows when scrolling matters. Inspect all five skins for shared materials. Use an isolated test environment. Report engineering results, sample behavior, actual product observations and personal acceptance separately.
4. **Review by consequence.** For a blocking finding, identify the broken requirement or the step a person cannot complete. Separate preferences, planned work and regressions, and record stylistic preferences as suggestions.

<!-- end-public-skill -->

## In this repository

These notes bind only work inside the molis-work repository.

The product's own surfaces (Home, creation flows, the work line, Feed, Shelf and Plugin Studio) are under [Product surfaces](#product-surfaces).

- **Agreed behavior.** Confirm agreed behavior against the recorded product decisions (`specs/post-anticorruption-roadmap/reference/decisions.md`), the owning task and its implementation.
- **Workbench frame.** Try it on the [component board](../../tooling/design-board/README.md) at `?chapter=workspace` and see the screens in the [whole-product prototype](whole-product/README.md). Its parts are `packages/design-system/src/primitives/workspace-frame.ts` and `packages/design-system/src/styles/chrome-layout.ts`; where they stand in the product is `apps/workbench/src/styles/workbench-frame.ts` alone. Where the conversation task board sits is in `specs/conversation-execution-ui/spec.md`.
- **Composition budget.** The budget comes from the composition examples in `tooling/design-board/src/catalog-layout.ts`. Counts alone never block a merge.
- **Components.** The craft requirements are in `specs/ui-craft-floor/spec.md`; task-specific checks for tables, cards and specialized tools are in the surface scenarios of `specs/product-experience-polish/spec.md`.
- **File approval.** The complete change review is a security invariant ([security invariants](../system/SECURITY-INVARIANTS.md)).
- **Spatial transfer.** The behavior is specified in `specs/archive/spatial-transfer/spec.md`.
- **Button checks.** Compare the painted pixels and hit areas in `tests/design-system-focus-a11y.e2e.test.ts`, then check the home header and the component board in `tests/home-plugin-rows.e2e.test.ts` and `tests/catalog-gallery.e2e.test.ts`. The shell’s touch targets are covered by `tests/touch-targets.e2e.test.ts`.
- **Copy.** The product and official plugins support Chinese, English and Japanese. Product terms are in the [glossary](../system/GLOSSARY.md).
- **Settings.** The shared sections and rows are specified in `specs/archive/screen-polish/p5-settings.md`; check `apps/workbench/src/settings-navigation.ts` for current categories.
- **Shared parts.** The [design system](../../packages/design-system/README.md) owns shared styles. Production code must remain independent of catalog code.
- **Update once.** Keep common design guidance in this file, examples on the [catalog](../../tooling/design-board/README.md), exact values in resources and business behavior in its spec. Skills describe how to find, implement and check these choices.

### Product surfaces

| Surface | Product relationship to keep |
| --- | --- |
| Home and navigation | Let the person's layout lead back to their work. Follow the [workbench frame](#workbench-frame) for new work. Tabs, panes, selected rows and content agree on the current object. Avoid duplicate navigation in split panes. Keep window controls and drag regions separate. Product flows are in `specs/product-flow-governance/spec.md` |
| Creation and editing | Respect [product-specific placements](../../PRODUCT.md#brand-commitments). Create a Goal or choose Frame content in a centered dialog. Edit relationships and handoffs against the right edge of settings. Keep spatial nodes as real objects on a canvas. These placements apply to those flows only |
| Work line · 事项线 | Follow section 16 of the work line spec (`specs/work-line/spec.md`) for the window breakpoints. What waits for the person and what is under way open from the circle at the start of the input, at every width and in every conversation, as one flat list: a row each, one of them open, the next that waits opening once one is answered. A conversation’s own line comes first in it. Keep steps, files and receipts attached to their event. Show pending decisions without taking focus. Keep the question, consequences, answer and follow-up together |
| Feed | Keep list and reader connected. Let selection open an article. Reading and deciding where it goes are separate actions. Keep source settings and previews close to their source, disclose any real effects and preserve a way back on narrow screens |
| Shelf | Keep the DropAgent interaction between materials, results and clipboard. Use the shared theme and controls. Keep file actions close to their target and preserve selection as content updates. See [Shelf integration](../../modules/shelf/SURFACE.md) |
| Plugin Studio | Let people move between the conversation and the work. Separate samples, live builds, trials and installed data. Preserve record bindings through layout changes and edits through failure. Check [Studio capabilities](../../horizontal/plugin-studio/README.md) before using a historical prototype |
