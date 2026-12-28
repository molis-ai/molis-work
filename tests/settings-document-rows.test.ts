import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { renderListToolbar, renderObjectRow, renderQuestionList, renderSettingRow, renderSettingsSection } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createLocalHostWorkbenchRenderer, installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { desktopWorkbenchRendererPorts } from "@molis-ai/molis-work-app-desktop";
import type { MolisWorkSettingsView } from "@molis-ai/molis-work-app-workbench";

// specs/screen-polish/p5-settings.md: a settings page is a document written in three rows. Acceptance numbers are the
// screen-polish spec's (POLISH-29…32).
installHostUiText();
const renderer = createLocalHostWorkbenchRenderer(desktopWorkbenchRendererPorts);
const settings = (section: string, runtimes: MolisWorkSettingsView["runtimes"] = []): MolisWorkSettingsView => ({ section, runtimes, projects: [],
  web_service: { provider: "unsupported", state: "unsupported", supported: false, owned: false, running: false,
    label: "", plist_path: "", command: [], stdout_log: "", stderr_log: "", message: "" },
  diagnostics: { home_directory: "/tmp", installation_state: "ready", version: null, release_directory: null, project_count: 0, launchers: [] },
});
const runtime = (runtime_id: string, connection_state: MolisWorkSettingsView["runtimes"][number]["connection_state"], executable_path: string | null = `/usr/local/bin/${runtime_id}`) =>
  ({ runtime_id, display_name: runtime_id, executable_path, config_path: `/home/.${runtime_id}/config.json`, skill_path: `/home/.${runtime_id}/skills/molis`, connection_state, message: "" }) as MolisWorkSettingsView["runtimes"][number];
const page = (view: MolisWorkSettingsView) => runWithLocale("zh", () => renderer.renderMolisWorkSettings(view));
const documentOf = (html: string) => html.slice(html.indexOf('<div class="settings-content">'), html.indexOf("</main>"));

test("S-mcp-personal-binding the top-level settings page shows the card, refreshes after a refused answer and removes an expired card", async () => {
  const html = page(settings("authorizations"));
  const boot = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]).find(script => script.includes("molisWorkPersonalAccessCard"));
  assert.ok(boot, "the rendered settings page mounts the personal access card");
  class CardElement {
    dataset: Record<string, string> = {};
    open = false; removed = false;
    click?: (event: { target: CardElement; isTrusted: boolean }) => Promise<void>;
    constructor(readonly tag: string) {}
    addEventListener(name: string, listener: NonNullable<CardElement["click"]>) { if (name === "click") this.click = listener; }
    append() {} setAttribute() {} focus() {}
    closest() { return this; }
    showModal() { this.open = true; }
    close() { this.open = false; }
    remove() { this.removed = true; }
  }
  const nodes: CardElement[] = [];
  const document = Object.assign(new EventTarget(), { hidden: true, body: new CardElement("body"), querySelector: () => null,
    createElement(tag: string) { const node = new CardElement(tag); nodes.push(node); return node; } });
  const window = new EventTarget();
  const requests: unknown[] = [];
  const run = (top: unknown) => vm.runInNewContext(boot, { document, window: Object.assign(window, { top }), Element: CardElement, crypto, CustomEvent,
    clearTimeout, t: { text: (key: string) => key }, molisWorkRequest: Object.assign(
      async (path: string, { body }: { body: unknown }) => { requests.push([path, JSON.parse(JSON.stringify(body))]); throw new Error("expired"); },
      { show: () => {} },
    ) });
  const request = { request_id: crypto.randomUUID(), client_id: "runtime:codex", client_title: "Codex", conversation_id: "settings", asked_at: new Date().toISOString() };
  const attention = (personal_access: typeof request[]) => document.dispatchEvent(new CustomEvent("molis-work:attention", { detail: { personal_access } }));
  run({}); attention([request]);
  assert.equal(nodes.length, 0, "the surrounding page owns the card when settings is in a frame");
  run(window); attention([request]); attention([request]);
  const dialogs = nodes.filter(node => node.tag === "dialog");
  assert.equal(dialogs.length, 1);
  assert.ok(dialogs[0]!.open);
  let refreshes = 0;
  document.addEventListener("molis-work:attention-refresh", () => { refreshes++; });
  await nodes.find(node => node.tag === "footer")!.click!({ target: nodes.find(node => node.dataset.answer === "conversation")!, isTrusted: true });
  assert.deepEqual(requests, [["/api/settings/mcp/personal-access", {
    client_id: request.client_id, request_id: request.request_id, answer: "conversation", conversation_id: request.conversation_id,
  }]]);
  assert.equal(refreshes, 1);
  const replacement = { ...request, request_id: crypto.randomUUID() };
  attention([replacement]);
  assert.ok(dialogs[0]!.removed);
  const next = nodes.filter(node => node.tag === "dialog").at(-1)!;
  assert.ok(next.open);
  await nodes.find(node => node.tag === "footer")!.click!({ target: nodes.find(node => node.dataset.answer === "allow")!, isTrusted: true });
  assert.equal(requests.length, 1, "a button on the removed card cannot answer the new request");
  attention([]);
  assert.ok(next.removed);
});

