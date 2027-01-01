import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginPagesFor } from "@molis-ai/molis-work-app-local-host/testing";
import { captureHostLog, type HostLogEntry } from "@molis-ai/molis-work-host-base/testing";
import { bindPluginActionRoute, ObjectChanges } from "@molis-ai/molis-work-plugin-sdk";
import { createPluginUiClient, UiHost } from "@molis-ai/molis-work-ui-host";
import { watchSelfRefresh, homeProbe, partitionInstallation, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { openTestHome } from "./fixtures/test-home.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

// PG-061: the owner publishes changes to its own views over the Home event stream.

/**
 * A project plugin with one view (unless `views` is false) and a command whose handler makes its pages read again; with `tells: false` it
 * leaves that to the Host.
 */
function viewProbe(name: string, views = true, options: { readonly tells?: boolean; readonly invalidates?: readonly import("@molis-ai/molis-work-contracts/platform/refresh").InvalidateTopic[] } = {}) {
  const id = testPluginUuid(`com.example.${name}`), write = `${name}:write`, contexts: PluginStartContext[] = [], atStart: unknown[] = [];
  const touch: ActionDefinition<Record<string, never>, string> = { capability_id: `${name}.touch`, operation: "command",
    action: { ...(options.invalidates ? { invalidates: options.invalidates } : {}), title: "改动", description: "改了以后让自己的页面重新读取", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: [write],
      subject_kinds: [], input_schema: { type: "object" } } };
  const view = { contribution_id: `${id}.list`, kind: "embedded" as const, label: "列表", slots: [] };
  const definition: PluginDefinition = { manifest: { plugin_uuid: id, name,
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [{ permission: write, reason: "改动自己的内容" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
    ui: views ? { contributions: [view.contribution_id], views: [{ view_id: "list", slot: "navigator", title: "列表" }] } : { contributions: [] },
    actions: [touch], routes: [{ route_id: "touch", method: "POST", path: "/touch", permission: write }] },
  async start(context) {
    contexts.push(context);
    // Before the activation runs nothing moves, and nothing is refused either (PG061-01).
    try { context.services!.ui.invalidate(); atStart.push("quiet"); } catch (error) { atStart.push(error); }
    return { views: views ? [{ descriptor: view }] : [],
      actions: [{ ...touch, async handle(caller) {
        await caller.beforeEffect();
        if (options.tells !== false) context.services!.ui.invalidate();
        return "touched";
      } }],
      routes: [bindPluginActionRoute(context, touch, () => ({}), "touch")] };
  } };
  return { id, definition, contexts, atStart, current: () => contexts.at(-1)!.services!.ui };
}

async function viewRig(t: TestContext, probes: readonly ReturnType<typeof viewProbe>[]) {
  const s = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: probes.map(probe => probe.definition) } } });
  const project = await s.createProject("页面重新读取");
  const call = (path: string, method = "GET") => fetch(`${s.origin}/projects/${project.project_id}/api/plugins/${path}`, { method,
    headers: { origin: s.origin, "content-type": "application/json", "x-molis-work-control-token": s.controlToken, "x-molis-work-idempotency-key": randomUUID() },
    ...(method === "GET" ? {} : { body: "{}" }) });
  const count = watchSelfRefresh(t, s.home, project.project_id);
  await s.host.withProject(project.reference, () => {}, { activatePlugins: true });
  const revision = (probe: ReturnType<typeof viewProbe>) => count(probe.id);
  return { call, revision, s, project };
}

const outsideAnyCall = (run: () => void) => new Promise<void>((resolve, reject) => { setTimeout(() => { try { resolve(run()); } catch (error) { reject(error); } }, 0); });

test("PG061-01 PG061-02 a project plugin's own pages read again, from its action or a timer; start is quiet and other plugins' pages stay", { timeout: 60_000 }, async t => {
  const files = viewProbe("viewsone"), other = viewProbe("viewstwo"), { call, revision } = await viewRig(t, [files, other]);
  const initial = await revision(files), untouched = await revision(other);
  assert.equal(initial, 0, "an invalidate during start moves nothing");
  assert.deepEqual(files.atStart, ["quiet"], "and refuses nothing");
  const touched = await call(`${files.id}/touch`, "POST");
  assert.equal(touched.status, 200, await touched.clone().text());
  const afterAction = await revision(files);
  assert.notEqual(afterAction, initial, "PG061-01 an action's invalidate moves the plugin's revision");
  // Files and Git will call it from their watchers, where no action is running.
  await outsideAnyCall(() => files.current().invalidate());
  assert.notEqual(await revision(files), afterAction, "PG061-01 so does one from outside any call");
  assert.equal(await revision(other), untouched, "PG061-02 another plugin's pages are not told to read again");
});

