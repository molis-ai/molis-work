import { renderAlert, renderBadge, renderButton, renderCard, renderCheckbox, renderCollapsible, renderEmpty, renderField, renderFigure, renderForm, renderInput, renderKanban, renderListToolbar, renderNote, renderNumberField, renderObjectRow, renderPageHead, renderRadioGroup, renderSelect, renderSettingsSection, renderSwitch, renderTable, renderTabs, renderTextarea, renderToggleGroup } from "@molis-ai/molis-work-plugin-sdk/ui";

// Pages as plugins lay them out, of the component board's own parts: what QA's measuring has to let through, and what it has to find.

/** `says`: the words asked about. `finds`: what is wrong, in every width and theme unless `where` says otherwise; nothing of it stands for a good page. */
export interface LayoutPage { readonly html: string; readonly says: readonly string[]; readonly finds?: readonly string[]; readonly where?: { readonly width?: readonly number[]; readonly theme?: string } }

const rows = (count: number) => Array.from({ length: count }, (_, at) => renderObjectRow({ name: `Entry ${at + 1}`, hint: "10 November", action: renderButton({ label: `Edit ${at + 1}`, variant: "ghost", size: "sm" }) })).join("");
const head = renderPageHead({ title: "Expenses", count: "9", actions: renderButton({ label: "Export", icon: "download", variant: "primary", size: "sm" }) });
const form = renderForm({ header: "", body: renderField({ label: "Name", control: renderInput({ name: "name", required: true }) }), footer: renderButton({ label: "Add", type: "submit" }) });
const padded = (html: string) => `<div style="padding:16px">${html}</div>`;
const parts = padded([
  renderToggleGroup({ label: "Month", items: [{ value: "11", label: "November", current: true }, { value: "12", label: "December" }] }), renderTabs({ label: "Clients", tabs: [{ id: "open", label: "Open", selected: true }, { id: "won", label: "Won" }] }),
  renderListToolbar({ label: "Clients", search: renderInput({ type: "search", placeholder: "Search clients" }), filters: renderToggleGroup({ label: "State", items: [{ value: "all", label: "All", current: true }, { value: "late", label: "Overdue" }] }) }),
  renderSettingsSection({ title: "Shanghai, 3 days", body: renderObjectRow({ name: "Train", hint: "10 November" }) }), renderCard({ title: "This month", description: "9 entries", body: "<p>All of it</p>", footer: renderButton({ label: "Open it", size: "sm" }) }),
  renderField({ label: "Amount", hint: "In yuan", control: renderNumberField({ name: "amount", value: 38, min: 0, step: 0.01 }) }), renderField({ label: "Note", control: renderTextarea({ name: "note", rows: 3 }) }),
  renderField({ label: "Kind", control: renderSelect({ name: "kind", optionsHtml: `<option value="taxi">Taxi</option><option value="hotel">Hotel</option>` }) }), renderRadioGroup({ legend: "Paid in", name: "parts", items: [{ value: "3", label: "Three parts", checked: true }, { value: "1", label: "One" }] }),
  renderCheckbox({ name: "mine", label: "Only mine" }), renderSwitch({ name: "remind", label: "Remind me on the 25th", checked: true }), renderBadge({ label: "Late", tone: "warning" }), renderNote({ text: "Taken from your November table." }), renderAlert({ tone: "danger", title: "It failed" }),
  renderCollapsible({ summary: "How it was matched", body: renderButton({ label: "Inside" }) }), renderEmpty({ icon: "file", title: "No invoices yet", body: "Drop one here, or pick a file." }),
].join(""));
const reader = (words: string) => `<span class="mw-sr-only">${words}</span>`;

