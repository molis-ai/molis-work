import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { renderAuthorizationSettings, AUTHORIZATION_SETTINGS_CLIENT, AUTHORIZATION_SETTINGS_STYLES } from "../apps/workbench/dist/settings-authorizations.js";
import { settingsClientAsset } from "@molis-ai/molis-work-app-workbench";
import { renderPersonalCrossSpaceSection } from "../apps/workbench/dist/settings-authorizations.js";
import { renderAssistantPreferenceForms } from "../apps/workbench/dist/settings-assistant.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

installHostUiText();

const projects = [
  { project_id: "personal", display_name: "Personal" },
  { project_id: "proj-alpha", display_name: "Alpha Redesign" },
];

test("U-LINE Permissions & Allowances renders single tabless page with Drafts A-D across zh/en/ja", () => {
  for (const [locale, expected] of [
    ["zh", { title: "权限与授权", askMe: "需要我审批的事项", past: "审批记录", empty: "还没有单独设置的权限", floor: "密码、钥匙串和系统设置", spacePill: "单个空间" }],
    ["en", { title: "Permissions", askMe: "Require approval first", past: "Approval history", empty: "No custom permissions yet", floor: "Passwords, the keychain, and system settings", spacePill: "One space" }],
    ["ja", { title: "権限と許可", askMe: "事前に承認を求める操作", past: "承認履歴", empty: "個別の権限設定はまだありません", floor: "パスワード、キーチェーン、システム設定", spacePill: "個別スペース" }],
  ] as const) {
    const html = runWithLocale(locale, () => renderAuthorizationSettings(projects, "proj-alpha", true));
    assert.ok(html.includes("data-authorization-settings"), locale);
    assert.ok(!html.includes("data-authorization-view="), locale + ": no legacy 3-tab view bar");
    assert.ok(html.includes("data-authorization-scope-bar"), locale + ": 4-way scope bar");
    assert.ok(html.includes(`data-authorization-scope="space" aria-pressed="true">${expected.spacePill}</button>`), locale + ": 4th scope pill uses space wording");
    assert.ok(html.includes("data-authorization-project"), locale + ": compact scope/project dropdown");
    assert.ok(html.includes("data-authorization-summary"), locale + ": the count of each answer");
    assert.ok(html.includes("data-authorization-answer"), locale + ": the list can be narrowed to one answer");
    assert.ok(html.includes("data-authorization-defaults"), locale + ": what goes where nothing was said (decision 143)");
    assert.ok(html.includes("data-authorization-empty"), locale + ": Draft D dashed empty box");
    assert.ok(html.includes("data-authorization-rule-form"), locale + ": Draft A Ask-me-first section");
    assert.ok(!html.includes('name="reason"'), locale + ": User 12-06 no mandatory reason box");
    assert.ok(html.includes("data-authorization-reviews-disclosure"), locale + ": Draft B bottom read-only past approvals disclosure");
    assert.ok(html.includes(expected.askMe), locale + ": askMe");
    assert.ok(html.includes(expected.past), locale + ": past");
    assert.ok(html.includes(expected.empty), locale + ": empty");
    assert.ok(html.includes(expected.floor), locale + ": C-07/C-02 floor footer");
  }
  assert.match(AUTHORIZATION_SETTINGS_STYLES, /@media\(max-width:520px\)/u, "Draft C responsive 390px scope select collapse");
  assert.match(AUTHORIZATION_SETTINGS_CLIENT, /\/api\/host\/directory-grants/u, "merges local folder grants into Folders group");
});

test("U-LINE Personal Space cross-space UI renders across zh/en/ja and removes legacy Assistant overview_grants matrix", () => {
  for (const [locale, expected] of [
    ["zh", { title: "跨空间使用", toggle: "允许跨空间使用", safe: "发送、删除等不可撤销的操作仍会先经你确认。" }],
    ["en", { title: "Cross-space use", toggle: "Allow cross-space use", safe: "Irreversible actions such as sending or deleting" }],
    ["ja", { title: "スペース間の利用", toggle: "スペース間の利用を許可", safe: "送信や削除など取り消せない操作" }],
  ] as const) {
    const html = runWithLocale(locale, () => renderPersonalCrossSpaceSection());
    assert.ok(html.includes("data-personal-cross-space"), locale);
    assert.ok(html.includes("data-cross-space-master"), locale);
    assert.ok(html.includes("data-cross-space-all-projects"), locale);
    assert.ok(html.includes("data-cross-space-empty"), locale);
    assert.ok(html.includes(expected.title), locale);
    assert.ok(html.includes(expected.toggle), locale);
    assert.ok(html.includes(expected.safe), locale);

    const assistantForms = runWithLocale(locale, () => renderAssistantPreferenceForms());
    assert.ok(!assistantForms.includes("data-assistant-overview"), locale + ": legacy 22-field overview_grants matrix removed from Assistant settings");
  }
  const crossSpace = settingsClientAsset("/assets/molis-work-settings-crossSpace.js");
  assert.ok(crossSpace);
  assert.match(crossSpace, /\/api\/settings\/personal\/cross-space/u, "wires to #30 backend API");
});

