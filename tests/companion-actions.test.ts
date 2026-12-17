import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { changeMcpClientCredential } from "@molis-ai/molis-work-app-local-host";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { MolisWorkProjectCatalog } from "@molis-ai/molis-work-app-local-host";
import { gitActions, gitManifest, projectGit } from "@molis-ai/molis-work-plugin-git";
import { diffActions } from "@molis-ai/molis-work-plugin-diff";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { installHostUiText, MolisWorkLocalHost, molisWorkHostProjectReference, recordInstallConsent, registeredBuiltinText, runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-app-local-host";
import { projectActionAvailability } from "@molis-ai/molis-work-app-local-host";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import { allowClientActions, clientGrants } from "./fixtures/mcp-client-grants.js";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { pageText, pageTextScript } from "./fixtures/page-text.js";
import { pageRequest } from "./fixtures/page-request.js";
import { serveTestHost } from "./fixtures/test-home.js";

test("headless runtime companions are discovered and called by the official MCP client with live project and client grants", { timeout: 120_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "companion-actions-"));
  let workspaceReads = 0, completions = 0;
  const host: MolisWorkLocalHost = new MolisWorkLocalHost({ homeDirectory: home,
    actionAvailability: projectActionAvailability((options, operation) => withCatalog(options, operation), home),
    workspaceFor: async () => { workspaceReads++; return null; },
    completeText: async () => { completions++; throw new Error("Discovery must not call a model"); },
  });
  const withCatalog: Parameters<MolisWorkLocalHost["configurePersonalPlanning"]>[1] = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, options =>
    MolisWorkProjectCatalog.open(options)).withCatalog);
  try {
    await withCatalog({ homeDirectory: home }, async catalog => {
      const project = await catalog.createProject({ display_name: "Headless companions", actor_id: "owner" });
      // Enable both Git and Diff explicitly (no ui.embedded_plugins hidden reachability backdoor).
      catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("git"), actor_id: "owner" });
      catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("diff"), actor_id: "owner" });
      // The person turned Git on, as its plugin switch records it (batch 113 P3): Git runs commands, which pass only on the stored allow that
      // switch writes. The catalog was written directly above; this is that press.
      await recordInstallConsent(host.permissions!.service, gitManifest, project.project_id, { principal: { kind: "human", entry: "workbench" }, project_id: project.project_id });
      const served = await serveTestHost(null, { home, host });
      const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
      const caller: ActionCallContext = { actor_id: "runtime:reader", project_id: project.project_id, audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:reader" }, permissions: ["artifact:read"] };
      const client = host.actionClient(reference), clients: Client[] = [];
      const connect = async (identity: string) => {
    changeMcpClientCredential(home, `runtime:${identity}`, "connect");
        const sdk = new Client({ name: "untrusted", version: "1" }); clients.push(sdk);
        const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx",
          fileURLToPath(new URL("./fixtures/production-action-mcp-server.ts", import.meta.url)), home, project.project_id, identity, project.database_path, served.origin], stderr: "pipe" });
        let errors = ""; transport.stderr?.on("data", chunk => { errors += String(chunk); });
        try { await sdk.connect(transport); } catch (error) { throw new Error(`${String(error)}\n${errors}`); }
        return sdk;
      };
      try {
        await assert.rejects(async () => client.discover({ ...caller, project_id: "wrong" }), { code: "actions.scope_mismatch" });
        const definitions = [diffActions.compare, diffActions.state];
        const directories = await Promise.all([client.discover(caller), client.discover(caller)]);
        const rows = directories[0].filter(row => definitions.some(def => def.capability_id === row.capability_id));
        assert.equal(rows.length, 2);
        assert.ok(rows.every(row => row.availability.available));
        assert.deepEqual(directories[0], directories[1], "concurrent discovery shares providers");
        assert.equal(workspaceReads, 0); assert.equal(completions, 0);
        const reader = await connect("reader"), stranger = await connect("stranger");
        const compareName = molisWorkActionToolName(diffActions.compare);
        assert.equal((await reader.listTools()).tools.some(tool => tool.name === compareName), false, "discovery does not grant execution");
        // The person turns the reader on in this space and allows its actions; the stranger's switch stays off.
        await allowClientActions(host, caller.actor_id, project.project_id, rows);
        assert.ok((await reader.listTools()).tools.some(tool => tool.name === compareName));
        const fileAction = (await host.inspectActions(caller, reference)).find(row => row.capability_id === gitActions.selectDiff.capability_id)!;
        assert.equal(fileAction.availability.available, false, "legacy owner-bound actions must disclose their current identity limit");
        await allowClientActions(host, caller.actor_id, project.project_id, [fileAction]);
        const foreignWrite = await reader.callTool({ name: molisWorkActionToolName(gitActions.selectDiff), arguments: { workspace_id: "unknown", path: ["note.txt"], side: "index" } });
        assert.equal(foreignWrite.isError, true, "an explicit action grant cannot impersonate the local Artifact owner");
        const compared = await reader.callTool({ name: compareName, arguments: { before: "a\r\nb\n", after: "a\r\nc" } });
        assert.equal(compared.isError, false, JSON.stringify(compared));
        const ops = (compared.structuredContent as any).ops;
        assert.equal(ops.filter((op: any) => op.kind !== "insert").map((op: any) => op.line.text + op.line.ending).join(""), "a\r\nb\n");
        assert.equal(ops.filter((op: any) => op.kind !== "delete").map((op: any) => op.line.text + op.line.ending).join(""), "a\r\nc");
        const state = await reader.callTool({ name: molisWorkActionToolName(diffActions.state), arguments: {} });
        assert.equal(state.isError, false, JSON.stringify(state));
        assert.equal((state.structuredContent as any).view.phase, "waiting");
        const tiny = { before: "a\n", after: "b\n" };
        assert.equal((await stranger.callTool({ name: compareName, arguments: tiny })).isError, true);
        // An identity named in the arguments is dropped before the handler (W1-b): the reader's own compare, the same as without it.
        const named = await reader.callTool({ name: compareName, arguments: { ...tiny, actor_id: "owner" } });
        assert.equal(named.isError, false, JSON.stringify(named));
        assert.deepEqual(named.structuredContent, (await reader.callTool({ name: compareName, arguments: tiny })).structuredContent);
        const compareRow = rows.find(row => row.capability_id === diffActions.compare.capability_id)!;
        await allowClientActions(host, caller.actor_id, project.project_id, [compareRow], false);
        assert.equal((await reader.callTool({ name: compareName, arguments: tiny })).isError, true, "the person turned this one action off");
        await allowClientActions(host, caller.actor_id, project.project_id, [compareRow]);
        // Taking Diff out of the project disables its actions immediately (BL-088 registerPluginOffHere).
        catalog.removeProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("diff"), actor_id: "owner" });
        assert.equal((await reader.callTool({ name: compareName, arguments: tiny })).isError, true);
        const disabledView = (await client.discover(caller)).find(row => row.capability_id === diffActions.compare.capability_id);
        assert.equal(disabledView, undefined, "the resident Host withdraws disabled actions from discovery");
        await assert.rejects(client.invoke(caller, diffActions.compare, tiny), { code: "actions.plugin_disabled" });
        const kept = (await clientGrants(host, caller.actor_id)).filter(row => row.effect === "allow").map(row => row.capability).sort();
        const actions = [...rows, fileAction].map(row => capability.mcpAction(row.provider.provider_id, row.capability_id));
        assert.deepEqual(kept, [...actions, "client:use"].sort(), "taking the plugin out keeps what the person allowed");
        catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("diff"), actor_id: "owner" });
        await reader.close();
        await host.closeProject(reference);
        const reopened = await client.discover(caller);
        assert.equal(reopened.find(row => row.capability_id === diffActions.compare.capability_id)!.provider.provider_id, compareRow.provider.provider_id);
        const restarted = await connect("reader");
        assert.equal((await restarted.callTool({ name: compareName, arguments: { before: "", after: "" } })).isError, false);
      } finally { await Promise.all(clients.map(client => client.close())); await served.close();  }
    });
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