test("the three rows: names and states are escaped, controls and answers are the caller's (POLISH-30)", () => {
  const row = renderSettingRow({ name: "A <b>", hint: "one & two", control: "<button>x</button>", label: true });
  assert.match(row, /^<label class="mw-setting-row"[^>]*><span class="mw-setting-row__copy"><strong>A &lt;b&gt;<\/strong><span>one &amp; two<\/span><\/span><span class="mw-setting-row__control"><button>x<\/button><\/span><\/label>$/);
  const bare = renderSettingRow({ name: "n" });
  assert.match(bare, /^<div class="mw-setting-row"/, "a row whose control is not a switch is not a label");
  assert.doesNotMatch(bare, /mw-setting-row__control/, "a row that only says something has no empty place for a control");
  // A row that opens in place is a <details>: no script, so a plugin's page opens as the workbench's does. Its summary
  // holds what is chosen and a chevron, and nothing that could itself be pressed.
  const fold = renderSettingRow({ name: "不提醒的地方", hint: "h", fold: { label: "选择地方", body: "<p>choices</p>", labelAttrs: { "data-chosen": true } } });
  assert.match(fold, /^<details class="mw-setting-fold" data-slot="setting-fold"><summary class="mw-setting-row">/);
  assert.match(fold, /<span data-chosen>选择地方<\/span><svg[^>]*><use href="#icon-chevron-down">/);
  assert.match(fold, /<\/summary><div class="mw-setting-open"><p>choices<\/p><\/div><\/details>$/);
  assert.doesNotMatch(fold, /<button|<a /);
  assert.match(renderSettingRow({ name: "n", fold: { label: "l", body: "", open: true } }), /^<details class="mw-setting-fold" data-slot="setting-fold" open>/);

  const plain = renderObjectRow({ name: "Tool", hint: "h", icon: "terminal", state: { label: "已接入", tone: "success" } });
  assert.match(plain, /^<div class="mw-object-row"/);
  assert.doesNotMatch(plain, /<details|mw-object-row__chevron/, "nothing to open, no chevron");
  const open = renderObjectRow({ name: "Tool", state: { label: "本体不完整", tone: "danger" }, action: "<button>修复</button>", body: "<p>inside</p>", open: true });
  assert.match(open, /^<div class="mw-object-row mw-object-row--plain" data-slot="object-row"><details class="mw-object-row__fold" open>/);
  assert.match(open, /data-tone="danger"><svg[^>]*><use href="#icon-circle-alert">/, "a state that is not fine carries a mark, not only a colour");
  assert.match(open, /<div class="mw-object-row__body"><p>inside<\/p><\/div><\/details><span class="mw-object-row__action"><button>修复<\/button><\/span><\/div>$/,
    "what can be done sits beside the part that opens the row, never inside it: a button in a summary is a button in a button");
  assert.doesNotMatch(open.slice(open.indexOf("<summary"), open.indexOf("</summary>")), /<button/);
  assert.match(renderObjectRow({ name: "n", state: { label: "s", tone: "loud" as never } }), /data-tone="neutral"/, "a tone the platform does not have is written as none");

  const questions = renderQuestionList({ rows: [{ question: "装在哪", answer: "<code>/bin/x</code>" }, { question: "连得上吗", answer: "可用", action: "<button>再检查</button>" }] });
  assert.equal((questions.match(/class="mw-question"/g) ?? []).length, 2);
  assert.match(questions, /<dt>装在哪<\/dt><dd><code>\/bin\/x<\/code><\/dd><\/div>/);
  assert.match(questions, /<span class="mw-question__action"><button>再检查<\/button><\/span>/);

  const section = renderSettingsSection({ title: "提醒", id: "s", body: row });
  assert.match(section, /^<section class="mw-settings-section"[^>]* aria-labelledby="s"/);
  assert.equal((section.match(/<div class="mw-settings-section__rows">/g) ?? []).length, 1, "a title, then one card of rows");
  assert.match(section, /<header class="mw-settings-section__head"><h2 id="s">提醒<\/h2><\/header>\s*<div class="mw-settings-section__rows">/, "the title sits outside the card");
  assert.doesNotMatch(renderSettingsSection({ body: row }), /<header|aria-labelledby/, "without a title the card stands alone");

  const bar = renderListToolbar({ label: "筛选", search: "<input type=search>", filters: "<select></select><select></select>", more: { label: "更多筛选", body: "<select></select>" }, end: "<button>添加</button>" });
  assert.ok(bar.indexOf("mw-list-toolbar__search") < bar.indexOf("<select>"), "the search comes first");
  assert.match(bar, /<details class="mw-list-toolbar__more"><summary[^>]*>更多筛选/);
});

