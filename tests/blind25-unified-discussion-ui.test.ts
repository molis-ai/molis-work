import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { installHostUiText, runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { renderAssistantDock } from "../apps/workbench/dist/assistant-dock.js";
import { DISCUSSION_UNIFIED_CLIENT_SCRIPT, DISCUSSION_UNIFIED_STYLES, sortDiscussionTopics } from "../apps/workbench/dist/discussion-unified.js";
import { renderSidePanel } from "../apps/workbench/dist/side-panel.js";
import { workbenchClientSource } from "@molis-ai/molis-work-app-workbench";
import { escapeHtml, icon, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { runInNewContext } from "node:vm";
import { AUTHORIZATION_SETTINGS_CLIENT } from "../apps/workbench/dist/settings-authorizations.js";

test("BLIND-25: unified bottom conversation, info-rail topic switcher, right-rail View E docking, quiet mist-blue unread, amber primary yield, and zero im-ui imports", () => {
  installHostUiText();
  const primitives = { readText: (k: string) => t.text(k), escapeHtml, icon };

  // 1. Bottom unified conversation & info rail across all 3 locales (no top tab row for discussion).
  for (const locale of ["zh", "en", "ja"] as const) {
    const dock = runWithLocale(locale, () => renderAssistantDock(primitives));
    assert.match(dock, /data-discussion-bottom/, `${locale}: bottom discussion stream mounted`);
    assert.match(dock, /data-discussion-side/, `${locale}: info-rail topic switcher mounted`);
    assert.match(dock, /data-discussion-dock-right/, `${locale}: More menu includes dock-to-right action`);
    assert.match(dock, /data-discussion-jump-source/, `${locale}: jump-to-source action present`);
    assert.match(dock, /data-discussion-invite/, `${locale}: invite action present`);
    assert.match(dock, /data-discussion-search/, `${locale}: discussion search present`);
    // 决定 91: no field of the discussion cuts what the person types or pastes; a long one is the save's to refuse, visibly.
    assert.doesNotMatch(dock, /maxlength/i, `${locale}: no length cap on the discussion's fields`);

    // 2. Right-rail docked View E renders native DOM (no legacy /im iframe, no assistant- classes).
    const side = runWithLocale(locale, () => renderSidePanel(primitives, [], { projectTools: true, tasks: true }));
    assert.match(side, /data-side-body="discussion"[\s\S]*data-discussion-dock/, `${locale}: right rail renders native discussion dock`);
    assert.match(side, /data-discussion-return-bottom/, `${locale}: right rail offers return-to-bottom control`);
    assert.match(side, /data-discussion-dock-send/, `${locale}: right rail has compact discussion send button`);
    assert.doesNotMatch(side, /data-side-body="discussion"[^>]*>[\s\S]*?<iframe/, `${locale}: no legacy /im iframe inside side panel`);
    assert.doesNotMatch(side, /assistant-/, `${locale}: side panel stays free of assistant- classes`);
    assert.doesNotMatch(side, /maxlength/i, `${locale}: no length cap on the docked discussion's fields`);
    const searchFailed = runWithLocale(locale, () => t.text("workbench.discussion.object-search-failed"));
    assert.ok(searchFailed && searchFailed !== "workbench.discussion.object-search-failed", `${locale}: object-search-failed localized`);
  }

  assert.match(DISCUSSION_UNIFIED_CLIENT_SCRIPT, /imObjectSearchError/, "non-abort object search failure renders inline error instead of silent catch");
  assert.match(DISCUSSION_UNIFIED_CLIENT_SCRIPT, /imObjectSearchRetry/, "non-abort object search failure renders inline retry control");
  assert.match(DISCUSSION_UNIFIED_CLIENT_SCRIPT, /molis-work:draft-flush/, "discussion drafts participate in molis-work:draft-flush (#102)");
  assert.match(DISCUSSION_UNIFIED_CLIENT_SCRIPT, /pagehide[\s\S]*beforeunload/, "discussion closes SSE EventSource on unload");
  assert.match(DISCUSSION_UNIFIED_CLIENT_SCRIPT, /state\.projectId && state\.projectId !== pid[\s\S]*closeEvents\(\)/, "discussion closes old EventSource on project switch");
  assert.match(DISCUSSION_UNIFIED_CLIENT_SCRIPT, /data-discussion-dock-status/, "discussion surfaces API errors in dock status");
  assert.match(DISCUSSION_UNIFIED_CLIENT_SCRIPT, /data-discussion-status/, "discussion surfaces API errors in bottom stream status");
  assert.match(DISCUSSION_UNIFIED_CLIENT_SCRIPT, /Boolean\(state\.error\)/, "empty state stays hidden while surfacing an API error");

  // 3. Topic sorting: unread-first, then most recent updated_at desc.
  const sorted = sortDiscussionTopics([
    { id: "t-old-read", title: "Old read", updated_at: "2026-12-01T10:00:00Z" },
    { id: "t-new-read", title: "New read", updated_at: "2026-12-06T10:00:00Z" },
    { id: "t-old-unread", title: "Old unread", updated_at: "2026-12-02T10:00:00Z" },
    { id: "t-new-unread", title: "New unread", updated_at: "2026-12-05T10:00:00Z" },
  ], { "t-old-unread": true, "t-new-unread": true });
  assert.deepEqual(sorted.map((item) => item.id), ["t-new-unread", "t-old-unread", "t-new-read", "t-old-read"]);

  // 4. Quiet mist-blue unread styling (var(--accent)), zero amber for discussion unread, zero system notifications.
  assert.match(DISCUSSION_UNIFIED_STYLES, /\.mw-disc-unread-dot\{[^}]*background:var\(--accent\)/);
  assert.doesNotMatch(DISCUSSION_UNIFIED_STYLES, /var\(--amber\)|var\(--warn\)/, "discussion styles never use amber");
  assert.doesNotMatch(DISCUSSION_UNIFIED_CLIENT_SCRIPT, /\bnew Notification\b/, "zero OS notifications for discussion");

  // 5. Amber pending approval card retains sole mw-btn--primary over discussion Send.
  assert.match(DISCUSSION_UNIFIED_CLIENT_SCRIPT, /hasAmberPrimary/);
  assert.match(DISCUSSION_UNIFIED_CLIENT_SCRIPT, /primaryYielded/);

  // 6. Send-to selector integrates Project Discussion group, hides Assistant controls in discussion mode, and keeps per-topic drafts.
  const assistantScript = workbenchClientSource();
  assert.match(assistantScript, /discussionSendToGroup/);
  assert.match(assistantScript, /data-discussion-unread-count|discussionUnreadCount/);
  assert.match(assistantScript, /if \(discussionMode\) return \[\]/, "Assistant-only controls hidden while sending to discussion");
  assert.match(assistantScript, /molis:discussion-return-bottom/);

  // 7. Zero @molis-ai/molis-work-im-ui imports anywhere in apps/workbench/src/.
  const wbFiles = execFileSync("git", ["ls-files", "--", "apps/workbench/src"], { encoding: "utf8" }).trim().split("\n").filter((file) => Boolean(file) && existsSync(file));
  const imUiImports = wbFiles.filter((file) => /@molis-ai\/molis-work-im-ui/.test(readFileSync(file, "utf8")));
  assert.deepEqual(imUiImports, [], "no workbench source file imports @molis-ai/molis-work-im-ui");
});

// 决定 91: a topic started from a message gets the name the person writes for it; the message is linked by its id, whole, and never cut
// into the topic's title. The shipped `onTopic` runs on a small port.
test("a topic started from a message takes the name the person writes and links the message, however long", async () => {
  const from = DISCUSSION_UNIFIED_CLIENT_SCRIPT.indexOf("    const onTopic = async (msg) => {"), to = DISCUSSION_UNIFIED_CLIENT_SCRIPT.indexOf("    const onShare = ", from);
  assert.ok(from > 0 && to > from, "the discussion script still starts topics from a message in onTopic");
  const start = async (typed: string | null, body: string) => {
    const asked: Array<{ path: string; body: Record<string, unknown> }> = [];
    const onTopic = new Function("state", "say", "imApi", "refreshRoom", "selectTarget", "setError", "errorText", "crypto", "globalThis",
      `${DISCUSSION_UNIFIED_CLIENT_SCRIPT.slice(from, to)}\nreturn onTopic;`)(
      { room: { id: "room-1" } }, (key: string) => key, async (path: string, sent: Record<string, unknown>) => { asked.push({ path, body: sent }); return { thread: { id: "t-1" } }; },
      async () => undefined, async () => undefined, () => undefined, String, { randomUUID: () => "c-1" },
      { molisWorkPagePrompt: async () => typed }) as (msg: unknown) => Promise<void>;
    await onTopic({ id: "m-1", body });
    return asked;
  };
  const long = "第一句话。" + "很长的一段原话".repeat(5000);
  assert.deepEqual(await start("  预算讨论  ", long), [{ path: "/rooms/room-1/threads", body: { client_id: "c-1", title: "预算讨论", source_message_id: "m-1" } }],
    "the title is what the person wrote; the message goes by its id, so nothing of it is cut");
  assert.deepEqual(await start(null, long), [], "cancelled: no topic is made");
  assert.deepEqual(await start("   ", long), [], "an empty name makes no topic");
});

/** A minimal stand-in for the few DOM members the authorization page's script touches; every part it asks for exists. */
class FakeNode {
  hidden = false; disabled = false; checked = false; open = false; isConnected = true;
  value = ""; textContent = ""; innerHTML = ""; className = "";
  dataset: Record<string, string> = {};
  options: FakeNode[] = [];
  classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  private readonly listeners = new Map<string, Array<(event: unknown) => void>>();
  private readonly parts = new Map<string, FakeNode>();
  constructor(props: Partial<FakeNode> = {}, private readonly selector?: string) { Object.assign(this, props); }
  matches(query: string) { return query === this.selector; }
  querySelector(query: string) {
    if (!this.parts.has(query)) this.parts.set(query, new FakeNode());
    return this.parts.get(query)!;
  }
  querySelectorAll() { return []; }
  addEventListener(type: string, listener: (event: unknown) => void) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]); }
  dispatch(type: string) { for (const listener of this.listeners.get(type) ?? []) listener({ type, target: this, preventDefault() {} }); }
  setAttribute() {} removeAttribute() {} getAttribute() { return null; }
  append() {} prepend() {} replaceChildren() {} remove() {}
  add(option: FakeNode) { this.options.push(option); }
}

