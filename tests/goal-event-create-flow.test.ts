import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { ACCEPTANCE_REPORT_PERMISSION, acceptanceActions } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { GOALS_PLUGIN_ID, goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { goalParts, readGoalsStage } from "./fixtures/goals-stage.js";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import vm from "node:vm";
import { LocalProjectDatabase, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host/testing";
import { GOAL_PLUGIN_OBJECT_SOURCE, goalPluginObjectRef } from "@molis-ai/molis-work-plugin-goals/contract";
import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import { createUiFailureView, createUiRequest } from "@molis-ai/molis-work-ui-host";
import { GoalProjectApplication, boardSnapshot, goalApplicationFor } from "./fixtures/goal-application.js";
import { chinesePagePacks, pageTextForPacks, pageTextScriptForPacks } from "./fixtures/page-text-packs.js";
import { openTestHome } from "./fixtures/test-home.js";
import { insertHistoricalPolicy } from "./historical-sql-fixture.js";


function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-02-create-"));
  const store = new LocalProjectDatabase(join(directory, "project.db"));
  const app = new GoalProjectApplication(store);
  app.initializeBoard({ project_id: "board", actor_id: "user-1", idempotency_key: "init" });
  return { directory, store, app };
}

test("createIntent writes requirements and relations in one retryable operation", () => {
  const data = fixture();
  try {
    const parent = data.app.goalEvents.createIntent({
      project_id: "board", title: "父目标", outcome: "父结果", actor_id: "web-user", actor_kind: "user",
      idempotency_key: "parent", source_kind: "web",
    });
    const before = boardSnapshot(data.store, "board");
    data.store.db.exec("CREATE TRIGGER fail_rel BEFORE INSERT ON goal_relations BEGIN SELECT RAISE(ABORT,'rel_fail'); END");
    assert.throws(() => data.app.goalEvents.createIntent({
      project_id: "board", title: "子目标", outcome: "子结果", why: "原因", business_logic: "逻辑",
      priority: 70, parent_goal_id: parent.goal.goal_id, requirements: [{ statement: "可核对" }],
      actor_id: "web-user", actor_kind: "user", idempotency_key: "child", source_kind: "web",
    }), /rel_fail/);
    assert.deepEqual(boardSnapshot(data.store, "board").goals.map((goal) => goal.goal_id).sort(), before.goals.map((goal) => goal.goal_id).sort());
    data.store.db.exec("DROP TRIGGER fail_rel");
    const child = data.app.goalEvents.createIntent({
      project_id: "board", title: "子目标", outcome: "子结果", why: "原因", business_logic: "逻辑",
      priority: 70, parent_goal_id: parent.goal.goal_id, requirements: [{ statement: "可核对" }],
      actor_id: "web-user", actor_kind: "user", idempotency_key: "child", source_kind: "web",
    });
    const replay = data.app.goalEvents.createIntent({
      project_id: "board", title: "子目标", outcome: "子结果", why: "原因", business_logic: "逻辑",
      priority: 70, parent_goal_id: parent.goal.goal_id, requirements: [{ statement: "可核对" }],
      actor_id: "web-user", actor_kind: "user", idempotency_key: "child", source_kind: "web",
    });
    assert.equal(replay.replayed, true);
    assert.equal(replay.goal.goal_id, child.goal.goal_id);
    for (const field of ["definition_state", "decomposition_state", "fulfillment_state"]) {
      assert.equal(Object.hasOwn(child.goal, field), false);
      assert.equal(Object.hasOwn(replay.goal, field), false);
    }
    const finalCursor = Number((data.store.db.prepare("SELECT MAX(seq) AS n FROM events WHERE project_id=?").get("board") as { n: number } | undefined)?.n);
    assert.equal(child.observed_event_cursor, finalCursor);
    assert.equal(replay.observed_event_cursor, child.observed_event_cursor);
    const state = data.app.goalEvents.readState("board", child.goal.goal_id);
    assert.equal(state.intent.source_kind, "web");
    assert.equal(state.agreement.outcome, "子结果");
    // The requirement's words are on the platform; Goals keeps where it came from (contract-design §10).
    assert.deepEqual(state.requirements.map((item) => item.origin?.kind), ["create_input"]);
    assert.deepEqual(data.app.acceptanceView("board", child.goal.goal_id).requirements.map((item) => item.statement), ["可核对"]);
    assert.equal(state.can_record, true);
    const list = data.app.goalEvents.listGoals({ project_id: "board" });
    assert.ok(list.goals.some((item) => item.goal_id === child.goal.goal_id && item.can_record));
  } finally {
    data.store.close();
    rmSync(data.directory, { recursive: true, force: true });
  }
});

test("a createIntent requirement goes to the platform with its words; Goals keeps where it came from, and an agreement change cannot revise it", () => {
  const data = fixture();
  try {
    const created = data.app.goalEvents.createIntent({
      project_id: "board", title: "付款与收据", outcome: "真实完成付款且可以读到收据",
      actor_id: "web-user", actor_kind: "user", idempotency_key: "child", source_kind: "web",
      requirements: [{ statement: "真实付款成功" }],
    });
    const before = data.app.goalEvents.readState("board", created.goal.goal_id);
    const target = before.requirements[0];
    assert.ok(target);
    assert.equal(target.origin?.kind, "create_input");
    // What it says is the platform's (contract-design §10): the person changes it in the platform's requirement column.
    const listed = data.app.acceptanceView("board", created.goal.goal_id).requirements;
    assert.deepEqual(listed.map((item) => [item.id, item.statement]), [[target.requirement_id, "真实付款成功"]]);
    assert.throws(
      () => data.app.goalEvents.setAgreement({
        project_id: "board", goal_id: created.goal.goal_id, actor_id: "web-user", actor_kind: "user",
        idempotency_key: "user-revise-created", expected_config_version: before.config.version, expected_agreement_version: before.agreement.version,
        revise_requirements: [{ requirement_id: target.requirement_id, statement: "用户核对真实付款后可以打开收据" }],
      } as never),
      (error: unknown) => error instanceof ActionError && error.code === "goals.event_agreement.no_changes",
    );
    assert.equal(data.app.goalEvents.readState("board", created.goal.goal_id).agreement.version, before.agreement.version);
    assert.equal(data.app.acceptanceView("board", created.goal.goal_id).requirements[0]?.statement, "真实付款成功");
    assert.ok(data.app.goalEvents.listEvents("board", created.goal.goal_id, { limit: 20 }).events
      .some((event) => event.kind === "system" && event.payload.operation === "intent_created"));
  } finally {
    data.store.close();
    rmSync(data.directory, { recursive: true, force: true });
  }
});

test("listGoals continues from saved sort keys after the cursor goal changes", () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-02-page-"));
  const store = new LocalProjectDatabase(join(directory, "project.db"));
  try {
    const app = new GoalProjectApplication(store, () => new Date("2026-09-10T00:00:00.000Z"));
    app.initializeBoard({ project_id: "board", actor_id: "page-user", idempotency_key: "init" });
    for (const goal_id of ["PAGE-A", "PAGE-B", "PAGE-C", "PAGE-D"]) {
      app.goalEvents.createIntent({
        project_id: "board", goal_id, title: goal_id, actor_id: "page-user", actor_kind: "user",
        idempotency_key: `page-create-${goal_id}`,
      });
    }
    const first = app.goalEvents.listGoals({ project_id: "board", limit: 2 });
    assert.deepEqual(first.goals.map((item) => item.goal_id), ["PAGE-A", "PAGE-B"]);
    assert.equal(first.goals[0].updated_at, first.goals[1].updated_at);
    assert.deepEqual(
      app.goalEvents.listGoals({ project_id: "board", limit: 2, after_cursor: first.next_cursor ?? undefined })
        .goals.map((item) => item.goal_id),
      ["PAGE-C", "PAGE-D"],
    );
    const later = new GoalProjectApplication(store, () => new Date("2026-09-10T01:00:00.000Z"));
    const current = app.goalEvents.readState("board", "PAGE-B");
    later.goalEvents.setAgreement({
      project_id: "board", goal_id: "PAGE-B", actor_id: "page-user", actor_kind: "user",
      outcome: "用户修改已翻过的目标",
      expected_config_version: current.config.version,
      expected_agreement_version: current.agreement.version,
      idempotency_key: "page-anchor-change",
    });
    assert.deepEqual(
      later.goalEvents.listGoals({ project_id: "board", limit: 2, after_cursor: first.next_cursor ?? undefined })
        .goals.map((item) => item.goal_id),
      ["PAGE-C", "PAGE-D"],
    );
    later.goals.lifecycle.setTrashed("board", {
      goal_id: "PAGE-B", trashed: true, reason: "移入可恢复回收站验证已有分页",
    }, { actor_id: "page-user", idempotency_key: "page-anchor-trash" });
    assert.deepEqual(
      later.goalEvents.listGoals({ project_id: "board", limit: 2, after_cursor: first.next_cursor ?? undefined })
        .goals.map((item) => item.goal_id),
      ["PAGE-C", "PAGE-D"],
    );
    const before = boardSnapshot(store, "board");
    for (const after_cursor of ["not-a-cursor", "not-a-date|PAGE-B", "2026-09-10T00:00:00.000Z|"]) {
      assert.throws(
        () => later.goalEvents.listGoals({ project_id: "board", limit: 2, after_cursor }),
        { code: "goals.goal_list.invalid_cursor", text_key: "common.error.invalid" },
      );
    }
    assert.throws(
      () => later.goalEvents.listGoals({ project_id: "board", work_status: "not-a-work-status" as "open" }),
      { code: "goals.goal_list.invalid_status", text_key: "goals.error.status-invalid" },
    );
    assert.deepEqual(boardSnapshot(store, "board"), before);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

// --- Non-Chrome harness for shipped Goals event-document-bundle.js (W2-18-GOAL-PIN-RETRY-01 & timeline pagination retry) ---

const EVENT_DOC_BUNDLE = readFileSync(new URL("../plugins/native/goals/dist/event-document-bundle.js", import.meta.url), "utf8");
const PROPOSAL_BUNDLE = readFileSync(new URL("../plugins/native/goals/dist/proposal-bundle.js", import.meta.url), "utf8");
const GOAL_VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const goalKebab = (name: string) => name.replace(/[A-Z]/gu, c => "-" + c.toLowerCase());
const goalDecode = (text: string) => text.replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, '"').replace(/&#39;/gu, "'").replace(/&amp;/gu, "&");

function goalSplitTop(input: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0, quote = "", start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (quote) { if (ch === quote) quote = ""; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (depth === 0 && ch === sep) { parts.push(input.slice(start, i).trim()); start = i + 1; }
  }
  parts.push(input.slice(start).trim());
  return parts.filter(Boolean);
}

function goalMatchSimple(el: GoalDomNode, simple: string): boolean {
  let rest = simple.trim();
  while (rest) {
    if (rest.startsWith(":not(")) {
      let depth = 0, end = -1;
      for (let i = 4; i < rest.length; i++) {
        if (rest[i] === "(") depth++;
        else if (rest[i] === ")") { depth--; if (depth === 0) { end = i; break; } }
      }
      if (goalMatchSelector(el, rest.slice(5, end))) return false;
      rest = rest.slice(end + 1);
    } else if (rest.startsWith(":disabled")) { if (!el.disabled) return false; rest = rest.slice(9); }
    else if (rest.startsWith(":checked")) { if (!el.checked) return false; rest = rest.slice(8); }
    else if (rest.startsWith(":invalid")) { return false; }
    else if (rest.startsWith("[")) {
      const end = rest.indexOf("]"), expr = rest.slice(1, end), eq = expr.indexOf("=");
      if (eq < 0) { if (!el.hasAttribute(expr.trim())) return false; }
      else {
        const key = expr.slice(0, eq).trim();
        let val = expr.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
        if (el.getAttribute(key) !== val) return false;
      }
      rest = rest.slice(end + 1);
    } else if (rest.startsWith(".")) {
      const m = /^\.([a-zA-Z0-9_-]+)/u.exec(rest)!;
      if (!el.classList.contains(m[1]!)) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith("#")) {
      const m = /^#([a-zA-Z0-9_-]+)/u.exec(rest)!;
      if (el.getAttribute("id") !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith("*")) { rest = rest.slice(1); }
    else {
      const m = /^([a-zA-Z0-9_-]+)/u.exec(rest);
      if (!m || el.tagName !== m[1]!.toUpperCase()) return false;
      rest = rest.slice(m[0].length);
    }
  }
  return true;
}

function goalMatchSelector(el: GoalDomNode, selector: string): boolean {
  for (const branch of goalSplitTop(selector, ",")) {
    const tokens: Array<{ rel: " " | ">"; part: string }> = [];
    let cur = "", rel: " " | ">" = " ", depth = 0, quote = "";
    for (let i = 0; i < branch.length; i++) {
      const ch = branch[i]!;
      if (quote) { cur += ch; if (ch === quote) quote = ""; continue; }
      if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
      if (ch === "(" || ch === "[") { depth++; cur += ch; continue; }
      if (ch === ")" || ch === "]") { depth--; cur += ch; continue; }
      if (depth === 0 && (ch === " " || ch === ">")) {
        if (cur) { tokens.push({ rel, part: cur }); cur = ""; rel = " "; }
        if (ch === ">") rel = ">";
        continue;
      }
      cur += ch;
    }
    if (cur) tokens.push({ rel, part: cur });
    const check = (node: GoalDomNode, idx: number): boolean => {
      if (!goalMatchSimple(node, tokens[idx]!.part)) return false;
      if (idx === 0) return true;
      if (tokens[idx]!.rel === ">") return node.parentElement ? check(node.parentElement, idx - 1) : false;
      for (let up = node.parentElement; up; up = up.parentElement) if (check(up, idx - 1)) return true;
      return false;
    };
    if (tokens.length && check(el, tokens.length - 1)) return true;
  }
  return false;
}

class GoalDomNode {
  readonly tagName: string;
  parentNode: GoalDomNode | null = null;
  readonly childNodes: GoalDomNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Array<(event: Record<string, unknown>) => void>>();
  value = "";
  checked = false;
  type = "";
  name = "";
  dateTime = "";
  inert = false;
  open = false;
  private _text = "";
  readonly dataset: Record<string, string>;
  readonly classList = {
    add: (...names: string[]) => {
      const set = new Set(this.className.split(/\s+/u).filter(Boolean));
      for (const n of names) if (n) set.add(n);
      this.className = [...set].join(" ");
    },
    remove: (...names: string[]) => {
      const set = new Set(this.className.split(/\s+/u).filter(Boolean));
      for (const n of names) set.delete(n);
      this.className = [...set].join(" ");
    },
    toggle: (name: string, force?: boolean) => {
      const next = force ?? !this.classList.contains(name);
      if (next) this.classList.add(name); else this.classList.remove(name);
      return next;
    },
    contains: (name: string) => this.className.split(/\s+/u).includes(name),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    this.dataset = new Proxy<Record<string, string>>({}, {
      get: (_t, prop) => typeof prop === "string" ? this.attrs.get("data-" + goalKebab(prop)) : undefined,
      set: (_t, prop, val) => { if (typeof prop === "string") this.setAttribute("data-" + goalKebab(prop), String(val)); return true; },
      deleteProperty: (_t, prop) => { if (typeof prop === "string") this.removeAttribute("data-" + goalKebab(prop)); return true; },
    });
  }
  get parentElement(): GoalDomNode | null { return this.parentNode && !this.parentNode.tagName.startsWith("#") ? this.parentNode : null; }
  get children(): GoalDomNode[] { return this.childNodes.filter(c => !c.tagName.startsWith("#")); }
  get isConnected(): boolean { return this.tagName === "BODY" || Boolean(this.parentNode?.isConnected); }
  get className(): string { return this.attrs.get("class") ?? ""; }
  set className(v: string) { this.attrs.set("class", v); }
  get hidden(): boolean { return this.attrs.has("hidden"); }
  set hidden(v: boolean) { if (v) this.setAttribute("hidden", ""); else this.removeAttribute("hidden"); }
  get disabled(): boolean { return this.attrs.has("disabled"); }
  set disabled(v: boolean) { if (v) this.setAttribute("disabled", ""); else this.removeAttribute("disabled"); }
  get textContent(): string {
    if (this.tagName === "#TEXT") return this._text;
    return this.childNodes.length ? this.childNodes.map(c => c.textContent).join("") : this._text;
  }
  set textContent(v: string) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes.length = 0;
    this._text = String(v ?? "");
  }
  get innerHTML(): string { return this.textContent; }
  set innerHTML(html: string) { this.replaceChildren(...parseGoalHtml(html)); }
  setAttribute(name: string, value: string) {
    const lower = name.toLowerCase();
    this.attrs.set(lower, String(value));
    if (lower === "value") this.value = String(value);
    if (lower === "name") this.name = String(value);
    if (lower === "type") this.type = String(value);
    if (lower === "checked") this.checked = true;
  }
  getAttribute(name: string): string | null {
    const lower = name.toLowerCase();
    if (lower === "name" && this.name) return this.name;
    if (lower === "type" && this.type) return this.type;
    return this.attrs.get(lower) ?? null;
  }
  hasAttribute(name: string): boolean { return this.attrs.has(name.toLowerCase()); }
  toggleAttribute(name: string, force = !this.hasAttribute(name)): boolean {
    if (force) this.setAttribute(name, "");
    else this.removeAttribute(name);
    return force;
  }
  removeAttribute(name: string) { this.attrs.delete(name.toLowerCase()); }
  append(...nodes: Array<GoalDomNode | string>) {
    for (const raw of nodes) {
      if (typeof raw === "string") {
        const text = new GoalDomNode("#TEXT"); text._text = raw; text.parentNode = this; this.childNodes.push(text);
      } else {
        raw.remove(); raw.parentNode = this; this.childNodes.push(raw);
      }
    }
  }
  replaceChildren(...nodes: Array<GoalDomNode | string>) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes.length = 0; this._text = "";
    this.append(...nodes);
  }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }
  contains(node: GoalDomNode | null): boolean {
    for (let cur = node; cur; cur = cur.parentNode) if (cur === this) return true;
    return false;
  }
  getClientRects() { return [{ width: 10, height: 10 }]; }
  focus() {}
  matches(selector: string): boolean { return goalMatchSelector(this, selector); }
  closest(selector: string): GoalDomNode | null {
    for (let cur: GoalDomNode | null = this; cur; cur = cur.parentElement) if (cur.matches(selector)) return cur;
    return null;
  }
  querySelectorAll(selector: string): GoalDomNode[] {
    const found: GoalDomNode[] = [];
    const walk = (n: GoalDomNode) => { for (const c of n.children) { if (c.matches(selector)) found.push(c); walk(c); } };
    walk(this);
    return found;
  }
  querySelector(selector: string): GoalDomNode | null { return this.querySelectorAll(selector)[0] ?? null; }
  addEventListener(type: string, listener: (e: Record<string, unknown>) => void, options?: { signal?: AbortSignal }) {
    if (options?.signal?.aborted) return;
    this.listeners.set(type, [...this.listeners.get(type) ?? [], listener]);
    options?.signal?.addEventListener("abort", () => this.removeEventListener(type, listener), { once: true });
  }
  removeEventListener(type: string, listener: (e: Record<string, unknown>) => void) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter(l => l !== listener));
  }
  dispatchEvent(event: { type: string; target?: GoalDomNode; preventDefault?: () => void }) {
    const target = event.target ?? this;
    for (let cur: GoalDomNode | null = this; cur; cur = cur.parentElement) {
      for (const l of [...cur.listeners.get(event.type) ?? []]) l({ preventDefault() {}, ...event, target, currentTarget: cur });
    }
    return true;
  }
  click() { if (!this.disabled) this.dispatchEvent({ type: "click", target: this }); }
}