test("PG061-03 the call is bound to its activation: after a restart the old one does nothing and the new one counts", { timeout: 60_000 }, async t => {
  const probe = viewProbe("viewsrestart"), { call, revision } = await viewRig(t, [probe]);
  await revision(probe); // a project plugin starts on its first request
  const old = probe.current();
  const restarted = await call(`${probe.id}/restart`, "POST");
  assert.equal(restarted.status, 200, await restarted.clone().text());
  assert.equal(probe.contexts.length, 2);
  const before = await revision(probe);
  // BL-411: the old activation is refused, and the refusal throws nothing into the timer that made it.
  assert.equal(await outsideAnyCall(() => old.invalidate()), undefined);
  assert.equal(await revision(probe), before, "the refused call moves nothing");
  probe.current().invalidate();
  assert.notEqual(await revision(probe), before, "the running activation's call counts");
});

test("PG061-04 X1-07 an active plugin with no view quietly skips invalidation", { timeout: 60_000 }, async t => {
  const probe = viewProbe("viewsnone", false), { revision } = await viewRig(t, [probe]);
  const before = await revision(probe);
  assert.deepEqual(probe.atStart, ["quiet"]);
  assert.doesNotThrow(() => probe.current().invalidate());
  assert.equal(await revision(probe), before);
});

test("X1-07 a viewless plugin can invalidate its aggregate slices while its own view stays quiet", { timeout: 60_000 }, async t => {
  const probe = viewProbe("aggregaterefresh", false), marker = viewProbe("viewmarker");
  probe.definition.manifest = { ...probe.definition.manifest, home: {} };
  const { s, project, revision } = await viewRig(t, [probe, marker]);
  const before = await revision(probe); await revision(marker);
  const frames: unknown[] = [], published = Promise.withResolvers<void>();
  const events = pluginPagesFor(s.home).events;
  t.after(events.subscribe(events.cursor, frame => {
    if (frame.kind !== "invalidate") return;
    if (frame.plugin_uuid === probe.id) frames.push([frame.partition_id, frame.topics]);
    if (frame.plugin_uuid === marker.id) published.resolve();
  }));
  const aggregates = ["home", "search", "mainline", "badges", "overview"] as const;
  probe.current().invalidate({ topics: ["self", "view:missing", ...aggregates] });
  probe.current().invalidate({ topics: [], subjects: [{ kind: "note", id: "n1" }] });
  marker.current().invalidate();
  await published.promise;
  assert.equal(await revision(probe), before);
  assert.deepEqual(frames, [[project.project_id, aggregates]]);
});

test("122-3 a viewless plugin still says which of its objects changed, though no page reads again for it", () => {
  const told: unknown[] = [], { manifest } = viewProbe("viewlesschanges", false).definition, subjects = [{ kind: "note", id: "n1" }];
  const { client } = createPluginUiClient(new UiHost(), { plugin_id: manifest.plugin_uuid } as PluginStartContext, manifest, { invalidate: target => { told.push(target); }, active: () => true });
  client.invalidate({ topics: [], subjects, objects: "gone" });
  client.invalidate({ subjects });
  client.invalidate({ topics: ["self"] });
  client.invalidate();
  assert.deepEqual(told.splice(0), [{ topics: [], subjects, objects: "gone" }, { topics: [], subjects }]);
  // Noted where one write makes, changes and deletes several: each is told once, as what became of it.
  const changes = new ObjectChanges(), note = (id: string) => ({ kind: "note", id });
  changes.made("note", "new"); changes.changed("note", "new"); changes.changed("note", "old"); changes.made("note", "brief"); changes.gone("note", "brief");
  changes.tell(client); changes.tell(client);
  assert.deepEqual(told, [{ topics: [], subjects: [note("new")], objects: "made" }, { topics: [], subjects: [note("old")] }, { topics: [], subjects: [note("brief")], objects: "gone" }]);
  // Where each stands now goes along, as its last write in the store left it, and those standing elsewhere are told apart.
  changes.made("note", "a", "open"); changes.changed("note", "b", "open"); changes.changed("note", "c", "done"); changes.changed("note", "d", "done"); changes.changed("note", "a", "done");
  const apart: unknown[] = [];
  changes.tell({ invalidate: target => { apart.push(target); } });
  assert.deepEqual(apart, [{ topics: [], subjects: [note("a")], objects: "made", state: "done" }, { topics: [], subjects: [note("b")], state: "open" },
    { topics: [], subjects: [note("c"), note("d")], state: "done" }]);
  client.invalidate({ topics: [], subjects, state: "done" });
  assert.deepEqual(told.at(-1) as unknown, { topics: [], subjects, state: "done" }, "and a plugin that says it itself is heard too");
});