test("P1-22 authorization settings client surfaces explicit failure states on Promise.allSettled rejections instead of masking them as empty state", async () => {
  class StubNode {
    hidden = false;
    disabled = false;
    checked = false;
    value = "";
    textContent = "";
    innerHTML = "";
    className = "";
    dataset: Record<string, string> = {};
    options: Array<{ value: string; textContent: string }> = [];
    children: StubNode[] = [];
    attrs = new Map<string, string>();
    isConnected = true;
    listeners = new Map<string, Array<() => void>>();
    constructor(readonly tag = "div", value = "") { this.value = value; }
    setAttribute(k: string, v: string) { this.attrs.set(k, v); }
    removeAttribute(k: string) { this.attrs.delete(k); }
    replaceChildren(...nodes: StubNode[]) { this.children = [...nodes]; this.options = []; }
    add(opt: { value: string; textContent: string }) { this.options.push(opt); }
    append(...nodes: Array<StubNode | { textContent?: string }>) { for (const n of nodes) if (n instanceof StubNode) this.children.push(n); }
    addEventListener(type: string, fn: () => void) { const l = this.listeners.get(type) ?? []; l.push(fn); this.listeners.set(type, l); }
    click() { for (const fn of this.listeners.get("click") ?? []) fn(); }
    querySelectorAll(selector: string) { return selector === "[data-authorization-scope]" ? this.children : []; }
  }
  const runScenario = async (responses: {
    auth: () => Promise<unknown>;
    dir: () => Promise<unknown>;
    rules: () => Promise<unknown>;
    tier?: () => Promise<unknown>;
    context?: () => Promise<unknown>;
  }) => {
    const parts: Record<string, StubNode> = {
      list: new StubNode("div"),
      detail: new StubNode("section"),
      error: Object.assign(new StubNode("p"), { hidden: true }),
      toast: Object.assign(new StubNode("div"), { hidden: true }),
      summary: new StubNode("div"),
      empty: Object.assign(new StubNode("div"), { hidden: true }),
      project: Object.assign(new StubNode("select", "proj-alpha"), { options: [{ value: "personal", textContent: "Personal" }, { value: "proj-alpha", textContent: "Alpha" }] }),
      owner: new StubNode("select", ""),
      client: new StubNode("select", ""),
      search: new StubNode("input", ""),
      answer: new StubNode("select", ""),
      defaults: new StubNode("div"),
      "scope-bar": new StubNode("div"),
      "rules-section": Object.assign(new StubNode("div"), { hidden: true }),
      "rule-form": new StubNode("form"),
      "rule-list": new StubNode("div"),
      "default-switch": new StubNode("input"),
      "rule-error": Object.assign(new StubNode("p"), { hidden: true }),
      "rule-status": Object.assign(new StubNode("p"), { hidden: true }),
      "reviews-disclosure": new StubNode("details"),
      "reviews-body": new StubNode("div"),
      reload: new StubNode("button"),
      tier: Object.assign(new StubNode("div"), { hidden: true }),
      "tier-row": new StubNode("div"),
      "tier-switch": new StubNode("div"),
      "tier-hint": new StubNode("span"),
      "tier-status": Object.assign(new StubNode("p"), { hidden: true }),
      "tier-status-text": new StubNode("span"),
      "tier-undo": new StubNode("button"),
      "tier-error": Object.assign(new StubNode("p"), { hidden: true }),
      "tier-preview": new StubNode("p"),
      "tier-sandbox-hint": new StubNode("span"),
      "tier-set": Object.assign(new StubNode("span"), { hidden: true }),
      "tier-consent": Object.assign(new StubNode("div"), { hidden: true }),
      "tier-consent-title": new StubNode("h3"),
      "tier-consent-check": new StubNode("input"),
      "tier-consent-status": Object.assign(new StubNode("p"), { hidden: true }),
      "tier-consent-mark": new StubNode("span"),
      "tier-consent-status-text": new StubNode("span"),
      "tier-consent-undo": new StubNode("button"),
      "tier-consent-set": Object.assign(new StubNode("p"), { hidden: true }),
      context: Object.assign(new StubNode("div"), { hidden: true }),
      "context-all": new StubNode("input"),
      "context-hint": new StubNode("span"),
      "context-plugins": new StubNode("details"),
      "context-list": new StubNode("div"),
      "context-records": Object.assign(new StubNode("p"), { hidden: true }),
      "context-error": Object.assign(new StubNode("p"), { hidden: true }),
      "side-panel": Object.assign(new StubNode("div"), { hidden: true }),
      "side-panel-list": new StubNode("div"),
    };
    for (const scope of ["all", "device", "home", "space"]) {
      const button = new StubNode("button");
      button.dataset.authorizationScope = scope;
      parts["scope-bar"]!.append(button);
    }
    const root = {
      dataset: {} as Record<string, string>,
      isConnected: true,
      matches: (sel: string) => sel === "[data-authorization-settings]",
      querySelector: (sel: string) => {
        const match = /^\[data-authorization-([^\]]+)\]$/.exec(sel);
        return match ? parts[match[1]!] ?? null : null;
      },
    };
    const molisWorkRequest = Object.assign(async (url: string) => {
      if (url === "/api/host/directory-grants") return responses.dir();
      if (url.startsWith("/api/settings/authorizations/project-rules")) return responses.rules();
      if (url.startsWith("/api/settings/authorizations/command-tier")) {
        return responses.tier ? responses.tier() : { partition_id: "proj-alpha", exists: true, tier: "cautious", set_at: null, sandbox: true, unsandboxed: { allowed: false, set_at: null, offered: false } };
      }
      if (url === "/api/settings/plugin-context") return responses.context ? responses.context() : { enabled: true, plugins: [] };
      return responses.auth();
    }, {
      show: (node: StubNode, err: unknown) => { node.textContent = err instanceof Error ? err.message : String(err); },
    });
    const ctx: Record<string, unknown> = {
      document: {
        querySelector: () => root,
        createElement: (tag: string) => new StubNode(tag),
        createTextNode: (text: string) => ({ textContent: text }),
      },
      window: { addEventListener() {}, dispatchEvent() {} },
      Option: class { constructor(readonly textContent: string, readonly value: string) {} },
      URLSearchParams,
      CustomEvent: class {},
      molisWorkRequest,
      t: { text: pageTextForPacks("en", [shippedPagePack("workbench", "en")]) },
      say: { text: (v: unknown) => String(v) },
      format: { date: (v: string) => v },
      listArg: (items: string[]) => items.join(", "),
    };
    ctx.globalThis = ctx;
    runInNewContext(AUTHORIZATION_SETTINGS_CLIENT, ctx);
    for (let i = 0; i < 6; i++) await new Promise<void>(resolve => setImmediate(resolve));
    return parts;
  };

  const calm = { auth: async () => ({ entries: [], defaults: [], clients: [] }), dir: async () => ({ grants: [] }), rules: async () => ({ project_default_requires_person: false, rules: [] }) };
  const selected = await runScenario(calm);
  const toggle = (scope: string) => selected["scope-bar"]!.children.find(btn => btn.dataset.authorizationScope === scope)!.click();
  toggle("all");
  assert.equal(selected.project!.value, "");
  toggle("space");
  assert.equal(selected.project!.value, "proj-alpha", "return to the active project, even when it is not first");
  selected.project!.value = "personal";
  for (const change of selected.project!.listeners.get("change")!) change();
  toggle("home");
  assert.equal(selected.project!.value, "home");
  toggle("space");
  assert.equal(selected.project!.value, "personal", "return to the project selected from the dropdown");

  // 0. What plugins can see of the person's work: the switch as stored, and a failed read said in its own place, never as "on".
  const contextOff = await runScenario({ ...calm, context: async () => ({ enabled: false, plugins: [] }) });
  assert.deepEqual([contextOff.context!.hidden, contextOff["context-all"]!.checked, contextOff["context-error"]!.hidden], [false, false, true]);
  const contextFail = await runScenario({ ...calm, context: async () => { throw new Error("context-load-failed"); } });
  assert.deepEqual([contextFail.context!.hidden, contextFail["context-all"]!.checked, contextFail["context-error"]!.textContent], [false, false, "context-load-failed"]);
  assert.equal(contextFail.error!.hidden, true, "the rest of the page stands");
  assert.equal(contextOff["side-panel"]!.hidden, true, "no plugin asks for the side panel");
  const plugin = (title: string, more: object = {}) => ({ plugin_uuid: title, title, enabled: true, off: [], ...more });
  const sidePanel = await runScenario({ ...calm, context: async () => ({ enabled: true, plugins: [plugin("Coding", { side_panel: false }), plugin("Pages")] }) });
  assert.equal(sidePanel["side-panel"]!.hidden, false);
  assert.match(sidePanel["side-panel-list"]!.innerHTML, /Coding/);
  assert.doesNotMatch(sidePanel["side-panel-list"]!.innerHTML, /Pages| checked/, "only plugins that ask for it, as the person left them");

  // 1. Authorizations failure hides empty box and shows error banner.
  const authFail = await runScenario({
    auth: async () => { throw new Error("auth-load-failed"); },
    dir: async () => ({ grants: [] }),
    rules: async () => ({ project_default_requires_person: false, rules: [] }),
  });
  assert.equal(authFail.error!.hidden, false, "banner visible when authorizations load fails");
  assert.equal(authFail.error!.textContent, "auth-load-failed");
  assert.equal(authFail.empty!.hidden, true, "empty box must stay hidden when authorizations load failed");

  // 2. Directory grants failure is NOT silently masked as empty state.
  const dirFail = await runScenario({
    auth: async () => ({ entries: [], defaults: [], clients: [] }),
    dir: async () => { throw new Error("dir-grants-failed"); },
    rules: async () => ({ project_default_requires_person: false, rules: [] }),
  });
  assert.equal(dirFail.error!.hidden, false, "banner visible when directory-grants fails");
  assert.equal(dirFail.error!.textContent, "dir-grants-failed");
  assert.equal(dirFail.empty!.hidden, true, "empty box must stay hidden when directory-grants failed");

  // 3. Project rules failure shows rules section with explicit error and disables switch instead of hiding section.
  const rulesFail = await runScenario({
    auth: async () => ({ entries: [], defaults: [], clients: [] }),
    dir: async () => ({ grants: [] }),
    rules: async () => { throw new Error("rules-load-failed"); },
  });
  assert.equal(rulesFail["rules-section"]!.hidden, false, "rules section remains visible to display load failure");
  assert.equal(rulesFail["rule-error"]!.hidden, false);
  assert.equal(rulesFail["rule-error"]!.textContent, "rules-load-failed");
  assert.equal(rulesFail["default-switch"]!.disabled, true);

  // 4. Genuine empty success still renders empty state with hidden banners.
  const genuineEmpty = await runScenario({
    auth: async () => ({ entries: [], defaults: [], clients: [] }),
    dir: async () => ({ grants: [] }),
    rules: async () => ({ project_default_requires_person: false, rules: [] }),
  });
  assert.equal(genuineEmpty.error!.hidden, true);
  assert.equal(genuineEmpty["rule-error"]!.hidden, true);
  assert.equal(genuineEmpty.empty!.hidden, false, "genuine empty state renders when all requests succeed");
  assert.equal(genuineEmpty.tier!.hidden, false, "the selected space shows its command tier");
  assert.equal(genuineEmpty["tier-error"]!.hidden, true);

  // 5. A command tier that cannot be read keeps its section and says so, instead of looking cautious.
  const tierFail = await runScenario({
    auth: async () => ({ entries: [], defaults: [], clients: [] }),
    dir: async () => ({ grants: [] }),
    rules: async () => ({ project_default_requires_person: false, rules: [] }),
    tier: async () => { throw new Error("tier-load-failed"); },
  });
  assert.equal(tierFail.tier!.hidden, false);
  assert.equal(tierFail["tier-error"]!.hidden, false);
  assert.equal(tierFail["tier-error"]!.textContent, "tier-load-failed");
  assert.equal(tierFail["tier-hint"]!.textContent, "", "no tier is claimed while it is unknown");
});