test("AI 与执行工具: one tool one row, its paths inside it, and no button that cannot be pressed (POLISH-30, POLISH-32)", () => {
  const html = documentOf(page(settings("runtimes", [
    runtime("codex", "connected"), runtime("claude", "needs_repair"), runtime("opencode", "not_connected"),
    runtime("pi", "molis_work_unavailable"), runtime("grok", "not_detected", null),
  ])));
  assert.equal((html.match(/data-runtime-row=/g) ?? []).length, 5);
  assert.equal((html.match(/class="mw-object-row"/g) ?? []).length, 5, "a runtime and its paths are one object row, not two");
  assert.doesNotMatch(html, /settings-data-disclosure|settings-setting-row/);
  assert.doesNotMatch(html, /<button[^>]*\sdisabled/, "POLISH-32: nothing is greyed out without a reason");
  assert.doesNotMatch(html, /class="mw-hint|data-slot="hint"/, "the lead is the explanation; no ⓘ beside the heading");
  // A row runs to the next row or to the end of its card: its action comes after its <details>.
  const row = (id: string) => { const from = html.indexOf(`data-runtime-row="${id}"`), next = html.indexOf("data-runtime-row=", from + 1), end = html.indexOf("</section>", from);
    return html.slice(from, next === -1 ? end : Math.min(next, end)); };
  assert.match(row("codex"), /data-tone="success"/);
  assert.match(row("codex"), /mw-question__action"><button[^>]*data-runtime-plan="codex" data-runtime-action="remove"/, "a tool that is fine keeps its one action inside");
  assert.match(row("claude"), /data-tone="warning"[\s\S]*<\/details><span class="mw-object-row__action"><button[^>]*data-runtime-plan="claude" data-runtime-action="connect"/);
  // What stops every tool at once is said once, at the top, with the way out beside it; the rows it stops stay quiet.
  assert.match(html, /data-runtime-notice[\s\S]*?mw-object-row--alert[\s\S]*?mw-object-row__action"><a [^>]*href="\/settings\/diagnostics/, "red comes with a mark, a sentence and what to do");
  assert.equal((html.match(/href="\/settings\/diagnostics/g) ?? []).length, 1);
  assert.ok(html.indexOf("data-runtime-notice") < html.indexOf("data-runtime-row="));
  assert.doesNotMatch(row("pi"), /mw-object-row__action|data-tone="danger"/);
  assert.doesNotMatch(row("grok"), /data-runtime-plan=/, "a tool that is not on this machine offers nothing to press");
  assert.match(row("grok"), /<dd>[^<]+<\/dd>/, "and says the executable was not found");
  assert.ok(html.indexOf('id="runtimes-connected"') < html.indexOf('id="runtimes-available"') && html.indexOf('id="runtimes-available"') < html.indexOf('id="runtimes-missing"'));
  assert.equal((html.match(/class="mw-settings-section"/g) ?? []).length, (html.match(/class="mw-settings-section__rows"/g) ?? []).length, "every section is one card");
  const none = documentOf(page(settings("runtimes", [runtime("opencode", "not_connected")])));
  assert.doesNotMatch(none, /id="runtimes-connected"/, "POLISH-30: a section with nothing in it is not drawn");
});

test("助理: what needs more than one choice opens in place, not a wall of checkboxes (POLISH-31)", () => {
  const html = documentOf(page(settings("assistant")));
  const closed = html.replace(/<div class="mw-setting-open">[\s\S]*?<\/details>/g, "</details>");
  const boxes = (text: string) => (text.match(/type="checkbox"/g) ?? []).length;
  assert.ok(boxes(closed) <= 5, `${boxes(closed)} checkboxes before anything is opened`);
  assert.equal((html.match(/<details class="mw-setting-fold" data-slot="setting-fold"/g) ?? []).length, 2, "the capabilities and the allowed local apps open in place (PF-A15)");
  assert.doesNotMatch(html, /<details class="mw-setting-fold" data-slot="setting-fold" open/, "and start closed");
  assert.doesNotMatch(html, /<\/header>\s*<p class="mw-settings-section__note">[^<]{40,}/, "section titles have no long lead paragraph");
  assert.match(html, /href="\/settings\/notifications"/, "when it may interrupt is set with every other notification");
  assert.doesNotMatch(html, /class="settings-check"|class="settings-section/, "switch rows, each section one card");
  assert.equal(boxes(html), (html.match(/role="switch"/g) ?? []).length, "what is left is switches in setting rows");
});

test("通知: kinds stand in four groups by what they do, a switched-off plugin's cannot be changed, and a quiet time keeps the person's own words", () => {
  const kind = (channel_id: string, recommended: "strong" | "gentle") => ({ channel_id, name: channel_id, description: "说明", recommended });
  const html = documentOf(page({ ...settings("notifications"), notifications: {
    groups: [{ owner_id: "system.platform", name: "平台", kinds: [kind("confirm", "strong"), kind("done", "gentle")] }, { owner_id: "off", name: "停用的", plugin: "off", kinds: [kind("reminder", "strong")] }],
    choices: [{ owner_id: "system.platform", channel_id: "done", level: "off" }], pages: [{ page_id: "home", label: "项目主页" }],
    quiet: [{ rule_id: "r1", kind: "places", surfaces: ["home"], except: [{ owner_id: "system.platform", channel_id: "confirm" }], label: "写 <文档> 时别吵我", enabled: true, created_at: "2026-12-01T00:00:00.000Z" }],
  } }));
  const tiers = [...html.matchAll(/<section class="notice-tier" data-tier="(\w+)"[^>]*>([\s\S]*?)<\/section>/g)].map(([, level, body]) => [level, [...body!.matchAll(/data-channel="([^"]+)"/g)].map(match => match[1])]);
  assert.deepEqual(tiers, [["strong", ["confirm", "reminder"]], ["gentle", []], ["silent", []], ["off", ["done"]]], "each kind stands under what it does now");
  assert.match(html, /<button type="button" class="notice-kind" data-kind data-owner="system.platform" data-channel="confirm" aria-haspopup="menu"/);
  assert.match(html, /<div class="notice-kind" data-kind data-owner="off" data-channel="reminder" data-off>/, "a switched-off plugin's kind offers nothing");
  assert.equal((html.match(/data-notice-recommended/g) ?? []).length, 1, "only a group that was changed goes back to recommended");
  assert.match(html, /data-quiet-rule="r1"[\s\S]*?写 &lt;文档&gt; 时别吵我/);
});

test("记忆: three switches, who may use them, and taking them out; the memories themselves are on their own page (116-3)", () => {
  const html = documentOf(page(settings("memory")));
  assert.deepEqual([...html.matchAll(/data-memory-pref="(\w+)"/g)].map(match => match[1]), ["auto", "learn_from_ui", "auto_merge"]);
  assert.equal((html.match(/data-slot="settings-section"/g) ?? []).length, 3);
  assert.match(html, /href="\/projects\/personal\/\?openPlugin=memory"/, "from a page of its own the memories are one link away");
  assert.match(html, /data-memory-forget-sure hidden/, "asked where it is pressed, not in a dialog");
});

test("对外接入: who, where and what are rows of one card; each capability is one row that opens in place (POLISH-30, POLISH-32)", () => {
  const entry = (capability_id: string, status: "ungranted" | "enabled" | "disabled" | "unavailable", reason?: string) => ({ capability_id, provider_id: "5cc985da-43fb-4fff-9399-eaba1bfbb05e", title: `<${capability_id}>`,
    provider_title: "Acme Notes", description: "整理笔记", kind: "operation", effect: "local_write", permissions: ["notes:write"], status, ...(reason ? { reason } : {}), can_enable: status !== "enabled" && status !== "unavailable", can_revoke: status === "enabled" });
  const access = (client_id: string | null, entries: ReturnType<typeof entry>[] = []) => documentOf(page({ ...settings("runtimes"),
    mcp_access: { client_id, project_id: null, clients: [{ id: "runtime:codex", title: "Codex" }], entries, client_switch: null, query: "", filter: "" } }));
  const empty = access(null);
  assert.equal((empty.match(/class="mw-settings-section__rows"/g) ?? []).length, 1, "before a client is chosen the page is one card");
  assert.equal((empty.match(/data-slot="setting-row"/g) ?? []).length, 4, "client, its identity (hidden), scope, and the row that says what to do next");
  assert.match(empty, /选择一个客户端，查看它能使用的能力/);
  assert.doesNotMatch(empty.slice(empty.indexOf("data-mcp-settings")), /capability-filters|mcp-access-context|settings-empty|data-mcp-access-result/, "让它们用 Molis Work: no label-over-select form, no footnote, no second empty block");
  assert.match(empty, /data-mw-help-trigger\b[^>]*data-help-topic="settings-runtimes"/, "VUX-55: quiet Scheme A help trigger sits in the page header");
  assert.equal((empty.replace(/<button\b[^>]*data-mw-help-trigger[^>]*>[\s\S]*?<\/button>/g, "").match(/<button/g) ?? []).length, 1, "one content action to press: 查看能力");

  const chosen = access("runtime:codex", [entry("notes.tidy", "ungranted"), entry("notes.read", "enabled"), entry("notes.sync", "disabled"), entry("notes.gone", "unavailable", "服务未连接")]);
  assert.equal((chosen.match(/class="mw-settings-section__rows"/g) ?? []).length, 2, "the scope card, then the capabilities card");
  assert.match(chosen, /data-mcp-scope-pending[^>]*hidden/, "the scope notice is part of the third row and stays hidden until the scope changes");
  assert.equal((chosen.match(/data-grant-row=/g) ?? []).length, 4);
  assert.equal((chosen.match(/<details class="mw-object-row__fold"/g) ?? []).length, 4, "a capability is one object row; its provider and permissions open in place");
  assert.doesNotMatch(chosen, /<summary[^>]*>(?:(?!<\/summary>)[\s\S])*<button/, "授权 and 撤销 sit beside the row's summary, not inside it");
  assert.match(chosen, /<strong>&lt;notes\.tidy&gt;<\/strong>/, "a declared title is text");
  assert.match(chosen, /data-tone="success" data-status="enabled" data-mw-state="ready"/, "the platform state is on the row's state, where its ring is drawn");
  assert.match(chosen, /data-tone="neutral" data-status="disabled" data-mw-state="disabled"/);
  assert.match(chosen, /暂不可用 · 服务未连接/, "why a capability cannot be used is said on its row");
  assert.doesNotMatch(chosen, /<button[^>]*\sdisabled/, "POLISH-32: a capability that cannot be granted has no button rather than a grey one");
  const gone = chosen.slice(chosen.indexOf("notes.gone"));
  assert.doesNotMatch(gone.slice(0, gone.indexOf("</article>")), /data-mcp-grant/);
});

// specs/screen-polish/p5-settings.md「收齐的标准」: the same row is written one way. The SDK's field.ts is the only
// place that writes a settings section, a setting row or an object row; the two older rows are gone with their styles.
test("only the SDK writes a settings section, a setting row or an object row, and the older rows are gone (POLISH-29)", () => {
  const sdk = "packages/plugin-sdk/src/ui/field.ts";
  const files = execFileSync("git", ["ls-files", "--", "apps", "plugins", "packages", "horizontal"], { encoding: "utf8" }).split("\n")
    .filter(file => /\/src\/.*\.(ts|tsx)$/.test(file) && file !== sdk && existsSync(file));
  assert.ok(files.length > 500, "the scan reads the product's sources");
  const PARTS = new Set(["mw-setting-row", "mw-setting-row__control", "mw-settings-section", "mw-settings-section__head", "mw-settings-section__rows", "mw-object-row", "mw-object-row__head"]);
  const written: string[] = [], older: string[] = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    // In markup: a class attribute naming one of the parts. In a program: the part's name as a string of its own, as a
    // class given to a new element (a selector starts with a dot and a modifier goes on after the name, so neither matches).
    for (const [, value] of text.matchAll(/class=\\?"([^"]*)"/g)) if (value!.split(/\s+/).some(name => PARTS.has(name))) written.push(`${file}: class="${value}"`);
    for (const [found] of text.matchAll(/["'`]mw-(?:setting-row(?:__control)?|settings-section(?:__head|__rows)?|object-row(?:__head)?)["'` ]/g)) written.push(`${file}: ${found}`);
    if (/SETTING_ROW_STYLES|settings-setting-row|\.mw-setting[ ,{>.:]|["'` ]mw-settings?["'` ]/.test(text)) older.push(file);
  }
  assert.deepEqual(written, [], "a page calls renderSettingsSection, renderSettingRow or renderObjectRow; it does not write their markup");
  assert.deepEqual(older, [], "the workbench's settingRow (.settings-setting-row) and the design system's SETTING_ROW_STYLES (.mw-setting) are gone");
  assert.equal(existsSync("apps/workbench/src/settings-row.ts"), false);
});
