import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parse, type Node, type Rule } from "postcss";
import { renderMolisWorkPluginBaseStylesheet } from "@molis-ai/molis-work-app-workbench";
import { BASELINE_SKIN, BASELINE_SPEC } from "@molis-ai/molis-work-design-system";
import { toolPage, type ToolPageManifest } from "@molis-ai/molis-work-plugin-sdk/browser";
import { installTextForTest, parseSkinFile, renderAvatar, renderBadge, renderKanban, renderStatusMark, resolveSkin } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "./fixtures/page-text-packs.js";

/** Minimal element stub for exercising `toolPage` DOM handlers in Node without a browser. */
class FakeElement {
  innerHTML = "";
  hidden = false;
  disabled = false;
  value = "";
  checked = false;
  textContent = "";
  readonly dataset: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  private readonly handlers = new Map<string, ((event: unknown) => void)[]>();
  private readonly children = new Map<string, FakeElement>();

  constructor(readonly tagName = "DIV") {}

  setChild(selector: string, child: FakeElement): FakeElement {
    this.children.set(selector, child);
    return child;
  }

  querySelector<E = FakeElement>(selector: string): E | null {
    return (this.children.get(selector) ?? null) as E | null;
  }

  replaceChildren(): void {
    this.innerHTML = "";
    this.textContent = "";
  }

  focus(): void {}

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const list = this.handlers.get(type) ?? [];
    list.push(listener);
    this.handlers.set(type, list);
  }

  dispatch(type: string, event: Record<string, unknown>): void {
    for (const listener of this.handlers.get(type) ?? []) listener(event);
  }

  closest(selector: string): FakeElement | null {
    return this.attributes.has(selector) ? this : null;
  }
}

class FakeForm extends FakeElement {
  private readonly fields = new Map<string, FakeElement>();
  readonly elements = {
    namedItem: (name: string) => this.fields.get(name) ?? null,
  };

  constructor() {
    super("FORM");
  }

  field(name: string, initial = ""): FakeElement {
    const existing = this.fields.get(name);
    if (existing) return existing;
    const input = new FakeElement("INPUT");
    input.value = initial;
    this.fields.set(name, input);
    return input;
  }
}

interface MountedToolPage {
  readonly root: FakeElement;
  readonly page: FakeElement;
  readonly form: FakeForm;
  readonly answer: FakeElement;
  readonly alert: FakeElement;
  readonly submitButton: FakeElement;
  readonly calls: { readonly capability_id: string; readonly input: Record<string, unknown> }[];
  readonly shownErrors: unknown[];
  refresh: () => void;
  clickMore: () => FakeElement;
  switchTab: (index: number) => void;
  submitForm: () => void;
  answerWords: () => string[];
  flush: () => Promise<void>;
}

function mountToolPage(
  t: { after: (fn: () => void) => void },
  manifest: ToolPageManifest,
  invoke: (capabilityId: string, input: Record<string, unknown>) => Promise<unknown>,
  options: { readonly hasForm?: boolean; readonly confirm?: () => Promise<boolean> } = {},
): MountedToolPage {
  const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevRequest = (globalThis as Record<string, unknown>).molisWorkRequest;
  const shownErrors: unknown[] = [];
  (globalThis as Record<string, unknown>).HTMLElement = FakeElement;
  (globalThis as Record<string, unknown>).molisWorkRequest = {
    show(target: FakeElement, error: unknown) {
      shownErrors.push(error);
      target.textContent = error instanceof Error ? error.message : String(error);
    },
  };
  t.after(() => {
    (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
    (globalThis as Record<string, unknown>).molisWorkRequest = prevRequest;
  });

  const root = new FakeElement("DIV");
  const page = root.setChild("[data-tool-page]", new FakeElement("DIV"));
  const answer = page.setChild("[data-answer]", new FakeElement("DIV"));
  const alert = page.setChild("[role=alert]", new FakeElement("P"));
  const submitButton = page.setChild("[type=submit]", new FakeElement("BUTTON"));
  const form = new FakeForm();
  if (options.hasForm ?? true) page.setChild("form", form);

  const calls: { capability_id: string; input: Record<string, unknown> }[] = [];
  let refreshListener: (() => void) | null = null;
  const controller = new AbortController();
  t.after(() => controller.abort());

  toolPage(manifest)({
    root,
    scope: { signal: controller.signal, alive: true },
    onRefresh(cb: () => void) {
      refreshListener = cb;
    },
    async invokeAction(target: { capability_id: string }, input: Record<string, unknown>) {
      calls.push({ capability_id: target.capability_id, input: { ...input } });
      return await invoke(target.capability_id, input);
    },
    async confirm() {
      return options.confirm ? await options.confirm() : true;
    },
  } as never);

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve));
  };

  return {
    root,
    page,
    form,
    answer,
    alert,
    submitButton,
    calls,
    shownErrors,
    refresh() {
      refreshListener?.();
    },
    clickMore() {
      const btn = new FakeElement("BUTTON");
      btn.attributes.set("[data-more]", "");
      root.dispatch("click", { target: btn });
      return btn;
    },
    switchTab(index: number) {
      const tab = new FakeElement("BUTTON");
      tab.attributes.set("[data-tool]", "");
      tab.dataset.tool = String(index);
      root.dispatch("click", { target: tab });
    },
    submitForm() {
      root.dispatch("submit", { target: form, preventDefault() {} });
    },
    answerWords() {
      return answer.innerHTML.replace(/<svg.*?<\/svg>/gsu, "").split(/<[^>]+>/u).map(s => s.trim()).filter(Boolean);
    },
    flush,
  };
}

