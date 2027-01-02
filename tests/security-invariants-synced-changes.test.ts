/** S-partition-wake-scope (120-4): what another device changed is told once it came in, to the platform alone. Two real Homes of one person, and everything between them but the network. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { ARTIFACT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { artifactSyncSelection, existingPartitionPluginHost, LocalProjectDatabase, molisWorkHostProjectReference, platformDueEntries, PREINSTALLED_LIST, projectApprovalSyncSelection, runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
import { ARTIFACTS_PROVIDER_ID, ArtifactsModule } from "@molis-ai/molis-work-module-artifacts";
import { GOALS_PLUGIN_ID, goalsActions, goalsManifest } from "@molis-ai/molis-work-plugin-goals";
import { GOALS_ACTION_PERMISSIONS } from "./fixtures/goals-permissions.js";
import { PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID, pagesActions, pagesManifest } from "@molis-ai/molis-work-plugin-pages";
import { TODO_ACTION_PERMISSIONS, todoActions, todoManifest } from "@molis-ai/molis-work-plugin-todo";
import { person } from "./fixtures/home-runtime.js";
import { keepLibraryVersion } from "./fixtures/library-versions.js";
import { syncOwnerPair } from "./fixtures/runtime-personal-sync.js";

const todo = todoManifest.plugin_uuid, PLATFORM = "system.test-listener", QUIET = { quiet_ms: 120_000, most_ms: 1_800_000 };
const selections = todoManifest.sync!.collections.map(collection => ({ plugin_uuid: todo, collection_id: collection.id }));

test("S-partition-wake-scope 120-4 what another device did to a thing is told to the platform's own waits as it came in, asleep or not, and wakes no plugin; what this device did comes back to nobody", { timeout: 120_000 }, async t => {
  const { owner, source, target } = await syncOwnerPair(t, [todo], 2), here = target.project(0).project_id, asleep = target.project(1).project_id;
  await target.host.closeProject(molisWorkHostProjectReference({ projectId: asleep, databasePath: target.project(1).database_path }));
  await existingPartitionPluginHost(target.home)!.assembly.stopPlugin(todo, asleep);
  const { due } = runningPartitionPlatformServices(target.home)!, subject = (id: string) => ({ plugin_uuid: todo, kind: "todo_item", id });
  const client = (side: typeof source, index = 0) => bindActionClient(side.actions(index), () => ({ ...person(TODO_ACTION_PERMISSIONS, side.project(index).project_id), actor_id: owner }));
  const round = async () => { for (const { sync } of [source, target, source]) { await sync.run(); assert.equal(sync.status().error, null); } await new Promise(resolve => setTimeout(resolve, 50)); };
  /** What the register has of it, told a moment after it came in. */
  const told = async (id: string, what: string, project = here) => { for (const end = Date.now() + 10_000; ; await new Promise(resolve => setTimeout(resolve, 50))) { const last = due.lastOf(project, subject(id)); if (last?.what === what || Date.now() > end) return last && [last.what, last.state]; } };
  const { item } = await client(source).invoke(todoActions.create, { title: "写会议纪要" }), { item: other } = await client(source, 1).invoke(todoActions.create, { title: "订会议室" });
  platformDueEntries(target.home, PLATFORM).subscribe(here, "any", { to: "project", ...QUIET });
  await source.sync.save({ ...source.sync.policy(), selections });
  await round(); await round();
  assert.deepEqual([await told(item.id, "made"), await told(other.id, "made", asleep)], [["made", "open"], ["made", "open"]]);
  assert.equal(existingPartitionPluginHost(target.home)!.platform(todo, asleep), undefined, "its plugin sleeps on");
  const waiting = () => due.entries({ partition_id: here }).items.filter(({ plugin_id }) => plugin_id === PLATFORM || plugin_id === "listener").map(({ plugin_id, entry_key }) => `${plugin_id}:${entry_key}`);
  assert.deepEqual(waiting(), [`${PLATFORM}:any`]);
  // A plugin that waits for the very same thing is not told of it.
  due.watch({ install_id: "listener", plugin_id: "listener", partition_id: here }, "todo", { subject: subject(item.id), ...QUIET });
  await client(source).invoke(todoActions.status, { id: item.id, status: "done" });
  await round();
  assert.deepEqual([await told(item.id, "changed"), waiting()], [["changed", "done"], [`${PLATFORM}:any`]]);
  // Done here, it goes to the other device and is no news when it comes back.
  await client(target).invoke(todoActions.update, { id: item.id, title: "写会议纪要（二稿）" });
  const mine = due.lastOf(here, subject(item.id));
  assert.ok(waiting().includes("listener:todo"), "what is done here the plugin hears of");
  await round(); await round();
  await new Promise(resolve => setTimeout(resolve, 700));
  assert.deepEqual(due.lastOf(here, subject(item.id)), mine);
  await client(source).invoke(todoActions.remove, { id: item.id });
  await round();
  assert.deepEqual(await told(item.id, "gone"), ["gone", undefined]);
});

