# The component board, as code

Every control, list, table, notice and chart on a plugin's pages is a part of the workbench's component board. Pick it here for what it is for, and call its function. A page looks its own way only when the person asked for that, in words, with a picture or by drawing.

- **Import the parts** from `@molis-ai/molis-work-plugin-sdk/ui`. Each function returns HTML. A page takes functions only from the SDK's entries for it (`/ui`, `/browser` and the others this Skill names), and from the main entry `@molis-ai/molis-work-plugin-sdk` nothing but types (`import type`): that entry needs Node, which a page does not have, and the build refuses it. Write no `<button>`, `<input>`, `<select>`, `<textarea>`, `<table>` or `<details>` yourself.
- **Text or HTML.** A name, label, hint, title, value or cell is text, and the part escapes it. `body`, `control`, `actions`, `action`, `filters`, `items`, `header`, `footer`, `start` and `end` take HTML: give them other parts, and pass your own text through `escapeHtml`.
- **The platform scrolls your page** when it is longer than its pane. Let it grow with its content. Give a part `height: 100%` and `overflow: auto` only when several areas scroll apart, as in a list beside a detail.
- **Your own styles only place the parts**: grid, flex, gap, widths, margins, padding, overflow. Colours, borders, type, corners and shadows come with the parts. Small print is `<small>`. A figure that changes or lines up with others is `class="mw-num"`.
- **Listen by attribute.** Give a part `attrs: { "data-act": "add" }` and read it in one click listener on `host.root`. An event attribute such as `onclick` is dropped.
- **Nothing here fits?** Look at the row above and below it first. If the board really has no part for what the person asked, do not draw one: tell them what it cannot do and what it does instead, before you build and again at the end.

## The page a tool has by itself

A tool is always something the person can see. Until they need a page of its own, `src/client.ts` is the standard one, which a new draft in Studio starts with:

```ts
import { toolPage } from "@molis-ai/molis-work-plugin-sdk/browser";
import manifest from "../manifest.json";

export default toolPage(manifest);
```

It draws each action a person may call (`audiences` has `user`) from the Manifest: its title and description, a field for each input, a button and the answer. Write no code for it, declare well:

- `title_text` on the action, on each input and on each property of `output_schema`, and choices as `oneOf` with `const` and `title_text`. These are the only words on the page.
- `result_view` with `title_pointer` at the answer itself, such as `/sentence`, "5 km = 3.1 mi", in a property that says it whole in the reader's language, and `text_pointer` at a second line. The rest of the answer stands under it as rows, a list as a table, in which an object inside a row has a column for each of its values ("Customer · Name"). So an object or a list inside a row needs its own `title_text` too. Point `truncated_pointer` at what says that a model's answer was cut short, and the page says so. An action card in a conversation shows the same.
- A query without required input is read when the page opens, and again when it changed.

Keep it for a tool that takes something and answers, and for one that only the assistant uses. Write a page of its own when the person works in the tool: things that stay there, are gone through, moved or compared.

## A whole page

```ts
import { escapeHtml, renderAlert, renderButton, renderEmpty, renderField, renderForm, renderInput, renderObjectRow, renderPageHead, t } from "@molis-ai/molis-work-plugin-sdk/ui";

type Row = { id: string; name: string; day: string; amount: string; missing: boolean };
export function page(rows: readonly Row[], failed: string | null): string {
  return renderPageHead({ title: t.text("expenses.title"), count: String(rows.length), actions: renderButton({ label: t.text("expenses.export"), icon: "download", variant: "primary", size: "sm", attrs: { "data-act": "export" } }) })
    + (failed ? renderAlert({ tone: "danger", title: failed }) : "")
    + (rows.length ? rows.map(({ id, name, day, amount, missing }) => renderObjectRow({
      name, hint: day, attrs: { "data-row": id },
      ...(missing ? { state: { label: t.text("expenses.no-invoice"), tone: "warning" as const } } : {}),
      action: `<span class="mw-num">${escapeHtml(amount)}</span>`,
    })).join("") : renderEmpty({ icon: "file", title: t.text("expenses.empty"), body: t.text("expenses.empty-note") }))
    + renderForm({ header: "", body: renderField({ label: t.text("expenses.name"), control: renderInput({ name: "name", required: true }) }), footer: renderButton({ label: t.text("expenses.add"), type: "submit" }), attrs: { "data-form": "add" } });
}
```