test("PG061-05 PG061-03 BL411-04 a project instance moves its route's revision until it is stopped, and the new activation counts", { timeout: 60_000 }, async t => {
  // The Host takes no Home plugin fixtures since batch 109: the same probe runs in a project, stopped and started on its own installation.
  const probe = homeProbe("homeviews", "1.0.0", "project"), view = { contribution_id: `${probe.id}.panel`, kind: "embedded" as const, label: "面板", slots: [] };
  probe.definition.manifest = { ...probe.definition.manifest, ui: { contributions: [view.contribution_id], views: [{ view_id: "panel", slot: "island", title: "面板" }] } };
  const start = probe.definition.start;
  probe.definition.start = async context => ({ ...await start(context), views: [{ descriptor: view }] });
  const entries: HostLogEntry[] = [];
  t.after(captureHostLog(entries));
  const { host, home, project } = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] } });
  const one = await project("面板重新读取");
  const count = watchSelfRefresh(t, home, one.project_id), revision = () => count(probe.id);
  await host.withProject(one.reference, () => {}, { activatePlugins: true });
  const { platform, install } = await partitionInstallation(host, one, probe.id);
  const before = await revision(), running = probe.contexts.at(-1)!.services!.ui;
  await outsideAnyCall(() => running.invalidate());
  const after = await revision();
  assert.notEqual(after, before, "PG061-05 a project instance's own pages read again");
  await platform.runtime.stop(install.install_id);
  assert.equal(await outsideAnyCall(() => running.invalidate()), undefined, "PG061-03 BL411-04 a stopped activation is refused, and throws nothing into its timer");
  assert.equal((await platform.supervisor.restart(probe.id)).status, "running");
  assert.equal(await revision(), after, "the refused call moved nothing");
  // Running again, it is the new activation that counts: the old one stays without effect, so the revision can only move if it is not.
  const again = probe.contexts.at(-1)!.services!.ui;
  assert.notEqual(again, running, "starting again starts another activation");
  assert.equal(await outsideAnyCall(() => running.invalidate()), undefined, "PG061-03 an activation that stopped stays refused once another runs");
  assert.equal(await revision(), after, "and moves nothing");
  again.invalidate();
  assert.notEqual(await revision(), after, "the running activation's call counts");
  assert.deepEqual(entries.filter(entry => entry.event === "stopped_service_call").map(entry => entry.fields),
    [{ plugin_id: probe.id, install_id: install.install_id, service: "ui", method: "invalidate" }],
    "BL411-04 the Host logs the stopped instance's first call of the method, once");
});

test("BL-schedule-view-refresh-followups MR21-10 after a command the Host has the plugin's pages read again, and a refresh that fails keeps the result", { timeout: 60_000 }, async t => {
  const quiet = viewProbe("viewsquiet", true, { tells: false });
  const { revision, s, project } = await viewRig(t, [quiet]);
  const touch = quiet.definition.manifest.actions![0]!;
  const invoke = async () => s.host.actionClient(project.reference).invoke(await s.host.localPersonContext(project.reference), touch, {});
  const initial = await revision(quiet);
  assert.equal(await invoke(), "touched");
  assert.notEqual(await revision(quiet), initial, "a command that succeeded has the plugin's pages read again");
  // A scheduled wakeup that lost its authority after its write tells none: tests/security-invariants-plugin-scheduler.test.ts.
  // Telling the pages fails (a plugin being stopped): the command that succeeded keeps its result.
  const events = pluginPagesFor(s.home).events;
  const broken = t.mock.method(events, "invalidate", () => { throw new Error("the plugin is being stopped"); });
  assert.equal(await invoke(), "touched", "a refresh that fails does not turn the command into a failure");
  assert.equal(broken.mock.callCount(), 1);
});

