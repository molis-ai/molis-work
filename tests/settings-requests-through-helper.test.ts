import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { UiRequestInit } from "@molis-ai/molis-work-contracts/platform/ui";
import { createMemoryApi } from "../apps/workbench/src/browser/settings/memory/api.js";

// W3-10-1b: the Settings group (and the five programs that moved with it for the page budget) is the first part of the Workbench to send every
// request through the page's one request helper (`molisWorkRequest`, ui-host). What these programs may no longer carry is a request of their
// own: a `fetch(` call, the control headers by hand, or `cache: "no-store"` (the helper sends every request that way).
//
// Check the original TypeScript modules and any remaining template programs so rarely used branches are included.

const SOURCES = "../apps/workbench/src/";
const PROGRAMS: ReadonlyArray<readonly [string, string]> = [
  ["settings-prompts", "browser/settings/prompts.ts"],
  ["settings-assistant entry", "browser/settings/assistant/entry.ts"],
  ["settings-assistant preferences", "browser/settings/assistant/preferences.ts"],
  ["settings-assistant rows", "browser/settings/assistant/rows.ts"],
  ["settings-assistant computer", "browser/settings/assistant/computer.ts"],
  ["settings-assistant rules", "browser/settings/assistant/rules.ts"],
  ["settings-agent-diagnostics", "browser/settings/diagnostics.ts"],
  ["settings-models", "browser/settings/models/entry.ts"],
  ["settings-models fallback", "browser/settings/models/fallback.ts"],
  ["settings-web-service", "browser/settings/web-service.ts"],
  ["settings-reread", "browser/settings/reread.ts"],
  ["connectors-settings", "browser/settings/connectors/page.ts"],
  ["home-model-settings", "browser/settings/home-model.ts"],
  ["mcp-access", "browser/settings/mcp-access.ts"],
  ["settings runtime plan", "browser/settings/runtime.ts"],
  ["project guidance", "browser/settings/project/guidance.ts"],
  ["plugin enable", "browser/settings/plugins/enable.ts"],
  ["plugin settings submission", "browser/plugin-frame/setting-parent.ts"],
  ["project-settings entry", "browser/settings/project/entry.ts"],
  ["project-settings identity", "browser/settings/project/identity.ts"],
  ["project-settings delete", "browser/settings/project/delete.ts"],
  ["discussion-unified", "browser/side-tools/discussion/model.ts"],
  ["discussion connection", "browser/side-tools/discussion/room.ts"],
  // The programs the budget needed moved too (the helper is bytes in the same file): the panel's browser and files, the settings directory, and
  // the two that poll in the background.
  ["side-panel-browser", "browser/side-tools/browser/entry.ts"],
  ["browser approvals", "browser/side-tools/browser/reviews.ts"],
  ["browser sites", "browser/side-tools/browser/sites.ts"],
  ["side-panel-files", "browser/side-tools/files/entry.ts"],
  ["knowledge card", "browser/side-tools/files/card.ts"],
  ["settings-directory", "browser/shell/settings-directory.ts"],
  ["attention", "browser/shell/attention.ts"],
];

const read = (file: string): string => readFileSync(new URL(SOURCES + file, import.meta.url), "utf8");
const ownRequest = (source: string) => /(?<![.\w])fetch\(/.test(source);
const ownHeaders = (source: string) => /molisWorkControlHeaders|x-molis-work-control-token|x-molis-work-idempotency-key|molis-work-page-session/.test(source);
const ownCaching = (source: string) => /cache:\s*["']no-store["']/.test(source);

test("memory settings delegates reads, writes and retries to the page helper without adding headers or caching", async () => {
  const calls: { url: string; init?: UiRequestInit }[] = [];
  const failure = new Error("host unavailable");
  const api = createMemoryApi(async (url, init) => { calls.push({ url, init }); throw failure; }, "a/b");
  const { signal } = new AbortController();
  const body = { operation_id: "decision", action: "update", memory_id: "id", expected_version: 4, text: "edited" };
  const command = { id: body.operation_id, path: "/change", body: JSON.stringify(body), removal: false, title: "" } as const;
  await assert.rejects(api.overview("project", signal), failure);
  await assert.rejects(api.send(command), failure);
  await assert.rejects(api.send(command), failure);
  assert.deepEqual(calls, [
    { url: "/projects/a%2Fb/api/memory/overview?scope=project", init: { signal } },
    { url: "/projects/a%2Fb/api/memory/change", init: { body } },
    { url: "/projects/a%2Fb/api/memory/change", init: { body } },
  ]);
});

for (const [name, file] of PROGRAMS) {
  test(`${name} sends its requests through the page's request helper and carries no request machinery of its own`, () => {
    const source = read(file);
    assert.ok(source.includes("molisWorkRequest"), "it asks the helper");
    assert.equal(ownRequest(source), false, "no fetch( of its own");
    assert.equal(ownHeaders(source), false, "no control headers by hand: the helper adds the token and the one-time key, and only for this origin");
    assert.equal(ownCaching(source), false, 'no cache: "no-store": the helper sends every request that way');
  });
}

// The settings form submits to its parent frame, notifications open the market and the side panel delegates to the discussion client.
for (const [name, file] of [
  ["plugin settings form", "browser/settings/editor.ts"],
  ["plugin-notifications", "browser/shell/plugin-notifications.ts"],
  ["side-panel", "side-panel.ts"],
] as const) {
  test(`${name} sends no request of its own`, () => {
    const source = read(file);
    assert.equal(source.includes("molisWorkRequest"), false, "no request through the helper either");
    assert.equal(ownRequest(source), false, "no fetch( of its own");
    assert.equal(ownHeaders(source), false, "no control headers by hand");
    assert.equal(ownCaching(source), false, 'no cache: "no-store"');
  });
}

test("the check sees a request of a program's own, however it is spelled", () => {
  assert.equal(ownRequest('const r = await fetch("/api/x")'), true);
  assert.equal(ownRequest("return fetch(url).then(read)"), true);
  assert.equal(ownRequest("await molisWorkRequest('/api/x')"), false);
  assert.equal(ownRequest("scope.fetch(url)"), false, "a method named fetch is the lifecycle's, which is not this check's business");
  assert.equal(ownHeaders("headers: molisWorkControlHeaders()"), true);
  assert.equal(ownHeaders("'x-molis-work-idempotency-key': crypto.randomUUID()"), true);
  assert.equal(ownCaching("fetch(u, { cache: 'no-store' })"), true);
});