class GoalButtonNode extends GoalDomNode { constructor() { super("button"); } }
class GoalInputNode extends GoalDomNode { constructor() { super("input"); } }
class GoalSelectNode extends GoalDomNode { selectedOptions: GoalDomNode[] = []; constructor() { super("select"); } }
class GoalFormNode extends GoalDomNode { constructor() { super("form"); } }
class GoalDetailsNode extends GoalDomNode { open = false; constructor() { super("details"); } }
class GoalTextAreaNode extends GoalDomNode { constructor() { super("textarea"); } }

function createGoalNode(tag: string): GoalDomNode {
  switch (tag.toLowerCase()) {
    case "button": return new GoalButtonNode();
    case "input": return new GoalInputNode();
    case "select": return new GoalSelectNode();
    case "form": return new GoalFormNode();
    case "details": return new GoalDetailsNode();
    case "textarea": return new GoalTextAreaNode();
    default: return new GoalDomNode(tag);
  }
}

function parseGoalHtml(html: string): GoalDomNode[] {
  const root = new GoalDomNode("#FRAGMENT"), stack = [root];
  const token = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s/>]+))?)*)\s*(\/?)>|([^<]+)/gu;
  for (const m of html.matchAll(token)) {
    const parent = stack.at(-1)!;
    if (m[1]) {
      const closing = m[1].toUpperCase();
      for (let i = stack.length - 1; i > 0; i--) if (stack[i]!.tagName === closing) { stack.length = i; break; }
    } else if (m[2]) {
      const tag = m[2].toLowerCase();
      const el = createGoalNode(tag);
      for (const attr of (m[3] ?? "").matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+)))?/gu)) {
        el.setAttribute(attr[1]!, goalDecode(attr[2] ?? attr[3] ?? attr[4] ?? ""));
      }
      parent.append(el);
      if (!m[4] && !GOAL_VOID.has(tag)) stack.push(el);
    } else if (m[5]) parent.append(goalDecode(m[5]));
  }
  return root.childNodes;
}