const listManifest = (extraInput: Record<string, unknown> = {}, effect?: string): ToolPageManifest => ({
  plugin_uuid: crypto.randomUUID(),
  name: "Items",
  actions: [{
    capability_id: "items.list",
    operation: "query",
    action: {
      title: "List",
      audiences: ["user"],
      ...(effect ? { effect } : {}),
      input_schema: { type: "object", properties: extraInput },
      output_schema: { type: "object", properties: { items: { type: "array", items: { type: "string" } }, next_cursor: { type: "string" } } },
    },
  }],
});

test("114-2 P3 #15: background refresh preserves revealed rows for local paging and refetches loaded pages for cursor paging", async t => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en")] }));

  // Local paging: 250 rows in one reply, user clicks "More" to reveal 200 rows, then background refresh fires.
  let localVersion = 1;
  const local = mountToolPage(t, listManifest(), async () => ({
    items: Array.from({ length: 250 }, (_, index) => `v${localVersion}-row-${index + 1}`),
  }), { hasForm: false });
  await local.flush();
  assert.ok(local.answer.innerHTML.includes("v1-row-100"));
  assert.ok(!local.answer.innerHTML.includes("v1-row-101"));

  local.clickMore();
  await local.flush();
  assert.ok(local.answer.innerHTML.includes("v1-row-200"), "clicking More reveals the second hundred rows");
  assert.ok(!local.answer.innerHTML.includes("v1-row-201"));

  localVersion = 2;
  local.refresh();
  await local.flush();
  assert.ok(local.answer.innerHTML.includes("v2-row-200"), "refresh keeps the 200 rows already expanded instead of snapping back to 100");
  assert.ok(!local.answer.innerHTML.includes("v2-row-201"));

  // Cursor paging: page 1 -> click More (c2) -> click More (c3) -> refresh refetches all 3 pages; page-2 refresh failure keeps earlier pages; deletion shrinks loaded page count cleanly.
  let cursorVersion = 1, failCursorOnRefresh = false, shrinkToOnePage = false;
  const cursored = mountToolPage(t, listManifest(), async (_cap, input) => {
    const cursor = input.cursor as string | undefined;
    if (shrinkToOnePage) return { items: [`r${cursorVersion}-only-one`] };
    if (!cursor) return { items: [`r${cursorVersion}-p1-a`, `r${cursorVersion}-p1-b`], next_cursor: "c2" };
    if (failCursorOnRefresh) throw new Error("page 2 failed during refresh");
    if (cursor === "c2") return { items: [`r${cursorVersion}-p2-a`, `r${cursorVersion}-p2-b`], next_cursor: "c3" };
    return { items: [`r${cursorVersion}-p3-a`] };
  }, { hasForm: false });
  await cursored.flush();
  assert.deepEqual(cursored.answerWords().filter(word => word.startsWith("r1-")), ["r1-p1-a", "r1-p1-b"]);

  cursored.clickMore();
  await cursored.flush();
  cursored.clickMore();
  await cursored.flush();
  assert.deepEqual(cursored.answerWords().filter(word => word.startsWith("r1-")), ["r1-p1-a", "r1-p1-b", "r1-p2-a", "r1-p2-b", "r1-p3-a"]);

  cursorVersion = 2;
  cursored.refresh();
  await cursored.flush();
  assert.deepEqual(
    cursored.answerWords().filter(word => word.startsWith("r2-")),
    ["r2-p1-a", "r2-p1-b", "r2-p2-a", "r2-p2-b", "r2-p3-a"],
    "refresh keeps all 3 cursor pages that the person already loaded",
  );

  // If refresh fails while refetching page 2, previously loaded pages remain intact and the error is shown.
  cursorVersion = 3;
  failCursorOnRefresh = true;
  cursored.refresh();
  await cursored.flush();
  assert.equal(cursored.alert.hidden, false);
  assert.deepEqual(
    cursored.answerWords().filter(word => word.startsWith("r2-")),
    ["r2-p1-a", "r2-p1-b", "r2-p2-a", "r2-p2-b", "r2-p3-a"],
    "failed page-2 refresh keeps the previously rendered pages visible",
  );
  failCursorOnRefresh = false;

  // After deletions leave only 1 page (no next_cursor), refresh updates cleanly and resets loaded page depth to 1.
  cursorVersion = 4;
  shrinkToOnePage = true;
  cursored.refresh();
  await cursored.flush();
  assert.equal(cursored.alert.hidden, true);
  assert.deepEqual(cursored.answerWords().filter(word => word.startsWith("r4-")), ["r4-only-one"]);
  // Growing back later refreshes only the 1 loaded page (not stale 3 pages).
  shrinkToOnePage = false;
  cursorVersion = 5;
  cursored.refresh();
  await cursored.flush();
  assert.deepEqual(cursored.answerWords().filter(word => word.startsWith("r5-")), ["r5-p1-a", "r5-p1-b"]);

  // In-flight cursor More click is not dropped when a background refresh finishes first.
  let resolveOldMore!: (value: unknown) => void;
  let raceRound = 0;
  const raced = mountToolPage(t, listManifest(), async (_cap, input) => {
    const cursor = input.cursor as string | undefined;
    if (!cursor) {
      raceRound += 1;
      return { items: [`g${raceRound}-p1`], next_cursor: `g${raceRound}-c2` };
    }
    if (cursor === "g1-c2") return await new Promise(resolve => { resolveOldMore = resolve; });
    return { items: [`${cursor}-items`] };
  }, { hasForm: false });
  await raced.flush();
  assert.deepEqual(raced.answerWords().filter(w => w.startsWith("g")), ["g1-p1"]);
  raced.clickMore(); // awaits g1-c2
  raced.refresh();   // fetches g2-p1 and should also fetch g2-c2 rather than dropping the More click
  await raced.flush();
  assert.deepEqual(raced.answerWords().filter(w => w.startsWith("g")), ["g2-p1", "g2-c2-items"]);
  resolveOldMore({ items: ["stale-g1-p2"] });
  await raced.flush();
  assert.deepEqual(raced.answerWords().filter(w => w.startsWith("g")), ["g2-p1", "g2-c2-items"]);

  // Submitting a new filter resets paging back to page 1 instead of staying at page 2.
  const filtered = mountToolPage(
    t,
    listManifest({ q: { type: "string", title: "Filter" } }),
    async (_cap, input) => ({ items: Array.from({ length: 150 }, (_, index) => `${String(input.q ?? "all")}-${index + 1}`) }),
  );
  await filtered.flush();
  filtered.clickMore();
  await filtered.flush();
  assert.ok(filtered.answer.innerHTML.includes("all-150"));
  filtered.form.field("q").value = "fresh";
  filtered.submitForm();
  await filtered.flush();
  assert.ok(filtered.answer.innerHTML.includes("fresh-100"));
  assert.ok(!filtered.answer.innerHTML.includes("fresh-101"), "new submit resets revealed rows to the first page");

  // Guard against a broken action returning the same cursor repeatedly during refresh.
  let loopCalls = 0;
  const looped = mountToolPage(t, listManifest(), async (_cap, input) => {
    loopCalls += 1;
    return { items: [`item-${loopCalls}-${String(input.cursor ?? "start")}`], next_cursor: "same" };
  }, { hasForm: false });
  await looped.flush();
  looped.clickMore();
  await looped.flush();
  looped.clickMore();
  await looped.flush();
  const beforeRefresh = loopCalls;
  looped.refresh();
  await looped.flush();
  assert.equal(loopCalls - beforeRefresh, 2, "refresh stops once a cursor repeats instead of looping");
});

