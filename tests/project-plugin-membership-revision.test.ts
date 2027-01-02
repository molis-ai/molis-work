import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { BUILTIN_PLUGIN_REGISTRY, runningPluginPlatform } from "@molis-ai/molis-work-app-local-host/testing";
import {
  PROJECT_WORKSPACE_PROVIDER_ID,
  partitionPluginActions,
  type VersionedPartitionPluginMembership,
  type ProjectPluginRegistry,
} from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, bindActionHandler, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionScopeKey } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { createProjectsSchema, partitionEnablementKey, partitionEnablementOwner, ProjectsModule } from "@molis-ai/molis-work-module-projects";
import { FEED_PLUGIN_ID } from "@molis-ai/molis-work-plugin-feed";
import { SCHEDULE_PLUGIN_ID } from "@molis-ai/molis-work-plugin-schedule";
import { openSqliteConnection, sqliteErrorName, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import { person as hostPerson, serveHomeRuntime } from "./fixtures/home-runtime.js";

/** The person reading the permission list (only the person reads it, C-11). */
const PERSON_READER = { actor_id: "local-person", project_id: null, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [] };

const projectId = "project-a";
const otherProjectId = "project-b";
const actorId = "user-1";
const registry: ProjectPluginRegistry = {
  has: id => [builtinPluginUuid("goals"), builtinPluginUuid("feed"), builtinPluginUuid("inbox"), builtinPluginUuid("pages")].includes(id),
  companions: id => id === builtinPluginUuid("feed") ? [builtinPluginUuid("inbox")] : [],
};

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "molis-membership-"));
  const filename = join(directory, "catalog.db");
  const connections: SqliteDatabase[] = [];
  t.after(() => {
    for (const db of connections) db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  let now = "2026-11-08T01:00:00.000Z";
  let sequence = 9999;
  const open = (plugins = registry) => {
    const db = openSqliteConnection(filename, { timeout: 0 });
    connections.push(db);
    db.pragma("foreign_keys = ON");
    const projects = new ProjectsModule({
      db, plugins, projects_directory: directory, outputs_directory: join(directory, "outputs"),
      now: () => now,
      id: prefix => `${prefix}-${sequence--}`,
    });
    const get = (project = projectId) => projects.query.partitionPluginMembership(project);
    const set = (plugin_id: string, enabled: boolean, expected_revision: string) =>
      projects.commands.setPartitionPlugins(projectId, actorId, { changes: [{ plugin_id, enabled }], expected_revision });
    return { db, projects, get, set };
  };
  const first = open();
  first.db.pragma("journal_mode = WAL");
  createProjectsSchema(first.db);
  for (const id of [projectId, otherProjectId]) {
    first.projects.lifecycle.register(
      first.projects.lifecycle.prepareRecord({ project_id: id, display_name: id }),
      "project.created",
      actorId,
    );
  }
  const events = (db = first.db) => db.prepare<[], { project_id: string; actor_id: string; type: string; plugin_id: string }>(`
    SELECT project_id, actor_id, type, json_extract(payload_json, '$.plugin_id') AS plugin_id
    FROM project_events
    WHERE type IN ('project.plugin_added', 'project.plugin_removed')
    ORDER BY rowid
  `).all();
  const enablement = partitionEnablementOwner(first.db, { spaceId: "personal:test", authorize: () => {}, actorId });
  return { ...first, open, events, enablement, directory, setTime: (time: string) => { now = time; } };
}

test("SPC-C08 the declared actions validate caller and input, then read and write the same owner state", async t => {
  const f = fixture(t);
  const { get, set } = partitionPluginActions;
  const service = new ActionService();
  // Test composition through the public Kernel and owner, independent of the Host settings route.
  const dispose = service.registerProvider({
    provider: { provider_id: PROJECT_WORKSPACE_PROVIDER_ID, title: "项目插件成员", kind: "system", project_id: projectId },
    definitions: [get, set],
    handlers: [
      bindActionHandler(get, (_, caller) => f.get(caller.project_id!)),
      bindActionHandler(set, async (input, caller) => {
        await caller.beforeEffect();
        return f.projects.commands.setPartitionPlugins(caller.project_id!, caller.actor_id, input);
      }),
    ],
  });
  t.after(dispose);
  const person: ActionCallContext = { project_id: projectId, actor_id: actorId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["projects:settings"] };
  const before = await service.invoke(person, get, {}) as VersionedPartitionPluginMembership;
  const other = f.get(otherProjectId);
  const change = { changes: [{ plugin_id: builtinPluginUuid("pages"), enabled: true }], expected_revision: before.revision };
  for (const audience of ["plugin", "agent"] as const) {
    assert.deepEqual(await service.invoke({ ...person, audience }, get, {}), before);
  }
  for (const audience of ["plugin", "agent", "workflow", "mcp"] as const) {
    await assert.rejects(service.invoke({ ...person, audience }, set, change), { code: "actions.forbidden" });
  }
  // An identity or another project named in the input is dropped before the owner: the read is the caller's own.
  for (const extra of [{ actor_id: "forged" }, { project_id: otherProjectId }]) assert.deepEqual(await service.invoke(person, get, extra), before);
  await assert.rejects(service.invoke(person, set, { changes: [{ plugin_id: "", enabled: true }] }), { code: "actions.input_invalid" });
  assert.deepEqual(f.events(), []);
  assert.deepEqual(f.get(), before);

  // The same holds for the change: it is the caller's own, on this project (the events name the caller; the other project is untouched).
  const saved = await service.invoke(person, set, { ...change, actor_id: "forged", project_id: otherProjectId }) as VersionedPartitionPluginMembership;
  assert.deepEqual(saved.plugins, [builtinPluginUuid("pages")]);
  assert.notEqual(saved.revision, before.revision);
  assert.deepEqual(await service.invoke(person, get, {}), saved);
  assert.deepEqual(f.get(otherProjectId), other);
  const events = [{ project_id: projectId, actor_id: actorId, type: "project.plugin_added", plugin_id: builtinPluginUuid("pages") }];
  assert.deepEqual(f.events(), events);

  // Single-user local membership edits accept stale or omitted expected_revision (Decision 70); already-applied targets stay idempotent.
  assert.deepEqual(await service.invoke(person, set, change), saved);
  assert.deepEqual(await service.invoke(person, set, { changes: [{ plugin_id: builtinPluginUuid("pages"), enabled: true }] }), saved);
  assert.deepEqual(await service.invoke(person, set, { ...change, expected_revision: saved.revision }), saved);
  assert.deepEqual(f.get(), saved);
  assert.equal(f.enablement.read(partitionEnablementKey(projectId, builtinPluginUuid("pages")))?.entry.enabled, true);
  assert.deepEqual(f.events(), events);
});

test("SPC-C08 set follows companion rules", t => {
  const f = fixture(t);
  const before = f.get();
  assert.deepEqual(before.plugins, [], "a new project has no member nobody chose (44B: nothing is 常开)");
  assert.deepEqual(f.projects.query.storedProjectPluginMembership(projectId), { plugins: [] });
  assert.equal(f.enablement.read(partitionEnablementKey(projectId, builtinPluginUuid("pages"))), null);
  assert.deepEqual(f.events(), []);

  const withFeed = f.set(builtinPluginUuid("feed"), true, before.revision);
  assert.deepEqual(withFeed.plugins, ["feed", "inbox"].map(builtinPluginUuid).sort());
  const withoutFeed = f.set(builtinPluginUuid("inbox"), false, withFeed.revision);
  assert.deepEqual(withoutFeed.plugins, []);
  assert.notEqual(withoutFeed.revision, before.revision);
  const withGoals = f.set(builtinPluginUuid("goals"), true, before.revision);
  assert.deepEqual(withGoals.plugins, [builtinPluginUuid("goals")]);

  assert.deepEqual(f.get(), withGoals);
  assert.deepEqual(f.events().map(event => [event.type, event.plugin_id]), [
    ["project.plugin_added", builtinPluginUuid("feed")], ["project.plugin_added", builtinPluginUuid("inbox")],
    ["project.plugin_removed", builtinPluginUuid("inbox")], ["project.plugin_removed", builtinPluginUuid("feed")],
    ["project.plugin_added", builtinPluginUuid("goals")],
  ]);
});

test("SPC-C08 V10 a companion the member works without is enabled with it and removed alone; one it needs takes it along", t => {
  // As the build declares it: Coding turns Git on with it but works without it (optional), Feed cannot work without Inbox.
  assert.deepEqual([BUILTIN_PLUGIN_REGISTRY.companions(builtinPluginUuid("coding")), BUILTIN_PLUGIN_REGISTRY.requires?.(builtinPluginUuid("coding"))], [[builtinPluginUuid("git")], []]);
  assert.deepEqual(BUILTIN_PLUGIN_REGISTRY.requires?.(builtinPluginUuid("feed")), [builtinPluginUuid("inbox")]);
  const f = fixture(t);
  const projects = f.open({ has: id => ["coding", "git", "feed", "inbox"].map(builtinPluginUuid).includes(id), companions: id => BUILTIN_PLUGIN_REGISTRY.companions(id),
    requires: id => BUILTIN_PLUGIN_REGISTRY.requires?.(id) ?? [] });
  const withCoding = projects.set(builtinPluginUuid("coding"), true, projects.get().revision);
  assert.deepEqual(withCoding.plugins, ["coding", "git"].map(builtinPluginUuid).sort());
  assert.deepEqual(projects.set(builtinPluginUuid("git"), false, withCoding.revision).plugins, [builtinPluginUuid("coding")], "removing Git leaves Coding enabled");
  const withFeed = projects.set(builtinPluginUuid("feed"), true, projects.get().revision);
  assert.deepEqual(projects.set(builtinPluginUuid("inbox"), false, withFeed.revision).plugins, [builtinPluginUuid("coding")], "removing Inbox takes Feed along");
});

test("SPC-C08 earlier clocks and decreasing event ids cannot hide a membership ABA after reopening", t => {
  const f = fixture(t);
  const before = f.set(builtinPluginUuid("pages"), true, f.get().revision);
  const input = { project_id: projectId, plugin_id: builtinPluginUuid("pages"), actor_id: actorId };
  f.setTime("2026-11-07T01:00:00.000Z");
  f.projects.commands.removeProjectPlugin(input);
  f.setTime("2026-11-06T01:00:00.000Z");
  f.projects.commands.addProjectPlugin(input);
  const events = f.events();
  assert.equal(events.length, 3);
  f.db.close();

  const reopened = f.open();
  const after = reopened.get();
  assert.deepEqual(after.plugins, before.plugins);
  assert.notEqual(after.revision, before.revision);
  assert.deepEqual(reopened.set(builtinPluginUuid("pages"), true, before.revision), after);
  assert.deepEqual(reopened.get(), after);
  assert.deepEqual(f.events(reopened.db), events);
});

test("SPC-C08 a second connection cannot commit a competing change from the same observation", t => {
  const f = fixture(t);
  const observed = f.get();
  let overlapped = false;
  const writer = f.open({
    ...registry,
    companions(pluginId) {
      overlapped = true;
      // At this point the first writer has checked the revision, but has inserted no members yet.
      assert.deepEqual(f.get(), observed);
      assert.throws(() => f.set(builtinPluginUuid("pages"), true, observed.revision), error => sqliteErrorName(error) === "SQLITE_BUSY");
      return registry.companions(pluginId);
    },
  });
  const committed = writer.set(builtinPluginUuid("feed"), true, observed.revision);
  assert.equal(overlapped, true);
  assert.deepEqual(committed.plugins, ["feed", "inbox"].map(builtinPluginUuid).sort());
  const merged = f.set(builtinPluginUuid("pages"), true, observed.revision);
  assert.deepEqual(merged.plugins, ["feed", "inbox", "pages"].map(builtinPluginUuid).sort());
  assert.deepEqual(f.get(), merged);
  assert.deepEqual(f.events().map(event => event.plugin_id), ["feed", "inbox", "pages"].map(builtinPluginUuid).sort());
});

test("SPC-C08 missing facts are refused, and a synced enablement record changes membership without writing project events", t => {
  const f = fixture(t);
  const before = f.get();
  assert.throws(() => f.get("missing"), { code: "catalog.project_not_found" });
  assert.throws(() => f.projects.commands.setPartitionPlugins("missing", actorId, {
    changes: [{ plugin_id: builtinPluginUuid("pages"), enabled: true }], expected_revision: before.revision,
  }), { code: "catalog.project_not_found" });
  assert.throws(() => f.set("missing", true, before.revision), { code: "catalog.plugin_not_found" });
  assert.throws(() => f.set("missing", false, before.revision), { code: "catalog.plugin_not_found" });
  const key = partitionEnablementKey(projectId, builtinPluginUuid("pages"));
  const record = { format: 1, spaceId: "personal:test", entry: { partition_id: projectId, plugin_uuid: builtinPluginUuid("pages"), enabled: true, changed_at: "2026-11-08T02:00:00.000Z" } };
  f.projects.lifecycle.transaction(() => f.enablement.apply(key, record));
  assert.equal(f.enablement.read(key)?.entry.enabled, true);
  assert.ok(f.projects.query.listProjectPlugins(projectId).includes(builtinPluginUuid("pages")));
  assert.deepEqual(f.events(), [], "a synced choice is not a local edit: no project event");
});

/** The SQL each `prepare` on this connection was handed, so a test can count the owner's reads. */
function countingStatements(db: SqliteDatabase) {
  const statements: string[] = [];
  const counted = new Proxy(db, {
    get(target, key) {
      if (key === "prepare") return (sql: string) => { statements.push(sql); return target.prepare(sql); };
      const value = Reflect.get(target, key, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { counted, statements };
}

test("BL-project-membership-revision-read one versioned read is one statement, with no extra event lookup", t => {
  const f = fixture(t);
  f.set(builtinPluginUuid("pages"), true, f.get().revision);
  const { counted, statements } = countingStatements(f.db);
  const projects = new ProjectsModule({ db: counted, plugins: registry, projects_directory: f.directory, outputs_directory: join(f.directory, "outputs") });
  const read = (operation: () => unknown) => {
    statements.length = 0;
    operation();
    return [...statements];
  };
  const unversioned = read(() => projects.query.projectPluginMembership(projectId));
  const versioned = read(() => projects.query.projectPluginMembershipWithRevision(projectId));
  // Before: the project looked up twice, members, then a separate latest-event query; the versioned read is one statement.
  assert.equal(versioned.length, 1, versioned.join("\n---\n"));
  assert.ok(versioned.length < unversioned.length);
  assert.match(versioned[0]!, /project_events/u);
  assert.deepEqual({ partition_id: projectId, ...projects.query.projectPluginMembershipWithRevision(projectId) }, f.get());
});

test("BL-project-membership-revision-read the member list matches the unversioned read, and the revision keeps its formula", t => {
  const f = fixture(t);
  const { get, set, projects } = f.open(registry);
  const latestEvent = (project: string) => (f.db.prepare<[string], { event_id: string }>(`
    SELECT event_id FROM project_events WHERE project_id = ? AND type IN ('project.plugin_added', 'project.plugin_removed')
    ORDER BY rowid DESC LIMIT 1
  `).get(project))?.event_id ?? null;
  const check = (project: string, label: string, switchedOff: string[] = []) => {
    const versioned = get(project);
    const { plugins } = versioned;
    assert.deepEqual({ plugins }, projects.query.projectPluginMembership(project), label);
    assert.deepEqual(versioned.switched_off ?? [], switchedOff, label);
    const facts = [project, [...plugins].sort(), switchedOff, latestEvent(project)];
    assert.equal(versioned.revision, createHash("sha256").update(JSON.stringify(facts)).digest("hex"), label);
  };
  check(projectId, "fresh project");
  check(otherProjectId, "untouched second project");
  set(builtinPluginUuid("feed"), true, get().revision);
  check(projectId, "stored members with a companion");
  // Replicated members are ordered by their UUIDs.
  const at = "2026-11-08T02:00:00.000Z";
  f.db.prepare("INSERT INTO partition_plugins (partition_id, plugin_id, enabled_at, enabled_by) VALUES (?, ?, ?, ?), (?, ?, ?, ?)").run(projectId, builtinPluginUuid("goals"), at, actorId, projectId, builtinPluginUuid("pages"), at, actorId);
  check(projectId, "stored members in byte order");
  const switchedOff = ["goals", "pages"].map(builtinPluginUuid);
  for (const id of switchedOff) projects.commands.setPartitionPluginDisabled(projectId, id, actorId, true);
  check(projectId, "switched-off members still belong and contribute to the revision", switchedOff.sort());
  assert.deepEqual(get().plugins, ["pages", "feed", "goals", "inbox"].map(builtinPluginUuid).sort());

  const recycle = f.projects.recycle;
  recycle.change({
    project_id: otherProjectId, actor_id: actorId, operation_id: "recycle-1", recycled: true,
  }, () => {});
  assert.throws(() => projects.query.projectPluginMembership(otherProjectId), { code: "catalog.project_not_found" });
  assert.throws(() => get(otherProjectId), { code: "catalog.project_not_found" });
  assert.throws(() => get(" "), { code: "catalog.project_not_found" });
});

test("BL-project-membership-revision-read adding a plugin and removing it again advances the revision", t => {
  const f = fixture(t);
  const before = f.get();
  const added = f.set(builtinPluginUuid("pages"), true, before.revision);
  const back = f.set(builtinPluginUuid("pages"), false, added.revision);
  assert.deepEqual(back.plugins, before.plugins);
  assert.notEqual(back.revision, before.revision);
  const events = f.events();
  assert.deepEqual(f.set(builtinPluginUuid("pages"), false, before.revision), back);
  assert.deepEqual(f.events(), events);
  assert.deepEqual(f.get(), back);
});

test("UPP-21 partitions.plugins.set@1 changes several members of one partition at once, the personal space too, against one revision", async t => {
  const f = fixture(t);
  f.projects.lifecycle.register(f.projects.lifecycle.prepareRecord({ project_id: "personal", display_name: "个人空间", reserved_partition: true }),
    "project.created", actorId);
  const { get, set } = partitionPluginActions;
  const service = new ActionService();
  const dispose = service.registerProvider({
    provider: { provider_id: PROJECT_WORKSPACE_PROVIDER_ID, title: "分区插件成员", kind: "system" },
    definitions: [get, set],
    handlers: [
      bindActionHandler(get, (_, caller) => f.projects.query.partitionPluginMembership(caller.project_id!)),
      bindActionHandler(set, async (input, caller) => {
        await caller.beforeEffect();
        return f.projects.commands.setPartitionPlugins(caller.project_id!, caller.actor_id, input);
      }),
    ],
  });
  t.after(dispose);
  const person: ActionCallContext = { project_id: "personal", actor_id: actorId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["projects:settings"] };
  const before = await service.invoke(person, get, {}) as VersionedPartitionPluginMembership;
  assert.equal(before.partition_id, "personal");
  const project = f.get();
  for (const audience of ["plugin", "agent", "workflow", "mcp"] as const) {
    await assert.rejects(service.invoke({ ...person, audience }, set, { changes: [{ plugin_id: builtinPluginUuid("pages"), enabled: true }], expected_revision: before.revision }), { code: "actions.forbidden" });
  }
  for (const changes of [[], [{ plugin_id: builtinPluginUuid("pages"), enabled: true }, { plugin_id: builtinPluginUuid("pages"), enabled: false }]]) {
    await assert.rejects(service.invoke(person, set, { changes, expected_revision: before.revision }), { code: "actions.input_invalid" }, "empty or repeated lists are refused");
  }
  // SLIM-20-L1n: all 33 references are accepted by the batch contract and reach the owner.
  const notInstalled = Array.from({ length: 33 }, (_, i) => ({ plugin_id: testPluginUuid(`plugin-${i}`), enabled: true }));
  await assert.rejects(service.invoke(person, set, { changes: notInstalled, expected_revision: before.revision }), { code: "catalog.plugin_not_found" });
  assert.deepEqual(f.events(), [], "no refused call wrote anything");

  const saved = await service.invoke(person, set, { changes: [{ plugin_id: builtinPluginUuid("pages"), enabled: true }, { plugin_id: builtinPluginUuid("goals"), enabled: true }], expected_revision: before.revision }) as VersionedPartitionPluginMembership;
  assert.deepEqual([...saved.plugins].sort(), ["goals", "pages"].map(builtinPluginUuid).sort());
  assert.equal(saved.partition_id, "personal");
  assert.deepEqual(await service.invoke(person, get, {}), saved);
  assert.deepEqual(f.get(), project, "another partition is untouched");
  const stored = f.db.prepare("SELECT plugin_id, enabled_by FROM partition_plugins WHERE partition_id = 'personal' ORDER BY plugin_id").all();
  assert.deepEqual(JSON.parse(JSON.stringify(stored)), [{ plugin_id: builtinPluginUuid("goals"), enabled_by: actorId }, { plugin_id: builtinPluginUuid("pages"), enabled_by: actorId }], "who enabled each is recorded");

  assert.deepEqual(
    await service.invoke(person, set, { changes: [{ plugin_id: builtinPluginUuid("pages"), enabled: true }], expected_revision: before.revision }),
    saved,
    "a stale revision on an already-applied local batch is accepted idempotently (Decision 70)",
  );
  await assert.rejects(service.invoke(person, set, { changes: [{ plugin_id: builtinPluginUuid("goals"), enabled: false }, { plugin_id: testPluginUuid("unknown"), enabled: true }], expected_revision: saved.revision }),
    { code: "catalog.plugin_not_found" });
  assert.deepEqual(await service.invoke(person, get, {}), saved, "one bad change leaves the whole batch unapplied");
  const after = await service.invoke(person, set, { changes: [{ plugin_id: builtinPluginUuid("goals"), enabled: false }, { plugin_id: builtinPluginUuid("feed"), enabled: true }], expected_revision: saved.revision }) as VersionedPartitionPluginMembership;
  assert.deepEqual([...after.plugins].sort(), ["feed", "inbox", "pages"].map(builtinPluginUuid).sort(), "a companion comes with its plugin");

  // Only canonical UUIDs are accepted at the action boundary.
  await assert.rejects(
    service.invoke(person, set, { changes: [{ plugin_id: builtinPluginUuid("goals"), enabled: true }, { plugin_id: ` ${builtinPluginUuid("goals")} `, enabled: false }], expected_revision: after.revision }),
    { code: "actions.input_invalid" },
    "trimmed duplicate plugin ids are refused",
  );
  assert.deepEqual(await service.invoke(person, get, {}), after, "trimmed duplicate refusal writes nothing");
  await assert.rejects(service.invoke(person, set, { changes: [{ plugin_id: ` ${builtinPluginUuid("goals")} `, enabled: true }], expected_revision: after.revision }), { code: "actions.input_invalid" });
  assert.deepEqual(await service.invoke(person, get, {}), after);
});

test("UPP-21 P1-12 P2-4 host projectPluginMembershipActionProvider partitions.plugins.set@1 honors beforeEffect cancellation/revocation and preserves partition_id on refresh failure", async t => {
  const f = await serveHomeRuntime(t);
  const project = await f.project("分区成员宿主动作");
  const client = f.host.actionClient(project.reference, false);
  const getPart = { ...partitionPluginActions.get, provider_id: PROJECT_WORKSPACE_PROVIDER_ID };
  const setPart = { ...partitionPluginActions.set, provider_id: PROJECT_WORKSPACE_PROVIDER_ID };
  const caller = hostPerson(["projects:settings"], project.project_id);

  let initial = await client.invoke(caller, getPart, {}) as VersionedPartitionPluginMembership;
  assert.equal(initial.partition_id, project.project_id);
  if (!initial.plugins.includes(builtinPluginUuid("schedule"))) {
    initial = await client.invoke(caller, setPart, { changes: [{ plugin_id: builtinPluginUuid("schedule"), enabled: true }], expected_revision: initial.revision }) as VersionedPartitionPluginMembership;
  }
  assert.ok(initial.plugins.includes(builtinPluginUuid("schedule")));

  // Cancelled signal aborts beforeEffect() before any catalog write.
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    client.invoke({ ...caller, signal: aborted.signal }, setPart, { changes: [{ plugin_id: builtinPluginUuid("schedule"), enabled: false }], expected_revision: initial.revision }),
    (error: unknown) => error instanceof Error && (error.name === "AbortError" || (error as { code?: string }).code === "actions.cancelled"),
    "aborted caller is refused before writing",
  );
  assert.deepEqual(await client.invoke(caller, getPart, {}), initial, "cancelled call leaves partition membership untouched");

  // Authority revoked inside beforeEffect() before catalog commit leaves zero writes.
  let revoked = false;
  const catalog = await f.host.ensureWebCatalog(f.home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: f.home }, value => value);
  const realCommit = catalog.commit;
  t.mock.method(catalog, "commit", <T>(write: () => T, check?: () => Promise<void>) => realCommit(write, async () => {
    await check?.();
    if (revoked) throw new ActionError("actions.forbidden", "调用授权已撤销", { text_key: "" });
  }));
  revoked = true;
  await assert.rejects(
    client.invoke(caller, setPart, { changes: [{ plugin_id: builtinPluginUuid("schedule"), enabled: false }], expected_revision: initial.revision }),
    { code: "actions.forbidden" },
  );
  revoked = false;
  assert.deepEqual(await client.invoke(caller, getPart, {}), initial, "revoked authority leaves partition membership untouched");

  // Open the project runtime and force runtime refresh failure after commit: error observation must preserve partition_id.
  assert.equal((await f.request(`/projects/${project.project_id}/`)).status, 200);
  const platform = await f.host.withProject(project.reference, async runtime => runningPluginPlatform(runtime.store, project.project_id, SCHEDULE_PLUGIN_ID));
  assert.ok(platform);
  // Taking a member out of a partition stops its instance there; the stop is kept in the running instance, not in a table (batch 109-3), so the
  // failure is injected at the partition instance's own stop.
  const runtime = platform.runtime as { stop: typeof platform.runtime.stop };
  const stop = runtime.stop.bind(platform.runtime);
  runtime.stop = async (installId, ...rest) => {
    if (platform.runtime.get(installId)?.plugin_id === SCHEDULE_PLUGIN_ID) throw new Error("fixture partition schedule stop failed");
    return stop(installId, ...rest);
  };
  try {
    let caught: ActionError | undefined;
    try {
      await client.invoke(caller, setPart, { changes: [{ plugin_id: builtinPluginUuid("schedule"), enabled: false }], expected_revision: initial.revision });
    } catch (error) {
      caught = error as ActionError;
    }
    assert.ok(caught instanceof ActionError, "refresh failure throws ActionError");
    assert.equal(caught.code, "host.project_plugins_refresh_failed");
    const details = caught.details as { committed?: boolean; membership?: VersionedPartitionPluginMembership } | undefined;
    assert.equal(details?.committed, true);
    assert.equal(details?.membership?.partition_id, project.project_id, "refresh failure re-read preserves partition_id (P2 #4)");
    assert.equal(details?.membership?.plugins.includes(builtinPluginUuid("schedule")), false);
  } finally {
    delete (runtime as { stop?: unknown }).stop;
  }
});

test("113 P3 C-09 enabling a plugin in a space is the person's agreement to the held services its Manifest declares: kept there as a lasting allow, and a service the person turned off stays off when it is enabled again", async t => {
  const f = await serveHomeRuntime(t);
  const project = await f.project("启用即同意");
  const client = f.host.actionClient(project.reference, false);
  const getPart = { ...partitionPluginActions.get, provider_id: PROJECT_WORKSPACE_PROVIDER_ID };
  const setPart = { ...partitionPluginActions.set, provider_id: PROJECT_WORKSPACE_PROVIDER_ID };
  const caller = hostPerson(["projects:settings"], project.project_id);
  const service = f.host.permissions!.service;
  const me = { principal: { kind: "human", entry: "workbench" }, project_id: project.project_id } as const;
  const scope = { kind: "partition", partitionId: project.project_id } as const;
  const pull = capability.service("sources:pull_public_feed");
  const held = async () => (await service.listGrants(PERSON_READER, { scopeKey: permissionScopeKey(scope), subjectKey: pluginSubjectKey(FEED_PLUGIN_ID), capabilityPrefix: pull }, { page_size: 10 })).items
    .map(row => ({ effect: row.effect, source: row.source }));
  const toggle = async (enabled: boolean) => {
    const now = await client.invoke(caller, getPart, {}) as VersionedPartitionPluginMembership;
    if (now.plugins.includes(builtinPluginUuid("feed")) === enabled) return;
    await client.invoke(caller, setPart, { changes: [{ plugin_id: builtinPluginUuid("feed"), enabled }], expected_revision: now.revision });
  };
  await toggle(false);
  for (const row of (await service.listGrants(PERSON_READER, { scopeKey: permissionScopeKey(scope), subjectKey: pluginSubjectKey(FEED_PLUGIN_ID) }, { page_size: 100 })).items) {
    await service.revoke(me, row.grantId);
  }
  assert.deepEqual(await held(), [], "nothing held before it is enabled here");
  await toggle(true);
  assert.deepEqual(await held(), [{ effect: "allow", source: "install_consent" }], "enabling recorded the agreement in this space");
  await service.patchToggle(me, { scope, subjectKey: pluginSubjectKey(FEED_PLUGIN_ID), capability: pull, enabled: false });
  await toggle(false);
  await toggle(true);
  assert.equal((await held()).every(row => row.effect === "deny"), true, "the person's off stays off when enabled again");
  // 113 P3 review C-05: only the person's own press is the agreement. A call a scene runs still saves the membership and goes on to switch
  // the plugin on, recording nothing (before, it saved and then threw at the agreement, skipping the refresh).
  await toggle(false);
  for (const row of (await service.listGrants(PERSON_READER, { scopeKey: permissionScopeKey(scope), subjectKey: pluginSubjectKey(FEED_PLUGIN_ID) }, { page_size: 100 })).items) {
    await service.revoke(me, row.grantId);
  }
  const scene = { ...caller, judgment_use: { use_id: "scene-1" } };
  const before = await client.invoke(caller, getPart, {}) as VersionedPartitionPluginMembership;
  const saved = await client.invoke(scene, setPart, { changes: [{ plugin_id: builtinPluginUuid("feed"), enabled: true }], expected_revision: before.revision }) as VersionedPartitionPluginMembership;
  assert.ok(saved.plugins.includes(builtinPluginUuid("feed")), "the scene's change is saved and returned");
  assert.deepEqual(await held(), [], "a call a scene runs records no agreement");
});

// Merged from tests/project-plugin-registry.test.ts: dynamic ProjectPluginRegistry enables injected plugin UUIDs without schema edits, refuses unknown plugins, and pulls in companions.
test("ProjectPluginRegistry enables dynamically registered plugin UUIDs without schema edits, refuses unknown IDs, and adds companions", t => {
  const f = fixture(t);
  assert.throws(
    () => f.projects.commands.addProjectPlugin({ project_id: projectId, plugin_id: builtinPluginUuid("coding"), actor_id: actorId }),
    (error: unknown) => (error as { code?: string }).code === "catalog.plugin_not_found",
  );
  assert.deepEqual(f.projects.query.listProjectPlugins(projectId), []);

  const dynamic = f.open({
    has: id => registry.has(id) || id === builtinPluginUuid("coding"),
    companions: id => registry.companions(id),
  });
  const enabled = dynamic.projects.commands.addProjectPlugin({ project_id: projectId, plugin_id: builtinPluginUuid("coding"), actor_id: actorId });
  assert.ok(enabled.includes(builtinPluginUuid("coding")), "a plugin the registry knows can be enabled");
  assert.deepEqual(dynamic.projects.query.listProjectPlugins(projectId).sort(), [builtinPluginUuid("coding")]);

  const withCompanions = dynamic.projects.commands.addProjectPlugin({ project_id: otherProjectId, plugin_id: builtinPluginUuid("feed"), actor_id: actorId });
  assert.deepEqual(withCompanions.sort(), ["feed", "inbox"].map(builtinPluginUuid).sort());
});