class FakeFormData {
  private readonly entries = new Map<string, string[]>();
  constructor(form: GoalDomNode) {
    for (const field of form.querySelectorAll("input, textarea, select")) {
      const name = field.name || field.getAttribute("name") || "";
      if (!name) continue;
      if ((field.type === "checkbox" || field.type === "radio") && !field.checked) continue;
      this.entries.set(name, [...this.entries.get(name) ?? [], field.value]);
    }
  }
  get(name: string) { const list = this.entries.get(name); return list?.length ? list.at(-1)! : null; }
  getAll(name: string) { return [...this.entries.get(name) ?? []]; }
}

function createGoalSandbox(options: {
  origin: string;
  controlToken: string;
  paneHtml: string;
  fetchImpl: typeof fetch;
}) {
  const body = new GoalDomNode("body");
  const pane = new GoalDomNode("div");
  pane.setAttribute("data-document-pane", "");
  pane.append(...parseGoalHtml(options.paneHtml));
  body.append(pane);

  const packs = chinesePagePacks("goals");
  const readText = pageTextForPacks("zh", packs);
  const authedFetch: typeof fetch = (input, init) => {
    const headers = new Headers(init?.headers);
    headers.delete("x-molis-work-page-session");
    headers.set("origin", options.origin);
    headers.set("x-molis-work-control-token", options.controlToken);
    return options.fetchImpl(input, { ...init, headers });
  };
  const call = createUiRequest({
    fetch: (url, init) => authedFetch(url, init as RequestInit),
    origin: options.origin,
    token: () => options.controlToken,
    newKey: () => `goal-key-${Date.now()}-${Math.random()}`,
    readText,
  }, UI_HOST_CLIENT_CODES);
  const view = createUiFailureView({
    createElement: (tag: string) => createGoalNode(tag) as never,
    copy: async () => {},
    readText,
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: id => clearTimeout(id as ReturnType<typeof setTimeout>),
  });
  const molisWorkRequest = Object.assign(call, { text: view.text, show: view.show, toast: view.toast });

  const docListeners = new Map<string, Array<(e: Record<string, unknown>) => void>>();
  const winListeners = new Map<string, Array<(e: Record<string, unknown>) => void>>();
  const makeTarget = (map: Map<string, Array<(e: Record<string, unknown>) => void>>) => ({
    addEventListener(type: string, listener: (e: Record<string, unknown>) => void, opts?: { signal?: AbortSignal }) {
      if (opts?.signal?.aborted) return;
      map.set(type, [...map.get(type) ?? [], listener]);
      opts?.signal?.addEventListener("abort", () => map.set(type, (map.get(type) ?? []).filter(l => l !== listener)), { once: true });
    },
    removeEventListener(type: string, listener: (e: Record<string, unknown>) => void) {
      map.set(type, (map.get(type) ?? []).filter(l => l !== listener));
    },
    dispatchEvent(event: { type: string; detail?: unknown; target?: unknown }) {
      for (const l of [...map.get(event.type) ?? []]) l(event);
      return true;
    },
  });
  const fakeDocument = {
    body, documentElement: { lang: "zh", dataset: {} as Record<string, string | undefined> }, activeElement: null, readyState: "complete",
    createElement: (tag: string) => createGoalNode(tag),
    getElementById: (id: string) => body.querySelector(`[id="${id}"]`),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    ...makeTarget(docListeners),
  };
  view.install(fakeDocument as never);
  const sandbox: Record<string, unknown> = {
    document: fakeDocument,
    ...makeTarget(winListeners),
    molisWorkRequest,
    Element: GoalDomNode,
    HTMLElement: GoalDomNode,
    HTMLButtonElement: GoalButtonNode,
    HTMLInputElement: GoalInputNode,
    HTMLSelectElement: GoalSelectNode,
    HTMLFormElement: GoalFormNode,
    HTMLDetailsElement: GoalDetailsNode,
    HTMLTextAreaElement: GoalTextAreaNode,
    RadioNodeList: class {},
    MutationObserver: class { observe() {} disconnect() {} },
    FormData: FakeFormData,
    CSS: { escape: (v: string) => v },
    Event: class { constructor(public type: string) {} },
    CustomEvent: class { constructor(public type: string, public detail?: unknown) {} },
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (cb: () => void) => { queueMicrotask(cb); return 1; },
    crypto: globalThis.crypto,
    AbortController, AbortSignal, DOMException, setTimeout, clearTimeout, queueMicrotask,
    URL, URLSearchParams, Promise, Map, Set, JSON, Error, TypeError, Object, Array, String, Number, Boolean, Math, Date,
    encodeURIComponent, decodeURIComponent,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(pageTextScriptForPacks("zh", packs), ctx);
  const wait = async (predicate: () => boolean, what: string) => {
    for (let i = 0; i < 400; i++) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(predicate(), `timed out waiting for ${what}`);
  };
  const clickCapture = (target: GoalDomNode) => {
    fakeDocument.dispatchEvent({ type: "click", target });
  };
  return { pane, ctx, wait, clickCapture };
}

function mountEventDocumentClient(options: {
  origin: string;
  controlToken: string;
  routePrefix: string;
  paneHtml: string;
  fetchImpl: typeof fetch;
  projectReview?: unknown;
  onDraftClear?: () => void;
  onReload?: () => Promise<boolean | null>;
}) {
  const { pane, ctx, wait, clickCapture } = createGoalSandbox(options);
  const statuses: string[] = [], errors: string[] = [];
  const create = vm.runInContext(`(${EVENT_DOC_BUNDLE})`, ctx) as (host: unknown) => {
    dispose(): void;
    bindGoalEventDocument(): void;
  };
  const client = create({
    documentPane: pane,
    route: (path: string) => options.routePrefix + path,
    isAbortError: (err: { name?: string }) => err?.name === "AbortError",
    showStatus: (msg: string) => statuses.push(msg),
    showError: (msg: string) => errors.push(msg),
    projectReview: options.projectReview,
    drafts: { save() {}, clear() { options.onDraftClear?.(); }, async restore() { return null; }, async restorePlans() {} },
    reloadDocument: async () => options.onReload ? options.onReload() : true,
  });
  client.bindGoalEventDocument();
  return { pane, statuses, errors, wait, clickCapture, dispose: () => client.dispose() };
}

test("GREV-04 the requirement opens its own report template whether added here or through platform acceptance", async t => {
  const served = await openTestHome(t);
  const { reference, project_id } = await served.createProject("Requirements", [GOALS_PLUGIN_ID]);
  const actions = bindActionClient(served.host.actionClient(reference), () => ({
    actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id,
    permissions: ["goals:read", "goals:write", ACCEPTANCE_REPORT_PERMISSION],
  }));
  const goal_id = "PROOF";
  await actions.invoke(goalsActions.create, { goal_id, title: "Proof", idempotency_key: "create",
    requirements: [{ requirement_id: "original", statement: "Deliver proofs" }] });
  await actions.invoke(acceptanceActions.set, { subject: { provider_id: GOALS_PLUGIN_ID, subject: { kind: "goal", id: goal_id } }, merge: true,
    requirements: [{ id: "platform", statement: "Check ink", requires_person: true }, { id: "unbound", statement: "Sign off", requires_person: true }] });
  await actions.invoke(goalsActions.configure, { goal_id, idempotency_key: "templates",
    types: ["deliver", "check"].map(type_id => ({ type_id, version: 1, name: type_id, purpose: "Record",
      fields: [{ field_id: "body", name: "Body", purpose: "Details", format: "text" as const, required: true }] })),
    requirement_bindings: [{ requirement_id: "original", type_id: "deliver" }, { requirement_id: "platform", type_id: "check" }] });
  const routePrefix = "/projects/" + project_id;
  const page = await readGoalsStage(served.origin + routePrefix, { route_kind: "document", goal_id, view: "current" });
  assert.deepEqual(page.data!.selected!.document.state.requirements.map(row => row.requirement_id), ["original"]);
  for (const locale of ["zh", "en", "ja"]) {
    const paneHtml = goalParts(page, project_id, "Requirements", locale).document();
    assert.ok(paneHtml);
    const mounted = mountEventDocumentClient({ origin: served.origin, controlToken: served.controlToken, routePrefix, paneHtml, fetchImpl: fetch });
    t.after(mounted.dispose);
    const { pane } = mounted;
    for (const [label, type] of [["Deliver proofs", "deliver"], ["Check ink", "check"]] as const) {
      pane.querySelector("[data-goal-requirement-progress]")!.click();
      const panel = pane.querySelector('[data-event-panel="requirements"]')!;
      assert.equal(panel.hidden, false);
      const button = panel.querySelectorAll("button").find(entry => entry.textContent === label);
      assert.ok(button, locale + " " + label);
      assert.ok(panel.textContent.includes("Sign off"));
      assert.ok(!panel.querySelectorAll("button").some(entry => entry.textContent === "Sign off"));
      button.click();
      const forms = pane.querySelectorAll('[data-event-form="report"]').filter(form => !form.hidden);
      assert.deepEqual(forms.map(form => form.dataset.typeId), [type]);
      forms[0]!.querySelector("[data-event-back]")!.click();
    }
  }
});

test("GREV-05 a restored deliverable selection survives a slow or failed read and only an explicit submit closes the goal", async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Deliverables", ["goals", "pages"].map(builtinPluginUuid));
  const prefix = "/projects/" + project.project_id;
  const store = new LocalProjectDatabase(project.database_path);
  t.after(() => store.close());
  const app = goalApplicationFor(store, project.project_id);
  const page = await home.web.post<{ document: { id: string } }>(prefix + "/api/plugins/" + builtinPluginUuid("pages") + "/pages",
    { title: "交付稿", markdown: "最终版本" });
  const subject = { kind: "pages_document", id: page.document.id };
  const words = pageTextForPacks("zh", chinesePagePacks("goals"));
  for (const choice of ["pin", "uncheck", "removed", "none"]) {
    const { goal: { goal_id } } = await home.web.post<{ goal: { goal_id: string } }>(prefix + "/api/plugins/" + GOALS_PLUGIN_ID + "/goals",
      { title: "目标 " + choice, outcome: "交付结果", idempotency_key: "create-" + choice });
    if (choice === "pin" || choice === "uncheck") app.goalInputs.register({
      binding_id: "draft-" + choice, project_id: project.project_id, goal_id,
      input_name: "交付稿", source_type: GOAL_PLUGIN_OBJECT_SOURCE, source_ref: goalPluginObjectRef(subject),
      snapshot_digest: null, state: "confirmed", reason: "Fixture", created_by: "web-user", created_at: new Date().toISOString(),
    });
    const stage = await readGoalsStage(home.origin + prefix, { route_kind: "document", goal_id, view: "current" });
    const paneHtml = goalParts(stage, project.project_id, "Deliverables", "zh").document();
    assert.ok(paneHtml);
    const slowRead = Promise.withResolvers<Response>();
    t.after(() => slowRead.resolve(new Response("{}", { status: 503 })));
    const writes: string[] = [];
    let reads = 0, cleared = 0;
    const mounted = mountEventDocumentClient({ origin: home.origin, controlToken: home.controlToken, routePrefix: prefix, paneHtml,
      onDraftClear: () => { cleared++; },
      fetchImpl: async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/api/artifacts/versions") && ++reads === 1) return slowRead.promise;
        if (init?.method === "POST") writes.push(url.pathname.split("/").at(-1)!);
        return fetch(input, init);
      },
    });
    t.after(mounted.dispose);
    const form = mounted.pane.querySelector('[data-event-form="closure"]')!;
    const box = form.querySelector("[data-closure-deliverables]")!;
    const submit = form.querySelector('[type="submit"]')!;
    const retry = box.querySelector("[data-reconcile-deliverables]")!;
    const status = box.querySelector("[data-deliverable-read-status]")!;
    const reason = form.querySelector('[name="reason"]')!;
    reason.value = "保留这个理由";
    form.querySelector('[name="kind"]')!.value = "complete";
    // formDrafts.restore leaves the ticks here until the async list can apply them (tested in goals-closure-proposal-drafts).
    const ticks = JSON.stringify([{ name: "deliverable-pin", value: JSON.stringify(subject), checked: true, proposed: false }]);
    if (choice !== "none") box.dataset.ticks = ticks;
    mounted.pane.querySelector('[data-event-form-open="closure"]')!.click();
    await mounted.wait(() => reads === 1, "waiting for library read");
    const trySubmit = async () => {
      form.dispatchEvent({ type: "submit" });
      await mounted.wait(() => !form.hasAttribute("aria-busy"), "submit attempt settled");
    };
    const stillWaiting = async () => {
      await trySubmit();
      assert.deepEqual(writes, []);
      assert.equal(cleared, 0);
      assert.equal(submit.disabled, true);
      assert.equal(box.dataset.ticks, ticks);
      assert.equal(reason.value, "保留这个理由");
    };
    if (choice !== "none") await stillWaiting();
    slowRead.resolve(new Response("{}", { status: 503 }));
    if (choice === "none") {
      await mounted.wait(() => box.textContent.includes(words("goals.event-document-deliverables.results-library-cannot-be-read-right-now-can")), "read failure without a selection");
    } else {
      await mounted.wait(() => !retry.hidden && !retry.disabled, "retry after read failure");
      assert.equal(status.hidden, false);
      await stillWaiting();
      retry.click();
      await mounted.wait(() => retry.hidden && !submit.disabled, "selection restored after retry");
      assert.equal(box.dataset.ticks, undefined);
      if (choice === "removed") {
        assert.equal(status.hidden, false);
        assert.ok(status.textContent.includes(words("goals.event-document-deliverables.selection-unavailable")));
        assert.equal(box.querySelector('input[name="deliverable-pin"]'), null);
      } else {
        const tick = box.querySelector('input[name="deliverable-pin"]')!;
        assert.equal(tick.checked, true);
        if (choice === "uncheck") tick.checked = false;
      }
    }
    assert.deepEqual(writes, []);
    assert.equal(cleared, 0);
    assert.equal(reason.value, "保留这个理由");
    assert.equal(submit.disabled, false);
    await trySubmit();
    assert.deepEqual(writes, choice === "pin" ? ["deliverables", "event-close"] : ["event-close"]);
    assert.equal(cleared, 1);
    const linked = await home.web.get<{ items: unknown[] }>(prefix + "/api/plugins/" + GOALS_PLUGIN_ID + "/goals/" + goal_id + "/deliverables");
    assert.equal(linked.items.length, choice === "pin" ? 1 : 0);
  }
});