test("S-partition-wake-scope 120-4 a result another device kept is told as one of the project's results, whether its plugin keeps it or the library does", { timeout: 120_000 }, async t => {
  const { owner, source, target } = await syncOwnerPair(t, [PAGES_PLUGIN_ID]), { project_id, database_path } = source.project(), { due } = runningPartitionPlatformServices(target.home)!;
  const client = bindActionClient(source.actions(), () => ({ ...person(PAGES_ACTION_PERMISSIONS, project_id), actor_id: owner }));
  const { document } = await client.invoke(pagesActions.create, { title: "报价" });
  const { artifact: version } = await client.invoke(pagesActions.artifactPin, { subject_id: document.id });
  const store = new LocalProjectDatabase(database_path);
  let kept: string;
  try {
    kept = (await keepLibraryVersion(source.home, new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: id => store.eventCursor(id) }), { project_id, artifact_id: "imported", version: 1, actor_id: owner,
      artifact_type_id: "io.molis.work.document", schema_version: 1, origin: { kind: "imported", file_name: "quote.json" }, title: "报价单", media_type: "application/json", producer: { plugin_id: PAGES_PLUGIN_ID }, payload: { text: "4800" } })).artifact.version_uuid;
  } finally { store.close(); }
  await source.sync.save({ ...source.sync.policy(), selections: [...pagesManifest.sync!.collections.map(({ id }) => ({ plugin_uuid: PAGES_PLUGIN_ID, collection_id: id })), artifactSyncSelection] });
  for (const { sync } of [source, target, source, target]) { await sync.run(); assert.equal(sync.status().error, null); }
  await new Promise(resolve => setTimeout(resolve, 600));
  for (const [plugin_uuid, kind, id] of [[PAGES_PLUGIN_ID, "pages_document", document.id], [ARTIFACTS_PROVIDER_ID, ARTIFACT_SUBJECT_KIND, version.version_uuid], [ARTIFACTS_PROVIDER_ID, ARTIFACT_SUBJECT_KIND, kept]] as const) assert.equal(due.lastOf(project_id, { plugin_uuid, kind, id })?.what, "made", `${kind} ${id}`);
});