## Pick by what it is for

| What the page needs | Part |
| --- | --- |
| Its name, a count, its main actions, a search | `renderPageHead` |
| Something to press | `renderButton`: one `primary` on a screen, `secondary` for the rest, `ghost` in a row, `danger` for what cannot be undone |
| A few choices that are all in sight | `renderToggleGroup`; `viewSwitch: true` when it changes what the page shows |
| One line for each thing, with its state and an action | `renderObjectRow`; with `body` it opens in place |
| Pages within the page | `renderTabs` |
| The same facts compared across things | `renderTable` |
| Search and filters over a list | `renderListToolbar` |
| Things that go from one stage to the next, dragged between columns | `renderKanban`, with `bindKanban` from `/browser` |
| A heading over a set of rows | `renderSettingsSection({ title, body })`, one for each set; its `action` stands at the end of the heading |
| One thing that stands by itself | `renderCard` |
| A form | `renderForm`, and in it `renderField` around each control |
| Words, a number, a day, one of many, on or off | `renderInput`, `renderTextarea`, `renderNumberField`, `renderInput({ type: "date" })`, `renderSelect`, `renderRadioGroup`, `renderCheckbox`, `renderSwitch` |
| How something stands | `renderBadge` for a word, `renderStatusMark` for a state that moves |
| Something the person has to know now | `renderAlert`; `renderNote` for a quiet remark |
| Nothing there yet | `renderEmpty`, with the first thing to do as its `action` |
| It is loading, or how far it got | `renderSkeleton`, `renderProgress` |
| More that is seldom needed | `renderCollapsible` |
| One figure that matters | `renderFigure` |
| Figures over time, by group, as shares of a whole | `renderTrendChart`, `renderColumnChart`, `renderShareBar` |
| A question before something that cannot be undone | `await host.confirm({ title, body, confirmLabel, tone: "danger" })` |
| It is done, and can be taken back | `host.showToast` |

A board is dragged with `bindKanban(host.root, { signal: scope.signal, moved: (card, column) => host.invokeAction({ capability_id: "clients.move" }, { id: card, stage: column }), failed: tell })`, bound once: it finds the board however often you draw it. The card is in its new column at once and goes back if saving fails. Say in `moved` what else follows from the move, and offer the stage in what opens from a card too, which is how it is changed on a phone. Alt with the left or right arrow moves the card that has the focus the same way, and is how the move is checked where nothing can be dragged.

A page with `renderFigure` or a chart declares `"style_features": ["charts"]` under `ui` in the Manifest. Every other part here has its styles on every page.

## How each is called