test("W2-18-GOAL-PIN-RETRY-01: a lost real Pages/Goal pin receipt must be reconciled before retry, while a new explicit intent pins the edited document", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Goal pin retry", ["goals", "pages"].map(builtinPluginUuid));
  const prefix = `/projects/${project.project_id}`;
  const goal = (await home.web.post<{ goal: { goal_id: string } }>(
    `${prefix}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals`,
    { title: "固定回包恢复", outcome: "重复收尾不重复固定", acceptance_criteria: ["仍待验收"], idempotency_key: "pin-retry-goal" },
  )).goal;
  const store = new LocalProjectDatabase(project.database_path);
  t.after(() => store.close());
  const app = goalApplicationFor(store, project.project_id);
  insertHistoricalPolicy(store.db, {
    policy_binding_id: "pin-retry-approval-policy", project_id: project.project_id, goal_id: goal.goal_id,
    policy: { human_approval: true }, created_by: "web-user", reason: "W2-18 refused closure gate",
  });
  const created = await home.web.post<{ document: { id: string } }>(
    `${prefix}/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages`,
    { title: "真实交付稿", markdown: "保留这个固定版本" },
  );
  const subject = { kind: "pages_document", id: created.document.id };
  app.goalInputs.register({
    binding_id: "pin-retry-binding", project_id: project.project_id, goal_id: goal.goal_id,
    input_name: "交付稿", source_type: GOAL_PLUGIN_OBJECT_SOURCE, source_ref: goalPluginObjectRef(subject),
    snapshot_digest: null, state: "confirmed", reason: "Fixture", created_by: "web-user", created_at: new Date().toISOString(),
  });

  const deliverablesSuffix = `/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${goal.goal_id}/deliverables`;
  let pinPosts = 0, pinLost = true, rejectDeliverableRead = false;
  const wrappedFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const pathname = new URL(url, "http://localhost").pathname;
    if (pathname.endsWith(deliverablesSuffix) && method === "POST" && init?.body && JSON.parse(String(init.body)).subject) {
      pinPosts++;
      const response = await fetch(input, init);
      if (pinLost && response.ok) {
        pinLost = false;
        await response.text();
        throw new TypeError("reply lost after commit");
      }
      return response;
    }
    if (pathname.endsWith(deliverablesSuffix) && method === "GET" && rejectDeliverableRead) {
      return new Response("{}", { status: 503 });
    }
    return fetch(input, init);
  };

  const closureHtml = () => {
    const current = app.goalEvents.readState(project.project_id, goal.goal_id);
    return `<article data-goal-event-document data-goal-view="${goal.goal_id}">
      <button type="button" data-event-form-open="closure">收尾</button>
      <div data-event-reader-root hidden></div>
      <div data-event-conflict hidden></div>
      <form data-event-form="closure" hidden>
        <div class="event-form-body">
          <input type="hidden" name="kind" value="complete">
          <input type="hidden" name="expected_config_version" value="${current.config.version}">
          <input type="hidden" name="expected_agreement_version" value="${current.agreement.version}">
          <input name="reason" value="记录真实交付物">
          <div data-closure-deliverables>
            <div data-closure-deliverable-list></div>
            <p data-deliverable-read-status hidden></p>
            <button type="button" data-reconcile-deliverables hidden>重新核对</button>
          </div>
          <p data-form-status hidden></p>
          <button type="submit">提交收尾</button>
        </div>
      </form>
    </article>`;
  };

  const pinnedRows = () => openProjectVersionStores(store).artifacts.query.listArtifacts(project.project_id).filter(row => row.origin.kind === "pinned" && row.origin.subject.kind === subject.kind && row.origin.subject.id === subject.id);
  const versions = () => pinnedRows().map(row => row.version).sort((a, b) => a - b);
  const pinnedIds = () => pinnedRows().map(row => row.version_uuid).sort();
  const linked = async () => (await home.web.get<{ items: Array<{ reference: { version_uuid: string } }> }>(prefix + deliverablesSuffix)).items.map(row => row.reference.version_uuid);

  const words = pageTextForPacks("zh", chinesePagePacks("goals"));
  // 1. Open closure, pin deliverable, simulate lost receipt after commit.
  const first = mountEventDocumentClient({ origin: home.origin, controlToken: home.controlToken, routePrefix: prefix, paneHtml: closureHtml(), fetchImpl: wrappedFetch });
  first.pane.querySelector('[data-event-form-open="closure"]')!.click();
  await first.wait(() => Boolean(first.pane.querySelector('input[name="deliverable-pin"]')), "deliverable-pin loaded");
  const form = first.pane.querySelector('[data-event-form="closure"]')!;
  const submitBtn = form.querySelector('[type="submit"]')!;
  const formStatus = form.querySelector("[data-form-status]")!;
  const reconcileBtn = form.querySelector("[data-reconcile-deliverables]")!;
  const readStatus = form.querySelector("[data-deliverable-read-status]")!;
  form.querySelector('input[name="deliverable-pin"]')!.checked = true;
  form.dispatchEvent({ type: "submit" });
  await first.wait(() => formStatus.textContent.includes(words("goals.event-document-deliverables.pin-result-still-unknown-check-deliverables-before-continuing")) && !submitBtn.disabled, "unknown pin status shown");
  assert.deepEqual(versions(), [1]);
  assert.deepEqual(await linked(), pinnedIds());
  assert.equal(pinPosts, 1);

  // 2. Submitting again before reconciliation is blocked without posting a second pin.
  form.dispatchEvent({ type: "submit" });
  await first.wait(() => !submitBtn.disabled, "blocked retry settles");
  assert.equal(pinPosts, 1);

  // 3. A failed reconcile read keeps the pin blocked.
  rejectDeliverableRead = true;
  reconcileBtn.click();
  await first.wait(() => readStatus.textContent.includes(words("goals.event-document-deliverables.deliverable-list-could-not-be-read-check-again")) && !reconcileBtn.disabled, "failed reconcile read reported");
  form.dispatchEvent({ type: "submit" });
  await first.wait(() => !submitBtn.disabled, "still blocked after failed read");
  assert.equal(pinPosts, 1, "a failed read cannot unblock the original pin");

  // 4. Successful reconcile clears the unknown gate and ticks the committed v1 deliverable; closure submit does not pin again.
  rejectDeliverableRead = false;
  reconcileBtn.click();
  await first.wait(() => reconcileBtn.hidden && Boolean(form.querySelector('input[name="deliverable"]:checked')), "reconciled deliverable checked");
  form.dispatchEvent({ type: "submit" });
  await first.wait(() => !submitBtn.disabled && (formStatus.textContent.includes(words("goals.event-document-client.close-out-did-not-take-effect")) || first.statuses.includes(words("goals.event-document-client.close-out-did-not-take-effect-top-now"))), "closure refusal received");
  assert.deepEqual(versions(), [1]);
  assert.deepEqual(await linked(), pinnedIds());
  assert.equal(pinPosts, 1, "reconciled submit never pins v1 twice");

  // 5. Pages reuses unchanged content. Edit the document before the new explicit pin.
  await home.web.post(`${prefix}/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/${created.document.id}`, { title: "修订后的真实交付稿" });
  const second = mountEventDocumentClient({ origin: home.origin, controlToken: home.controlToken, routePrefix: prefix, paneHtml: closureHtml(), fetchImpl: wrappedFetch });
  second.pane.querySelector('[data-event-form-open="closure"]')!.click();
  await second.wait(() => Boolean(second.pane.querySelector('input[name="deliverable-pin"]')), "reopened deliverable-pin loaded");
  const form2 = second.pane.querySelector('[data-event-form="closure"]')!;
  form2.querySelector('input[name="deliverable-pin"]')!.checked = true;
  form2.dispatchEvent({ type: "submit" });
  await second.wait(() => !form2.querySelector('[type="submit"]')!.disabled && (form2.querySelector("[data-form-status]")!.textContent.includes(words("goals.event-document-client.close-out-did-not-take-effect")) || second.statuses.includes(words("goals.event-document-client.close-out-did-not-take-effect-top-now"))), "second closure refusal");
  assert.equal(pinPosts, 2);
  assert.deepEqual(versions(), [1, 2]);
  assert.deepEqual((await linked()).sort(), pinnedIds());
});