test("114-2 P3 #16: clicking More clears a previous More error once it retries and succeeds, including across concurrent refreshes", async t => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en")] }));

  let failNextCursor = true;
  const mounted = mountToolPage(t, listManifest(), async (_cap, input) => {
    if (!input.cursor) return { items: ["first"], next_cursor: "c2" };
    if (failNextCursor) {
      failNextCursor = false;
      throw new Error("temporary failure");
    }
    return { items: ["second"] };
  }, { hasForm: false });
  await mounted.flush();
  assert.equal(mounted.alert.hidden, true);

  const firstTry = mounted.clickMore();
  await mounted.flush();
  assert.equal(mounted.alert.hidden, false, "failed More shows the error alert");
  assert.equal(firstTry.disabled, false, "failed More re-enables the button");
  assert.equal(mounted.shownErrors.length, 1);

  mounted.clickMore();
  await mounted.flush();
  assert.equal(mounted.alert.hidden, true, "successful More hides the previous error alert");
  assert.deepEqual(mounted.answerWords(), ["first", "second"]);

  // Interleaving 1: refresh starts -> More fails -> refresh succeeds -> stale More alert is hidden.
  let resolveRefresh1!: (value: unknown) => void;
  let refresh1Count = 0;
  const interleaveA = mountToolPage(t, listManifest(), async (_cap, input) => {
    if (input.cursor) throw new Error("more failed during refresh");
    refresh1Count += 1;
    if (refresh1Count === 1) return { items: ["a1"], next_cursor: "c2" };
    return await new Promise(resolve => { resolveRefresh1 = resolve; });
  }, { hasForm: false });
  await interleaveA.flush();
  interleaveA.refresh();
  interleaveA.clickMore();
  await interleaveA.flush();
  assert.equal(interleaveA.alert.hidden, false, "failed More shows alert while refresh is still in flight");
  resolveRefresh1({ items: ["a2"] });
  await interleaveA.flush();
  assert.equal(interleaveA.alert.hidden, true, "completed refresh hides stale alert from interleaved More failure");
  assert.deepEqual(interleaveA.answerWords(), ["a2"]);

  // Interleaving 2: More starts -> refresh fails (keeps answered) -> More succeeds -> stale refresh alert is hidden.
  let resolveMore2!: (value: unknown) => void;
  let refresh2Count = 0;
  const interleaveB = mountToolPage(t, listManifest(), async (_cap, input) => {
    if (input.cursor) return await new Promise(resolve => { resolveMore2 = resolve; });
    refresh2Count += 1;
    if (refresh2Count === 1) return { items: ["b1"], next_cursor: "c2" };
    throw new Error("refresh failed during More");
  }, { hasForm: false });
  await interleaveB.flush();
  interleaveB.clickMore();
  interleaveB.refresh();
  await interleaveB.flush();
  assert.equal(interleaveB.alert.hidden, false, "failed refresh shows alert while More is still in flight");
  resolveMore2({ items: ["b2"] });
  await interleaveB.flush();
  assert.equal(interleaveB.alert.hidden, true, "completed More hides stale alert from interleaved refresh failure");
  assert.deepEqual(interleaveB.answerWords(), ["b1", "b2"]);

  // A late failure from a previous tab's More click does not leak an error onto the newly selected tab.
  let rejectStale!: (reason: Error) => void;
  const twoTabs: ToolPageManifest = {
    plugin_uuid: crypto.randomUUID(),
    name: "Two",
    actions: [
      { capability_id: "tab.one", operation: "query", action: { title: "One", audiences: ["user"] } },
      { capability_id: "tab.two", operation: "query", action: { title: "Two", audiences: ["user"] } },
    ],
  };
  const tabbed = mountToolPage(t, twoTabs, async (cap, input) => {
    if (cap === "tab.one" && input.cursor) return await new Promise((_resolve, reject) => { rejectStale = reject; });
    if (cap === "tab.one") return { items: ["one-a"], next_cursor: "c2" };
    return { items: ["two-a"] };
  }, { hasForm: false });
  await tabbed.flush();
  tabbed.clickMore();
  tabbed.switchTab(1);
  await tabbed.flush();
  rejectStale(new Error("late failure from first tab"));
  await tabbed.flush();
  assert.equal(tabbed.alert.hidden, true, "late More error from an earlier tab must not appear on the current tab");
});

