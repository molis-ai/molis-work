/// <reference lib="dom" />

import { actionFieldInput, actionFieldLabel, actionFieldLabelSource, actionFieldOptions, actionFieldValue, presentActionResult, validActionResultLinkRef, validActionResultSummaryRef, type ActionResultView } from "@molis-ai/molis-work-contracts/platform/actions";
import { PAGE_REQUEST_PROPERTIES } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { TextRef, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { isRecord } from "../json-value.js";
import { withAudiences } from "../open-actions.js";
import { renderTable } from "../ui/composer.js";
import { renderEmpty, renderNote } from "../ui/feedback.js";
import { renderField, renderInput, renderNumberField, renderObjectRow, renderSelect, renderSwitch, renderTextarea, renderToggleGroup } from "../ui/field.js";
import { escapeHtml } from "../ui/html.js";
import { renderPageHead } from "../ui/page-head.js";
import { renderButton } from "../ui/state-ring.js";
import { pluginTextOwner, resolveManifestText } from "../ui/text-lookup.js";
import { say, t, tryUiText } from "../ui/text.js";
import { isAbort } from "./content-and-dom.js";

/** The part of a Manifest the page is drawn from. A `manifest.json` brought in as it is fits. */
export interface ToolPageManifest {
  readonly plugin_uuid: string;
  readonly name: string;
  readonly name_text?: TextRef;
  readonly actions?: readonly unknown[];
  readonly ui?: unknown;
}

type Schema = { readonly type?: unknown; readonly properties?: Readonly<Record<string, Schema>>; readonly required?: readonly string[]; readonly items?: Schema; readonly title?: string; readonly title_text?: TextRef;
  readonly description?: string; readonly default?: unknown; readonly minimum?: number; readonly maximum?: number; readonly maxLength?: number; readonly anyOf?: readonly Schema[]; readonly oneOf?: readonly Schema[] };
interface Declared { readonly capability_id: string; readonly operation?: string; readonly action?: { readonly title?: string; readonly title_text?: TextRef; readonly description?: string; readonly description_text?: TextRef;
  readonly kind?: string; readonly effect?: string; readonly audiences?: readonly string[]; readonly input_type?: string; readonly input_schema?: Schema; readonly output_schema?: Schema; readonly result_view?: ActionResultView } }
type Control = "text" | "long" | "number" | "whole" | "switch" | "choice" | "date" | "datetime";

const LONG_TEXT = 300, ROWS = 100;
/** How a long answer is asked for a part at a time: the page asks for the next part itself, so nobody is asked to fill it in. */
const PAGING: ReadonlySet<string> = new Set(Object.keys(PAGE_REQUEST_PROPERTIES));
/** What a schema says apart from "or nothing". */
const plain = (schema: Schema): Schema => {
  const list = (schema.anyOf ?? schema.oneOf)?.filter(one => one.type !== "null");
  return list?.length === 1 ? { ...list[0], ...(schema.title ? { title: schema.title } : {}), ...(schema.title_text ? { title_text: schema.title_text } : {}) } : schema;
};
const typeOf = (schema: Schema): unknown => Array.isArray(schema.type) ? schema.type.find(one => one !== "null") : schema.type;
/** How a person fills a field in; null for what is not filled in by hand: a list, an object. */
function controlOf(given: Schema): Control | null {
  const schema = plain(given), type = typeOf(schema);
  if (actionFieldOptions(schema)) return "choice";
  if (type === "string" || type === undefined && !schema.properties && !schema.items) return actionFieldInput(schema) ?? ((schema.maxLength ?? 0) > LONG_TEXT ? "long" : "text");
  return type === "number" ? "number" : type === "integer" ? "whole" : type === "boolean" ? "switch" : null;
}
const isScalar = (value: unknown): value is string | number | boolean => typeof value === "string" || typeof value === "number" || typeof value === "boolean";

/** Places the parts and nothing else: the answer is the one thing on it that is large. */
const STYLES = `<style>
.tool-page{display:grid;gap:20px;align-content:start;box-sizing:border-box;width:min(100%,720px);padding:8px 0 32px}
.tool-page form{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr));gap:12px;align-items:start}
.tool-page :is([data-wide],[data-foot]){grid-column:1/-1}
.tool-page [data-foot]{display:flex;flex-wrap:wrap;align-items:center;gap:12px}
.tool-page [data-answer]{display:grid;gap:12px;min-width:0;overflow-x:auto}
.tool-page [data-lead]{margin:0;font-size:28px;font-weight:500;line-height:1.35;overflow-wrap:anywhere}
.tool-page :is(p,h3,h4){margin:0}.tool-page h3{font-size:14px}.tool-page h4{color:var(--muted);font-size:13px;font-weight:400}
</style>`;

/**
 * The page a tool has when nobody asked for one of its own: what its actions take, to fill in and press, and what they answer, all drawn from
 * the Manifest with the parts of the workbench's component board. A tool that only the assistant uses is still something a person can see and
 * try. `export default toolPage(manifest)` is the whole of `src/client.ts`.
 */
export function toolPage(manifest: ToolPageManifest): (host: UiPluginClientHost<HTMLElement>) => void {
  const owner = pluginTextOwner(manifest as Parameters<typeof pluginTextOwner>[0]);
  const said = (original: string, ref: TextRef | undefined): string => resolveManifestText(owner, original, ref, ({ key }, words) => tryUiText(key) ?? words);
  const own = (ref: TextRef): string | undefined => said("", ref) || undefined;
  const label = (key: string, schema: Schema | undefined): string => actionFieldLabel(key, schema, tryUiText, own);
  /** What the answer calls something. It has its own word, or the one the person filled the same thing in under; what has neither is nothing they were meant to read. */
  const worded = (schema: Schema | undefined, taken?: Readonly<Record<string, Schema>>) => (key: string): string | null => {
    const one = [schema?.properties?.[key], taken?.[key]].find(given => given?.title_text ?? given?.title);
    if (one) return label(key, one);
    const usual = actionFieldLabelSource(key, undefined, tryUiText);
    return key !== "id" && !taken?.[key] && usual.defaultKey ? usual.label : null;
  };
  const shown = (key: string, value: unknown, schema: Schema | undefined): string => actionFieldValue(key, value, schema && plain(schema), tryUiText, own);
  // What only answers the platform, by a type of the platform's own, is nothing a person asks for.
  const actions = (manifest.actions ?? []).map(withAudiences).filter((one): one is Declared => isRecord(one) && isRecord(one.action) && !(one as unknown as Declared).action!.input_type && ((one as unknown as Declared).action!.audiences ?? []).includes("user"));
  const titleOf = ({ capability_id, action }: Declared): string => said(action!.title ?? capability_id, action!.title_text);
  const fieldsOf = ({ action }: Declared): [string, Schema][] => Object.entries(action!.input_schema?.properties ?? {}).filter(([key, schema]) => !PAGING.has(key) || schema.title_text !== undefined);
  const needs = ({ action }: Declared, key: string): boolean => action!.input_schema?.required?.includes(key) === true;
  /** Something it cannot do without is not filled in by hand: a file, a list the assistant puts together. */
  const beyond = (one: Declared): boolean => fieldsOf(one).some(([key, schema]) => needs(one, key) && controlOf(schema) === null);
  const reads = (one: Declared): boolean => one.operation === "query" && !(one.action!.input_schema?.required?.length);

  function fieldView(one: Declared, key: string, given: Schema): string {
    const control = controlOf(given), schema = plain(given), required = needs(one, key), name = label(key, given), value = isScalar(schema.default) ? schema.default : undefined;
    if (control === null) return "";
    if (control === "switch") return `<div>${renderSwitch({ name: key, label: name, checked: value === true })}</div>`;
    const drawn = control === "choice"
      ? renderSelect({ name: key, required, optionsHtml: (required ? "" : "<option value=\"\"></option>") + actionFieldOptions(schema, tryUiText, own)!.map(option => `<option value="${escapeHtml(option.value)}"${option.value === value ? " selected" : ""}>${escapeHtml(option.label)}</option>`).join("") })
      : control === "number" || control === "whole"
        ? renderNumberField({ name: key, value: value === undefined ? "" : String(value), ...(schema.minimum === undefined ? {} : { min: schema.minimum }), ...(schema.maximum === undefined ? {} : { max: schema.maximum }), attrs: { required, step: control === "whole" ? 1 : "any" } })
        : control === "long" ? renderTextarea({ name: key, required, rows: 4, value: value === undefined ? "" : String(value) })
          : renderInput({ name: key, required, value: value === undefined ? "" : String(value), type: control === "date" ? "date" : control === "datetime" ? "datetime-local" : "text" });
    return `<div${control === "long" ? " data-wide" : ""}>${renderField({ label: name, control: drawn, required: required && fieldsOf(one).some(([other]) => !needs(one, other)) })}</div>`;
  }
  function filled(one: Declared, form: HTMLFormElement): Record<string, unknown> {
    const input: Record<string, unknown> = {};
    for (const [key, schema] of fieldsOf(one)) {
      const control = controlOf(schema), field = form.elements.namedItem(key);
      if (control === null || !(field instanceof HTMLElement) || !("value" in field)) continue;
      const value = String(field.value);
      // One that is off, that nothing says is off by itself, was not answered: as an answer it would leave out all that is the other way.
      if (control === "switch") { const { checked } = field as HTMLInputElement; if (checked || needs(one, key) || typeof plain(schema).default === "boolean") input[key] = checked; }
      else if (value.trim() === "") { if (needs(one, key)) input[key] = value; }
      else input[key] = control === "number" || control === "whole" ? Number(value) : control === "datetime" ? new Date(value).toISOString() : value;
    }
    return input;
  }

  /** A single value or a list that the entries of a list hold, and the way to it: `name` is its word, where it has one, `own` what it is called without. `told`: it has one, or what stands in the list has. */
  interface Part { readonly at: readonly string[]; readonly name: string | null; readonly own: string; readonly schema: Schema | undefined; readonly list: boolean; readonly told: boolean }
  /** A list with something in it. */
  const filledList = (value: unknown): value is unknown[] => Array.isArray(value) && value.length > 0;
  /**
   * What stands in something inside the entries goes by that one's name and its own, for a row has no place to put it under that. What that one is
   * called in the code is not said, and a usual word for the inner one ("name") says nothing where nobody can tell whose it is.
   */
  const partsOf = (entries: readonly Record<string, unknown>[], schema: Schema | undefined, holder: { readonly named: boolean; readonly name?: string; readonly own?: string }, at: readonly string[] = []): Part[] => {
    const known = schema?.properties ?? {}, word = worded(schema), under = (name: string | undefined, more: string) => name ? `${name} · ${more}` : more;
    return [...new Set([...Object.keys(known), ...entries.flatMap(entry => Object.keys(entry))])].flatMap((key): Part[] => {
      const held = known[key] && plain(known[key]), named = Boolean(known[key]?.title_text ?? known[key]?.title), said = named || holder.named ? word(key) : null;
      const values = entries.map(entry => entry[key]), within = values.filter(isRecord), listed = values.filter(filledList).flat(), own = under(holder.own, named ? said! : label(key, undefined));
      const part = { at: [...at, key], name: said === null ? null : under(holder.name, said), own, schema: held, told: said !== null };
      return [...(values.some(isScalar) ? [{ ...part, list: false }] : []),
        ...(listed.length ? [{ ...part, list: true, told: part.told || partsOf(listed.filter(isRecord), held?.items, { named: false }).some(({ told }) => told) }] : []),
        ...(within.length ? partsOf(within, held, { named, name: named ? part.name! : holder.name, own }, part.at) : [])];
    });
  };
  const partAt = (entry: unknown, { at }: Part): unknown => at.reduce((held, key) => isRecord(held) ? held[key] : undefined, entry);

  /** A list of like things as a table; of single words, one under the other. What is inside its entries stands under each. `named`: whether it is known what the list is of. */
  function listView(items: readonly unknown[], schema: Schema | undefined, rows: number, named = true): string {
    const some = items.slice(0, rows), entries = some.filter(isRecord), parts = partsOf(entries, schema, { named });
    const told = parts.filter(({ told }) => told), single = told.filter(({ list }) => !list);
    if (!named && !told.length) return "";
    if (!parts.length) {
      const lineOf = (item: unknown, itemSchema: Schema | undefined): string => {
        if (isScalar(item)) return renderObjectRow({ name: shown("", item, itemSchema) });
        if (!Array.isArray(item) || !item.length) return "";
        const inner = itemSchema && plain(itemSchema).items, unwrapped = inner && plain(inner);
        if (item.some(isRecord) && partsOf(item.filter(isRecord), unwrapped, { named }).length) return listView(item, unwrapped, Infinity, named);
        const cells = item.flatMap(cell => isScalar(cell) ? [shown("", cell, unwrapped)] : []).filter(Boolean);
        const nested = item.filter(Array.isArray);
        return (cells.length ? renderObjectRow({ name: cells.join(" · ") }) : "") + nested.map(cell => lineOf(cell, unwrapped)).join("");
      };
      return some.map(item => lineOf(item, schema)).join("") || renderEmpty({ title: t.text("common.presentation.block.empty"), body: "" });
    }
    // Those that say something to the person; all of them, by their own names, where none does.
    const flat = single.length ? single : parts.filter(({ list }) => !list), lists = (told.length ? told : parts).filter(({ list }) => list);
    const said = (entry: unknown, part: Part): string => { const value = partAt(entry, part); return isScalar(value) ? shown(part.at.at(-1)!, value, part.schema) : ""; };
    if (lists.length) return entries.map(entry => (flat.some(part => said(entry, part)) ? `<h3>${escapeHtml(flat.map(part => said(entry, part)).filter(Boolean).join(" · "))}</h3>` : "")
      + lists.map(part => { const value = partAt(entry, part); return filledList(value) ? (part.name === null ? "" : `<h4>${escapeHtml(part.name)}</h4>`) + listView(value, part.schema?.items, Infinity, part.name !== null || !told.length) : ""; }).join("")).join("");
    return renderTable({ head: flat.map(({ name, own }) => name ?? own), rows: entries.map(entry => flat.map(part => said(entry, part))) });
  }
  /** What an action answered. One that is one thing under its name is that thing: `at` is the way to it, `whole` what it came in. */
  interface Answer { readonly whole: unknown; readonly output: unknown; readonly schema: Schema | undefined; readonly at: string }
  function opened({ action }: Declared, whole: unknown): Answer {
    let output = whole, schema = action!.output_schema, at = "";
    while (isRecord(output)) {
      const [[key, value] = [], ...more] = Object.entries(output);
      if (key === undefined || more.length || !isRecord(value)) break;
      const named = schema?.properties?.[key];
      output = value; schema = named && plain(named); at += `${key}/`;
    }
    return { whole, output, schema, at };
  }
  /** What came back, by what the action declares of it: its title and words first, then the rest of what it answers. What was filled in stands in the form and is not said again. */
  function answerView({ action }: Declared, { whole, output, schema, at }: Answer, input: Readonly<Record<string, unknown>>, rows: number): string {
    const view = action!.result_view, first = presentActionResult(view, whole), taken = new Set([view?.title_pointer, view?.text_pointer, view?.truncated_pointer].map(at => at?.slice(1)));
    const summary = first ? (validActionResultSummaryRef(first.summary_text) ? (say.text({ ...first.summary_text, fallback: first.summary }) || first.summary) : first.summary) : "";
    const doneNote = renderNote({ icon: "check", text: summary || t.text("common.presentation.done") });
    const linkHtml = first?.link
      ? `<p><a class="mw-link" href="${escapeHtml(first.link.href)}">${escapeHtml(validActionResultLinkRef(first.link.label_text) ? (say.text({ ...first.link.label_text, fallback: first.link.label }) || first.link.label) : first.link.label)}</a></p>`
      : "";
    let lead = (first?.title ? `<p data-lead class="mw-num">${escapeHtml(first.title)}</p>` : "") + (first?.text ? `<p>${escapeHtml(first.text)}</p>` : "");
    if (Array.isArray(output)) return lead + listView(output, schema?.items, rows) + linkHtml;
    if (isScalar(output)) return (lead || `<p data-lead class="mw-num">${escapeHtml(shown("", output, schema))}</p>`) + linkHtml;
    if (!isRecord(output)) return (lead || doneNote) + linkHtml;
    const known = schema?.properties ?? {}, said = Object.entries(output).filter(([key, value]) => isScalar(value) && !taken.has(at + key) && input[key] !== value), lists = Object.entries(output).filter((one): one is [string, unknown[]] => Array.isArray(one[1]));
    const word = worded(schema, action!.input_schema?.properties), answer = said.findIndex(([key, value]) => word(key) !== null || typeof value === "number");
    // With nothing named as the answer, the first thing it says that a person can read is taken for it; an id alone only means that it is done.
    if (!lead && answer >= 0) { const [[key, value]] = said.splice(answer, 1) as [[string, unknown]]; lead = `<p data-lead class="mw-num">${escapeHtml(shown(key, value, known[key]))}</p>`; }
    const factsIn = (pairs: readonly [string, unknown][], word: (key: string) => string | null, known: Readonly<Record<string, Schema>>): string => {
      const facts = pairs.flatMap(([key, value]) => { const name = word(key); return name === null ? [] : [renderObjectRow({ name, action: `<span class="mw-num">${escapeHtml(shown(key, value, known[key]))}</span>` })]; });
      return facts.length ? `<div>${facts.join("")}</div>` : "";
    };
    /** Something with parts of its own stands under its name, as they do under theirs. */
    const partsIn = (output: Readonly<Record<string, unknown>>, known: Readonly<Record<string, Schema>>, at: string): string => Object.entries(output).map(([key, value]) => {
      if (!isRecord(value)) return "";
      const schema = known[key] && plain(known[key]), own = schema?.properties ?? {}, here = `${at}${key}/`, inside = Object.entries(value);
      const body = factsIn(inside.filter(([key, value]) => isScalar(value) && !taken.has(here + key)), worded(schema), own) + partsIn(value, own, here)
        + inside.map(([key, value]) => Array.isArray(value) ? `<h3>${escapeHtml(label(key, own[key]))}</h3>${listView(value, own[key]?.items, Infinity)}` : "").join("");
      return body && `<h3>${escapeHtml(label(key, schema))}</h3>${body}`;
    }).join("");
    return ((lead + factsIn(said, word, known) + partsIn(output, known, at)
      + lists.map(([key, value]) => (lists.length > 1 ? `<h3>${escapeHtml(label(key, known[key]))}</h3>` : "") + listView(value, known[key]?.items, rows)).join("")) || doneNote) + linkHtml;
  }

  return host => {
    const { root, scope } = host;
    let at = 0, asked = 0, submitted: Record<string, unknown> = {}, answered: (Answer & { input: Record<string, unknown>; rows: number; pages: number }) | null = null, loadingMore: Answer | null = null;
    root.innerHTML = `${STYLES}${renderPageHead({ title: said(manifest.name, manifest.name_text), ...(actions.length > 1 ? { views: `<span data-choose></span>` } : {}) })}<div class="tool-page" data-tool-page></div>`;
    const page = root.querySelector<HTMLElement>("[data-tool-page]")!, choose = root.querySelector<HTMLElement>("[data-choose]");
    const find = <E extends HTMLElement>(selector: string) => page.querySelector<E>(selector);

    /** The next part of a long answer: more of what came, or the part after it. */
    const next = (output: unknown): string | null => isRecord(output) && typeof output.next_cursor === "string" && output.next_cursor ? output.next_cursor : null;
    const longest = (output: unknown): number => Math.max(0, ...(Array.isArray(output) ? [output] : isRecord(output) ? Object.values(output) : []).map(value => Array.isArray(value) ? value.length : 0));
    const combine = (before: Answer, came: Answer): Answer | null => !isRecord(before.output) || !isRecord(came.output) ? null : {
      ...came,
      output: { ...came.output, ...Object.fromEntries(Object.entries(came.output).flatMap(([key, value]) => Array.isArray(value) && Array.isArray((before.output as Record<string, unknown>)[key]) ? [[key, [...(before.output as Record<string, unknown>)[key] as unknown[], ...value]]] : [])) },
    };
    const sameInput = (a: Readonly<Record<string, unknown>>, b: Readonly<Record<string, unknown>>): boolean => {
      const keys = Object.keys(a);
      return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && Object.is(a[key], b[key]));
    };
    function tell(one: Declared): void {
      find("[role=alert]")!.hidden = true;
      const { input, whole, output, rows } = answered!;
      find("[data-answer]")!.innerHTML = answerView(one, answered!, input, rows)
        + (presentActionResult(one.action!.result_view, whole)?.truncated ? renderNote({ icon: "circle-alert", text: t.text("common.model.answer-truncated") }) : "")
        + (longest(output) > rows || next(output) ? `<div>${renderButton({ label: t.text("common.directory-list.more"), variant: "secondary", size: "sm", attrs: { "data-more": true } })}</div>` : "");
    }
    async function more(one: Declared, further: HTMLButtonElement): Promise<void> {
      const held = answered;
      if (!held) return;
      const cursor = next(held.output), problem = find("[role=alert]")!;
      problem.hidden = true;
      further.disabled = true;
      try {
        if (longest(held.output) > held.rows || !cursor) answered = { ...held, rows: held.rows + ROWS };
        else {
          loadingMore = held;
          try {
            const came = opened(one, await host.invokeAction({ capability_id: one.capability_id }, { ...held.input, cursor }));
            if (!scope.alive || answered !== held) return;
            const merged = combine(held, came);
            if (!merged) { tell(one); return; }
            answered = { ...merged, input: held.input, rows: held.rows + ROWS, pages: held.pages + 1 };
          } finally { if (loadingMore === held) loadingMore = null; }
        }
        tell(one);
      } catch (error) {
        if (!scope.alive || answered !== held || isAbort(error)) return;
        further.disabled = false;
        problem.hidden = false;
        molisWorkRequest.show(problem, error);
      }
    }
    async function run(one: Declared, input: Record<string, unknown>, keep = false): Promise<void> {
      const mine = ++asked, button = find<HTMLButtonElement>("[type=submit]"), problem = find("[role=alert]")!;
      const wanted = () => {
        const live = keep && answered && sameInput(answered.input, input) ? answered : null;
        if (!live) return null;
        const extra = loadingMore === live ? 1 : 0;
        return { rows: live.rows + extra * ROWS, pages: live.pages + extra };
      };
      const start = wanted();
      let rows = start ? start.rows : ROWS, targetPages = start ? start.pages : 1;
      problem.hidden = true;
      if (button) button.disabled = true;
      try {
        let current = opened(one, await host.invokeAction({ capability_id: one.capability_id }, input)), loaded = 1;
        const seen = new Set<string>();
        while (scope.alive && mine === asked) {
          const live = wanted();
          if (live) { rows = Math.max(rows, live.rows); targetPages = Math.max(targetPages, live.pages); }
          if (loaded >= targetPages) break;
          const cursor = next(current.output);
          if (!cursor || seen.has(cursor)) break;
          seen.add(cursor);
          const merged = combine(current, opened(one, await host.invokeAction({ capability_id: one.capability_id }, { ...input, cursor })));
          if (!merged) break;
          current = merged;
          loaded += 1;
        }
        if (scope.alive && mine === asked) {
          const live = wanted();
          if (live) rows = Math.max(rows, live.rows);
          answered = { ...current, input, rows, pages: loaded };
          tell(one);
        }
      } catch (error) {
        if (!scope.alive || mine !== asked || isAbort(error)) return;
        // What was asked before does not stand under what failed now, as if it answered it.
        if (answered && !sameInput(answered.input, input)) { answered = null; find("[data-answer]")!.replaceChildren(); }
        problem.hidden = false;
        molisWorkRequest.show(problem, error);
      } finally { if (button && mine === asked) button.disabled = false; }
    }
    function draw(): void {
      const one = actions[at];
      submitted = {}; loadingMore = null;
      if (choose) choose.innerHTML = renderToggleGroup({ label: said(manifest.name, manifest.name_text), viewSwitch: true, items: actions.map((each, index) => ({ value: String(index), label: titleOf(each), current: index === at, attrs: { "data-tool": String(index) } })) });
      if (!one) { page.innerHTML = renderEmpty({ icon: "sparkles", title: t.text("common.tool-page.nothing"), body: "" }); return; }
      const about = said(one.action!.description ?? "", one.action!.description_text), fields = fieldsOf(one).map(([key, schema]) => fieldView(one, key, schema)).join("");
      page.innerHTML = (one.action!.description_text && about ? `<p>${escapeHtml(about)}</p>` : "")
        + (beyond(one) ? renderNote({ icon: "sparkles", text: t.text("common.tool-page.assistant") })
          : reads(one) && !fields ? "" : `<form>${fields}<div data-foot>${renderButton({ label: titleOf(one), type: "submit", variant: one.action!.effect === "destructive" ? "danger" : "primary" })}</div></form>`)
        + `<p role="alert" hidden></p><div data-answer aria-live="polite"></div>`;
      if (reads(one)) void run(one, submitted);
    }
    root.addEventListener("click", event => {
      const further = (event.target as Element).closest<HTMLButtonElement>("[data-more]");
      if (further) {
        void more(actions[at]!, further);
        return;
      }
      const index = (event.target as Element).closest<HTMLElement>("[data-tool]")?.dataset.tool;
      if (index === undefined || Number(index) === at) return;
      at = Number(index); asked += 1; answered = null;
      draw();
      // The choice is drawn again with the page: whoever got there by keyboard stays on it.
      choose?.querySelector<HTMLElement>(`[data-tool="${at}"]`)?.focus();
    }, { signal: scope.signal });
    root.addEventListener("submit", event => {
      event.preventDefault();
      const one = actions[at]!, title = titleOf(one), input = filled(one, event.target as HTMLFormElement);
      void (async () => {
        if (one.action!.effect === "destructive" && !await host.confirm({ title, body: one.action!.description_text ? said(one.action!.description ?? "", one.action!.description_text) : t.text("common.presentation.irreversible"), confirmLabel: title, tone: "danger" })) return;
        if (!scope.alive || actions[at] !== one) return;
        submitted = input;
        await run(one, input);
      })();
    }, { signal: scope.signal });
    // What is read on opening is read again when it changed, keeping the submitted filter and loaded pages; what the person asked for stays as it was answered.
    host.onRefresh(() => { const one = actions[at]; if (one && reads(one)) void run(one, submitted, true); });
    draw();
  };
}