test("timeline pagination retries in place and preserves dates, type markers and readable historical results without writing facts", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Timeline pagination retry", [builtinPluginUuid("goals")]);
  const prefix = `/projects/${project.project_id}`;
  const goal = (await home.web.post<{ goal: { goal_id: string } }>(
    `${prefix}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals`,
    { title: "验证跨日时间线", outcome: "更早的结果仍然可以阅读", idempotency_key: "paged-goal" },
  )).goal;
  const store = new LocalProjectDatabase(project.database_path);
  t.after(() => store.close());
  const app = goalApplicationFor(store, project.project_id);
  for (let index = 0; index < 42; index += 1) {
    app.goalEvents.recordNote({
      project_id: project.project_id, goal_id: goal.goal_id, actor_id: "web-user", actor_kind: "user",
      idempotency_key: "paged-note-" + index, body: "最近的工作记录 " + index,
    });
  }
  app.goalsStore.appendEvent({
    eventId: "paged-historical-result", projectId: project.project_id, actorId: "web-user",
    type: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891:goal.updated",
    objectType: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891:goal",
    objectId: goal.goal_id, reason: "更早的说明修订", payload: {}, at: "2026-09-01T16:40:00.000Z",
  });
  const before = boardSnapshot(store, project.project_id);

  // First page via HTTP gives 40 items + next_cursor.
  const goalsApi = `${prefix}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${goal.goal_id}`;
  const page1 = await home.web.get<{ items: Array<{ item_id: string }>; next_cursor: string | null }>(`${goalsApi}/event-timeline?limit=40`);
  assert.equal(page1.items.length, 40);
  assert.ok(page1.next_cursor, "timeline reports a cursor for older items");

  let blockTimeline = true;
  const wrappedFetch: typeof fetch = async (input, init) => {
    if (String(input).includes("/event-timeline")) {
      if (blockTimeline) throw new TypeError("network temporarily blocked");
      const response = await fetch(input, init);
      const body = await response.json() as { items: Array<{ original_id: string; title: string; type_label: string }> };
      const historical = body.items.find(item => item.original_id === "paged-historical-result")!;
      // A person's title can happen to match the type in the response language.
      historical.title = historical.type_label = "Updated goal";
      return Response.json(body);
    }
    return fetch(input, init);
  };
  const initialButtons = page1.items.map(item => `<button type="button" data-timeline-item="${item.item_id}"></button>`).join("");
  const mounted = mountEventDocumentClient({
    origin: home.origin,
    controlToken: home.controlToken,
    routePrefix: prefix,
    paneHtml: `<article data-goal-event-document data-goal-view="${goal.goal_id}">
      <span data-event-count>40</span><nav data-event-timeline>${initialButtons}</nav>
      <button type="button" data-load-more-timeline data-next-cursor="${page1.next_cursor}">加载更早记录</button>
    </article>`,
    fetchImpl: wrappedFetch,
  });

  // 1. Failed load-more reports error, re-enables button, keeps cursor and existing 40 items intact.
  const moreBtn = mounted.pane.querySelector("[data-load-more-timeline]")!;
  moreBtn.click();
  await mounted.wait(() => mounted.errors.length === 1 && !moreBtn.disabled, "failed pagination settles");
  assert.equal(mounted.pane.querySelectorAll("[data-timeline-item]").length, 40);
  assert.equal(moreBtn.dataset.nextCursor, page1.next_cursor);

  // 2. Retrying in place loads remaining items, preserves date/type markers and avoids duplicates.
  blockTimeline = false;
  moreBtn.click();
  const olderSelector = '[data-timeline-item][data-original-id="paged-historical-result"]';
  await mounted.wait(() => Boolean(mounted.pane.querySelector(olderSelector)), "historical result loaded after retry");
  const older = mounted.pane.querySelector(olderSelector)!;
  assert.equal(older.getAttribute("aria-expanded"), "false");
  assert.match(older.querySelector(".timeline-type")!.textContent, /更新目标/u);
  assert.equal(older.querySelector("strong")!.textContent, "Updated goal");
  assert.equal(older.querySelector("time")!.dateTime, "2026-09-01T16:40:00.000Z");
  const received = new Date(older.querySelector("time")!.dateTime);
  assert.equal(older.querySelector("time")!.textContent, new Intl.DateTimeFormat("zh", { timeStyle: "short" }).format(received));
  const days = mounted.pane.querySelectorAll("[data-event-timeline] .day-label").map(node => node.textContent);
  assert.ok(days.includes(new Intl.DateTimeFormat("zh", { dateStyle: "medium" }).format(received)));
  const ids = mounted.pane.querySelectorAll("[data-timeline-item]").map(node => node.dataset.timelineItem);
  assert.equal(ids.length, new Set(ids).size, "retrying pagination produces zero duplicate timeline items");
  assert.equal(mounted.pane.querySelector("[data-event-count]")!.textContent, String(ids.length));

  // 3. The historical journal item's body is readable over HTTP and writes zero facts.
  const historyBody = await home.web.get<Record<string, unknown>>(`${goalsApi}/history/${encodeURIComponent(older.dataset.timelineItem!)}`);
  assert.match(JSON.stringify(historyBody), /更早的说明修订/u);
  assert.deepEqual(boardSnapshot(store, project.project_id), before, "reading and retrying history must not write facts");
});