test("114-2 P3 #17: background refresh uses the last submitted filter, not unsubmitted text typed mid-edit", async t => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en")] }));

  const mounted = mountToolPage(
    t,
    listManifest({ q: { type: "string", title: "Filter", default: "preset" } }),
    async (_cap, input) => ({ items: [String(input.q ?? "all")] }),
  );
  // Even when a form input initially displays its schema default, background refresh before any submit keeps `{}`.
  const input = mounted.form.field("q", "preset");
  await mounted.flush();
  assert.deepEqual(mounted.calls.map(c => c.input), [{}]);

  // Person types half a query without submitting.
  input.value = "hal";
  mounted.refresh();
  await mounted.flush();
  assert.deepEqual(mounted.calls.map(c => c.input), [{}, {}], "unsubmitted filter text must not be sent on refresh");

  // Person finishes typing and submits.
  input.value = "done";
  mounted.submitForm();
  await mounted.flush();
  assert.deepEqual(mounted.calls.map(c => c.input), [{}, {}, { q: "done" }]);

  // Person edits the filter again without submitting; refresh keeps querying the last submitted value.
  input.value = "editing";
  mounted.refresh();
  await mounted.flush();
  assert.deepEqual(
    mounted.calls.map(c => c.input),
    [{}, {}, { q: "done" }, { q: "done" }],
    "refresh reuses the submitted filter instead of mid-edit text",
  );

  // Clearing the filter and submitting resets submitted input back to `{}`.
  input.value = "";
  mounted.submitForm();
  await mounted.flush();
  input.value = "draft";
  mounted.refresh();
  await mounted.flush();
  assert.deepEqual(mounted.calls.slice(-2).map(c => c.input), [{}, {}]);

  // Cancelling a destructive confirmation must not overwrite `submitted`.
  let allowConfirm = false;
  const guarded = mountToolPage(
    t,
    listManifest({ q: { type: "string", title: "Filter" } }, "destructive"),
    async (_cap, args) => ({ items: [String(args.q ?? "all")] }),
    { confirm: async () => allowConfirm },
  );
  await guarded.flush();
  guarded.form.field("q").value = "dangerous";
  guarded.submitForm();
  await guarded.flush();
  guarded.refresh();
  await guarded.flush();
  assert.deepEqual(guarded.calls.map(c => c.input), [{}, {}], "cancelled submit does not update submitted filter");

  // Switching tabs resets `submitted` so the new tab refreshes with `{}` instead of the previous tab's filter.
  const twoTabs: ToolPageManifest = {
    plugin_uuid: crypto.randomUUID(),
    name: "Search",
    actions: [
      { capability_id: "a.list", operation: "query", action: { title: "A", audiences: ["user"], input_schema: { type: "object", properties: { q: { type: "string", title: "Q" } } } } },
      { capability_id: "b.list", operation: "query", action: { title: "B", audiences: ["user"], input_schema: { type: "object", properties: { q: { type: "string", title: "Q" } } } } },
    ],
  };
  const tabbed = mountToolPage(t, twoTabs, async (_cap, args) => ({ items: [String(args.q ?? "all")] }));
  await tabbed.flush();
  tabbed.form.field("q").value = "only-a";
  tabbed.submitForm();
  await tabbed.flush();
  tabbed.switchTab(1);
  await tabbed.flush();
  tabbed.refresh();
  await tabbed.flush();
  assert.deepEqual(tabbed.calls.filter(c => c.capability_id === "b.list").map(c => c.input), [{}, {}]);
});