test("X1-06 successful commands default to self, empty invalidates stays quiet and targeted service writes coalesce", async t => {
  const probe = viewProbe("commandrefresh", true, { tells: false }), silent = viewProbe("silentrefresh", true, { tells: false, invalidates: [] });
  const definition = silent.definition.manifest.actions![0]!;
  const { s, project, revision } = await viewRig(t, [probe, silent]);
  await revision(probe); await revision(silent);
  const pages = pluginPagesFor(s.home);
  const received: Extract<import("@molis-ai/molis-work-contracts/platform/shell-events").ShellEventFrame, { kind: "invalidate" }>[] = [];
  // Every subject passes the proof here, so the stream carries the subjects exactly as the shell coalesced them.
  t.after(pages.events.bindSubjectReader(async frame => frame.subjects ?? []));
  t.after(pages.events.subscribe(pages.events.cursor, frame => { if (frame.kind === "invalidate") received.push(frame); }));
  const caller = await s.host.localPersonContext(project.reference), client = s.host.actionClient(project.reference);
  await client.invoke(caller, probe.definition.manifest.actions![0]!, {}); await client.invoke(caller, definition, {});
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(received.map(frame => [frame.plugin_uuid, frame.partition_id, frame.topics]), [[probe.id, project.project_id, ["self"]]]);
  received.length = 0;
  probe.current().invalidate({ topics: ["home"], subjects: [{ kind: "note", id: "one" }] });
  probe.current().invalidate({ topics: ["search"], subjects: [{ kind: "note", id: "two" }] });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(received.map(({ topics, subjects }) => ({ topics, subjects })), [{ topics: ["home", "search"], subjects: [{ kind: "note", id: "one" }, { kind: "note", id: "two" }] }]);
  assert.throws(() => probe.current().invalidate({ topics: ["home"], reason: "界".repeat(90_000) }),
    { code: "actions.input_too_large" }, "the in-process service has the same metadata budget as the page route");
  const broad = Promise.withResolvers<(typeof received)[number]>();
  t.after(pages.events.subscribe(pages.events.cursor, frame => { if (frame.kind === "invalidate" && frame.revision === "batch") broad.resolve(frame); }));
  for (const prefix of ["first", "second"]) {
    probe.current().invalidate({ topics: ["search"], subjects: [{ kind: "note", id: prefix + "界".repeat(3000) }], revision: "batch" });
  }
  const merged = await broad.promise;
  assert.deepEqual([merged.topics, merged.subjects], [["search"], undefined]);

});

test("X1-04 a direct page command skips its sender and a separate command during that run has no page origin", { timeout: 60_000 }, async t => {
  const direct = viewProbe("directorigin", true, { tells: false }), peer = viewProbe("peerorigin", true, { tells: false });
  let nested: () => Promise<unknown>;
  const start = direct.definition.start;
  direct.definition.start = async context => {
    const contribution = await start(context);
    return { ...contribution, actions: [{ ...direct.definition.manifest.actions![0]!, async handle(call) {
      await call.beforeEffect(); await nested(); return "touched";
    } }] };
  };
  const { s, project, revision } = await viewRig(t, [direct, peer]);
  await revision(direct); await revision(peer);
  const caller = await s.host.localPersonContext(project.reference);
  nested = () => s.host.actionClient(project.reference).invoke(caller, peer.definition.manifest.actions![0]!, {});
  const post = (path: string, body: unknown, page?: string) => fetch(s.origin + "/projects/" + project.project_id + "/api/host/" + path, {
    method: "POST", body: JSON.stringify(body), headers: { origin: s.origin, "content-type": "application/json",
      "x-molis-work-control-token": s.controlToken, "x-molis-work-idempotency-key": randomUUID(), ...(page ? { "x-molis-plugin-page": page } : {}) },
  });
  const opened = await post("plugin-pages", { plugin_id: direct.id });
  assert.equal(opened.status, 200);
  const { page_id, refresh } = await opened.json();
  const origins = new Map<string, string | undefined>(), both = Promise.withResolvers<void>();
  const events = pluginPagesFor(s.home).events;
  t.after(events.subscribe(events.cursor, frame => {
    if (frame.kind !== "invalidate" || frame.plugin_uuid !== peer.id && frame.plugin_uuid !== direct.id) return;
    origins.set(frame.plugin_uuid, frame.origin_page);
    if (origins.size === 2) both.resolve();
  }));
  const action = direct.definition.manifest.actions![0]!;
  const result = await post("plugin-page-actions", { reference: { capability_id: action.capability_id }, input: {} }, page_id);
  assert.equal(result.status, 200, await result.clone().text());
  await both.promise;
  assert.equal(origins.get(direct.id), refresh.origin_page);
  assert.equal(origins.get(peer.id), undefined);
});

