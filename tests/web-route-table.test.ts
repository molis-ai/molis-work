import { pageText } from "./fixtures/page-text.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { recordProjectEnabledConsentAtHome } from "@molis-ai/molis-work-app-local-host/testing";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";

// specs/archive/repository-anti-corruption W5-07: handleMolisWorkWebRequest became an ordered route table. What the table must keep is which
// handler answers each address, in the same order, and what falls through to the 404s. This asks the public web server (the same
// local control guard in front) a fixed list of requests and pins what comes back: status, content type, redirect, and the JSON
// error code and words (or their dictionary key), the top-level keys, or an HTML page's title. The snapshot was written on main before the refactor
// (MOLIS_WORK_UPDATE_ROUTE_SNAPSHOT=1) and the refactor passes it unchanged.

const SNAPSHOT = fileURLToPath(new URL("./fixtures/web-route-table.snapshot.json", import.meta.url));

type Probe = { method: "GET" | "POST"; path: string; body?: unknown; html?: boolean; bare?: boolean; refusalOwner?: string };

/** Addresses outside any project: before the request is resolved, then the Home's own pages and APIs. */
const HOME_PROBES: Probe[] = [
  { method: "GET", path: "/", html: true },
  { method: "GET", path: "/onboarding", html: true },
  { method: "GET", path: "/health" },
  { method: "GET", path: "/api" },
  { method: "GET", path: "/api/no-such-route" },
  { method: "GET", path: "/no-such-page", html: true },
  { method: "GET", path: `/plugins/${builtinPluginUuid("todo")}`, html: true },
  { method: "GET", path: "/plugins/no-such-plugin", html: true },
  { method: "GET", path: `/api/plugins/${builtinPluginUuid("todo")}/no-such-operation` },
  { method: "GET", path: "/api/plugins/no-such-plugin/x" },
  { method: "GET", path: "/functions", html: true },
  { method: "GET", path: "/settings", html: true },
  { method: "GET", path: "/settings/connections", html: true },
  { method: "GET", path: "/settings/models", html: true },
  { method: "GET", path: "/__ui/catalog", html: true },
  { method: "GET", path: "/api/agent-definitions/" },
  { method: "GET", path: "/api/agent-definitions/no-such-definition" },
  { method: "GET", path: "/api/agent-definitions/prompts" },
  { method: "GET", path: "/api/memory/" },
  { method: "GET", path: "/api/memory/overview" },
  { method: "GET", path: "/api/memory/items" },
  { method: "GET", path: "/api/assistant/" },
  { method: "GET", path: "/api/assistant/works" },
  { method: "GET", path: "/api/attention" },
  { method: "GET", path: "/api/side/files/sources" },
  { method: "GET", path: "/api/side/files/raw" },
  { method: "GET", path: "/api/agent/reviews" },
  { method: "POST", path: "/api/agent/reviews/decide", body: {} },
  { method: "GET", path: "/api/projects" },
  { method: "GET", path: "/api/search/status" },
  // The unified input's sources and draft sweep (specs/unified-input-voice §3.3/§3.4), the skill and kit pages, and the person's
  // own status: the answers are pinned by their keys (or error code), so a moved handler shows up here.
  { method: "POST", path: "/api/composer/sources", body: { layer: "ai" } },
  { method: "POST", path: "/api/composer/pick", body: {} },
  { method: "POST", path: "/api/composer/drafts/sweep", body: { keys: [] } },
  { method: "POST", path: "/api/skills/list", body: {} },
  { method: "POST", path: "/api/kit/list", body: {} },
  { method: "GET", path: "/api/board" },
  { method: "GET", path: "/api/board", bare: true },
  { method: "POST", path: "/api/assistant/works", body: {}, bare: true },
  { method: "GET", path: "/desktop/pty-client.js" },
  { method: "GET", path: "/projects/no-such-project/api/board" },
  { method: "GET", path: "/projects/no-such-project/", html: true },
];

