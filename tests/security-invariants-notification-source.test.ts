import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { directEligible } from "../apps/local-host/dist/assistant/assistant-round-actions.js";
import { notificationActions, notificationsProvider } from "../apps/local-host/dist/notifications/http.js";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { QUIET_ACTIONS } from "../apps/local-host/dist/notifications/quiet.js";
import { homeProbe } from "./fixtures/home-runtime.js";
import { servePartition } from "./fixtures/partition-plugin-fixture-b.js";

// S-notification-source: the list, the levels and the quiet times are the person's own page's. A plugin page is refused before anything is
// read or written; the page's own request goes through, so the refusal is about who asks.
test("S-notification-source a plugin page reads no notification and changes neither a level, a quiet time nor what was seen", async t => {
  const probe = homeProbe("nosy", undefined, "project"), h = await servePartition(t, [probe.definition]);
  await h.grant(probe);
  const opened = await h.request("/api/host/plugin-pages", { method: "POST", body: { plugin_id: probe.id } });
  assert.equal(opened.status, 200, await opened.clone().text());
  const { page_id } = await opened.json(), headers = { "x-molis-plugin-page": page_id };
  withPersonNotices(h.home, true, notices => { notices.raise("done", null, { text: { literal: "Private" } }, "one"); });
  const kept = () => withPersonNotices(h.home, false, ({ all }) => ({ rows: all.current().map(row => [row.notification_id, row.state]), choices: all.choices(), quiet: all.quietRules().length }))!;
  const before = kept(), id = String(before.rows[0]![0]), until = new Date(Date.now() + 3_600_000).toISOString();
  const levels = [{ owner_id: "system.platform", channel_id: "done", level: "off" }];

  const read = await h.homeRequest("/api/notifications", { headers });
  assert.equal(read.status, 403);
  assert.doesNotMatch(await read.text(), /Private/);
  const system = await h.homeRequest("/api/notifications/system", { headers });
  assert.equal(system.status, 403, "nor what the system shows of them");
  assert.doesNotMatch(await system.text(), /Private|standing/);
  for (const body of [{ levels }, { quiet: { kind: "pause", until } }, { state: "removed", notification_id: id }, { until, notification_id: id }, { banners: [id] }]) {
    const refused = await h.homeRequest("/api/notifications", { method: "POST", body, headers });
    assert.deepEqual([refused.status, (await refused.json()).code], [403, "actions.forbidden"], JSON.stringify(body));
  }
  assert.deepEqual(kept(), before, "nothing was written");
  assert.equal((await h.request("/api/attention", { headers })).status, 403);
  // In a plugin page's name, as the outer document sends for one of its cards, is no better.
  const named = { "x-molis-context-page": page_id };
  assert.equal((await h.homeRequest("/api/notifications", { headers: named })).status, 403);
  assert.equal((await h.homeRequest("/api/notifications", { method: "POST", body: { levels }, headers: named })).status, 403);
  assert.deepEqual(kept(), before);

  assert.equal((await h.homeRequest("/api/notifications", { method: "POST", body: { levels } })).status, 200);
  assert.deepEqual(kept().choices, levels, "the person's own page does it");
});

test("S-notification-source a quiet time the Assistant adds or takes away waits for the person's confirmation each time", async () => {
  const offered = Object.values(QUIET_ACTIONS).filter(({ operation }) => operation === "command").map(definition => ({ ...definition, provider: { provider_id: definition.provider_id }, availability: { available: true } }) as unknown as ActionView);
  assert.deepEqual(offered.map(view => view.capability_id).sort(), ["notifications.quiet.add", "notifications.quiet.remove"]);
  // What the Assistant's round does without asking is only what says how it is undone; neither of these does.
  for (const view of offered) assert.equal(directEligible(view, offered, new Set()), false, view.capability_id);
});

test("S-notification-source no Agent, plugin or outside client finds or calls what sets a level or what was seen", async t => {
  const home = mkdtempSync(join(tmpdir(), "notification-source-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const actions = new ActionService();
  actions.registerProvider(notificationsProvider(home, async () => ["home"]));
  const caller = (audience: "agent" | "plugin" | "mcp") => ({ actor_id: "web-user", project_id: null, audience, principal: { kind: "assistant" as const }, permissions: ["notifications:write"] });
  // The quiet times are found by the Assistant; a plugin is refused them by the permission service (`security-invariants-plugin-callers`).
  const own = new Set(Object.values(notificationActions).map(({ definition }) => definition.capability_id));
  for (const audience of ["agent", "plugin", "mcp"] as const) assert.deepEqual(actions.discover(caller(audience)).filter(view => own.has(view.capability_id)), [], audience);
  for (const audience of ["agent", "plugin", "mcp"] as const) for (const { definition } of Object.values(notificationActions))
    await assert.rejects(actions.invoke(caller(audience), definition as never, { levels: [{ owner_id: "system.platform", channel_id: "confirm", level: "off" }] } as never), { code: "actions.forbidden" }, `${audience} ${definition.capability_id}`);
  assert.deepEqual(withPersonNotices(home, true, ({ all }) => all.choices()), []);
});