test("P1-55: all 10 Goals event forms and 409 conflict paths preserve call_id and recovery", async () => {
  const origin = "http://127.0.0.1:4999";
  const kinds = ["report", "note", "type", "type-edit", "progress", "concern", "decision", "closure", "resume", "agreement"] as const;
  const formHtml = (kind: string) => {
    if (kind === "type" || kind === "type-edit") {
      return `<form data-event-form="${kind}"><div class="event-form-body">
        <div class="type-field-row">
          <input name="field_id" value="f1">
          <input name="field_name" value="Field 1">
          <input name="field_purpose" value="Purpose">
        </div>
        <p data-form-status hidden></p><button type="submit">保存</button>
      </div></form>`;
    }
    if (kind === "decision") {
      return `<form data-event-form="decision" data-review-version="rv-1"><div class="event-form-body">
        <input name="conclusion" value="Approve">
        <p data-form-status hidden></p><button type="submit">提交</button>
      </div></form>`;
    }
    return `<form data-event-form="${kind}" data-type-id="t1" data-type-version="1"><div class="event-form-body">
      <input name="note" value="Hello">
      <input name="summary" value="Summary">
      <input name="kind" value="complete">
      <input name="expected_config_version" value="1">
      <input name="expected_agreement_version" value="1">
      <p data-form-status hidden></p><button type="submit">提交</button>
    </div></form>`;
  };
  for (const kind of kinds) {
    for (const scenario of [
      { status: 400, callId: `call-400-${kind}`, recovery: "open_model_settings", error: "Bad input" },
      { status: 503, callId: `call-503-${kind}`, recovery: "retry", error: "Temporarily unavailable" },
    ] as const) {
      let attempts = 0;
      const keys: string[] = [];
      const reply = () => ({
        ok: false,
        status: scenario.status,
        text: "",
        body: { code: `goals.err_${scenario.status}`, error: scenario.error, call_id: scenario.callId, recovery: scenario.recovery },
      });
      const mounted = mountEventDocumentClient({
        origin,
        controlToken: "tok",
        routePrefix: "/projects/p1",
        paneHtml: `<article data-goal-event-document data-goal-view="g1"><div data-event-conflict hidden></div>${formHtml(kind)}</article>`,
        projectReview: {
          async request(input: { draft: { idempotency_key: string } }) {
            attempts += 1;
            keys.push(input.draft.idempotency_key);
            if (scenario.status === 503) return { ok: true, status: 200, text: "", body: { reference_token: "tok-ref" } };
            return reply();
          },
          async decide() {
            if (scenario.status === 503) attempts += 1;
            return reply();
          },
        },
        fetchImpl: async (_input, init) => {
          attempts += 1;
          keys.push(String(JSON.parse(String(init?.body ?? "{}")).idempotency_key ?? ""));
          return new Response(JSON.stringify(reply().body), { status: scenario.status });
        },
      });
      const form = mounted.pane.querySelector(`[data-event-form="${kind}"]`)!;
      const status = form.querySelector("[data-form-status]")!;
      form.dispatchEvent({ type: "submit" });
      await mounted.wait(
        () => !status.hidden && Boolean(status.querySelector("[data-molis-call-id]")) && form.getAttribute("aria-busy") === null,
        `${kind} ${scenario.status} call_id`,
      );
      assert.equal(status.querySelector("[data-molis-call-id]")?.getAttribute("data-molis-call-id"), scenario.callId);
      const step = status.querySelector("[data-molis-failure-step]");
      assert.equal(step?.getAttribute("data-molis-failure-step"), scenario.recovery);
      if (scenario.recovery === "retry" && step) {
        const beforeRetry = attempts;
        mounted.clickCapture(step);
        await mounted.wait(() => attempts > beforeRetry && form.getAttribute("aria-busy") === null, `${kind} retry re-submits`);
        assert.equal(keys.length >= 2 ? keys[0] === keys[1] : true, true, `${kind} retry keeps idempotency key`);
      }
      mounted.dispose();
    }
  }

  // 409 version conflict on decision and 409 non-version conflict on note both preserve call_id and recovery.
  const conflictMounted = mountEventDocumentClient({
    origin,
    controlToken: "tok",
    routePrefix: "/projects/p1",
    paneHtml: `<article data-goal-event-document data-goal-view="g1"><div data-event-conflict hidden></div>${formHtml("decision")}</article>`,
    projectReview: {
      async request() {
        return {
          ok: false,
          status: 409,
          text: "",
          body: { code: "actions.conflict", error: "Version changed", call_id: "call-409-version", recovery: "reconnect" },
        };
      },
      async decide() { throw new Error("unexpected decide"); },
    },
    fetchImpl: async () => new Response("{}", { status: 200 }),
  });
  conflictMounted.pane.querySelector('[data-event-form="decision"]')!.dispatchEvent({ type: "submit" });
  const conflictBox = conflictMounted.pane.querySelector("[data-event-conflict]")!;
  await conflictMounted.wait(() => !conflictBox.hidden && Boolean(conflictBox.querySelector("[data-molis-call-id]")), "409 version conflict call_id");
  assert.equal(conflictBox.querySelector("[data-molis-call-id]")?.getAttribute("data-molis-call-id"), "call-409-version");
  assert.equal(conflictBox.querySelector("[data-molis-failure-step]")?.getAttribute("data-molis-failure-step"), "reconnect");
  conflictMounted.dispose();

  let sawNonVersionConflict = false, reads = 0, posts = 0;
  const words = pageTextForPacks("zh", chinesePagePacks("goals"));
  const nonVersionMounted = mountEventDocumentClient({
    origin,
    controlToken: "tok",
    routePrefix: "/projects/p1",
    paneHtml: `<article data-goal-event-document data-goal-view="g1"><div data-event-conflict hidden></div>${formHtml("note")}</article>`,
    fetchImpl: async () => {
      posts++;
      return new Response(JSON.stringify({ code: "goals.conflict", error: "Already updated", call_id: "call-409-note", recovery: "open_model_settings" }), { status: 409 });
    },
    onReload: async () => {
      const status = nonVersionMounted.pane.querySelector("[data-form-status]")!;
      assert.equal(status.querySelector("[data-molis-call-id]")?.getAttribute("data-molis-call-id"), "call-409-note");
      assert.equal(status.querySelector("[data-molis-failure-step]")?.getAttribute("data-molis-failure-step"), "open_model_settings");
      assert.equal(nonVersionMounted.pane.querySelector('[data-event-form="note"]')!.dataset.idempotencyKey, undefined, "what the form says now goes out under a key of its own");
      sawNonVersionConflict = true;
      return ++reads > 1;
    },
  });
  nonVersionMounted.pane.querySelector('[data-event-form="note"]')!.dispatchEvent({ type: "submit" });
  await nonVersionMounted.wait(() => sawNonVersionConflict, "409 non-version conflict call_id");
  const noteStatus = nonVersionMounted.pane.querySelector("[data-form-status]")!;
  await nonVersionMounted.wait(() => Boolean(noteStatus.querySelector("[data-retry-read]")), "409 and read failure");
  assert.ok(noteStatus.textContent.includes(words("goals.event-document-client.check-before-resubmit")));
  assert.ok(!noteStatus.textContent.includes(words("goals.event-document-client.saved-retry-reading-will-not-write-another-record")));
  assert.equal(noteStatus.querySelector("[data-molis-call-id]")?.getAttribute("data-molis-call-id"), "call-409-note");
  noteStatus.querySelector("[data-retry-read]")!.click();
  await nonVersionMounted.wait(() => nonVersionMounted.statuses.length > 0, "retry reads the latest records");
  assert.deepEqual(nonVersionMounted.statuses, [words("goals.event-document-client.check-after-reload")]);
  assert.deepEqual([posts, reads], [1, 2]);
  nonVersionMounted.dispose();
});