// --- Non-Chrome state-machine harness for the shipped Git module (T405-GIT-01/02/03) ---

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const toCamel = (name: string) => name.replace(/-([a-z])/gu, (_, c: string) => c.toUpperCase());
const toKebab = (name: string) => name.replace(/[A-Z]/gu, c => "-" + c.toLowerCase());
const unescapeHtml = (text: string) => text.replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, '"').replace(/&#39;/gu, "'").replace(/&amp;/gu, "&");

function splitTop(input: string, sep: string): string[] {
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

function matchSimple(el: MiniElement, simple: string): boolean {
  let rest = simple.trim();
  while (rest) {
    if (rest.startsWith(":not(")) {
      let depth = 0, end = -1;
      for (let i = 4; i < rest.length; i++) {
        if (rest[i] === "(") depth++;
        else if (rest[i] === ")") { depth--; if (depth === 0) { end = i; break; } }
      }
      const inner = rest.slice(5, end);
      if (matchSelector(el, inner)) return false;
      rest = rest.slice(end + 1);
    } else if (rest.startsWith(":disabled")) { if (!el.disabled) return false; rest = rest.slice(9); }
    else if (rest.startsWith(":enabled")) { if (el.disabled) return false; rest = rest.slice(8); }
    else if (rest.startsWith(":checked")) { if (!el.checked) return false; rest = rest.slice(8); }
    else if (rest.startsWith("[")) {
      const end = rest.indexOf("]");
      const expr = rest.slice(1, end);
      const eq = expr.indexOf("=");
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
    } else if (rest.startsWith("*")) {
      rest = rest.slice(1);
    } else {
      const m = /^([a-zA-Z0-9_-]+)/u.exec(rest);
      if (!m) return false;
      if (el.tagName !== m[1]!.toUpperCase()) return false;
      rest = rest.slice(m[0].length);
    }
  }
  return true;
}

function matchSelector(el: MiniElement, selector: string): boolean {
  for (const branch of splitTop(selector, ",")) {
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
    const check = (node: MiniElement, idx: number): boolean => {
      if (!matchSimple(node, tokens[idx]!.part)) return false;
      if (idx === 0) return true;
      const needed = tokens[idx]!.rel;
      if (needed === ">") return node.parentElement ? check(node.parentElement, idx - 1) : false;
      for (let up = node.parentElement; up; up = up.parentElement) if (check(up, idx - 1)) return true;
      return false;
    };
    if (tokens.length && check(el, tokens.length - 1)) return true;
  }
  return false;
}

class MiniElement {
  readonly tagName: string;
  parentNode: MiniElement | null = null;
  readonly childNodes: MiniElement[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Array<(event: Record<string, unknown>) => void>>();
  value = "";
  checked = false;
  translate = true;
  type = "";
  href = "";
  target = "";
  rel = "";
  title = "";
  private _text = "";
  private readonly onMutate?: () => void;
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
      const has = this.classList.contains(name);
      const next = force ?? !has;
      if (next) this.classList.add(name); else this.classList.remove(name);
      return next;
    },
    contains: (name: string) => this.className.split(/\s+/u).includes(name),
  };
  readonly dataset: Record<string, string>;

  constructor(tag: string, onMutate?: () => void) {
    this.tagName = tag.toUpperCase();
    this.onMutate = onMutate;
    this.dataset = new Proxy<Record<string, string>>({}, {
      get: (_t, prop) => typeof prop === "string" ? this.attrs.get("data-" + toKebab(prop)) : undefined,
      set: (_t, prop, val) => { if (typeof prop === "string") this.setAttribute("data-" + toKebab(prop), String(val)); return true; },
      deleteProperty: (_t, prop) => { if (typeof prop === "string") this.removeAttribute("data-" + toKebab(prop)); return true; },
      ownKeys: () => [...this.attrs.keys()].filter(k => k.startsWith("data-")).map(k => toCamel(k.slice(5))),
      getOwnPropertyDescriptor: (_t, prop) => typeof prop === "string" && this.attrs.has("data-" + toKebab(prop))
        ? { configurable: true, enumerable: true, value: this.attrs.get("data-" + toKebab(prop)) } : undefined,
    });
  }

  set innerHTML(html: string) { this.replaceChildren(...parseMiniHtml(html, this.onMutate)); }
  get parentElement(): MiniElement | null { return this.parentNode && this.parentNode.tagName !== "#FRAGMENT" ? this.parentNode : null; }
  get children(): MiniElement[] { return this.childNodes.filter(c => !c.tagName.startsWith("#")); }
  get childElementCount(): number { return this.children.length; }
  get nextElementSibling(): MiniElement | null {
    const siblings = this.parentNode?.children ?? [];
    const index = siblings.indexOf(this);
    return index >= 0 ? siblings[index + 1] ?? null : null;
  }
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
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes.length = 0;
    this._text = String(v ?? "");
  }

  setAttribute(name: string, value: string) {
    this.attrs.set(name.toLowerCase(), String(value));
    if (name === "value") this.value = String(value);
    if (name === "checked") this.checked = true;
    this.onMutate?.();
  }
  getAttribute(name: string): string | null { return this.attrs.get(name.toLowerCase()) ?? null; }
  hasAttribute(name: string): boolean { return this.attrs.has(name.toLowerCase()); }
  removeAttribute(name: string) { this.attrs.delete(name.toLowerCase()); this.onMutate?.(); }
  toggleAttribute(name: string, force?: boolean): boolean {
    const next = force ?? !this.hasAttribute(name);
    if (next) this.setAttribute(name, ""); else this.removeAttribute(name);
    return next;
  }
  append(...nodes: Array<MiniElement | string>) {
    for (const raw of nodes) {
      if (typeof raw === "string") {
        const text = new MiniElement("#TEXT", this.onMutate);
        text._text = raw;
        text.parentNode = this;
        this.childNodes.push(text);
      } else if (raw.tagName === "#FRAGMENT") {
        this.append(...raw.childNodes.splice(0));
      } else {
        raw.remove();
        raw.parentNode = this;
        this.childNodes.push(raw);
      }
    }
  }
  insertBefore(node: MiniElement, ref: MiniElement | null) {
    if (node.tagName === "#FRAGMENT") {
      for (const child of node.childNodes.splice(0)) this.insertBefore(child, ref);
      return node;
    }
    node.remove();
    node.parentNode = this;
    const index = ref ? this.childNodes.indexOf(ref) : -1;
    if (index < 0) this.childNodes.push(node); else this.childNodes.splice(index, 0, node);
    return node;
  }
  replaceChildren(...nodes: Array<MiniElement | string>) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes.length = 0;
    this._text = "";
    this.append(...nodes);
  }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }
  focus() {}
  matches(selector: string): boolean { return matchSelector(this, selector); }
  closest(selector: string): MiniElement | null {
    for (let cur: MiniElement | null = this; cur; cur = cur.parentElement) if (cur.matches(selector)) return cur;
    return null;
  }
  querySelectorAll(selector: string): MiniElement[] {
    const found: MiniElement[] = [];
    const walk = (node: MiniElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
  querySelector(selector: string): MiniElement | null { return this.querySelectorAll(selector)[0] ?? null; }
  addEventListener(type: string, listener: (event: Record<string, unknown>) => void, options?: { signal?: AbortSignal; once?: boolean }) {
    if (options?.signal?.aborted) return;
    const wrapped = options?.once ? (e: Record<string, unknown>) => { this.removeEventListener(type, wrapped); listener(e); } : listener;
    this.listeners.set(type, [...this.listeners.get(type) ?? [], wrapped]);
    options?.signal?.addEventListener("abort", () => this.removeEventListener(type, wrapped), { once: true });
  }
  removeEventListener(type: string, listener: (event: Record<string, unknown>) => void) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter(l => l !== listener));
  }
  dispatchEvent(event: { type: string; target?: MiniElement; currentTarget?: MiniElement; preventDefault?: () => void }) {
    const target = event.target ?? this;
    for (let cur: MiniElement | null = this; cur; cur = cur.parentElement) {
      for (const listener of [...cur.listeners.get(event.type) ?? []]) {
        listener({ preventDefault() {}, ...event, target, currentTarget: cur });
      }
    }
    return true;
  }
  click() { if (!this.disabled) this.dispatchEvent({ type: "click", target: this }); }
}