```ts
import { renderBadge, renderButton, renderCard, renderCheckbox, renderCollapsible, renderColumnChart, renderEmpty, renderField, renderFigure, renderInput, renderKanban, renderListToolbar, renderNote, renderNumberField, renderObjectRow, renderProgress, renderRadioGroup, renderSelect, renderSettingsSection, renderShareBar, renderSkeleton, renderStatusMark, renderSwitch, renderTable, renderTabs, renderTextarea, renderToggleGroup, renderTrendChart } from "@molis-ai/molis-work-plugin-sdk/ui";

export const samples: Record<string, string> = {
  button: renderButton({ label: "Add", icon: "plus", variant: "secondary", size: "sm", attrs: { "data-act": "add" } }),
  iconButton: renderButton({ label: "Remove", icon: "trash", iconOnly: true, variant: "ghost", size: "sm", attrs: { "data-act": "remove", title: "Remove" } }),
  toggle: renderToggleGroup({ label: "Month", items: [{ value: "11", label: "November", current: true, attrs: { "data-month": "11" } }, { value: "12", label: "December", attrs: { "data-month": "12" } }] }),
  tabs: renderTabs({ label: "Clients", tabs: [{ id: "open", label: "Open", selected: true }, { id: "won", label: "Won" }] }),
  row: renderObjectRow({ name: "Train to Shanghai", hint: "10 November", icon: "file", state: { label: "No invoice", tone: "warning" }, action: renderButton({ label: "Add invoice", variant: "ghost", size: "sm" }) }),
  table: renderTable({ head: ["Day", "What", "Amount"], rows: [["11-10", "Train", "553"], ["11-11", "Taxi", "38"]] }),
  kanban: renderKanban({ label: "Clients by stage", columns: [
    { id: "quoted", label: "Quoted", note: "18,000", cards: [{ id: "c1", title: "Bowl Noodles", hint: "Li Min", body: renderBadge({ label: "Call today", tone: "warning" }) }] },
    { id: "signed", label: "Signed", cards: [] },
  ] }),
  toolbar: renderListToolbar({ label: "Clients", search: renderInput({ type: "search", placeholder: "Search clients", attrs: { "data-search": "" } }), filters: renderToggleGroup({ label: "State", items: [{ value: "all", label: "All", current: true }, { value: "late", label: "Late" }] }) }),
  section: renderSettingsSection({ title: "Shanghai, 3 days", body: renderObjectRow({ name: "Train", hint: "10 November" }) + renderObjectRow({ name: "Hotel, 2 nights", hint: "10 November" }) }),
  card: renderCard({ title: "This month", description: "9 entries", body: "<p>…</p>", footer: renderButton({ label: "Open", size: "sm" }) }),
  field: renderField({ label: "Amount", hint: "In yuan", required: true, control: renderNumberField({ name: "amount", value: 38, min: 0, step: 0.01 }) }),
  day: renderField({ label: "Day", control: renderInput({ name: "day", type: "date" }) }),
  words: renderField({ label: "Note", control: renderTextarea({ name: "note", rows: 3 }) }),
  select: renderField({ label: "Kind", control: renderSelect({ name: "kind", optionsHtml: `<option value="taxi">Taxi</option><option value="hotel">Hotel</option>` }) }),
  radio: renderRadioGroup({ legend: "Paid in", name: "parts", items: [{ value: "3", label: "Three parts", checked: true }, { value: "1", label: "One" }] }),
  checkbox: renderCheckbox({ name: "mine", label: "Only mine" }),
  switch: renderSwitch({ name: "remind", label: "Remind me on the 25th", checked: true }),
  badge: renderBadge({ label: "Late", tone: "warning" }),
  status: renderStatusMark({ label: "Reading", state: "running" }),
  note: renderNote({ text: "Taken from your November table." }),
  empty: renderEmpty({ icon: "file", title: "No invoices yet", body: "Drop one here, or pick a file.", action: renderButton({ label: "Pick a file", size: "sm" }) }),
  loading: renderSkeleton(),
  progress: renderProgress({ value: 6, max: 9, label: "6 of 9 matched" }),
  more: renderCollapsible({ summary: "How it was matched", body: "<p>…</p>" }),
  figure: renderFigure({ value: "2,956", unit: "yuan", change: { direction: "up", label: "12% more than in October" } }),
  columns: renderColumnChart({ caption: "By month", columns: [{ label: "Oct", value: 2640, valueLabel: "2,640" }, { label: "Nov", value: 2956, valueLabel: "2,956", current: true }] }),
  trend: renderTrendChart({ caption: "Owed", series: [{ name: "Owed", values: [3, 5, 4], summary: "5 at most, 4 now" }], start: "1 Nov", end: "30 Nov" }),
  shares: renderShareBar({ caption: "Where it went", total: "2,956", parts: [{ name: "Hotel", value: "1,280", share: 0.43, shareLabel: "43%" }, { name: "Other", value: "1,676", share: 0.57, shareLabel: "57%" }] }),
};
```