test("a saved plan retries only its failed read and leaves the decision buttons disabled", async () => {
  const { pane, ctx, wait, clickCapture } = createGoalSandbox({
    origin: "http://127.0.0.1:4999", controlToken: "tok",
    paneHtml: `<form data-goal-tree-decision-form data-goal-tree-proposal-id="plan" data-review-version="rv-1">
      <input type="hidden" name="item_id" value="item">
      <textarea name="reason"></textarea><p data-decision-error hidden></p>
      <button type="submit" value="confirm">确认</button><button type="submit" value="reject">退回</button>
    </form>`,
    fetchImpl: async () => { throw new Error("Unexpected fetch"); },
  });
  let decisions = 0, reads = 0, cleared = 0;
  const create = vm.runInContext(`(${PROPOSAL_BUNDLE})`, ctx) as (host: unknown) => {
    handleGoalProposalSubmit(form: unknown, event: unknown): Promise<void> | null;
  };
  const client = create({
    projectReview: {
      async request() { return { ok: true, body: { reference_token: "reference" } }; },
      async decide() { decisions++; return { ok: true, body: { result: { conflict_item_ids: [] } } }; },
    },
    getHash: () => "", decisionReceiptContext: () => ({}), decided: () => { cleared++; },
    refreshBoardWithDecisionReceipt: async () => {
      if (++reads === 1) throw Object.assign(new Error("Read failed"), { callId: "read-after-write" });
    },
  });
  const form = pane.querySelector("[data-goal-tree-decision-form]")!;
  const submitter = form.querySelector('[value=confirm]')!;
  const submit = () => client.handleGoalProposalSubmit(form, { preventDefault() {}, submitter });
  await submit();
  assert.ok(form.querySelectorAll("button[type=submit]").every(button => button.disabled));
  const alert = form.querySelector("[data-decision-error]")!;
  assert.equal(alert.hidden, false);
  assert.ok(alert.querySelector('[data-molis-call-id="read-after-write"]'));
  const retry = alert.querySelector('[data-molis-failure-step="retry"]')!;
  assert.ok(retry);
  await submit();
  assert.equal(reads, 1);
  clickCapture(retry);
  await wait(() => reads === 2 && alert.hidden, "reload the goal list");
  assert.equal(decisions, 1);
  assert.equal(cleared, 1);
});