test("114-2 P3 #18: listView displays rows that are themselves arrays instead of showing empty", async t => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en")] }));

  const runAnswer = async (outputSchema: Record<string, unknown> | undefined, reply: unknown): Promise<string[]> => {
    const manifest: ToolPageManifest = {
      plugin_uuid: crypto.randomUUID(),
      name: "Matrix",
      actions: [{
        capability_id: "matrix.read",
        operation: "query",
        action: { title: "Read", audiences: ["user"], ...(outputSchema ? { output_schema: outputSchema } : {}) },
      }],
    };
    const mounted = mountToolPage(t, manifest, async () => reply, { hasForm: false });
    await mounted.flush();
    return mounted.answerWords();
  };

  const emptyWords = await runAnswer(undefined, { rows: [] });
  const matrixFromProp = await runAnswer(
    { type: "object", properties: { rows: { type: "array", items: { type: "array", items: { type: "number" } } } } },
    { rows: [[1, 2], [3, 4]] },
  );
  assert.notDeepEqual(matrixFromProp, emptyWords);
  assert.deepEqual(matrixFromProp, ["1 · 2", "3 · 4"]);

  const matrixTopLevel = await runAnswer(undefined, [[1, 2], [3, 4]]);
  assert.deepEqual(matrixTopLevel, ["1 · 2", "3 · 4"]);

  // Falsy scalars (0, false) are preserved, and 3D arrays render their inner rows.
  assert.deepEqual(await runAnswer(undefined, [[0, false]]), ["0 · No"]);
  assert.deepEqual(await runAnswer(undefined, [[[1, 2], [3, 4]]]), ["1 · 2", "3 · 4"]);

  // Nested arrays of records work even when the inner object schema is nullable (anyOf with null).
  const nullableInnerSchema = {
    type: "object",
    properties: {
      rows: {
        type: "array",
        items: {
          type: "array",
          items: { anyOf: [{ type: "object", properties: { name: { type: "string", title: "Person" } } }, { type: "null" }] },
        },
      },
    },
  };
  const nestedRecords = await runAnswer(nullableInnerSchema, { rows: [[{ name: "Ann" }], [{ name: "Ben" }]] });
  assert.deepEqual(nestedRecords, ["Person", "Ann", "Person", "Ben"]);

  // Unnamed nested array inside a titled object row stays hidden when another field is named.
  const titledWithUnnamedMatrix = {
    type: "object",
    properties: {
      orders: {
        type: "array",
        items: {
          type: "object",
          properties: { what: { type: "string", title: "What" }, matrix: { type: "array", items: { type: "array", items: { type: "number" } } } },
        },
      },
    },
  };
  assert.deepEqual(await runAnswer(titledWithUnnamedMatrix, { orders: [{ what: "Train", matrix: [[1, 2]] }] }), ["What", "Train"]);

  // Truly empty inner arrays still show the empty message.
  for (const emptyReply of [{ rows: [[]] }, { rows: [[], []] }, { rows: [[{}]] }, { rows: [[""]] }]) {
    assert.deepEqual(await runAnswer(undefined, emptyReply), emptyWords);
  }
});

// ---- Item 19: Kanban card warning badge contrast & cascade ------------------------------------------------------------

interface SelectorSpec { readonly ids: number; readonly classes: number; readonly tags: number }
interface SimpleNode {
  readonly tag: string;
  readonly classes: ReadonlySet<string>;
  readonly attrs: ReadonlyMap<string, string>;
  readonly parent?: SimpleNode;
}
interface FlatRule { readonly order: number; readonly selector: string; readonly decls: ReadonlyMap<string, string> }