/** Addresses inside one project, in roughly the order the table tries them. */
const PROJECT_PROBES: Probe[] = [
  { method: "GET", path: "/", html: true },
  { method: "GET", path: "/settings", html: true },
  { method: "GET", path: "/settings/connections", html: true },
  { method: "GET", path: `/plugins/${builtinPluginUuid("todo")}`, html: true },
  { method: "GET", path: `/api/plugins/${builtinPluginUuid("todo")}/no-such-operation` },
  // A project's inputs and output (projects.directories.*); the route that listed and chose a browsing folder is gone.
  { method: "GET", path: "/api/project-settings/directories" },
  { method: "POST", path: "/api/project-settings/directories", body: {} },
  { method: "GET", path: "/api/project-settings/workspaces" },
  { method: "GET", path: "/api/project-settings/write-checkers" },
  { method: "POST", path: "/api/project-settings/write-checkers", body: {} },
  { method: "GET", path: `/side/${builtinPluginUuid("todo")}/no-such-view`, html: true },
  { method: "GET", path: "/side/no-such-plugin/x", html: true },
  { method: "GET", path: "/api/side/files/sources" },
  { method: "GET", path: "/api/side/files/raw" },
  { method: "GET", path: "/api/plugins/runtime/updates" },
  { method: "GET", path: "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/no-such" },
  { method: "GET", path: "/api/plugins/3a68cbf8-7236-4525-bc61-9b9723ec1914/x" },
  { method: "GET", path: "/api/plugins/e09bb1cc-e709-492a-a1f8-b27ed89514c8/x" },
  { method: "GET", path: "/sessions", html: true },
  { method: "GET", path: "/workspaces", html: true },
  { method: "GET", path: "/api/sessions" },
  { method: "GET", path: "/settings/general", html: true },
  { method: "GET", path: "/health" },
  { method: "GET", path: "/api/runtime-availability" },
  { method: "GET", path: "/desktop/pty-client.js" },
  { method: "GET", path: "/api/board/cursor" },
  { method: "GET", path: "/api/agent/reviews" },
  { method: "POST", path: "/api/agent/reviews/decide", body: {} },
  { method: "GET", path: "/api/board" },
  { method: "GET", path: "/api/search/status" },
  { method: "POST", path: "/api/search/query", body: {} },
  { method: "POST", path: "/api/placement/describe", body: {} },
  { method: "POST", path: "/api/publishing/preview", body: { subjects: [] } },
  { method: "GET", path: "/api/contextual/surfaces" },
  { method: "POST", path: "/api/contextual/object", body: {} },
  { method: "GET", path: "/api/functions" },
  { method: "GET", path: "/api/functions/namesakes" },
  // The same unified-input and capability-pack routes inside a project, and the project's plugin management overview.
  { method: "POST", path: "/api/composer/sources", body: { layer: "ai" } },
  { method: "POST", path: "/api/composer/pick", body: {} },
  { method: "POST", path: "/api/skills/list", body: {} },
  { method: "POST", path: "/api/kit/list", body: {} },
  { method: "GET", path: "/api/plugin-trust/overview" },
  { method: "GET", path: "/api/plugins/1664eed4-14e6-4a1d-816d-0583cff24bab/sparks" },
  { method: "GET", path: "/api/pages" },
  { method: "POST", path: "/api/pages/import/preview", body: {} },
  // Pages' positive path is its Runtime route (W5-01-PAGES-02); the short routes above are only the removed aliases.
  { method: "GET", path: "/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages" },
  { method: "POST", path: "/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/import/preview", body: {} },
  { method: "GET", path: "/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/no-such", refusalOwner: "pages" },
  { method: "GET", path: "/api/dataset" },
  { method: "GET", path: "/api/dataset/no-such" },
  // Dataset's positive path is its Runtime route; the short route above is only the removed alias.
  { method: "GET", path: "/api/plugins/2c190cf4-acdf-4090-b805-ddfbc6327da3/datasets" },
  { method: "GET", path: "/api/plugins/2c190cf4-acdf-4090-b805-ddfbc6327da3/datasets/no-such" },
  { method: "GET", path: "/api/images" },
  { method: "GET", path: "/api/plugins/9be7b865-e8f0-45b5-9a69-56d79237ad94/jobs" },
  { method: "GET", path: "/api/ppt" },
  { method: "GET", path: "/api/plugins/a1be8c16-c50b-45ea-9235-3bc9a4df9e89/ppt" },
  { method: "GET", path: "/api/plugins/a1be8c16-c50b-45ea-9235-3bc9a4df9e89/ppt/no-such", refusalOwner: "ppt" },
  { method: "GET", path: "/api/jelly" },
  { method: "GET", path: "/api/plugins/180d8725-84a4-4575-b313-1b2bc156db5b/" },
  { method: "GET", path: "/api/plugins/e09bb1cc-e709-492a-a1f8-b27ed89514c8/items" },
  { method: "GET", path: "/api/plugins/e09bb1cc-e709-492a-a1f8-b27ed89514c8/items/no-such" },
  { method: "GET", path: "/api/plugins/1057ecf4-58a6-4c70-9d49-8f55c16483f6/library" },
  { method: "GET", path: "/api/shelf" },
  // Shelf's positive path is its Runtime route (Shelf S3); the short route above is only the removed alias.
  { method: "GET", path: "/api/platform/shelf/" },
  { method: "GET", path: "/api/memory/" },
  { method: "GET", path: "/api/memory/items" },
  { method: "GET", path: "/api/memory/overview" },
  { method: "GET", path: "/api/agent-definitions/prompts" },
  { method: "GET", path: "/api/assistant/" },
  { method: "GET", path: "/api/assistant/works" },
  { method: "GET", path: "/api/attention" },
  { method: "GET", path: "/api/workflows" },
  { method: "GET", path: "/api/plugins/738c293f-f4f6-4752-9526-2580d65c2ae4/workflows" },
  { method: "GET", path: "/api/plugins/738c293f-f4f6-4752-9526-2580d65c2ae4/workflows/no-such", refusalOwner: "workflows" },
  { method: "GET", path: "/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries" },
  { method: "GET", path: `/api/stage/${builtinPluginUuid("inbox")}` },
  { method: "GET", path: "/api/home/dock-judgment" },
  { method: "GET", path: "/api/home/actions/choices" },
  { method: "GET", path: "/api/feed" },
  // Feed's positive paths are its Runtime route and the shell's stage (FI-7); the short route above is only the removed edge.
  { method: "GET", path: "/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/snapshot" },
  { method: "GET", path: `/api/stage/${builtinPluginUuid("feed")}` },
  { method: "GET", path: "/api/panels" },
  { method: "GET", path: "/api/panels/no-such-panel" },
  // RAC-2561, decision 77: the old panel and Goals terminal routes and the object work-terminal route are all gone.
  { method: "GET", path: "/api/goals/no-such-goal/panels" },
  { method: "POST", path: "/api/goals/no-such-goal/panels", body: { runtime_kind: "generic", command: "/bin/sh" } },
  { method: "POST", path: "/api/panels/no-such-panel/reopen", body: {} },
  { method: "GET", path: "/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/no-such-goal/terminals" },
  { method: "GET", path: "/api/work-terminals/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goal/no-such-goal" },
  { method: "GET", path: "/api/home/events" },
  { method: "GET", path: "/api/project-references/no-such" },
  { method: "GET", path: "/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals" },
  { method: "POST", path: "/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals", body: {} },
  { method: "GET", path: "/api/artifacts/versions" },
  { method: "GET", path: "/artifacts", html: true },
  { method: "GET", path: "/archive", html: true },
  { method: "GET", path: "/goals/no-such-goal", html: true },
  { method: "GET", path: "/api/no-such-route" },
  { method: "POST", path: "/api/no-such-route", body: {} },
  { method: "GET", path: "/no-such-page", html: true },
  { method: "GET", path: "/no-such-page" },
  { method: "GET", path: "/assets/no-such.css", html: true },
  { method: "GET", path: "/api/board", bare: true },
];

