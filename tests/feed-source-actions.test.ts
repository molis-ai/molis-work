import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { seedDemoBoard } from "@molis-ai/molis-work-app-local-host";
import { FEED_ACTION_PERMISSIONS, feedSourceActions as s } from "@molis-ai/molis-work-plugin-feed";
import { FEED_API, feedTestRoutes } from "./fixtures/feed-http.js";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { MolisWorkLocalHost, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";

const PROJECT = "project-feed-sources";

test("Feed sources are managed through registered actions; the Feed page route forwards and keeps its answers", { timeout: 120_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "feed-source-actions-"));
  const dbPath = join(home, "project.db");
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  seedDemoBoard(dbPath, PROJECT);
  const reference = molisWorkHostProjectReference({ databasePath: dbPath, projectId: PROJECT });
  const caller: ActionCallContext = { actor_id: "web-user", project_id: PROJECT, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: FEED_ACTION_PERMISSIONS };
  const client = host.actionClient(reference);
  const actions = bindActionClient(client, () => caller);
  try {
    const first = await actions.invoke(s.register, { kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "twitter-ai-observation" }, name: "研究库" });
    assert.equal(first.registered, true);
    const again = await actions.invoke(s.register, { kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "twitter-ai-observation" } });
    assert.equal(again.registered, false);
    assert.equal(again.source.source_id, first.source.source_id);
    await assert.rejects(actions.invoke(s.register, { kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library" } }), { code: "host.source.configuration" });
    const id = first.source.source_id;

    assert.equal((await actions.invoke(s.update, { source_id: id, name: "改名后的研究库" })).source.name, "改名后的研究库");
    // What the person typed is kept as typed (decision 91): a long name, description and scope whole, a GitHub address beside the `owner/name`
    // parsed from it, and a web query with its own blanks.
    const longName = "名".repeat(3000) + "😀".repeat(20) + "\n第二行", longText = "说明  " + "尾".repeat(10_000) + "\n😀";
    const renamed = (await actions.invoke(s.update, { source_id: id, name: `  ${longName}  `, description: longText, scope: longText })).source as unknown as { name: string; description: string; config: { input: Record<string, string>; values: Record<string, string>; [key: string]: unknown } };
    assert.ok(renamed.name === longName && renamed.description === longText && renamed.config.scope === longText, "name, description and scope are stored whole");
    const typedAddress = "https://github.com/molis-ai/research-notes/";
    const addressed = (await actions.invoke(s.register, { kind: "configured", integration_id: "research-library", values: { repository: typedAddress, research_source: "notes" } })).source as unknown as { config: { input: Record<string, string>; values: Record<string, string>; [key: string]: unknown } };
    assert.deepEqual([addressed.config.input.repository, addressed.config.values.repository], [typedAddress, "molis-ai/research-notes"]);
    const query = "AI   agent\n news 😀 ".repeat(40) + "最后";
    const queried = (await actions.invoke(s.register, { kind: "web_query", query: `  ${query}  ` })).source as unknown as { name: string; config: { input: Record<string, string>; values: Record<string, string>; [key: string]: unknown } };
    assert.deepEqual([queried.config.query, queried.name], [query, `网页查询：${query}`]);
    const typedFeed = "https://EXAMPLE.com/typed-feed.xml";
    const custom = (await actions.invoke(s.register, { kind: "configured", integration_id: "custom-rss", values: { feed_url: `  ${typedFeed}  ` } })).source as unknown as { source_id: string; config: { input: Record<string, string>; values: Record<string, string>; [key: string]: unknown } };
    assert.equal(custom.config.input.feed_url, typedFeed, "the address is kept as typed");
    assert.ok(typeof custom.config.values.feed_url === "string" && custom.config.values.feed_url, "beside the normalized address the pull uses");
    const retyped = (await actions.invoke(s.update, { source_id: custom.source_id, values: { feed_url: " https://EXAMPLE.com/retyped-feed.xml " } })).source as unknown as { config: { input: Record<string, string>; values: Record<string, string>; [key: string]: unknown } };
    assert.equal(retyped.config.input.feed_url, "https://EXAMPLE.com/retyped-feed.xml");
    const scheduled = (await actions.invoke(s.schedule, { source_id: id, mode: "interval", enabled: true, interval_minutes: 1 })).source as unknown as { schedule: { mode: string; interval_minutes?: number } };
    assert.deepEqual([scheduled.schedule.mode, scheduled.schedule.interval_minutes], ["interval", 1]);
    await assert.rejects(actions.invoke(s.schedule, { source_id: id, mode: "interval" } as never), { code: "actions.input_invalid" });
    // P1-05 ②: huge interval_minutes (e.g. 1e12) is rejected cleanly by the L5/R8 JS Date upper bound (never uncaught 500 RangeError or poisoned persistence).
    await assert.rejects(actions.invoke(s.schedule, { source_id: id, mode: "interval", enabled: true, interval_minutes: 1e12 }), { code: "actions.input_invalid" });
    await assert.rejects(actions.invoke(s.schedule, { source_id: id, mode: "interval", enabled: false, interval_minutes: 52_560_001 }), { code: "actions.input_invalid" });
    const paused = (await actions.invoke(s.enabled, { source_id: id, enabled: false })).source as unknown as { enabled: boolean; schedule: { mode: string; interval_minutes?: number } };
    assert.equal(paused.schedule.interval_minutes, 1, "the refused values were never persisted: the last accepted schedule stands");
    assert.equal(paused.enabled, false);
    await assert.rejects(actions.invoke(s.disconnect, { source_id: id }), { code: "feed.source_invalid_state" });

    // Removing an account's credentials stays with the person at this computer; other management is open to granted clients.
    const external = (await client.discover({ ...caller, actor_id: "client-x", audience: "mcp" })).filter(row => row.capability_id.startsWith("feed.sources."));
    assert.ok(!external.some(row => row.capability_id === s.disconnect.capability_id));
    assert.ok(external.some(row => row.capability_id === s.register.capability_id));

    const table = feedTestRoutes(actions);
    const call = (method: "POST" | "PATCH" | "PUT" | "DELETE", pathname: string, body: Record<string, unknown>) =>
      table.handle({ method, pathname, query: new URLSearchParams(), body }).catch(actionErrorResponse);
    for (const body of [
      { kind: "web_query" },
      { kind: "web_query", query: "notes", values: {} },
      { kind: "configured", values: {} },
      { kind: "configured", integration_id: "research-library" },
    ]) {
      const invalid = await call("POST", `${FEED_API}/sources`, body);
      assert.deepEqual([invalid?.status, (invalid?.body as { code: string }).code], [400, "actions.input_invalid"]);
    }
    const created = await call("POST", `${FEED_API}/sources`, { kind: "configured", integration_id: "custom-rss", values: { feed_url: "https://example.com/feed.xml" }, name: "示例", ignored: "extra field" });
    assert.equal(created?.status, 201);
    const createdId = (created?.body as { source: { source_id: string } }).source.source_id;
    assert.equal((await call("POST", `${FEED_API}/sources`, { kind: "configured", integration_id: "custom-rss", values: { feed_url: "https://example.com/feed.xml" } }))?.status, 200);
    assert.equal((await call("POST", `${FEED_API}/sources`, { kind: "configured", integration_id: "custom-rss", values: {} }))?.status, 400);
    const badSchedule = await call("PUT", `${FEED_API}/sources/${createdId}/schedule`, { mode: "interval" });
    assert.deepEqual([badSchedule?.status, (badSchedule?.body as { code: string }).code], [400, "actions.input_invalid"], "an interval needs its minutes");
    assert.equal((await call("POST", `${FEED_API}/sources/${createdId}/pause`, {}))?.status, 200);
    const unknownAction = await call("POST", `${FEED_API}/sources/${createdId}/explode`, {});
    assert.deepEqual([unknownAction?.status, (unknownAction?.body as { code: string }).code], [400, "feed.request_invalid"], "a source action the route does not declare is refused, not run as a sync");
    const undecided = await call("DELETE", `${FEED_API}/sources/${createdId}`, {});
    assert.deepEqual([undecided?.status, (undecided?.body as { code: string }).code], [400, "feed.request_invalid"], "a delete must say what happens to local history");
    const deleted = await call("DELETE", `${FEED_API}/sources/${createdId}`, { history_decision: "retain_history" });
    assert.equal(deleted?.status, 200);
    assert.equal((deleted?.body as { history_decision: string }).history_decision, "retain_history");
    const absent = await call("PATCH", `${FEED_API}/sources/missing`, { name: "x" });
    assert.deepEqual([absent?.status, (absent?.body as { code: string }).code], [404, "feed.source_not_found"]);
  } finally {
    await host.close();
    rmSync(home, { recursive: true, force: true });
  }
});