test("P1-55: goal-tree proposal request and decide failures preserve call_id and recovery", async () => {
  const origin = "http://127.0.0.1:4999";
  for (const scenario of [
    { phase: "request", status: 400, callId: "prop-400-req", recovery: "reconnect" },
    { phase: "decide", status: 503, callId: "prop-503-dec", recovery: "retry" },
  ] as const) {
    let calls = 0;
    const { pane, ctx, wait, clickCapture } = createGoalSandbox({
      origin,
      controlToken: "tok",
      paneHtml: `<form data-goal-tree-decision-form data-goal-tree-proposal-id="prop-1" data-review-version="rv-1">
        <input type="hidden" name="item_id" value="item-1">
        <p data-decision-error hidden></p>
        <button type="submit" value="confirm">确认</button>
      </form>`,
      fetchImpl: async () => new Response("{}", { status: 200 }),
    });
    const create = vm.runInContext(`(${PROPOSAL_BUNDLE})`, ctx) as (host: unknown) => {
      handleGoalProposalSubmit(form: unknown, event: unknown): Promise<void> | null;
    };
    const client = create({
      projectReview: {
        async request() {
          calls += 1;
          if (scenario.phase === "request") {
            return { ok: false, status: scenario.status, text: "", body: { code: "goals.bad", error: "Plan refused", call_id: scenario.callId, recovery: scenario.recovery } };
          }
          return { ok: true, status: 200, text: "", body: { reference_token: "ref-1" } };
        },
        async decide() {
          calls += 1;
          return { ok: false, status: scenario.status, text: "", body: { code: "goals.unavailable", error: "Plan unavailable", call_id: scenario.callId, recovery: scenario.recovery } };
        },
      },
      getHash: () => "",
      clearHash: () => {},
      decisionReceiptContext: () => ({}),
      refreshBoardWithDecisionReceipt: async () => {},
    });
    const form = pane.querySelector("[data-goal-tree-decision-form]")!;
    const submitter = form.querySelector('button[type="submit"]')!;
    const errorBox = form.querySelector("[data-decision-error]")!;
    await client.handleGoalProposalSubmit(form, { preventDefault() {}, submitter });
    assert.equal(errorBox.hidden, false);
    assert.equal(errorBox.querySelector("[data-molis-call-id]")?.getAttribute("data-molis-call-id"), scenario.callId);
    const step = errorBox.querySelector("[data-molis-failure-step]");
    assert.equal(step?.getAttribute("data-molis-failure-step"), scenario.recovery);
    if (scenario.recovery === "retry" && step) {
      const beforeRetry = calls;
      clickCapture(step);
      await wait(() => calls > beforeRetry && form.getAttribute("aria-busy") === null, "proposal retry re-submits decide");
    }
  }
});