/** What decides which handler answered, with the parts that change per run (ids, the temporary Home) replaced. */
async function fingerprint(response: Response, scrub: (text: string) => string, refusalOwner?: string): Promise<Record<string, unknown>> {
  const type = response.headers.get("content-type") ?? "";
  const location = response.headers.get("location");
  const out: Record<string, unknown> = { status: response.status, type: type.split(";")[0] ?? "" };
  if (location) out.location = scrub(location);
  const text = await response.text();
  if (type.includes("json")) {
    let body: unknown;
    try { body = JSON.parse(text); } catch { out.json = "unparseable"; return out; }
    if (body && typeof body === "object" && !Array.isArray(body)) {
      const record = body as Record<string, unknown>;
      if (typeof record.code === "string") out.code = record.code;
      if (typeof record.error === "string") {
        if (refusalOwner && typeof record.text_key === "string") {
          assert.equal(record.error, pageText("zh", refusalOwner)(record.text_key));
          out.text_key = record.text_key;
        } else if (typeof record.text_key === "string" && !record.text_args) {
          // A plugin's own key (its prefix is not the platform's) reads with that plugin's words.
          const owner = /^(workbench|common)\./u.test(record.text_key) ? undefined : record.text_key.split(".")[0];
          assert.equal(record.error, owner ? pageText("zh", owner)(record.text_key) : pageText("zh")(record.text_key));
          out.text_key = record.text_key;
        } else out.error = scrub(record.error);
      }
      else out.keys = Object.keys(record).sort();
    } else out.json = Array.isArray(body) ? "array" : typeof body;
  } else if (type.includes("html")) {
    out.title = scrub(/<title>([^<]*)<\/title>/u.exec(text)?.[1] ?? "");
  } else if (type.includes("text/plain")) {
    out.text = scrub(text).slice(0, 60);
  }
  return out;
}