export const LAYOUT_PAGES: Readonly<Record<string, LayoutPage>> = {
  // What a look gives for these is the whole of an element, or a line of several.
  "the board's own parts": { html: head + parts, says: ["Expenses9", "November", "Shanghai, 3 days", "9 entries", "Remind me on the 25th", "No invoices yet", "Only mine"] },
  "a figure and a board of stages": { html: padded(renderFigure({ value: "2,956", unit: "yuan" }) + renderKanban({ label: "Stages", columns: ["Quoted", "Signed", "Paid", "Lost"].map(label => ({ id: label, label, note: "18,000", cards: [{ id: label, title: `${label} client`, hint: "Li Min" }] })) })), says: ["2,956 yuan", "Quoted · 1 · 18,000", "Signed client Li Min"] },
  "words in several pieces": { html: head + `<p>Total <strong>2,956</strong> yuan</p><div>Owed <b>38</b></div><div>Kept <button type="button">Undo</button></div>`, says: ["Total 2,956 yuan", "Owed 38", "Owed · 38", "Kept"] },
  "a page longer than its pane": { html: head + rows(40) + form, says: ["Entry 1", "Entry 40"] },
  "a list of its own height over a form": { html: head + `<div style="max-height:260px;overflow:auto">${rows(20)}</div>${form}`, says: ["Entry 1", "Entry 19", "Name"] },
  "a list beside a detail, one over the other in a narrow pane": { html: `${head}<style>.two>.list{overflow:auto;max-height:320px}@media(min-width:800px){.two{display:grid;grid-template-columns:280px 1fr;height:600px}.two>.list{max-height:none}}</style><div class="two"><div class="list">${rows(25)}</div><div>${form}</div></div>`, says: ["Entry 25", "Name"] },
  "a form that stays at the foot": { html: `${head}${rows(30)}<div style="position:sticky;bottom:0;background:var(--surface);padding:12px">${form}</div>`, says: ["Expenses9", "Entry 30", "Name"] },
  "a head that stays, scrolled under": { html: `<div style="height:600px;overflow:auto;display:flex;flex-direction:column-reverse"><div>${`<div style="position:sticky;top:0;z-index:2;background:var(--surface)">${head}</div>${rows(30)}`}</div></div>`, says: ["Expenses9", "Entry 1"] },
  "a wide table that scrolls by itself": { html: head + padded(`<div style="overflow-x:auto">${renderTable({ head: ["Day", "What", "Amount", "Who paid", "Where it was"], rows: [["11-10", "Train", "553", "Li Min", renderButton({ label: "Open", size: "sm" })]] })}</div>`), says: ["Where it was"] },
  "a dialog in front": { html: `${head}${rows(3)}<dialog data-open>${form}</dialog>`, says: ["Name"] },
  "words for who has it read to them as well": { html: `${head}${reader("Total spent")}<p>Total spent</p>`, says: ["Total spent"] },
  "an action that comes as the pointer does": { html: `${head}<style>.row .act{opacity:0}.row:hover .act{opacity:1}</style><div class="row"><p>One row</p><button class="mw-btn act">Remove</button></div>`, says: ["One row"] },
  "colors that take their time": { html: `${head}<div style="background:var(--surface);color:var(--ink);transition:color .4s linear"><p>Fades over</p></div>`, says: ["Fades over"] },

  "a control under something else for good": { html: `${head}${rows(30)}<div style="position:relative">${renderButton({ label: "Pay now" })}<div style="position:absolute;inset:0;background:var(--paper)"></div></div>`, says: ["Expenses9"], finds: ["blocked"] },
  "a bar over the last of a list": { html: `${head}${rows(30)}<div style="position:fixed;inset:auto 0 0;height:120px;background:var(--surface)"></div>`, says: ["Expenses9"], finds: ["blocked"] },
  "words under something else for good": { html: `${head}<div style="position:relative"><p>Amount due</p><div style="position:absolute;inset:0;background:var(--paper)"></div></div>`, says: ["Amount due"], finds: ["covered", "missing"] },
  "words cut off in a narrow pane": { html: `${head}<style>@media(max-width:330px){.cut{width:10px;overflow:hidden;white-space:nowrap}}</style><div class="cut">Total amount 2956</div>`, says: ["Total amount 2956"], finds: ["clipped", "missing"], where: { width: [320] } },
  "a control pushed out of the pane": { html: `${head}<p>Here</p><div style="position:relative;height:40px"><button class="mw-btn" style="position:absolute;left:2000px">Save it</button></div>`, says: ["Here"], finds: ["clipped"] },
  "words nobody can make out in the dark": { html: `${head}<style>[data-resolved-theme=dark] .dim{color:#222;background:#222}</style><div class="dim">Outstanding balance</div>`, says: ["Outstanding balance"], finds: ["contrast"], where: { theme: "dark" } },
  "words for who has it read to them alone": { html: head + reader("Total spent"), says: ["Total spent"], finds: ["missing"] },
  "words that are a part of others": { html: `${head}<p>Save failed</p><div>Send <b>failed</b></div>`, says: ["Save", "Send", "Expenses"], finds: ["missing"] },
};