function splitTopLevelCommas(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (ch === "," && depth === 0) {
      parts.push(selector.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(selector.slice(start).trim());
  return parts.filter(Boolean);
}

/** Flatten CSS nesting (`&` or implicit descendant/child nesting) for non-conditional top-level rules. */
function collectFlatRules(css: string): FlatRule[] {
  const rules: FlatRule[] = [];
  let order = 0;
  const resolveNested = (parentSel: string, childSel: string): string[] => {
    const out: string[] = [];
    for (const p of splitTopLevelCommas(parentSel)) {
      for (const c of splitTopLevelCommas(childSel)) {
        out.push(c.includes("&") ? c.replaceAll("&", p) : `${p} ${c}`);
      }
    }
    return out;
  };
  const visit = (container: Node, parentSelectors: readonly string[] | null): void => {
    const nodes = "nodes" in container ? (container.nodes as Node[] | undefined) : undefined;
    if (!nodes) return;
    for (const child of nodes) {
      if (child.type === "atrule") continue;
      if (child.type !== "rule") continue;
      const rule = child as Rule;
      const raw = rule.selector.replace(/\s+/gu, " ").trim();
      const selectors = parentSelectors === null ? splitTopLevelCommas(raw) : parentSelectors.flatMap(p => resolveNested(p, raw));
      const decls = new Map<string, string>();
      for (const item of rule.nodes ?? []) {
        if (item.type === "decl") decls.set(item.prop.toLowerCase(), item.value.replace(/\s+/gu, " ").trim());
      }
      if (decls.size > 0) rules.push({ order: order++, selector: selectors.join(", "), decls });
      visit(rule, selectors);
    }
  };
  visit(parse(css), null);
  return rules;
}

function tokenizeComplex(selector: string): { readonly parts: string[]; readonly combinators: (">" | " ")[] } | null {
  const parts: string[] = [], combinators: (">" | " ")[] = [];
  let depth = 0, buf = "", inQuote = "";
  const flush = (comb?: ">" | " ") => {
    const trimmed = buf.trim();
    if (trimmed) { parts.push(trimmed); if (comb) combinators.push(comb); }
    buf = "";
  };
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]!;
    if (inQuote) { buf += ch; if (ch === inQuote) inQuote = ""; continue; }
    if (ch === '"' || ch === "'") { inQuote = ch; buf += ch; continue; }
    if (ch === "(" || ch === "[") { depth += 1; buf += ch; continue; }
    if (ch === ")" || ch === "]") { depth -= 1; buf += ch; continue; }
    if (depth === 0 && (ch === "+" || ch === "~")) return null;
    if (depth === 0 && ch === ">") { flush(">"); continue; }
    if (depth === 0 && /\s/u.test(ch)) {
      let j = i + 1;
      while (j < selector.length && /\s/u.test(selector[j]!)) j++;
      if (selector[j] === ">") { flush(">"); i = j; continue; }
      if (selector[j] === "+" || selector[j] === "~") return null;
      if (buf.trim() && j < selector.length) flush(" ");
      i = j - 1;
      continue;
    }
    buf += ch;
  }
  flush();
  return parts.length === combinators.length + 1 ? { parts, combinators } : null;
}