const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise(resolve => setImmediate(resolve)); };

/** Runs the shipped authorization page script on a fake page for one project whose rule save answers with `save`. */
async function openAuthorizationRules(save: (body: { requires_person?: boolean }) => Promise<unknown>) {
  const root = new FakeNode({}, "[data-authorization-settings]");
  const project = root.querySelector("[data-authorization-project]");
  project.value = "proj-alpha";
  project.options = [new FakeNode({ value: "proj-alpha", textContent: "Alpha" })];
  const saved = { project_default_requires_person: true, rules: [] };
  const molisWorkRequest = Object.assign(async (path: string, options?: { method?: string; body?: { requires_person?: boolean } }) => {
    if (path.startsWith("/api/settings/authorizations/project-rules")) return options?.method === "POST" ? save(options.body ?? {}) : saved;
    if (path === "/api/host/directory-grants") return { grants: [] };
    return { entries: [], owners: [], clients: [] };
  }, { show: (node: FakeNode, failure: unknown) => { node.textContent = failure instanceof Error ? failure.message : String(failure); } });
  const page: Record<string, unknown> = {
    document: { createElement: () => new FakeNode(), createTextNode: () => new FakeNode(), querySelector: () => null },
    window: new FakeNode(),
    Option: class extends FakeNode { constructor(textContent: string, value: string) { super({ textContent, value }); } },
    CustomEvent: class { constructor(readonly type: string) {} },
    URLSearchParams,
    t: { text: (key: string) => key },
    molisWorkRequest,
  };
  runInNewContext(AUTHORIZATION_SETTINGS_CLIENT, page);
  (page.molisWorkBindAuthorizationSettings as (container: FakeNode) => void)(root);
  await settle();
  return { ruleSwitch: root.querySelector("[data-authorization-default-switch]"), ruleError: root.querySelector("[data-authorization-rule-error]") };
}

test("the project's ask-me-first switch returns to its saved position when saving fails, and keeps the new one when saving works", async () => {
  const failing = await openAuthorizationRules(async () => { throw new Error("save refused"); });
  assert.equal(failing.ruleSwitch.checked, true, "the page opens on the saved rule");
  failing.ruleSwitch.checked = false;
  failing.ruleSwitch.dispatch("change");
  await settle();
  assert.equal(failing.ruleSwitch.checked, true, "a failed save puts the switch back where it was saved");
  assert.equal(failing.ruleError.hidden, false, "the failure is shown");
  assert.equal(failing.ruleSwitch.disabled, false);

  // Looks alike but is not a failure: a save that works keeps the person's choice.
  const working = await openAuthorizationRules(async body => ({ project_default_requires_person: body.requires_person === true, rules: [] }));
  working.ruleSwitch.checked = false;
  working.ruleSwitch.dispatch("change");
  await settle();
  assert.equal(working.ruleSwitch.checked, false, "a saved change stays");
  assert.equal(working.ruleError.hidden, true, "nothing failed");
});