test("S-partition-wake-scope 120-4 where one record is a whole board only the goals that changed are told of, each where it stands, also when one is linked to another or hands something over, and one that went into the trash is gone", { timeout: 120_000 }, async t => {
  const { owner, source, target } = await syncOwnerPair(t, [GOALS_PLUGIN_ID]), { project_id } = source.project(), services = runningPartitionPlatformServices(target.home)!, client = bindActionClient(source.actions(), () => ({ ...person(GOALS_ACTION_PERMISSIONS, project_id), actor_id: owner, user_action: { source: "web", conversation_ref: "test://board", message_ref: "test://board/link" } }));
  const reported: string[][] = [], { report } = services.due, round = async () => { reported.length = 0; for (const { sync } of [source, target, source]) { await sync.run(); assert.equal(sync.status().error, null); } await new Promise(resolve => setTimeout(resolve, 700)); return reported.sort(); };
  t.mock.method(services.due, "report", (...of: Parameters<typeof report>) => { reported.push(...of[1].filter(({ subject }) => subject.kind === "goal").map(({ subject, gone, made, state }) => [subject.id, gone ? "gone" : made ? "made" : "changed", state ?? ""])); return report.apply(services.due, of); });
  for (const goal_id of ["a", "b", "c"]) { await client.invoke(goalsActions.create, { goal_id, title: `目标 ${goal_id}`, idempotency_key: goal_id }); await client.invoke(goalsActions.note, { goal_id, body: "先看看", idempotency_key: `first-${goal_id}` }); }
  await source.sync.save({ ...source.sync.policy(), selections: [...goalsManifest.sync!.collections.map(({ id }) => ({ plugin_uuid: GOALS_PLUGIN_ID, collection_id: id })), projectApprovalSyncSelection, artifactSyncSelection] });
  await round(); await round();
  for (const id of ["a", "b", "c"]) assert.deepEqual([services.due.lastOf(project_id, { plugin_uuid: GOALS_PLUGIN_ID, kind: "goal", id })].map(last => [last?.what, last?.state]), [["made", "open"]], id);
  await client.invoke(goalsActions.note, { goal_id: "b", body: "报价到了", idempotency_key: "second" });
  assert.deepEqual(await round(), [["b", "changed", "open"]]);
  // What it is linked to, given and hands over is part of it too, wherever that is kept.
  await client.invoke(goalsActions.relationAdd, { from_goal_id: "a", to_goal_id: "b", type: "depends_on", reason: "要先订好场地", idempotency_key: "link" } as never);
  assert.deepEqual(await round(), [["a", "changed", "open"], ["b", "changed", "open"]]);
  const store = new LocalProjectDatabase(source.project().database_path);
  let version_uuid: string;
  try { version_uuid = (await keepLibraryVersion(source.home, new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: id => store.eventCursor(id) }), { project_id, artifact_id: "quote", version: 1, actor_id: owner,
    artifact_type_id: "io.molis.work.document", schema_version: 1, origin: { kind: "imported", file_name: "quote.json" }, title: "报价单", media_type: "application/json", producer: { plugin_id: GOALS_PLUGIN_ID }, payload: { text: "4800" } })).artifact.version_uuid; }
  finally { store.close(); }
  await client.invoke(goalsActions.deliverablesAdd, { goal_id: "c", reference: { version_uuid } });
  assert.deepEqual(await round(), [["c", "changed", "open"]]);
  await client.invoke(goalsActions.close, { goal_id: "c", kind: "cancel", reason: "不办了", idempotency_key: "close" } as never);
  await client.invoke(goalsActions.trash, { goal_id: "a", trashed: true, reason: "重复了", idempotency_key: "trash" });
  // Its link to the other ended with it.
  assert.deepEqual(await round(), [["a", "gone", ""], ["b", "changed", "open"], ["c", "changed", "cancelled"]]);
});

test("S-partition-wake-scope 120-4 each plugin whose things can be waited for and are synced says which of its rows they are", () => {
  const missing = PREINSTALLED_LIST.flatMap(({ manifest }) => {
    const collections = manifest.sync?.collections ?? [], watchable = (manifest.actions ?? []).flatMap(({ action }) => action.search_source?.kinds.filter(kind => kind.watchable).map(({ kind }) => kind) ?? []), told = collections.flatMap(({ subjects }) => subjects?.map(({ kind }) => kind) ?? []);
    return collections.length ? watchable.filter(kind => !told.includes(kind)).map(kind => `${manifest.name} ${kind}`) : [];
  });
  assert.deepEqual(missing, []);
});