function matchesSimple(selector: string, node: SimpleNode): boolean {
  let s = selector.trim();
  if (!s) return false;
  // Evaluate `:not(...)` and `:is(...)` clauses anywhere in the compound selector.
  const pseudos: { readonly kind: "not" | "is"; readonly inner: string }[] = [];
  s = s.replace(/:(not|is)\(([^()]+)\)/gu, (_m, kind: "not" | "is", inner: string) => {
    pseudos.push({ kind, inner });
    return "";
  });
  for (const { kind, inner } of pseudos) {
    const hit = splitTopLevelCommas(inner).some(part => matchesSimple(part, node));
    if (kind === "not" && hit) return false;
    if (kind === "is" && !hit) return false;
  }
  if (/[:#*]/u.test(s)) return false;
  const attrs: { readonly name: string; readonly value?: string }[] = [];
  s = s.replace(/\[([a-zA-Z0-9_-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/gu, (_m, name: string, q1?: string, q2?: string, bare?: string) => {
    attrs.push({ name, value: q1 ?? q2 ?? bare });
    return "";
  });
  const tagMatch = /^([a-z][a-z0-9-]*)/u.exec(s);
  if (tagMatch && tagMatch[1] !== node.tag) return false;
  for (const [, cls] of s.matchAll(/\.([a-zA-Z0-9_-]+)/gu)) {
    if (!node.classes.has(cls!)) return false;
  }
  for (const { name, value } of attrs) {
    if (!node.attrs.has(name)) return false;
    if (value !== undefined && node.attrs.get(name) !== value) return false;
  }
  return true;
}

function matchesComplex(parts: readonly string[], combinators: readonly (">" | " ")[], index: number, node: SimpleNode | undefined): boolean {
  if (!node || !matchesSimple(parts[index]!, node)) return false;
  if (index === 0) return true;
  const comb = combinators[index - 1]!;
  if (comb === ">") return matchesComplex(parts, combinators, index - 1, node.parent);
  let ancestor = node.parent;
  while (ancestor) {
    if (matchesComplex(parts, combinators, index - 1, ancestor)) return true;
    ancestor = ancestor.parent;
  }
  return false;
}

function matchesSelector(selector: string, node: SimpleNode): boolean {
  const parsed = tokenizeComplex(selector);
  return parsed !== null && matchesComplex(parsed.parts, parsed.combinators, parsed.parts.length - 1, node);
}

function addSpec(a: SelectorSpec, b: SelectorSpec): SelectorSpec {
  return { ids: a.ids + b.ids, classes: a.classes + b.classes, tags: a.tags + b.tags };
}

function compareSpec(a: SelectorSpec, b: SelectorSpec): number {
  return (a.ids - b.ids) || (a.classes - b.classes) || (a.tags - b.tags);
}

function specificityOf(selector: string): SelectorSpec {
  let total: SelectorSpec = { ids: 0, classes: 0, tags: 0 };
  const stripped = selector.replace(/:(?:not|is)\(([^()]+)\)/gu, (_m, inner: string) => {
    let best: SelectorSpec = { ids: 0, classes: 0, tags: 0 };
    for (const part of splitTopLevelCommas(inner)) {
      const candidate = specificityOf(part);
      if (compareSpec(candidate, best) > 0) best = candidate;
    }
    total = addSpec(total, best);
    return "";
  });
  const ids = (stripped.match(/#[a-zA-Z0-9_-]+/gu) ?? []).length;
  const classes = (stripped.match(/\.[a-zA-Z0-9_-]+|\[[^\]]+\]/gu) ?? []).length;
  const tags = (stripped.replace(/\.[a-zA-Z0-9_-]+|#[a-zA-Z0-9_-]+|\[[^\]]+\]/gu, " ").match(/\b[a-z][a-z0-9-]*\b/gu) ?? []).length;
  return addSpec(total, { ids, classes, tags });
}

function computeDecl(rules: readonly FlatRule[], node: SimpleNode, prop: string): string | undefined {
  let winner: { spec: SelectorSpec; order: number; value: string } | undefined;
  for (const rule of rules) {
    const value = rule.decls.get(prop);
    if (value === undefined) continue;
    for (const sel of splitTopLevelCommas(rule.selector)) {
      if (!matchesSelector(sel, node)) continue;
      const spec = specificityOf(sel);
      if (!winner || compareSpec(spec, winner.spec) > 0 || (compareSpec(spec, winner.spec) === 0 && rule.order >= winner.order)) {
        winner = { spec, order: rule.order, value };
      }
    }
  }
  return winner?.value;
}

function contrastRatio(hexA: string, hexB: string): number {
  const lum = (hex: string) => {
    const [r, g, b] = [0, 2, 4]
      .map(offset => Number.parseInt(hex.slice(1 + offset, 3 + offset), 16) / 255)
      .map(channel => channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [hi, lo] = [lum(hexA), lum(hexB)].sort((a, b) => b - a);
  return (hi! + 0.05) / (lo! + 0.05);
}

test("114-2 P3 #19: kanban card hint rule does not override badge, status, or slotted span styles, keeping dark-mode contrast >= 4.5 across all skins", () => {
  const html = renderKanban({
    label: "Clients",
    columns: [{
      id: "quoted",
      label: "Quoted",
      cards: [{
        id: "c1",
        title: "Bowl Noodles",
        hint: "Li Min",
        body: renderBadge({ label: "Call today", tone: "warning" }) + renderStatusMark({ label: "Waiting", tone: "attention" }) + renderAvatar({ label: "Li Min" }),
      }],
    }],
  });
  assert.match(html, /<li class="mw-kanban__card"[^>]*><strong>Bowl Noodles<\/strong><span>Li Min<\/span><span class="mw-badge mw-badge--warning" data-slot="badge">/u);

  const rules = collectFlatRules(renderMolisWorkPluginBaseStylesheet());
  // Sanity-check that our matcher catches nested/descendant overrides if introduced later.
  const nestedProbe = collectFlatRules(".mw-kanban__card { > span { color: var(--muted); } }");
  const card: SimpleNode = { tag: "li", classes: new Set(["mw-kanban__card"]), attrs: new Map() };
  const hint: SimpleNode = { tag: "span", classes: new Set(), attrs: new Map(), parent: card };
  const amount: SimpleNode = { tag: "span", classes: new Set(["mw-num"]), attrs: new Map(), parent: card };
  const warningBadge: SimpleNode = { tag: "span", classes: new Set(["mw-badge", "mw-badge--warning"]), attrs: new Map([["data-slot", "badge"]]), parent: card };
  const attentionStatus: SimpleNode = { tag: "span", classes: new Set(["mw-status", "mw-status--attention"]), attrs: new Map([["data-slot", "status"]]), parent: card };
  const slottedAvatar: SimpleNode = { tag: "span", classes: new Set(["mw-avatar"]), attrs: new Map([["data-slot", "avatar"]]), parent: card };
  assert.equal(computeDecl(nestedProbe, warningBadge, "color"), "var(--muted)", "nested rule matcher catches direct child overrides");

  // Plain hint and bare amount span keep muted 12px styling.
  for (const textSpan of [hint, amount]) {
    assert.equal(computeDecl(rules, textSpan, "color"), "var(--muted)");
    assert.equal(computeDecl(rules, textSpan, "font-size"), "12px");
  }

  // Badge and status inside a kanban card keep their own tone color and 11px size.
  for (const el of [warningBadge, attentionStatus]) {
    const color = computeDecl(rules, el, "color");
    assert.equal(color?.replace(/\s+/gu, ""), "var(--status-tone,var(--ink-soft))", "kanban card span rule must not override badge/status color");
    assert.equal(computeDecl(rules, el, "font-size"), "11px", "kanban card span rule must not override badge/status font-size");
    assert.equal(computeDecl(rules, el, "justify-self"), "start");
  }
  // Other slotted span SDK parts (such as avatar) are also not overwritten with var(--muted).
  assert.notEqual(computeDecl(rules, slottedAvatar, "color"), "var(--muted)");

  // Resolve all built-in skins through the official skin resolver and check every badge/status tone inside a kanban card.
  const skinsDir = "packages/design-system/resources/skins";
  const baseFile = parseSkinFile(readFileSync(join(skinsDir, "garden-pottery.json"), "utf8"), BASELINE_SPEC);
  assert.ok(baseFile.ok);
  const skinFiles = readdirSync(skinsDir).filter(file => file.endsWith(".json")).sort();
  assert.ok(skinFiles.length >= 5);

  const toneNodes: readonly [label: string, node: SimpleNode][] = [
    ["badge--warning", warningBadge],
    ["badge--danger", { tag: "span", classes: new Set(["mw-badge", "mw-badge--danger"]), attrs: new Map([["data-slot", "badge"]]), parent: card }],
    ["badge--success", { tag: "span", classes: new Set(["mw-badge", "mw-badge--success"]), attrs: new Map([["data-slot", "badge"]]), parent: card }],
    ["badge--info", { tag: "span", classes: new Set(["mw-badge", "mw-badge--info"]), attrs: new Map([["data-slot", "badge"]]), parent: card }],
    ["status--attention", attentionStatus],
    ["status--hold", { tag: "span", classes: new Set(["mw-status", "mw-status--hold"]), attrs: new Map([["data-slot", "status"]]), parent: card }],
  ];

  const resolveToken = (expr: string, tokens: Record<string, unknown>, vars: Record<string, string>): string => {
    let cur = expr.trim();
    for (let depth = 0; depth < 10; depth++) {
      const m = /^var\(\s*--([a-z0-9-]+)(?:\s*,\s*(.+))?\)$/u.exec(cur);
      if (!m) break;
      const name = m[1]!;
      const next = vars[`--${name}`] ?? tokens[name];
      if (typeof next === "string") cur = next;
      else if (next && typeof next === "object" && "role" in next && typeof (next as { role: unknown }).role === "string") {
        cur = `var(--${(next as { role: string }).role})`;
      } else if (m[2]) cur = m[2].trim();
      else break;
    }
    return cur;
  };

  for (const file of skinFiles) {
    const parsed = parseSkinFile(readFileSync(join(skinsDir, file), "utf8"), BASELINE_SPEC);
    assert.ok(parsed.ok, file);
    const resolved = file === "garden-pottery.json"
      ? { ok: true as const, value: BASELINE_SKIN }
      : resolveSkin(BASELINE_SPEC, baseFile.value, parsed.value);
    assert.ok(resolved.ok, file);

    for (const mode of ["light", "dark"] as const) {
      const tokens: Record<string, unknown> = { ...resolved.value.shared, ...resolved.value[mode] };
      for (const [label, node] of toneNodes) {
        const fgDecl = computeDecl(rules, node, "color")!;
        const bgDecl = computeDecl(rules, node, "background")!;
        const toneDecl = computeDecl(rules, node, "--status-tone")!;
        const statusBgDecl = computeDecl(rules, node, "--status-bg")!;
        const vars = { "--status-tone": toneDecl, "--status-bg": statusBgDecl };
        const fg = resolveToken(fgDecl, tokens, vars);
        const bg = resolveToken(bgDecl, tokens, vars);
        assert.match(fg, /^#[0-9a-fA-F]{6}$/u, `${file} ${mode} ${label}: resolved fg ${fg}`);
        assert.match(bg, /^#[0-9a-fA-F]{6}$/u, `${file} ${mode} ${label}: resolved bg ${bg}`);
        const ratio = contrastRatio(fg, bg);
        assert.ok(ratio >= 4.5, `${file} ${mode} ${label}: contrast ${ratio.toFixed(2)} (${fg} on ${bg}) must be >= 4.5`);
      }
    }
  }
});