test("W5-07: every address reaches the same handler, in the same order, and the rest falls through to the same 404s", async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "web-route-table-")));
  const token = "web-route-table-control-token-0123456789";
  const host = new MolisWorkLocalHost({ homeDirectory: home });
  const access = host.ensureWebCatalog(home, openMolisWorkProjectCatalog);
  const catalog = await host.configurePersonalPlanning(home, access.withCatalog)({ homeDirectory: home }, current => current);
  const created = await catalog.createProject({ display_name: "路由表", actor_id: "test" });
  catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("pages"), actor_id: "test" });
  catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("ppt"), actor_id: "test" });
  catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("dataset"), actor_id: "test" });
  catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("lingguang"), actor_id: "test" });
  catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("workflows"), actor_id: "test" });
  // Inbox and Goals are plugins of the project's Runtime: the pages and routes under test are the project's only when it has them.
  for (const plugin_id of ["goals", "inbox"].map(builtinPluginUuid)) catalog.addProjectPlugin({ project_id: created.project_id, plugin_id, actor_id: "test" });
  // Images, Todo, Cognia and Jelly are partition plugins since batch 108: their routes are a project's (or the personal space's) once added there.
  for (const plugin_id of ["images", "todo", "cognia", "jelly"].map(builtinPluginUuid)) catalog.addProjectPlugin({ project_id: created.project_id, plugin_id, actor_id: "test" });
  catalog.addProjectPlugin({ project_id: "personal", plugin_id: builtinPluginUuid("todo"), actor_id: "test" });
  const missing = await catalog.createProject({ display_name: "没有库", actor_id: "test" });
  catalog.addProjectPlugin({ project_id: missing.project_id, plugin_id: builtinPluginUuid("pages"), actor_id: "test" });
  for (const partitionId of [created.project_id, "personal", missing.project_id]) {
    await recordProjectEnabledConsentAtHome(home, partitionId, catalog.listProjectPlugins(partitionId));
  }
  catalog.addProjectPlugin({ project_id: missing.project_id, plugin_id: builtinPluginUuid("ppt"), actor_id: "test" });
  catalog.addProjectPlugin({ project_id: missing.project_id, plugin_id: builtinPluginUuid("dataset"), actor_id: "test" });
  catalog.addProjectPlugin({ project_id: missing.project_id, plugin_id: builtinPluginUuid("lingguang"), actor_id: "test" });
  catalog.addProjectPlugin({ project_id: missing.project_id, plugin_id: builtinPluginUuid("workflows"), actor_id: "test" });
  const web = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: token });
  t.after(async () => {
    await new Promise<void>(resolve => web.close(() => resolve()));
    await host.close();
    rmSync(home, { recursive: true, force: true });
  });
  await new Promise<void>(resolve => web.listen(0, "127.0.0.1", resolve));
  const address = web.address(); assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const scrub = (text: string) => text.split(home).join("<home>").split(created.project_id).join("<project>")
    .split(missing.project_id).join("<missing>").split(origin).join("<origin>");
  const ask = async (probe: Probe, prefix: string) => {
    const headers: Record<string, string> = { origin, accept: probe.html ? "text/html" : "application/json" };
    if (!probe.bare) Object.assign(headers, { "x-molis-work-control-token": token, "x-molis-work-idempotency-key": randomUUID() });
    if (probe.body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${origin}${prefix}${probe.path}`, { method: probe.method, headers, redirect: "manual",
      ...(probe.body !== undefined ? { body: JSON.stringify(probe.body) } : {}) });
    const key = `${probe.method} ${prefix ? "<project>" : ""}${probe.path}${probe.html ? " (page)" : ""}${probe.bare ? " (no token)" : ""}`;
    return [key, await fingerprint(response, scrub, probe.refusalOwner)] as const;
  };
  const seen: Array<readonly [string, Record<string, unknown>]> = [];
  for (const probe of HOME_PROBES) seen.push(await ask(probe, ""));
  for (const probe of PROJECT_PROBES) seen.push(await ask(probe, `/projects/${encodeURIComponent(created.project_id)}`));
  // Exercise normal routes with readable setting owners before probing the missing database.
  rmSync(catalog.getProject(missing.project_id).database_path, { force: true });
  for (const probe of [{ method: "GET", path: "/api/board" }, { method: "GET", path: "/", html: true }] satisfies Probe[]) {
    const [key, value] = await ask(probe, `/projects/${encodeURIComponent(missing.project_id)}`);
    seen.push([key.replace("<project>", "<missing>"), value]);
  }
  seen.push(await ask({ method: "GET", path: "/projects/personal/health" }, ""));
  seen.push(await ask({ method: "GET", path: "/projects/personal/api/plugins/e09bb1cc-e709-492a-a1f8-b27ed89514c8/items" }, ""));
  const actual = Object.fromEntries(seen);
  assert.equal(Object.keys(actual).length, seen.length, "every probe has its own key");
  if (process.env.MOLIS_WORK_UPDATE_ROUTE_SNAPSHOT === "1") {
    writeFileSync(SNAPSHOT, `${JSON.stringify(actual, null, 2)}\n`);
    return;
  }
  assert.deepEqual(actual, JSON.parse(readFileSync(SNAPSHOT, "utf8")));
  for (const retired of ["/settings/functions", "/settings/connectors"]) {
    const [, result] = await ask({ method: "GET", path: retired, html: true }, "");
    assert.equal(result.status, 404, retired);
  }
  const [, connections] = await ask({ method: "GET", path: "/settings/connections?connector=model-api", html: true }, "");
  assert.deepEqual(connections, actual["GET /settings/connections (page)"], "an obsolete query cannot redirect to model settings");
  // PEQ-13: the retired Goals-only Desktop capsule web route is gone (404).
  const capsule = await fetch(`${origin}/desktop/capsule`, { headers: { origin, accept: "text/html" }, redirect: "manual" });
  assert.equal(capsule.status, 404, "PEQ-13: /desktop/capsule route is removed");
});

test("RAC-2561 decision 77 retired panel, Goals terminal and object work-terminal routes are gone", () => {
  const routes = JSON.parse(readFileSync(SNAPSHOT, "utf8")) as Record<string, { status: number; code?: string; text_key?: string }>;
  const gone = ["GET <project>/api/panels", "GET <project>/api/panels/no-such-panel", "GET <project>/api/goals/no-such-goal/panels",
    "POST <project>/api/goals/no-such-goal/panels", "POST <project>/api/panels/no-such-panel/reopen",
    "GET <project>/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/no-such-goal/terminals",
    "GET <project>/api/work-terminals/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goal/no-such-goal"];
  for (const key of gone) assert.deepEqual([key, routes[key]?.status, routes[key]?.code, routes[key]?.text_key], [key, 404, "actions.missing", "workbench.project-platform-routes.page-api-not-found"]);
});