function parseMiniHtml(html: string, onMutate?: () => void): MiniElement[] {
  const root = new MiniElement("#FRAGMENT", onMutate);
  const stack: MiniElement[] = [root];
  const token = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s/>]+))?)*)\s*(\/?)>|([^<]+)/gu;
  for (const match of html.matchAll(token)) {
    const parent = stack.at(-1)!;
    if (match[1]) {
      const closing = match[1].toUpperCase();
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i]!.tagName === closing) { stack.length = i; break; }
      }
    } else if (match[2]) {
      const tag = match[2].toLowerCase();
      const el = new MiniElement(tag, onMutate);
      for (const attr of (match[3] ?? "").matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+)))?/gu)) {
        const name = attr[1]!;
        const value = attr[2] ?? attr[3] ?? attr[4] ?? "";
        el.setAttribute(name, unescapeHtml(value));
      }
      parent.append(el);
      if (!match[4] && !VOID_TAGS.has(tag)) stack.push(el);
    } else if (match[5]) {
      parent.append(unescapeHtml(match[5]));
    }
  }
  return root.childNodes;
}

const flushMicrotasks = async (rounds = 8) => {
  for (let i = 0; i < rounds; i++) await new Promise(resolve => setImmediate(resolve));
};

async function waitUntil(predicate: () => boolean, what: string) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.ok(predicate(), `condition not reached: ${what}`);
}