test("X1-06 a declared refresh query publishes only changed output, using its revision and returned topics", async t => {
  const probe = viewProbe("readrefresh"), original = probe.definition.start;
  const action: ActionDefinition<{ topics: string[]; trigger: string }, { changed: boolean; revision: string; refreshed_at: string; invalidated_topics: string[] }> = {
    capability_id: "readrefresh.reload", operation: "query",
    action: { title: "Reload", description: "Read the fixture revision", kind: "query", effect: "read", scope: "project", audiences: ["user"],
      permissions: [], subject_kinds: [], input_schema: { type: "object" } },
  };
  const manifest = probe.definition.manifest;
  probe.definition.manifest = { ...manifest, actions: [...manifest.actions!, action], ui: { ...manifest.ui,
    views: manifest.ui.views!.map(view => ({ ...view, refresh: { action: action.capability_id } })) } };
  let changed = false, revision = "one";
  probe.definition.start = async context => {
    const contribution = await original(context);
    assert.ok(contribution);
    return { ...contribution, actions: [...contribution.actions ?? [], { ...action, handle: async () => ({
      changed, revision, refreshed_at: "2026-12-05T00:00:00Z", invalidated_topics: ["home"],
    }) }] };
  };
  const rig = await viewRig(t, [probe]); await rig.revision(probe);
  const bus = pluginPagesFor(rig.s.home).events, client = rig.s.host.actionClient(rig.project.reference), caller = await rig.s.host.localPersonContext(rig.project.reference);
  const results: unknown[] = [];
  t.after(bus.subscribe(bus.cursor, frame => { if (frame.kind === "invalidate" && frame.plugin_uuid === probe.id) results.push([frame.topics, frame.revision]); }));
  const invoke = async () => { await client.invoke(caller, action, { trigger: "manual", topics: ["self"] }); await new Promise<void>(resolve => setImmediate(resolve)); };
  await invoke(); assert.deepEqual(results, []);
  changed = true; await invoke(); await invoke();
  assert.deepEqual(results, [[["home"], "one"]]);
  changed = false; revision = "two"; await invoke(); assert.equal(results.length, 1);
  changed = true; await invoke(); assert.deepEqual(results, [[["home"], "one"], [["home"], "two"]]);
});

test("X1-12c settledCursor flushes queued invalidations and waits for in-flight subject proofs in the target partition without blocking on unrelated partitions", async t => {
  const s = await openTestHome(t, { catalogPolicy: false });
  const events = pluginPagesFor(s.home).events;
  const gateA = Promise.withResolvers<void>(), gateB = Promise.withResolvers<void>();
  const startedA = Promise.withResolvers<void>(), startedB = Promise.withResolvers<void>();
  t.after(events.bindSubjectReader(async frame => {
    if (frame.partition_id === "p-a") { startedA.resolve(); await gateA.promise; }
    else if (frame.partition_id === "p-b") { startedB.resolve(); await gateB.promise; }
    return frame.subjects ?? [];
  }));
  const owner = (partition_id: string, plugin_uuid: string) => ({ partition_id, plugin_uuid, provider_id: plugin_uuid, current: () => true });
  events.invalidate(owner("p-b", "plugin-b"), { topics: ["self"], subjects: [{ kind: "note", id: "b1" }] });
  await startedB.promise;
  // Queue a subject-bearing invalidation for p-a without waiting for setImmediate; settledCursor("p-a") must flush it and await p-a's proof without waiting on p-b.
  const before = events.cursor;
  events.invalidate(owner("p-a", "plugin-a"), { topics: ["self"], subjects: [{ kind: "note", id: "a1" }] });
  let resolvedA = false;
  const cursorA = events.settledCursor("p-a").then(value => { resolvedA = true; return value; });
  await startedA.promise;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(resolvedA, false, "settledCursor waits until the partition's in-flight subject proof allocates its sequence");
  gateA.resolve();
  const afterA = await cursorA;
  assert.notEqual(afterA, before, "settledCursor includes the flushed and proved invalidation");
  const replayed: unknown[] = [];
  t.after(events.subscribe(afterA, frame => replayed.push(frame)));
  assert.deepEqual(replayed, [], "reconnecting from settledCursor replays nothing already proved");
  gateB.resolve();
  await events.settledCursor("p-b");
});