const gitStateAnswer = (workspace: string, changes: string[] = [], staged: string[] = [], head = "current") => ({
  workspace: { workspace_id: workspace }, selected: null, next_cursor: null,
  items: [...staged.map(path => ({ kind: "staged", path: [path], label: path })), ...changes.map(path => ({ kind: "changes", path: [path], label: path }))],
  view: { phase: "ready", head, counts: { conflicts: 0, changes: changes.length, staged: staged.length } },
});

function mountGitClientHarness(
  t: TestContext,
  reply: (path: string, method: string, body?: Record<string, unknown>) => unknown | Promise<unknown>,
  options: { locale?: "zh" | "en" | "ja"; holdNextShow?: () => boolean; onShowBlocked?: () => Promise<void> } = {},
) {
  const observers = new Set<() => void>();
  let mutationQueued = false;
  const notifyMutated = () => {
    if (mutationQueued) return;
    mutationQueued = true;
    queueMicrotask(() => { mutationQueued = false; for (const cb of observers) cb(); });
  };

  const body = new MiniElement("body", notifyMutated);
  const root = new MiniElement("section", notifyMutated);
  root.setAttribute("data-work-surface", gitManifest.plugin_uuid);
  body.append(root);

  const requests: string[] = [], aborted: string[] = [];
  const bodies = new Map<string, Record<string, unknown>[]>();
  const blocked = new Set<string>();
  const pending = new Map<string, Array<{ resolve(v: unknown): void; reject(e: unknown): void }>>();
  const drafts = new Map<string, string>();
  const refreshHandlers = new Set<() => unknown>();

  let visible = false, alive = true, viewController = new AbortController();
  const lifeController = new AbortController();
  const visibleEffects: Array<{ start: (signal: AbortSignal) => (() => void) | void; stop?: (() => void) | void }> = [];
  const mountPluginClient = () => ({
    get alive() { return alive; },
    get visible() { return visible; },
    signal: lifeController.signal,
    assertCurrent(signal?: AbortSignal) {
      if (!alive || signal?.aborted) throw new DOMException("Aborted", "AbortError");
    },
    listen(target: MiniElement, type: string, listener: (e: Record<string, unknown>) => void) {
      target.addEventListener(type, listener, { signal: lifeController.signal });
    },
    whenVisible(start: (signal: AbortSignal) => (() => void) | void) {
      const effect: { start: typeof start; stop?: (() => void) | void } = { start };
      visibleEffects.push(effect);
      if (visible) effect.stop = start(viewController.signal);
    },
  });

  const setVisible = (next: boolean) => {
    if (visible === next) return;
    visible = next;
    if (visible) {
      viewController = new AbortController();
      for (const effect of visibleEffects) effect.stop = effect.start(viewController.signal);
    } else {
      viewController.abort(new DOMException("View hidden", "AbortError"));
      for (const effect of visibleEffects) { const stop = effect.stop; effect.stop = undefined; stop?.(); }
    }
  };
  t.after(() => { alive = false; setVisible(false); lifeController.abort(); });

  const route = async (url: string, init: { method?: string; body?: Record<string, unknown>; signal?: AbortSignal } = {}) => {
    const method = (init.method ?? "GET").toUpperCase();
    const parsed = new URL(url, "http://127.0.0.1");
    const key = `${method} ${parsed.pathname}`;
    if (init.body && method === "POST") bodies.set(key, [...bodies.get(key) ?? [], init.body]);
    requests.push(key);
    if (blocked.has(key)) {
      return await new Promise((resolve, reject) => {
        const entry = { resolve, reject };
        pending.set(key, [...pending.get(key) ?? [], entry]);
        init.signal?.addEventListener("abort", () => {
          aborted.push(key);
          reject(new DOMException("Aborted", "AbortError"));
        }, { once: true });
      });
    }
    const result = await reply(parsed.pathname, method, init.body);
    if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    return result;
  };

  let decide: ((state: string) => unknown) | undefined;
  let shows = 0;

  class FakeMutationObserver {
    constructor(private readonly callback: () => void) {}
    observe() { observers.add(this.callback); }
    disconnect() { observers.delete(this.callback); }
  }
  const fakeDocument = {
    body,
    documentElement: { lang: "zh" },
    createElement: (tag: string) => new MiniElement(tag, notifyMutated),
    createTextNode: (text: string) => Object.assign(new MiniElement("#TEXT", notifyMutated), { textContent: text }),
    createDocumentFragment: () => new MiniElement("#FRAGMENT", notifyMutated),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
  };

  const sandbox: Record<string, unknown> = {
    document: fakeDocument,
    window: {},
    HTMLElement: MiniElement,
    Element: MiniElement,
    MutationObserver: FakeMutationObserver,
    molisWorkRequest: pageRequest({
      origin: "http://127.0.0.1", token: () => "page", newKey: randomUUID, readText: pageText(options.locale ?? "zh", "git"),
      fetch: async (url, init) => Response.json(await route(url, {
        method: init.method, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined, signal: init.signal,
      })),
    }, fakeDocument.createElement),
    crypto: { randomUUID, subtle: globalThis.crypto.subtle },
    URL, URLSearchParams, AbortController, AbortSignal, DOMException, TextEncoder,
    Uint8Array, Promise, Map, Set, JSON, Error, Object, Array, String, Number, Boolean, Math, Date,
    setTimeout, clearTimeout, queueMicrotask,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(pageTextScript(options.locale ?? "zh", "git"), ctx);
  const factory = vm.runInContext(pageClientScript("git"), ctx) as (host: unknown) => unknown;

  const host = {
    root,
    pluginId: gitManifest.plugin_uuid,
    mount: { surface: "workbench", target_slot_id: "workbench.main" },
    route: (path: string) => path,
    pluginRoute: (path: string) => "/git" + path,
    headers: () => ({}),
    mountPluginClient,
    onRefresh: (handler: () => unknown) => { refreshHandlers.add(handler); return () => refreshHandlers.delete(handler); },
    drafts: {
      read: async (key: string) => drafts.get(key) ?? null,
      write: async (key: string, value: string | null) => { if (value === null) drafts.delete(key); else drafts.set(key, value); },
      compareAndSwap: async (key: string, expected: string | null, value: string | null) => {
        if ((drafts.get(key) ?? null) !== expected) return false;
        if (value === null) drafts.delete(key); else drafts.set(key, value);
        return true;
      },
    },
    reviews: {
      show: async (_el: unknown, _query: unknown, opts: { onDecision: (state: string) => unknown }) => {
        decide = opts.onDecision;
        shows++;
        if (options.holdNextShow?.()) await options.onShowBlocked?.();
      },
    },
  };
  factory(host);

  const q = (selector: string) => {
    const found = root.querySelector(selector);
    assert.ok(found, `missing ${selector}`);
    return found;
  };
  const count = (key: string) => requests.filter(r => r === key).length;
  const fireRefresh = async () => { await Promise.all([...refreshHandlers].map(h => h())); };
  return { root, q, setVisible, count, requests, bodies, aborted, blocked, pending, fireRefresh,
    get shows() { return shows; },
    decide: (state: string) => { assert.ok(decide, "review onDecision registered"); return decide(state); } };
}

test("VUX-40: Git localizes status failures and branch counts, and displays file names as plain text", async t => {
  installHostUiText();
  const gitWords = registeredBuiltinText(gitManifest)!;
  for (const locale of ["zh", "en", "ja"] as const) {
    const refusal = (message: string) => runWithLocale(locale, () => runWithRegisteredText(gitWords, () => projectGit({ phase: "error", status: null, message })));
    const unreadable = pageText(locale, "git")("git.error.status-unreadable");
    let view = refusal("first");
    const f = mountGitClientHarness(t, path => {
      if (path.endsWith("/summary")) return { workspace: { workspace_id: "ws" }, summary: {
        branch: "main", head_commit: "head", remotes: [], branches: ["main"], staged: [], conflicted: [], merging: false, revision: "one",
      } };
      if (path.endsWith("/operations")) return { workspace: { workspace_id: "ws" }, next_cursor: null, items: [] };
      const result = gitStateAnswer("ws", view.phase === "ready" ? ["刷新.md", "<b>local</b>"] : []);
      return { ...result, view: { ...view, counts: result.view.counts } };
    }, { locale });
    f.setVisible(true);
    const status = f.q("[data-git-status]");
    await waitUntil(() => status.textContent === unreadable, "Git mounted in " + locale);
    for (const message of ["! [rejected] main -> main (fetch first)", "冲突路径已变化，原操作未执行", "原操作未完成；具体说明保留在宿主审查记录中。", "刷新.md", "<b>local</b>"]) {
      view = refusal(message);
      assert.equal(view.message, message);
      await f.fireRefresh();
      // The projection keeps the original. The page says the plugin's own failure sentence (decision 97).
      assert.equal(status.textContent, unreadable);
      assert.notEqual(status.textContent, message);
      assert.equal(status.childElementCount, 0);
    }
    view = { ...view, phase: "ready", head: "main", upstream: { name: "origin/main", ahead: 2, behind: 1 }, message: "" };
    await f.fireRefresh();
    const labels = f.root.querySelectorAll("[data-git-path] strong");
    assert.deepEqual(labels.map(label => label.textContent), ["刷新.md", "<b>local</b>"]);
    for (const label of labels) assert.equal(label.childElementCount, 0);
    assert.ok(status.textContent.includes("origin/main"));
    if (locale === "en") assert.equal(status.textContent, "main · origin/main: 2 ahead · 1 behind");
  }
});

test("T405-GIT-01: a late index decision cannot consume a preparing or pending commit review", async t => {
  let outcome = "pending", operationId = "";
  const f = mountGitClientHarness(t, path => {
    if (path.endsWith("/summary")) return { workspace: { workspace_id: "ws" }, summary: {
      branch: "main", head_commit: "head", remotes: [], branches: ["main"], staged: ["note.md"], conflicted: [], merging: false, revision: "one",
    } };
    if (path.endsWith("/operations")) return { workspace: { workspace_id: "ws" }, next_cursor: null, items: [{ operation_id: operationId, review_id: "commit-current", tool: "git-commit", outcome }] };
    return gitStateAnswer("ws");
  });
  const post = "POST /git/operations";
  f.setVisible(true);
  await waitUntil(() => f.q("[data-git-branch]").textContent === "main" && !f.q("[data-git-refresh]").disabled && !f.q("[data-git-commit]").disabled, "git ready");

  f.blocked.add(post);
  const editor = f.q("[data-git-commit-message]");
  editor.value = "current draft";
  editor.dispatchEvent({ type: "input" });
  f.q("[data-git-commit]").click();
  await waitUntil(() => (f.pending.get(post)?.length ?? 0) === 1, "commit prepare dispatched");
  operationId = String(f.bodies.get(post)![0]!.operation_id);

  const reads = f.count("GET /git/state"), showsBefore = f.shows;
  await f.fireRefresh();
  await f.decide("rejected");
  await flushMicrotasks();
  assert.equal(f.count("GET /git/state"), reads, "a late decision and refresh notice preserve an operation being prepared");

  f.pending.get(post)![0]!.resolve({ review_id: "commit-current" });
  await waitUntil(() => f.shows > showsBefore && f.q("[data-git-sc-status]").textContent.includes("操作审查"), "commit review shown");

  await f.decide("settled");
  await flushMicrotasks();
  assert.equal(editor.value, "current draft", "an older success cannot clear the current pending commit draft");
  assert.equal(f.count("GET /git/state"), reads, "a pending current operation keeps its review visible");

  outcome = "running";
  await f.decide("rejected");
  await flushMicrotasks();
  assert.equal(editor.value, "current draft", "running execution is not a rejected current operation");

  outcome = "unknown";
  await f.decide("settled");
  await waitUntil(() => !f.q("[data-git-refresh]").disabled, "unknown outcome settles refresh");
  assert.equal(editor.value, "current draft", "unknown execution is not success");

  outcome = "succeeded";
  await f.decide("rejected");
  await waitUntil(() => editor.value === "", "commit draft cleared on authoritative success");
  assert.match(f.q("[data-git-sc-status]").textContent, /完成|成功/u);
  assert.equal(f.count(post), 1, "receipt handling never resends the write");
});

test("T405-GIT-02: a failed or hidden commit-result read preserves its identity and draft until its own success", async t => {
  let outcome = "pending", fail = false, operationId = "";
  const f = mountGitClientHarness(t, path => {
    if (path.endsWith("/summary")) return { workspace: { workspace_id: "ws" }, summary: {
      branch: "main", head_commit: "head", remotes: [], branches: ["main"], staged: ["note.md"], conflicted: [], merging: false, revision: "one",
    } };
    if (path.endsWith("/operations")) {
      if (fail) return Promise.reject(new Error("controlled result read failure"));
      return { review_id: "commit-current", workspace: { workspace_id: "ws" }, next_cursor: null, items: [{ operation_id: operationId, review_id: "commit-current", tool: "git-commit", outcome }] };
    }
    return gitStateAnswer("ws");
  });
  const read = "GET /git/operations";
  f.setVisible(true);
  await waitUntil(() => f.q("[data-git-branch]").textContent === "main" && !f.q("[data-git-refresh]").disabled && !f.q("[data-git-commit]").disabled, "git ready");

  const editor = f.q("[data-git-commit-message]");
  editor.value = "retained draft";
  editor.dispatchEvent({ type: "input" });
  f.q("[data-git-commit]").click();
  await waitUntil(() => f.q("[data-git-sc-status]").textContent.includes("操作审查") && f.count(read) >= 2, "commit prepared");
  operationId = String(f.bodies.get("POST /git/operations")![0]!.operation_id);

  fail = true;
  await f.decide("settled");
  await flushMicrotasks();
  fail = false;
  assert.equal(editor.value, "retained draft", "a failed operations read retains the commit draft");

  f.blocked.add(read);
  void f.decide("settled");
  await waitUntil(() => (f.pending.get(read)?.length ?? 0) === 1, "operations read in flight");
  f.setVisible(false);
  await waitUntil(() => f.aborted.includes(read), "hiding aborts the operations read");
  f.pending.get(read)![0]!.resolve({ workspace: { workspace_id: "ws" }, next_cursor: null, items: [{ operation_id: operationId, review_id: "commit-current", tool: "git-commit", outcome: "succeeded" }] });
  await flushMicrotasks();
  assert.equal(editor.value, "retained draft", "a hidden late read cannot clear a draft");

  f.blocked.delete(read);
  f.setVisible(true);
  await waitUntil(() => !f.q("[data-git-refresh]").disabled, "visible again");
  outcome = "succeeded";
  await f.decide("settled");
  await waitUntil(() => editor.value === "", "own success clears retained draft");
  assert.equal(f.count("POST /git/operations"), 1, "hide and result-read failure do not repeat the operation");
});

test("T405-GIT-03: a commit settled before its prepare response arrives is reconciled from its own record", async t => {
  let outcome = "pending", operationId = "", holdNextShow = false, showBlocked = false;
  const releaseShow = Promise.withResolvers<void>();
  t.after(() => releaseShow.resolve());
  const f = mountGitClientHarness(t, path => {
    if (path.endsWith("/summary")) return { workspace: { workspace_id: "ws" }, summary: {
      branch: "main", head_commit: "head", remotes: [], branches: ["main"], staged: ["note.md"], conflicted: [], merging: false, revision: "one",
    } };
    if (path.endsWith("/operations")) return { workspace: { workspace_id: "ws" }, next_cursor: null, items: [{ operation_id: operationId, review_id: "commit-current", tool: "git-commit", outcome }] };
    return gitStateAnswer("ws");
  }, {
    holdNextShow: () => { if (!holdNextShow) return false; holdNextShow = false; return true; },
    onShowBlocked: () => { showBlocked = true; return releaseShow.promise; },
  });
  const post = "POST /git/operations";
  f.setVisible(true);
  await waitUntil(() => f.q("[data-git-branch]").textContent === "main" && !f.q("[data-git-refresh]").disabled, "git ready");

  f.blocked.add(post);
  const editor = f.q("[data-git-commit-message]");
  editor.value = "already settled draft";
  editor.dispatchEvent({ type: "input" });
  f.q("[data-git-commit]").click();
  await waitUntil(() => (f.pending.get(post)?.length ?? 0) === 1, "prepare in flight");
  operationId = String(f.bodies.get(post)![0]!.operation_id);

  // Authoritative commit settles before prepare's HTTP response arrives.
  outcome = "succeeded";
  await f.decide("settled");
  await flushMicrotasks();
  assert.equal(editor.value, "already settled draft", "no prepare response identity has arrived yet");

  holdNextShow = true;
  f.pending.get(post)![0]!.resolve({ review_id: "commit-current" });
  await waitUntil(() => showBlocked, "review presentation paused");

  const reads = f.count("GET /git/state");
  await f.fireRefresh();
  await waitUntil(() => f.count("GET /git/state") > reads && !f.q("[data-git-refresh]").disabled && editor.value === "", "reconciled from stored operation record");
  releaseShow.resolve();
  await flushMicrotasks();
  assert.equal(f.count(post), 1, "the original authoritative record settles the UI without replay");
});
