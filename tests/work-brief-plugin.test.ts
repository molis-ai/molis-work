import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { ActionError, bindActionClient, type ActionCallContext, type SearchEntriesPage } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, publishingActions } from "@molis-ai/molis-work-contracts/services/placement";
import { artifactsActions } from "@molis-ai/molis-work-module-artifacts";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { RISK_WRITE, riskActions, type RiskRecord } from "@molis-ai/molis-work-plugin-risk";
import { publishingProject } from "./fixtures/published-object.js";
import { createWorkBriefPlugin, WORK_BRIEF_PLUGIN_ID, WORK_BRIEF_WRITE, workBriefActions, workBriefPresentationActions, type BriefRecord, type BriefRefreshed, type BriefSaved, type BriefVersion, type BriefVersionHead, type BriefView } from "@molis-ai/molis-work-plugin-work-brief";
import { issueActions } from "../plugins/native/work-brief/dist/issue-actions.js";
import { MiniElement, parseMiniHtml } from "./fixtures/mini-element.js";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { fakeFailureView } from "./fixtures/page-request.js";
import type { PresentationOverviewPage } from "@molis-ai/molis-work-contracts/platform/presentation";
import { surfaceCompositionActions, type SurfaceDescription } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { defineSubjectContextAction, subjectContext } from "@molis-ai/molis-work-plugin-sdk";
import { dateArg, escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { WebLocale } from "@molis-ai/molis-work-app-workbench";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { pageText, pageTextScript } from "./fixtures/page-text.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { hostTextProblems, molisWorkHostProjectReference, pluginPagesFor, pluginSyncNamespace } from "@molis-ai/molis-work-app-local-host/testing";
import { openSqliteConnection, pluginLibraryFile } from "@molis-ai/molis-work-storage";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { OVERVIEW_PROVIDER_ID, OVERVIEW_TABLE, overviewReadAction, type OverviewReadResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import { syncOwnerPair } from "./fixtures/runtime-personal-sync.js";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { withoutUndo } from "./fixtures/without-undo.js";

// Work Brief in a project that has no Goals: its sources are whatever the directory offers (here Risk), read as the caller.

const ref = (definition: { capability_id: string }) => ({ capability_id: definition.capability_id });
const code = async (operation: Promise<unknown>) => { try { await operation; return "accepted"; } catch (error) { return error instanceof ActionError ? error.code : String(error); } };
/** Check the refusal and the sentence it names without depending on the reader's language. */
const refusal = async (operation: Promise<unknown>) => { try { await operation; return ["accepted"]; } catch (error) { return error instanceof ActionError ? [error.code, error.text_key] : [String(error)]; } };
const RISK_ID = "a2be2d9f-0fd8-4326-bf3a-fe0b50d0c1fe";

function mountBriefModule(context: vm.Context, host: unknown) {
  vm.runInContext(pageClientScript("work-brief"), context)(host);
}

async function fixture(t: Parameters<typeof serveHomeRuntime>[0]) {
  const f = await serveHomeRuntime(t), { host } = f;
  // Decision 42: the projects carry no Goals. The person took back the agreement that keeps it in every project before making them.
  const open = async (name: string, plugins: readonly string[] = ["risk", "work-brief"].map(builtinPluginUuid)) => {
    const here = await f.project(name);
    const revision = async () => {
      const { projects } = await (await f.request("/api/settings/project-plugins")).json() as { projects: Array<{ project_id: string; revision: string; plugins: string[] }> };
      const row = projects.find(entry => entry.project_id === here.project_id)!;
      assert.equal(row.plugins.includes(builtinPluginUuid("goals")), false, "the project has no Goals");
      return row.revision;
    };
    const path = `/api/settings/projects/${encodeURIComponent(here.project_id)}/plugins`;
    const change = async (method: "POST" | "DELETE", plugin_id: string) => {
      const answer = await f.request(path, { method, body: { plugin_id, expected_revision: await revision() } });
      assert.equal(answer.status, 200, await answer.clone().text());
    };
    for (const plugin_id of plugins) await change("POST", plugin_id);
    const client = host.actionClient(here.reference);
    const caller: ActionCallContext = person([...RISK_WRITE, ...WORK_BRIEF_WRITE, "artifact:write", "artifact:read"], here.project_id);
    const call = <O>(definition: { capability_id: string }, input: unknown, who: ActionCallContext = caller) => client.invoke(who, ref(definition), input) as Promise<O>;
    const risk = async (title: string) => (await call<{ risk: RiskRecord }>(riskActions.create, { title, statement: "s", impact: "high", likelihood: "medium" })).risk;
    const riskNow = async (id: string) => (await call<{ risk: RiskRecord }>(riskActions.get, { risk_id: id })).risk;
    return { here, call, caller, risk, riskNow, client, change };
  };
  return { f, host, open, ...await open("简报项目") };
}
let request = 0;
const once = () => "request-" + ++request;

async function allVersions(read: (page: PageRequest) => Promise<Page<BriefVersionHead>>): Promise<BriefVersionHead[]> {
  const versions: BriefVersionHead[] = [], seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const page = await read({ cursor, page_size: 7 });
    versions.push(...page.items);
    cursor = page.next_cursor;
    if (cursor !== null) { assert.ok(!seen.has(cursor), "history advances"); seen.add(cursor); }
  } while (cursor !== null);
  return versions;
}

function choose(view: BriefView, claim_id: string, take: "mine" | "theirs" = "mine") {
  const edit = view.edits.find(entry => entry.claim_id === claim_id);
  assert.ok(edit);
  return { claim_id, take, expected_edit_id: edit.edit_id };
}

test("S01/S02/S03/S11/S12 brief changes invalidate the affected slices for that brief, once committed", async t => {
  const { f, here, call, risk } = await fixture(t);
  const invalidations = t.mock.method(pluginPagesFor(f.home).events.slices, "invalidate");
  const expectChange = (id?: string, topics: string[] = []) => {
    const delivered = invalidations.mock.calls.flatMap(({ arguments: [owner, target] }) =>
      owner.plugin_uuid === WORK_BRIEF_PLUGIN_ID ? [{ partition: owner.partition_id, subjects: target.subjects, topics: [...(target.topics ?? ["self"])].sort() }] : []);
    assert.deepEqual(delivered, id ? [{ partition: here.project_id, subjects: [{ kind: "brief", id }], topics: [...topics].sort() }] : []);
    invalidations.mock.resetCalls();
  };
  const draft = { claims: [{ text: "First wording", supplied_by: "owner" }] };
  const input = { request_id: once(), draft };
  const saved = await call<BriefSaved>(workBriefActions.save, input), id = saved.brief.brief_id;
  const versionTopics = ["self", "home", "overview", "search"];
  expectChange(id, versionTopics);
  await call(workBriefActions.save, input);
  expectChange();
  assert.equal((await call<BriefRefreshed>(workBriefActions.refresh, {})).changed, false);
  expectChange();
  await risk("New source item");
  assert.equal((await call<BriefRefreshed>(workBriefActions.refresh, {})).changed, true);
  expectChange(id, versionTopics);
  await call(workBriefActions.edit, { brief_id: id, claim_id: "absent", text: null });
  expectChange();
  await call(workBriefActions.edit, { brief_id: id, claim_id: saved.version!.claims[0]!.claim_id, text: "My wording" });
  expectChange(id, versionTopics);
  const proposal = await call<BriefSaved>(workBriefActions.save, { request_id: once(), draft });
  expectChange(id, ["self"]);
  await call(workBriefActions.resolve, { brief_id: id, proposal_id: proposal.proposal!.proposal_id, discard: true });
  expectChange(id, ["self"]);
  const next = await call<BriefSaved>(workBriefActions.save, { request_id: once(), draft });
  expectChange(id, ["self"]);
  const view = await call<BriefView>(workBriefActions.get, {});
  await call(workBriefActions.resolve, { brief_id: id, proposal_id: next.proposal!.proposal_id,
    choices: next.proposal!.conflicts.map(conflict => choose(view, conflict.claim_id)) });
  expectChange(id, versionTopics);
  await call(workBriefActions.fix, { brief_id: id });
  expectChange(id, ["self", "search"]);
  await call(workBriefActions.fix, { brief_id: id });
  expectChange();
  const topic = await call<BriefSaved>(workBriefActions.save, { request_id: once(), new_topic: true, title: "Topic", draft: {
    ...draft, next: [{ text: "Discuss", why: "Decide together", act: { kind: "assistant" } }] } });
  expectChange(topic.brief.brief_id, ["self", "home", "search"]);
  await call(workBriefActions.setNext, { brief_id: topic.brief.brief_id, option_id: topic.version!.next[0]!.option_id, state: "later" });
  expectChange(topic.brief.brief_id, ["self"]);
});

test("S-agent-undo a saved draft is taken back with the edits it cleared and the proposal it replaced; the brief it made goes; refused once the brief changed", { timeout: 90_000 }, async t => {
  const { call } = await fixture(t);
  let claim_id: string | undefined;
  const claims = (text: string) => ({ claims: [{ ...(claim_id ? { claim_id } : {}), text, supplied_by: "owner" }] });
  const save = (text: string, more: object = {}) => call<BriefSaved & { change_id: string }>(workBriefActions.save, { request_id: once(), draft: claims(text), ...more });
  const revert = (change_id: string) => call(workBriefActions.revert, { change_id });
  const read = async (brief_id: string) => { const { brief, version, edits, proposal } = await call<BriefView>(workBriefActions.get, { brief_id }); return [brief!.title, version!.claims.map(claim => claim.text), edits.map(edit => edit.text), proposal?.proposal_id ?? null]; };
  const first = await save("First", { title: "Home" }), id = first.brief.brief_id;
  claim_id = first.version!.claims[0]!.claim_id;
  await call(workBriefActions.edit, { brief_id: id, claim_id, text: "Mine" });
  await assert.rejects(revert(first.change_id), { code: "work_brief.conflict" });
  const edited = await read(id);
  const waiting = await save("Theirs"), proposed = await read(id);
  assert.ok(waiting.proposal);
  const agreed = await save("Mine", { title: "Renamed" });
  assert.deepEqual(await read(id), ["Renamed", ["Mine"], [], null]);
  await assert.rejects(revert(waiting.change_id), { code: "work_brief.conflict" });
  await revert(agreed.change_id);
  assert.deepEqual(await read(id), proposed);
  await assert.rejects(revert(agreed.change_id), { code: "work_brief.not_found" });
  const again = await save("Theirs again");
  await revert(again.change_id);
  assert.deepEqual(await read(id), proposed);
  assert.deepEqual(proposed.slice(0, 3), edited.slice(0, 3));
  claim_id = undefined;
  const topic = await save("About it", { new_topic: true, title: "Topic" });
  await revert(topic.change_id);
  assert.equal((await call<Page<BriefRecord>>(workBriefActions.list, {})).items.length, 1);
});

test("S01/S02 brief list cursors cross tied updates and search pages retain their collection revision", async t => {
  const { f, here, call } = await fixture(t);
  const save = (title?: string) => call<BriefSaved>(workBriefActions.save, { request_id: once(), ...(title ? { new_topic: true, title } : {}),
    draft: { claims: [{ text: title ?? "Home", supplied_by: "owner" }] } });
  assert.deepEqual(await call(workBriefActions.list, {}), { items: [], next_cursor: null });
  const home = await save(), ids: string[] = [];
  for (const title of ["One", "Two", "Three"]) ids.push((await save(title)).brief.brief_id);
  const db = openSqliteConnection(pluginLibraryFile(partitionRoot(f.home, here.project_id), WORK_BRIEF_PLUGIN_ID));
  try { db.prepare("UPDATE briefs SET updated_at = ? WHERE scope = 'topic'").run("2020-01-01T00:00:00.000Z"); }
  finally { db.close(); }
  ids.sort();
  const first = await call<Page<BriefRecord>>(workBriefActions.list, { page_size: 2 });
  assert.deepEqual(first.items.map(brief => brief.brief_id), [home.brief.brief_id, ids[0]]);
  assert.ok(first.next_cursor);
  const newer = await save("New since page one");
  const last = await call<Page<BriefRecord>>(workBriefActions.list, { cursor: first.next_cursor, page_size: 2 });
  assert.deepEqual(last.items.map(brief => brief.brief_id), ids.slice(1));
  assert.equal(last.next_cursor, null);
  assert.deepEqual((await call<Page<BriefRecord>>(workBriefActions.list, { cursor: null, page_size: 2 })).items.map(brief => brief.brief_id),
    [home.brief.brief_id, newer.brief.brief_id]);
  const search = workBriefPresentationActions.find(action => action.capability_id === "work-brief.search.entries")!;
  const page = (cursor: string | null) => call<SearchEntriesPage>(search, { cursor, limit: 2 });
  const a = await page(null);
  assert.ok(a.next_cursor);
  const b = await page(a.next_cursor);
  assert.ok(b.next_cursor);
  const c = await page(b.next_cursor);
  assert.equal(c.next_cursor, null);
  assert.deepEqual([a, b, c].flatMap(part => part.entries.map(entry => entry.subject.id)), [home.brief.brief_id, newer.brief.brief_id, ...ids].sort());
  assert.deepEqual([b.collection_revision, c.collection_revision], [a.collection_revision, a.collection_revision]);
  await call(workBriefActions.edit, { brief_id: newer.brief.brief_id, text: "Index the changed brief" });
  assert.notEqual((await page(null)).collection_revision, a.collection_revision);
});

test("AC-M1-02 a partition's brief restores its content and retains concurrent edits without execution", { timeout: 90_000 }, async t => {
  const { owner, source, target, requests } = await syncOwnerPair(t, ["risk", "work-brief"].map(builtinPluginUuid));
  const caller = { ...person([...RISK_WRITE, ...WORK_BRIEF_WRITE, "artifact:write", "artifacts:read"], source.project().project_id), actor_id: owner };
  const call = <T>(device: typeof source, definition: Parameters<typeof ref>[0], input: unknown) => device.actions().invoke(caller, ref(definition), input) as Promise<T>;
  const a = await source.bind(WORK_BRIEF_PLUGIN_ID, "briefs"), b = await target.bind(WORK_BRIEF_PLUGIN_ID, "briefs");
  const risk = await call<{ risk: RiskRecord }>(source, riskActions.create, { title: "Do not change on restore", statement: "Monitor", impact: "high", likelihood: "low" });
  const action = (await source.actions().discover(caller)).find(view => view.capability_id === riskActions.addNote.capability_id)!;
  const saved = await call<BriefSaved>(source, workBriefActions.save, { request_id: once(), draft: {
    claims: [{ text: "Saved project topic", supplied_by: "owner" }],
    next: [{ text: "Record a note", why: "Keep the decision", act: { kind: "action", reference: { ...ref(riskActions.addNote), provider_id: action.provider.provider_id },
      input: { risk_id: risk.risk.risk_id, text: "local card input" } } }, { text: "Waiting for review", why: "Pending", act: { kind: "assistant" } }],
  } });
  const briefId = saved.brief.brief_id, options = saved.version!.next;
  await call(source, workBriefActions.setNext, { brief_id: briefId, option_id: options[1]!.option_id, state: "later" });
  // Since batch 109 the brief lives in each partition's own library (`databases.partition`), with no project column; the file is named by the plugin's UUID.
  const sql = <T>(device: typeof source, run: (db: ReturnType<typeof openSqliteConnection>) => T) => {
    const db = openSqliteConnection(pluginLibraryFile(partitionRoot(device.home, device.project().project_id), WORK_BRIEF_PLUGIN_ID));
    try { return run(db); } finally { db.close(); }
  };
  const count = (query: string, ...parameters: string[]) => sql(target, db => (db.prepare(query).get(...parameters) as { n: number }).n);
  const overview = () => sql(target, db => db.prepare(`SELECT title, summary FROM ${OVERVIEW_TABLE} WHERE kind = 'brief' AND row_id = ?`).get(briefId) as { title: string } | undefined);
  sql(source, db => db.prepare("INSERT INTO brief_next_marks(brief_id, option_id, state, card_json, actor_id, at) VALUES (?, ?, 'running', ?, ?, ?)")
    .run(briefId, options[0]!.option_id, '{"localOnly":"pending dispatch"}', owner, "2026-11-22T00:00:00Z"));

  let revision = 0;
  const syncOne = async () => {
    const mutation = a.withReplica(replica => replica.next());
    assert.ok(mutation);
    const packed = a.content!.encode(mutation.key, mutation.value);
    const value = await b.content!.decode(mutation.key, packed.value, async ref => packed.blobs.find(blob => blob.digest === ref.digest)!.bytes);
    const event = { ...mutation, value, revision: ++revision };
    const callsBefore = requests();
    await b.prepare(event);
    b.withReplica(replica => replica.receive(event));
    assert.equal(requests(), callsBefore, "restoring a record makes no outbound requests");
    a.withReplica(replica => replica.acknowledge(mutation.key, mutation.operationId, revision));
    return mutation;
  };
  // A key naming another partition is refused before anything is read or written, whatever the value says.
  const forged = a.withReplica(replica => replica.next())!, foreign = forged.key.replace(source.project().project_id, "proj-elsewhere");
  assert.notEqual(foreign, forged.key);
  assert.throws(() => b.withReplica(replica => replica.receive({ ...forged, key: foreign, revision: 99 })), { code: "actions.plugin_unavailable" });
  assert.equal(count("SELECT COUNT(*) AS n FROM briefs"), 0, "a brief keyed to another partition writes nothing here");
  assert.equal(overview(), undefined);
  const first = await syncOne();
  assert.doesNotMatch(JSON.stringify(first.value), /local card input|pending dispatch|card_json|"running"/);
  // The brief row carries no partition and no owner of its own (the target stamps its partition); its edits and next-step marks keep who made them.
  assert.doesNotMatch(JSON.stringify(first.value), /project_id/, "the brief carries no partition of its own; the target stamps its partition");
  assert.doesNotMatch(JSON.stringify(first.value), /"brief":\{[^{}]*"actor_id"/, "the brief row has no owner of its own");
  const view = () => call<BriefView>(target, workBriefActions.get, { brief_id: briefId });
  const restored = await view();
  assert.equal(restored.version!.claims[0]!.text, "Saved project topic");
  assert.equal(restored.version!.edition_id, saved.version!.edition_id, "sync preserves the edition's identity");
  assert.equal(overview()?.title, "Saved project topic", "a synced brief shows on the partition's overview as a local save would");
  assert.deepEqual(restored.version!.next[0]!.act, { kind: "assistant" });
  assert.deepEqual(restored.marks.map(mark => mark.state), ["later"]);
  assert.equal(await code(call(target, riskActions.get, { risk_id: risk.risk.risk_id })), "risk.not_found");
  assert.equal(b.withReplica(replica => replica.next()), null);

  const edit = (device: typeof source, text: string) => call<BriefSaved>(device, workBriefActions.edit, { brief_id: briefId,
    claim_id: saved.version!.claims[0]!.claim_id, text });
  await edit(source, "Incremental edit");
  await syncOne();
  const both = await view();
  assert.equal(both.version!.claims[0]!.text, "Incremental edit");
  await edit(target, "Local brief");
  const pin = () => call<{ version: BriefVersion; artifact: { version_uuid: string } }>(target, workBriefActions.fix, { brief_id: briefId });
  const local = await pin();
  await edit(source, "Remote brief");
  const update = await syncOne();
  const conflict = b.withReplica(replica => replica.inspectConflict!(update.key));
  assert.ok(conflict);
  assert.match(JSON.stringify(conflict.local), /Local brief/);
  assert.match(JSON.stringify(conflict.remote), /Remote brief/);
  assert.equal((await view()).version!.claims[0]!.text, "Local brief");
  b.withReplica(replica => replica.resolve(update.key, "remote", conflict.revision, conflict.state));
  const resolved = await view();
  assert.equal(resolved.version!.claims[0]!.text, "Remote brief");
  assert.equal(overview()?.title, "Remote brief", "the overview row follows the version a resolved conflict keeps");
  assert.equal(resolved.version!.version, local.version.version);
  assert.equal(resolved.version!.fixed, null, "the remote edition does not inherit the local pin for the same display number");
  assert.deepEqual(resolved.brief!.fixed, {});
  const history = await allVersions(page => call(target, workBriefActions.versions, { brief_id: briefId, ...page }));
  assert.equal(history[0]!.fixed, null);
  const remote = await pin();
  assert.notEqual(remote.artifact.version_uuid, local.artifact.version_uuid);
  assert.equal((await view()).version!.fixed!.version_uuid, remote.artifact.version_uuid);
  const firstSentence = async (reference: typeof local.artifact) => {
    const { selected } = await call<{ selected: { payload: { claims: Array<{ text: string }> } } }>(target, artifactsActions.read, { reference, with_content: true });
    return selected.payload.claims[0]!.text;
  };
  assert.equal(await firstSentence(local.artifact), "Local brief");
  assert.equal(await firstSentence(remote.artifact), "Remote brief");

  sql(source, db => {
    db.prepare("DELETE FROM brief_versions WHERE brief_id=?").run(briefId);
    db.prepare("DELETE FROM brief_edits WHERE brief_id=?").run(briefId);
    db.prepare("DELETE FROM brief_next_marks WHERE brief_id=?").run(briefId);
    db.prepare("DELETE FROM briefs WHERE id=?").run(briefId);
  });
  assert.equal((await syncOne()).value, null);
  await assert.rejects(view, { code: "work_brief.not_found" });
  assert.equal(count("SELECT COUNT(*) AS n FROM brief_versions WHERE brief_id=?", briefId), 0);
  assert.equal(count("SELECT COUNT(*) AS n FROM briefs"), 0);
  assert.equal(overview(), undefined, "a synced removal takes the overview row with it");
});

test("Decision 105: Work Brief keeps unknown extra fields on envelope, brief, children, rows and body_json across round-trip, conflicts and deletion", { timeout: 90_000 }, async t => {
  const { owner, source, target } = await syncOwnerPair(t, ["risk", "work-brief"].map(builtinPluginUuid));
  const projectId = source.project().project_id;
  const caller = { ...person([...RISK_WRITE, ...WORK_BRIEF_WRITE], projectId), actor_id: owner };
  const call = <T>(device: typeof source, definition: Parameters<typeof ref>[0], input: unknown) => device.actions().invoke(caller, ref(definition), input) as Promise<T>;
  const a = await source.bind(WORK_BRIEF_PLUGIN_ID, "briefs"), b = await target.bind(WORK_BRIEF_PLUGIN_ID, "briefs");
  const saved = await call<BriefSaved>(source, workBriefActions.save, { request_id: once(), draft: {
    claims: [{ text: "Forward brief claim", supplied_by: "owner" }],
    next: [{ text: "Follow up", why: "Check", act: { kind: "assistant" } }],
  } });
  const briefId = saved.brief.brief_id;
  await call(source, workBriefActions.setNext, { brief_id: briefId, option_id: saved.version!.next[0]!.option_id, state: "later" });

  const initial = a.withReplica(replica => replica.next());
  assert.ok(initial);
  type RuntimeEnvelope<T> = { sync_runtime: 1; spaceId: string; projectId: string; value: T };
  type BriefWire = {
    spaceId: string;
    brief: Record<string, unknown>;
    children: {
      brief_versions: Record<string, unknown>[];
      brief_edits: Record<string, unknown>[];
      brief_proposals: Record<string, unknown>[];
      brief_next_marks: Record<string, unknown>[];
    } & Record<string, unknown>;
  } & Record<string, unknown>;
  const unwrap = (value: unknown) => JSON.parse(JSON.stringify(value)) as RuntimeEnvelope<BriefWire>;
  const outer = unwrap(initial.value);
  const base = outer.value;
  const rawBrief = JSON.stringify(base.brief).slice(1);
  const bodyExtras = {
    brief_id: "other-brief", edition_id: RISK_ID, version: 27, base_version: 26,
    as_of: "2000-01-01T00:00:00Z", created_at: "2000-01-01T00:00:00Z",
    produced_by: { kind: "task", subject: { kind: "risk", id: RISK_ID } }, fixed: { version_uuid: RISK_ID },
  };
  const enriched = JSON.parse(JSON.stringify({
    ...base,
    envelope_tag: "wb-v2",
    brief: "@",
    children: {
      ...base.children,
      future_table: [{ id: "ft-1", note: "future" }],
      brief_versions: base.children.brief_versions.map(row => {
        const body = JSON.parse(String(row.body_json)) as Record<string, unknown>;
        Object.assign(body, bodyExtras);
        body.future_body_tag = "kept-body";
        (body.claims as Record<string, unknown>[])[0]!.future_claim_tag = "kept-claim";
        return { ...row, body_json: JSON.stringify(body), version_meta: "kept-version" };
      }),
      brief_next_marks: base.children.brief_next_marks.map(row => ({ ...row, mark_meta: "kept-mark" })),
    },
  }).replace('"brief":"@"', `"brief":{"future_brief_flag":true,"__proto__":{"polluted":true},${rawBrief}`)) as BriefWire;

  const firstEvent = { ...initial, value: { ...outer, value: enriched }, revision: 1 };
  a.withReplica(replica => replica.acknowledge(initial.key, initial.operationId, 1));
  await b.prepare(firstEvent);
  b.withReplica(replica => replica.receive(firstEvent));
  assert.deepEqual(b.withReplica(replica => replica.conflicts()), []);
  assert.equal(({} as Record<string, unknown>).polluted, undefined, "__proto__ stays data, never a prototype");
  // Body extensions survive sync but do not identify a version, its author or a pinned copy.
  const restored = await call<BriefView>(target, workBriefActions.get, { brief_id: briefId });
  assert.ok(restored.version && saved.version);
  for (const key of Object.keys(bodyExtras) as Array<keyof typeof bodyExtras>) {
    assert.deepEqual(restored.version[key], saved.version[key], key);
  }

  await call(target, workBriefActions.edit, { brief_id: briefId, claim_id: saved.version!.claims[0]!.claim_id, text: "Target edit" });
  const up = b.withReplica(replica => replica.next());
  assert.ok(up);
  const upOuter = unwrap(up.value);
  const sent = upOuter.value;
  assert.equal(sent.envelope_tag, "wb-v2");
  assert.equal(sent.brief.future_brief_flag, true);
  assert.equal(Object.getOwnPropertyDescriptor(sent.brief, "__proto__"), undefined, "ExtensionHost marshal decode does not retain __proto__ as an own property");
  assert.deepEqual(sent.children.future_table, [{ id: "ft-1", note: "future" }]);
  const originalEditionId = base.children.brief_versions[0]!.edition_id;
  const sentVersion = sent.children.brief_versions.find(row => row.edition_id === originalEditionId);
  assert.ok(sentVersion);
  assert.equal(sentVersion.version_meta, "kept-version");
  const sentBody = JSON.parse(String(sentVersion.body_json)) as { future_body_tag: string; claims: Array<{ future_claim_tag: string; text: string }> };
  assert.equal(sentBody.future_body_tag, "kept-body");
  for (const [key, value] of Object.entries(bodyExtras)) {
    assert.deepEqual(Reflect.get(sentBody, key), value, key);
  }
  assert.equal(sentBody.claims[0]!.future_claim_tag, "kept-claim");
  assert.equal(sent.children.brief_next_marks[0]!.mark_meta, "kept-mark");

  // Acknowledge target's outbound edit before testing remote deletion on target.
  b.withReplica(replica => replica.acknowledge(up.key, up.operationId, 2));

  // Held conflict keeps unknown fields via readReceived and restores them when remote wins.
  await call(source, workBriefActions.edit, { brief_id: briefId, claim_id: saved.version!.claims[0]!.claim_id, text: "Source conflict" });
  const conflictVal = structuredClone(sent);
  conflictVal.brief.future_brief_flag = "resolved-v2";
  const conflictEvent = { ...up, operationId: "wb-conflict-extra", revision: 3, value: { ...upOuter, value: conflictVal } };
  await a.prepare(conflictEvent);
  a.withReplica(replica => replica.receive(conflictEvent));
  const conflict = a.withReplica(replica => replica.inspectConflict!(initial.key));
  assert.ok(conflict);
  a.withReplica(replica => replica.resolve(initial.key, "remote", conflict.revision, conflict.state));
  await call(source, workBriefActions.setNext, { brief_id: briefId, option_id: saved.version!.next[0]!.option_id, state: "handed" });
  const after = unwrap(a.withReplica(replica => replica.next())!.value).value;
  assert.equal(after.brief.future_brief_flag, "resolved-v2");
  assert.equal(after.envelope_tag, "wb-v2");
  assert.deepEqual(after.children.future_table, [{ id: "ft-1", note: "future" }]);

  // Remote deletion clears kept extras cleanly.
  const extrasTable = `${pluginSyncNamespace(createWorkBriefPlugin().manifest, "briefs")}_replica_extras`;
  const db = openSqliteConnection(pluginLibraryFile(partitionRoot(target.home, projectId), WORK_BRIEF_PLUGIN_ID));
  try {
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM ${extrasTable}`).get() as { n: number }).n, 1);
    const delEvent = { ...initial, operationId: "wb-delete-extra", revision: 4, value: null };
    await b.prepare(delEvent);
    b.withReplica(replica => replica.receive(delEvent));
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM ${extrasTable}`).get() as { n: number }).n, 0);
  } finally { db.close(); }
});

test("WBR-10 WBR-12 a refresh reads the sources without a model, saves a version only when something changed and reports only the change", { timeout: 90_000 }, async t => {
  const { call, risk, client, caller } = await fixture(t);
  const offered = await client.discover(caller);
  assert.equal(offered.some(view => view.provider.plugin_id === "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891" && view.action.scope !== "home"), false, "nothing of Goals is offered in this project");
  assert.deepEqual(await call<BriefView>(workBriefActions.get, {}), { brief: null, version: null, proposal: null, edits: [], marks: [] });
  assert.deepEqual(await call(workBriefActions.versions, {}), { items: [], next_cursor: null });
  const first = await call<BriefRefreshed>(workBriefActions.refresh, {});
  assert.equal(first.changed, true);
  assert.equal(first.version.version, 1);
  const source = first.version.sources.find(row => row.plugin_id === RISK_ID)!;
  assert.deepEqual([source.read, source.subjects.length, source.turn], ["none", 0, "idle"].map((value, index) => index === 0 && source.summary ? "ok" : value));
  const again = await call<BriefRefreshed>(workBriefActions.refresh, {});
  assert.equal(again.changed, false);
  assert.equal(again.brief.current_version, 1, "nothing changed, nothing saved");
  const made = await risk("供应商延期");
  const moved = await call<BriefRefreshed>(workBriefActions.refresh, {});
  assert.equal(moved.changed, true);
  assert.deepEqual(moved.changes.filter(change => change.kind === "source").map(change => [change.plugin_id, change.subjects_added, change.subjects_removed]), [[RISK_ID, 1, 0]]);
  const row = moved.version.sources.find(entry => entry.plugin_id === RISK_ID)!;
  assert.deepEqual(row.subjects, [{ kind: "risk", id: made.risk_id }]);
  assert.equal(row.turn, "moving");
  assert.equal(moved.version.version, 2);
});

test("WBR-10 repeated citations and separate decisions about the same item do not create versions on every refresh", async t => {
  const { call, risk } = await fixture(t);
  const subject = { kind: "risk", id: (await risk("Late delivery")).risk_id };
  const attention = [{ subject, why: "Select a supplier" }, { subject, why: "Review the cost" }];
  const text = "Confirm delivery";
  const saved = await call<BriefSaved>(workBriefActions.save, { request_id: once(), draft: {
    claims: [{ text, cites: [subject, subject] }], attention,
  } });
  const brief_id = saved.brief.brief_id, claim_id = saved.version!.claims[0]!.claim_id;
  const unchanged = await call<BriefRefreshed>(workBriefActions.refresh, { brief_id });
  assert.deepEqual([unchanged.changed, unchanged.changes, unchanged.brief.current_version], [false, [], saved.brief.current_version]);
  assert.equal(unchanged.version.claims[0]!.cites.length, 2);
  assert.deepEqual(unchanged.version.attention.map(item => item.why), attention.map(item => item.why));
  const next = await call<BriefSaved>(workBriefActions.save, { brief_id, request_id: once(), draft: {
    claims: [{ text, claim_id, cites: [subject] }], attention: attention.slice(0, 1),
  } });
  const compare = async (version: number, compare_with: number) =>
    (await call<BriefView>(workBriefActions.get, { brief_id, version, compare_with })).changes;
  const expected = (change: string) => [{ kind: "cite", claim_id, subject, change }, { kind: "attention", subject, change }];
  assert.deepEqual(await compare(next.version!.version, saved.version!.version), expected("removed"));
  assert.deepEqual(await compare(saved.version!.version, next.version!.version), expected("added"));
});

test("WBR-03 WBR-07 a saved brief freezes what each sentence stood on; BP work-brief saves and marks a sentence with no basis or an unreadable basis, a repeated request saves once", { timeout: 90_000 }, async t => {
  const { call, risk } = await fixture(t);
  const made = await risk("供应商延期");
  const cite = { kind: "risk", id: made.risk_id };
  const draft = { claims: [{ text: "交付有延期风险。", cites: [cite] }, { text: "我已口头确认预算。", supplied_by: "owner" }],
    attention: [{ subject: cite, why: "要决定是否换供应商" }], next: [{ text: "让助理起草备选方案", why: "还没有备选", act: { kind: "assistant" } }] };
  const saved = await call<BriefSaved>(workBriefActions.save, { request_id: "r-1", draft });
  assert.equal(saved.proposal, null);
  const version = saved.version!;
  assert.deepEqual(version.claims.map(claim => [claim.text, claim.cites.map(entry => [entry.subject, entry.title, entry.revision, entry.owner_plugin_id]), claim.supplied_by]),
    [["交付有延期风险。", [[cite, "供应商延期", "1", RISK_ID]], undefined], ["我已口头确认预算。", [], "owner"]]);
  assert.equal(version.sources.find(row => row.plugin_id === RISK_ID)!.turn, "waiting", "something of this source waits for the person");
  assert.deepEqual(await call<BriefSaved>(workBriefActions.save, { request_id: "r-1", draft }), saved, "the same request returns the same result");
  assert.deepEqual((await allVersions(page => call(workBriefActions.versions, page))).map(head => head.version), [1]);
  assert.deepEqual(await refusal(call(workBriefActions.save, { request_id: "r-1", draft: { claims: [{ text: "另一份", supplied_by: "owner" }] } })),
    ["actions.request_reused", "common.error.request-reused"]);
  assert.deepEqual(await refusal(call(workBriefActions.save, { request_id: once(), draft: { claims: [{ text: "口述却带依据。", supplied_by: "owner", cites: [cite] }] } })),
    ["work_brief.invalid", "work-brief.error.owner-citations"]);
  assert.deepEqual((await allVersions(page => call(workBriefActions.versions, page))).map(head => head.version), [1], "a told sentence that carries cites saves nothing");
  // BP work-brief saves and marks (decision 70, no refusing a draft): the draft is saved; each sentence carries its own mark, stored with the version.
  const gone = { kind: "risk", id: "risk-gone" }, nobody = { kind: "nobody", id: "x" };
  const marked = await call<BriefSaved>(workBriefActions.save, { request_id: once(), draft: { claims: [{ text: "交付有延期风险。", cites: [cite] },
    { text: "没有依据的断言。" }, { text: "依据不存在。", cites: [gone] }, { text: "种类没人提供。", cites: [nobody, cite] }] } });
  assert.deepEqual((await allVersions(page => call(workBriefActions.versions, page))).map(head => head.version), [2, 1], "the marked draft is a new version");
  const stored = (await call<BriefView>(workBriefActions.get, {})).version!;
  assert.equal(stored.version, marked.version!.version);
  assert.deepEqual(stored.claims.map(claim => [claim.text, claim.no_basis, claim.cites.map(entry => [entry.subject, entry.gap, entry.title])]), [
    ["交付有延期风险。", undefined, [[cite, undefined, "供应商延期"]]],
    ["没有依据的断言。", true, []],
    ["依据不存在。", undefined, [[gone, "gone", ""]]],
    ["种类没人提供。", undefined, [[nobody, "unreadable", ""], [cite, undefined, "供应商延期"]]],
  ]);
});

async function pendingDelivery(t: Parameters<typeof fixture>[0]) {
  const { call, caller, risk } = await fixture(t);
  const cite = { kind: "risk", id: (await risk("供应商延期")).risk_id };
  const assistant: ActionCallContext = { ...caller, audience: "agent" };
  const first = await call<BriefSaved>(workBriefActions.save, { request_id: once(), draft: { claims: [{ text: "交付有延期风险。", cites: [cite] }, { text: "预算充足。", cites: [cite] }] } }, assistant);
  assert.deepEqual(first.version!.produced_by, { kind: "assistant" });
  const [a, b] = first.version!.claims.map(claim => claim.claim_id) as [string, string];
  const edited = await call<BriefSaved>(workBriefActions.edit, { brief_id: first.brief.brief_id, claim_id: a, text: "交付会晚两周。" });
  assert.equal(edited.version!.version, 2);
  assert.deepEqual(edited.version!.claims.map(claim => [claim.text, claim.edited, claim.cites.length]), [["交付会晚两周。", true, 1], ["预算充足。", undefined, 1]]);
  // A draft that words that sentence differently does not overwrite it: it waits, the brief stays at the person's version.
  const draft = { claims: [{ claim_id: a, text: "交付没有风险。", cites: [cite] }, { claim_id: b, text: "预算还有余量。", cites: [cite] }] };
  const waiting = await call<BriefSaved>(workBriefActions.save, { request_id: once(), draft }, assistant);
  assert.equal(waiting.brief.current_version, 2);
  assert.deepEqual(waiting.proposal!.conflicts, [{ claim_id: a, mine: "交付会晚两周。", theirs: "交付没有风险。" }]);
  assert.equal(waiting.brief.revision, edited.brief.revision, "a waiting proposal does not move the brief");
  return { call, assistant, first, a, b, draft, waiting };
}

test("WBR-05 a draft that disagrees with the person's own change waits as a proposal; mine, theirs and discard each leave the other side intact", { timeout: 90_000 }, async t => {
  const { call, assistant, first, a, draft, waiting } = await pendingDelivery(t);
  // B-1: a second draft while the first still waits is not refused: it disagrees too, so it takes the proposal's place (the brief stays put).
  const replaced = await call<BriefSaved>(workBriefActions.save, { request_id: once(), draft }, assistant);
  assert.equal(replaced.brief.current_version, 2);
  assert.notEqual(replaced.proposal!.proposal_id, waiting.proposal!.proposal_id);
  assert.deepEqual(replaced.proposal!.conflicts, waiting.proposal!.conflicts);
  assert.deepEqual(await refusal(call(workBriefActions.resolve, { brief_id: first.brief.brief_id, proposal_id: waiting.proposal!.proposal_id, discard: true })),
    ["work_brief.not_found", "work-brief.error.proposal-not-found"], "the replaced proposal is gone");
  const resolve = (input: Record<string, unknown>) => call<BriefSaved>(workBriefActions.resolve, { brief_id: first.brief.brief_id, proposal_id: replaced.proposal!.proposal_id, ...input });
  assert.deepEqual(await refusal(resolve({ choices: [] })), ["work_brief.invalid", "work-brief.proposal.pick-all"], "every conflict needs a choice");
  const merged = await resolve({ choices: [choose(await call<BriefView>(workBriefActions.get, {}), a)] });
  assert.equal(merged.proposal, null);
  assert.deepEqual(merged.version!.claims.map(claim => claim.text), ["交付会晚两周。", "预算还有余量。"], "the person's sentence stays, the rest of the draft is taken");
  assert.equal((await call<BriefView>(workBriefActions.get, {})).edits.length, 1, "the kept change still stands against later drafts");
  // Next round: theirs replaces the person's wording and the change is no longer held against drafts; discard leaves the brief as it was.
  const again = await call<BriefSaved>(workBriefActions.save, { request_id: once(), draft }, assistant);
  const taken = await call<BriefSaved>(workBriefActions.resolve, { brief_id: first.brief.brief_id, proposal_id: again.proposal!.proposal_id, choices: [choose(await call<BriefView>(workBriefActions.get, {}), a, "theirs")] });
  assert.deepEqual(taken.version!.claims.map(claim => claim.text), ["交付没有风险。", "预算还有余量。"]);
  assert.equal((await call<BriefView>(workBriefActions.get, {})).edits.length, 0);
  const mine = await call<BriefSaved>(workBriefActions.edit, { brief_id: first.brief.brief_id, text: "我自己补的一句。" });
  assert.deepEqual(mine.version!.claims.at(-1)!.supplied_by, "owner");
  const third = await call<BriefSaved>(workBriefActions.save, { request_id: once(), draft }, assistant);
  assert.deepEqual(third.proposal!.conflicts.map(conflict => [conflict.mine, conflict.theirs]), [["我自己补的一句。", null]]);
  const dropped = await call<BriefSaved>(workBriefActions.resolve, { brief_id: first.brief.brief_id, proposal_id: third.proposal!.proposal_id, discard: true });
  assert.equal(dropped.proposal, null);
  assert.equal(dropped.brief.current_version, mine.brief.current_version, "discarding a proposal changes nothing");
  const view = await call<BriefView>(workBriefActions.get, { compare_with: 1 });
  assert.ok(view.changes!.some(change => change.kind === "claim" && change.change === "reworded" && change.claim_id === a));
  assert.ok(view.changes!.some(change => change.kind === "claim" && change.change === "added"));
});

test("WBR-04 WBR-27 a fixed version is an artifact and read-only; later changes of the brief and of its sources leave it as it was", { timeout: 90_000 }, async t => {
  const { call, risk, riskNow } = await fixture(t);
  const made = await risk("供应商延期"), cite = { kind: "risk", id: made.risk_id };
  const saved = await call<BriefSaved>(workBriefActions.save, { request_id: once(), title: "周报", draft: { claims: [{ text: "交付有延期风险。", cites: [cite] }] } });
  const id = saved.brief.brief_id;
  type Fixed = { brief: BriefSaved["brief"]; version: BriefVersion; artifact: { version_uuid: string } };
  const fixed = await call<Fixed>(workBriefActions.fix, { brief_id: id });
  assert.equal(fixed.version.fixed!.ordinal, 1);
  assert.ok(isUuid(fixed.artifact.version_uuid));
  assert.equal(fixed.brief.fixed["1"]!.version_uuid, fixed.artifact.version_uuid);
  assert.equal(fixed.brief.revision, saved.brief.revision, "pinning does not edit a brief");
  assert.deepEqual((await call<Fixed>(workBriefActions.fix, { brief_id: id, version: 1 })).artifact, fixed.artifact, "fixing a fixed version answers with the same artifact");
  // The source changes and the brief moves on; version 1 still says what it said.
  await call(riskActions.update, { risk_id: made.risk_id, expected_revision: 1, title: "供应商已延期" });
  const moved = await call<BriefRefreshed>(workBriefActions.refresh, { brief_id: id });
  assert.deepEqual(moved.changes.filter(change => change.kind === "cite").map(change => change.kind === "cite" && change.change), ["changed"]);
  assert.equal(moved.version.claims[0]!.cites[0]!.title, "供应商已延期");
  const old = await call<BriefView>(workBriefActions.get, { brief_id: id, version: 1, compare_with: 1 });
  assert.equal(old.version!.claims[0]!.cites[0]!.title, "供应商延期");
  assert.equal(old.version!.fixed!.version_uuid, fixed.artifact.version_uuid);
  const versions = await allVersions(page => call(workBriefActions.versions, { brief_id: id, ...page }));
  assert.equal(versions.find(head => head.version === 1)!.fixed!.ordinal, 1);
  const claim = old.version!.claims[0]!.claim_id;
  // Editing the brief's words never writes to the source (WBR-17).
  const before = await riskNow(made.risk_id);
  await call<BriefSaved>(workBriefActions.edit, { brief_id: id, claim_id: claim, text: "风险已经发生。" });
  assert.deepEqual(await riskNow(made.risk_id), before);
  // The page's change lands on the current version even when the sentence went meanwhile: it comes back as the person's own words.
  const back = await call<BriefSaved>(workBriefActions.edit, { brief_id: id, claim_id: "c-gone", text: "这句被刷新去掉了。" });
  assert.deepEqual(back.version!.claims.map(claim => [claim.claim_id, claim.text, claim.supplied_by, claim.edited]).at(-1), ["c-gone", "这句被刷新去掉了。", "owner", true]);
  // A second fixed version of the same brief is the next version of the same artifact.
  const second = await call<Fixed>(workBriefActions.fix, { brief_id: id });
  assert.notEqual(second.artifact.version_uuid, fixed.artifact.version_uuid);
  assert.equal(second.version.fixed!.ordinal, 2);
  assert.equal(second.brief.fixed["1"]!.version_uuid, fixed.artifact.version_uuid);
  // Two fixes begun on the same reading keep both marks.
  const both = await Promise.all([2, 3].map(version => call<Fixed>(workBriefActions.fix, { brief_id: id, version })));
  assert.deepEqual(both.map(item => item.version.fixed!.ordinal).sort(), [3, 4]);
  const marks = (await call<BriefView>(workBriefActions.get, { brief_id: id })).brief!.fixed;
  assert.deepEqual(Object.keys(marks).sort(), ["1", "2", "3", String(second.version.version)].sort());
});

test("WBR-05 a merge uses only the edits the person reviewed, even if the same words come back", { timeout: 90_000 }, async t => {
  const { call, first, a, b, waiting } = await pendingDelivery(t);
  const brief_id = first.brief.brief_id;
  const read = () => call<BriefView>(workBriefActions.get, { brief_id });
  const resolve = (choices: unknown) => call<BriefSaved>(workBriefActions.resolve, { brief_id, proposal_id: waiting.proposal!.proposal_id, choices });
  const firstView = await read(), delivery = choose(firstView, a, "theirs");
  const second = await call<BriefSaved>(workBriefActions.edit, { brief_id, claim_id: b, text: "预算只剩一成。" });
  assert.deepEqual(second.proposal!.conflicts, [{ claim_id: a, mine: "交付会晚两周。", theirs: "交付没有风险。" }, { claim_id: b, mine: "预算只剩一成。", theirs: "预算还有余量。" }]);
  assert.equal(await code(resolve([delivery])), "work_brief.invalid", "choices miss the new conflict");
  const budget = choose(await read(), b);
  assert.equal(await code(resolve([delivery, budget, delivery])), "work_brief.invalid", "one choice per sentence");
  for (const text of [null, "交付会晚两周。", "交付会晚三周。"]) {
    const changed = await call<BriefSaved>(workBriefActions.edit, { brief_id, claim_id: a, text });
    assert.equal(changed.proposal!.conflicts.find(conflict => conflict.claim_id === a)!.mine, text);
    const before = await read();
    for (const stale of [delivery, choose(firstView, a)]) {
      assert.deepEqual(await refusal(resolve([stale, budget])), ["work_brief.conflict", "work-brief.error.changed"]);
    }
    const after = await read();
    assert.deepEqual(after, before, "a stale submission leaves the proposal and manual edits intact");
    assert.equal(after.proposal?.proposal_id, waiting.proposal!.proposal_id);
    assert.equal(after.version!.version, changed.version!.version);
    assert.equal(after.version!.claims.find(claim => claim.claim_id === a)?.text ?? null, text);
  }
  const current = await read(), choices = [choose(current, a), budget];
  const attempts = await Promise.all([code(resolve(choices)), code(resolve(choices))]);
  assert.deepEqual(attempts.sort(), ["accepted", "work_brief.not_found"]);
  const merged = await read();
  assert.equal(merged.proposal, null);
  assert.equal(merged.version!.version, current.version!.version + 1);
  assert.deepEqual(merged.edits.map(row => row.edit_id).sort(), choices.map(row => row.expected_edit_id).sort());
  assert.deepEqual(merged.version!.claims.map(claim => claim.text), ["交付会晚三周。", "预算只剩一成。"]);
});

test("WBR-17 WBR-18 WBR-25 a brief cites a risk through the directory; a later refresh shows its new state and keeps the person's words; a caller without the source sees gaps only", { timeout: 90_000 }, async t => {
  const { call, caller, risk, here } = await fixture(t);
  const made = await risk("供应商延期"), other = await risk("汇率波动");
  const cite = { kind: "risk", id: made.risk_id }, second = { kind: "risk", id: other.risk_id };
  const saved = await call<BriefSaved>(workBriefActions.save, { request_id: once(), draft: {
    claims: [{ text: "交付有延期风险。", cites: [cite] }, { text: "汇率在可控范围。", cites: [second] }], attention: [{ subject: cite, why: "要决定是否换供应商", blocked: true }] } });
  assert.equal(saved.version!.sources.find(row => row.plugin_id === RISK_ID)!.turn, "blocked");
  const id = saved.brief.brief_id, [a, b] = saved.version!.claims.map(claim => claim.claim_id) as [string, string];
  const edited = await call<BriefSaved>(workBriefActions.edit, { brief_id: id, claim_id: b, text: "汇率我自己盯着。" });
  // The owner updates the risk; one risk is closed (it leaves the overview), the saved brief still shows what it stood on then.
  await call(riskActions.update, { risk_id: made.risk_id, expected_revision: 1, title: "供应商延期两周" });
  await call(riskActions.setStatus, { risk_id: other.risk_id, expected_revision: 1, status: "closed", note: "已对冲" });
  const stored = await call<BriefView>(workBriefActions.get, {});
  assert.equal(stored.version!.claims[0]!.cites[0]!.title, "供应商延期");
  const moved = await call<BriefRefreshed>(workBriefActions.refresh, {});
  assert.equal(moved.changed, true);
  assert.deepEqual(moved.changes.map(change => change.kind === "cite" ? [change.claim_id, change.change] : change.kind === "source" ? [change.plugin_id, change.subjects_added, change.subjects_removed] : [change.kind]),
    [[RISK_ID, 0, 1], [a, "changed"], [b, "changed"]]);
  assert.deepEqual(moved.version.claims.map(claim => [claim.text, claim.edited, claim.cites[0]!.title]), [["交付有延期风险。", undefined, "供应商延期两周"], ["汇率我自己盯着。", true, "汇率波动"]]);
  assert.equal(moved.version.version, edited.version!.version + 1);
  assert.equal((await call<BriefRefreshed>(workBriefActions.refresh, {})).changed, false);
  // Without the source's permission: the source is named but unauthorized, each cite is a gap, the waiting item is not shown. The words stay.
  const narrow = person([...WORK_BRIEF_WRITE], here.project_id);
  const masked = await call<BriefView>(workBriefActions.get, {}, narrow);
  const row = masked.version!.sources.find(entry => entry.plugin_id === RISK_ID)!;
  assert.deepEqual([row.read, row.subjects, row.summary], ["unauthorized", [], undefined]);
  assert.deepEqual(masked.version!.claims.map(claim => claim.cites.map(entry => [entry.gap, entry.title])), [[["unreadable", ""]], [["unreadable", ""]]]);
  assert.deepEqual(masked.version!.attention, []);
  assert.equal(JSON.stringify(masked).includes("供应商"), masked.version!.claims[0]!.text.includes("供应商"), "no title of the source leaks");
  // BP work-brief saves and marks: a basis this caller cannot read is saved as a gap that keeps no title, not refused.
  const unread = await call<BriefSaved>(workBriefActions.save, { request_id: once(), new_topic: true, title: "读不到", draft: { claims: [{ text: "读不到的依据。", cites: [cite] }] } }, narrow);
  assert.deepEqual(unread.version!.claims[0]!.cites.map(entry => [entry.gap, entry.title, entry.owner_plugin_id]), [["unreadable", "", ""]]);
  assert.equal(JSON.stringify(unread).includes("供应商"), false, "no title of the source leaks through a save");
  // A refresh by an assistant or a workflow that reaches less gets back only what it may see, and writes none of its gaps into the brief.
  const unseen = await call<BriefRefreshed>(workBriefActions.refresh, {}, { ...narrow, audience: "agent" });
  assert.equal(unseen.changed, false);
  assert.deepEqual(unseen.version.claims.map(claim => claim.cites.map(entry => [entry.gap, entry.title])), [[["unreadable", ""]], [["unreadable", ""]]]);
  assert.deepEqual([unseen.version.attention, unseen.version.sources.find(entry => entry.plugin_id === RISK_ID)!.read], [[], "unauthorized"]);
  assert.equal(JSON.stringify(unseen).includes("供应商延期两周"), false, "no title of the source leaks through a refresh");
  const kept = await call<BriefView>(workBriefActions.get, {});
  assert.equal(kept.brief!.current_version, moved.version.version, "the narrower caller's refresh saved nothing");
  assert.deepEqual(kept.version!.claims.map(claim => claim.cites[0]!.gap), [undefined, undefined]);
  // The person's own refresh with less reach does record the gaps; reading again clears them even though the objects did not change.
  const lost = await call<BriefRefreshed>(workBriefActions.refresh, {}, narrow);
  assert.equal(lost.changed, true);
  const back = await call<BriefRefreshed>(workBriefActions.refresh, {});
  assert.equal(back.changed, true, "a basis that reads again is a change");
  assert.deepEqual(back.version.claims.map(claim => [claim.cites[0]!.gap, claim.cites[0]!.title]), [[undefined, "供应商延期两周"], [undefined, "汇率波动"]]);
  assert.ok(back.changes.some(change => change.kind === "cite" && change.change === "changed"));
  void caller;
});

test("WBR-06 WBR-07 a next step runs the prepared action once as the person; a changed object or a second click does not run it; later and handed are only marks", { timeout: 90_000 }, async t => {
  const { call, caller, client, risk, riskNow } = await fixture(t);
  const made = await risk("供应商延期"), other = await risk("汇率波动");
  const views = await client.discover(caller);
  const reference = (definition: { capability_id: string }) => {
    const view = views.find(row => row.capability_id === definition.capability_id)!;
    return { capability_id: view.capability_id, provider_id: view.provider.provider_id };
  };
  const cite = { kind: "risk", id: made.risk_id };
  // BP work-brief saves and marks: a step whose input does not fit, or whose action is not offered, is saved as unavailable and never runs.
  const unfit = await call<BriefSaved>(workBriefActions.save, { request_id: once(), new_topic: true, title: "不可用", draft: { claims: [{ text: "一句。", cites: [cite] }], next: [
    { text: "坏输入", why: "x", act: { kind: "action", reference: reference(riskActions.addNote), input: { risk_id: made.risk_id } } },
    { text: "没人提供", why: "y", act: { kind: "action", reference: { capability_id: "nobody.step.run", provider_id: "nobody" }, input: {} } }] } });
  assert.deepEqual(unfit.version!.next.map(option => [option.text, option.act]), [["坏输入", { kind: "unavailable" }], ["没人提供", { kind: "unavailable" }]]);
  for (const option of unfit.version!.next) assert.deepEqual(await refusal(call(workBriefActions.runNext, { brief_id: unfit.brief.brief_id, option_id: option.option_id })),
    ["work_brief.option_stale", "work-brief.next.unavailable-note"]);
  const saved = await call<BriefSaved>(workBriefActions.save, { request_id: once(), draft: { claims: [{ text: "交付有延期风险。", cites: [cite] }], next: [
    { text: "记一笔进展", why: "已联系备选", subject: cite, act: { kind: "action", reference: reference(riskActions.addNote), input: { risk_id: made.risk_id, text: "已联系备选供应商" } } },
    { text: "关闭汇率风险", why: "已对冲", act: { kind: "action", reference: reference(riskActions.setStatus), input: { risk_id: other.risk_id, expected_revision: 1, status: "closed", note: "已对冲" } } },
    { text: "让助理起草备选方案", why: "还没有备选", act: { kind: "assistant" } },
  ] } });
  const id = saved.brief.brief_id, [note, close, hand] = saved.version!.next.map(option => option.option_id) as [string, string, string];
  type Mark = { mark: { state: string; card?: { status: string } } };
  const ran = await call<Mark>(workBriefActions.runNext, { brief_id: id, option_id: note });
  assert.equal(ran.mark.state, "done");
  const events = await call<{ events: Array<{ text?: string | null }> }>(riskActions.get, { risk_id: made.risk_id });
  assert.equal(JSON.stringify(events).split("已联系备选供应商").length - 1, 1, "the action ran once, in the owner's own record");
  assert.deepEqual(await refusal(call(workBriefActions.runNext, { brief_id: id, option_id: note })), ["work_brief.option_stale", "work-brief.error.step-handled"]);
  assert.equal(JSON.stringify(await call(riskActions.get, { risk_id: made.risk_id })).split("已联系备选供应商").length - 1, 1);
  // The object the second option would change has moved since the brief was saved: nothing runs.
  await call(riskActions.update, { risk_id: other.risk_id, expected_revision: 1, title: "汇率波动加大" });
  assert.deepEqual(await refusal(call(workBriefActions.runNext, { brief_id: id, option_id: close })), ["work_brief.option_stale", "work-brief.next.stale-note"]);
  assert.equal((await riskNow(other.risk_id)).status, "open");
  assert.equal(await code(call(workBriefActions.runNext, { brief_id: id, option_id: hand })), "work_brief.invalid");
  const marks = async (state: string | null, option = hand) => (await call<{ marks: Array<{ option_id: string; state: string }> }>(workBriefActions.setNext, { brief_id: id, option_id: option, state })).marks.find(mark => mark.option_id === option)?.state;
  assert.equal(await marks("later"), "later");
  assert.equal(await marks("handed"), "handed");
  assert.equal(await marks(null), undefined);
  assert.equal(await code(call(workBriefActions.setNext, { brief_id: id, option_id: note, state: "later" })), "work_brief.conflict", "an option that ran is not re-marked");
  assert.equal(await code(call(workBriefActions.setNext, { brief_id: id, option_id: "gone", state: "later" })), "work_brief.option_stale");
  // Only the person runs a next step: the assistant cannot click a live, non-stale option for them.
  const freshForAgent = await call<BriefSaved>(workBriefActions.save, { request_id: once(), draft: { claims: [], next: [
    { text: "记进展（仅限本人）", why: "验证非人类拦截", act: { kind: "action", reference: reference(riskActions.addNote), input: { risk_id: made.risk_id, text: "助理不应执行" } } },
  ] } });
  const freshOptionId = freshForAgent.version!.next[0]!.option_id;
  assert.equal(await code(call(workBriefActions.runNext, { brief_id: freshForAgent.brief.brief_id, option_id: freshOptionId }, { ...caller, audience: "agent" })), "actions.forbidden");
  assert.equal(JSON.stringify(await call(riskActions.get, { risk_id: made.risk_id })).includes("助理不应执行"), false);

  // A blank note passes the input schema but the owner refuses it when called. The page can read only its own and shared words.
  const blank = await call<BriefSaved>(workBriefActions.save, { request_id: once(), draft: { claims: [], next: [
    { text: "记进展", why: "跟进", act: { kind: "action", reference: reference(riskActions.addNote), input: { risk_id: made.risk_id, text: "  " } } },
  ] } });
  const step = { brief_id: blank.brief.brief_id, option_id: blank.version!.next[0]!.option_id };
  const failed = await call<{ mark: BriefView["marks"][number] }>(workBriefActions.runNext, step);
  assert.equal(failed.mark.state, "failed");
  assert.ok(failed.mark.card);
  assert.deepEqual(failed.mark.card.failure, { code: "risk.invalid", text_key: "risk.error.note-empty" });
  assert.deepEqual(failed.mark.card.outcome, { owner: "workbench", key: "common.error.invalid" });
  const reread = (await call<BriefView>(workBriefActions.get, { brief_id: step.brief_id })).marks.find(mark => mark.option_id === step.option_id);
  assert.deepEqual(reread?.card?.failure, failed.mark.card.failure);
  assert.deepEqual(reread?.card?.outcome, failed.mark.card.outcome);
});

test("WBR-22 POLISH-82 with Work Brief in the project its card carries the opening sentences for the one home, beside every plugin's own card; taken out, the same home is what is left", { timeout: 90_000 }, async t => {
  const { call, caller, risk, change } = await fixture(t);
  const before = new Set(hostTextProblems());
  const home = () => call<SurfaceDescription>(surfaceCompositionActions.compose, { slot: { kind: "home" } }, person([...caller.permissions], caller.project_id));
  const card = (description: SurfaceDescription) => description.groups.find(group => group.kind === "plugin" && group.owner_plugin_id === WORK_BRIEF_PLUGIN_ID);
  // Installed and nothing written yet: an invitation in its own words, no sentence, and nothing starts by itself.
  const unwritten = card(await home())?.plugin_card?.lede;
  // A word of the card is a key of the plugin's own words, bound to it.
  const keyed = (word: unknown) => { const { owner, key } = (word ?? {}) as { owner?: string; key?: string }; return [owner, key]; };
  assert.deepEqual([unwritten?.sentences, keyed(unwritten?.invite?.text), keyed(unwritten?.invite?.action)],
    [[], [WORK_BRIEF_PLUGIN_ID, "work-brief.presentation.invite"], [WORK_BRIEF_PLUGIN_ID, "work-brief.presentation.invite-action"]]);
  const made = await risk("供应商延期");
  await call<BriefSaved>(workBriefActions.save, { request_id: once(), draft: { claims: [{ text: "交付有延期风险。", cites: [{ kind: "risk", id: made.risk_id }] }] } });
  const withBrief = await home();
  // One home (specs/screen-polish §八之二): the brief is its opening sentences, on the brief's own card.
  assert.deepEqual(withBrief.groups.map(group => group.kind).filter(kind => kind !== "attention" && kind !== "plugin" && kind !== "outline"), []);
  assert.equal(withBrief.groups[0]?.kind, "attention", "nothing is placed ahead of what waits for the person");
  const lede = card(withBrief)?.plugin_card?.lede;
  assert.deepEqual(lede?.sentences, [{ text: "交付有延期风险。", sources: [RISK_ID] }], "each sentence names the plugins it stands on");
  assert.deepEqual([keyed(lede?.label), lede?.invite], [[WORK_BRIEF_PLUGIN_ID, "work-brief.presentation.lede-label"], undefined]);
  assert.ok(lede?.as_of);
  const cards = (description: SurfaceDescription) => description.groups.filter(group => group.kind === "plugin").map(group => [group.owner_plugin_id, group.state]);
  assert.ok(cards(withBrief).some(([owner, state]) => owner === RISK_ID && state === "ok"), "the source keeps its own card");
  // Its overview is the same public read every plugin gives, no model. The project's own brief is the page's sentences, not a row of it.
  const overview = await call<PresentationOverviewPage>(workBriefPresentationActions.find(action => action.capability_id.endsWith("presentation.overview"))!, {});
  assert.deepEqual([overview.items, overview.lede?.sentences.length], [[], 1]);
  // Taken out of the project: no sentences, the other plugins' cards as before, and the source's facts untouched.
  await change("DELETE", builtinPluginUuid("work-brief"));
  const basic = await home();
  assert.equal(card(basic)?.plugin_card?.lede, undefined);
  assert.ok(cards(basic).some(([owner, state]) => owner === RISK_ID && state === "ok"));
  // What is left of it (the card that offers to add it back) is WBR-23, below.
  // Put back: the brief is still there (its data follows the plugin's lifecycle, not the page's).
  await change("POST", builtinPluginUuid("work-brief"));
  assert.equal((await call<BriefView>(workBriefActions.get, {})).version!.claims.length, 1);
  assert.equal(card(await home())?.plugin_card?.lede?.sentences.length, 1);
  assert.deepEqual(hostTextProblems().filter(problem => !before.has(problem) && problem.key === "work-brief.presentation.home-title"), [], "finishing an index update during removal needs no reader locale");
  // Astral-plane text beyond the former shared preview limit stays intact without splitting surrogate pairs.
  const astralClaim = "a" + "🚀".repeat(601);
  await call<BriefSaved>(workBriefActions.save, { request_id: once(), draft: { claims: [{ text: astralClaim, cites: [{ kind: "risk", id: made.risk_id }] }] } });
  const astral = card(await home())?.plugin_card?.lede?.sentences[0]?.text ?? "";
  assert.equal(astral, astralClaim, "lede sentence keeps all 602 code points instead of UTF-16 slicing or splitting a surrogate pair");
});

// WBR-23, batch 109-3: taking a plugin out is the partition's membership; the Home's one install table keeps its row, read here as the card.
test("WBR-23 taken out of the project, what is left of Work Brief on the home is the card that offers to add it back",
  { timeout: 90_000 }, async t => {
  const { call, caller, change } = await fixture(t);
  const compose = () => call<SurfaceDescription>(surfaceCompositionActions.compose, { slot: { kind: "home" } }, person([...caller.permissions], caller.project_id));
  // The person takes it out from the home they have open, where it runs and so has its row in the Home's install table.
  assert.ok((await compose()).groups.some(group => group.kind === "plugin" && group.owner_plugin_id === WORK_BRIEF_PLUGIN_ID));
  await change("DELETE", builtinPluginUuid("work-brief"));
  const home = await compose();
  const cards = home.groups.filter(group => group.kind === "plugin").map(group => [group.owner_plugin_id, group.state]);
  assert.deepEqual(cards.find(([owner]) => owner === WORK_BRIEF_PLUGIN_ID), [WORK_BRIEF_PLUGIN_ID, "disabled"], "what is left of it is the card that offers to add it back");
});

// WBR-23 (user 2026-11-29): one added and taken out before any partition ever ran it has no row in the Home's install table to keep; its card
// is drawn from the build's Manifest, offering to add it back through the project's membership as the card from a row does.
test("WBR-23 a plugin taken out of a project before it ever ran anywhere still leaves the card that offers to add it back", { timeout: 90_000 }, async t => {
  const { home, host, project } = await serveHomeRuntime(t);
  const here = await project("从没运行过");
  const catalog = host.ensureWebCatalog(home, openMolisWorkProjectCatalog);
  for (const verb of ["addProjectPlugin", "removeProjectPlugin"] as const) {
    await catalog.withCatalog({ homeDirectory: home }, open => { open[verb]({ project_id: here.project_id, plugin_id: builtinPluginUuid("work-brief"), actor_id: "test" }); });
  }
  // The person who may change the project's plugins (`projects:settings`) is the one offered to add it back.
  const composed = await host.actionClient(here.reference).invoke(person([...WORK_BRIEF_WRITE, "projects:settings"], here.project_id), ref(surfaceCompositionActions.compose),
    { slot: { kind: "home" } }) as SurfaceDescription;
  const card = composed.groups.find(group => group.kind === "plugin" && group.owner_plugin_id === WORK_BRIEF_PLUGIN_ID);
  assert.equal(card?.state, "disabled", "the card that offers to add it back");
  assert.equal(card?.plugin_card?.enable?.kind, "project_membership", "adding it back is the project's membership, as from a row");
});

// WBR-24, batch 109: the person's briefs across partitions are the platform's overview (`overview.read@1`), not a personal brief of Work
// Brief's own: each partition's home brief keeps one overview row in the same commit as its version, its title and its next sentences.
test("WBR-24 each partition's brief is one row of the person's overview, read across partitions; deleting a project takes only its row", { timeout: 120_000 }, async t => {
  const { f, host, open, call, risk, here } = await fixture(t);
  const second = await open("另一个项目");
  const a = await risk("供应商延期"), b = await second.risk("汇率波动");
  const save = (via: typeof call, cite: { kind: string; id: string }, opening: string) => via<BriefSaved>(workBriefActions.save, { request_id: once(), draft: {
    claims: [{ text: opening, cites: [cite] }, { text: "还没有人跟进。", cites: [cite] }], next: [{ text: "让助理跟进", why: "还没人跟", act: { kind: "assistant" } }] } });
  await save(call, { kind: "risk", id: a.risk_id }, "要决定是否换供应商。");
  await save(second.call, { kind: "risk", id: b.risk_id }, "要决定是否对冲。");
  const me = person([], null);
  const briefs = async () => ((await host.homeActionClient().invoke(me, { ...overviewReadAction, provider_id: OVERVIEW_PROVIDER_ID }, { kinds: ["brief"] })) as OverviewReadResult).items
    .map(row => [row.partition_id, row.plugin_id, row.fields.title, row.fields.summary]).sort();
  assert.deepEqual(await briefs(), [
    [here.project_id, WORK_BRIEF_PLUGIN_ID, "要决定是否换供应商。", "还没有人跟进。"], [second.here.project_id, WORK_BRIEF_PLUGIN_ID, "要决定是否对冲。", "还没有人跟进。"]].sort(),
    "one row per partition's brief: its opening sentence and the ones after it, nothing of the cited object");
  // A new version of one brief changes only that partition's row, in the same commit.
  await call<BriefSaved>(workBriefActions.save, { request_id: once(), brief_id: (await call<BriefView>(workBriefActions.get, {})).brief!.brief_id,
    draft: { claims: [{ text: "已换供应商。", cites: [{ kind: "risk", id: a.risk_id }] }] } });
  assert.deepEqual((await briefs()).find(([partition]) => partition === here.project_id), [here.project_id, WORK_BRIEF_PLUGIN_ID, "已换供应商。", undefined]);
  // Deleting one project removes its row and nothing of the other's.
  const deleted = await f.request(`/api/settings/projects/${here.project_id}/delete`, { method: "POST", body: { delete_confirmed: true, idempotency_key: "wb-delete" } });
  assert.equal(deleted.status, 200, await deleted.clone().text());
  assert.deepEqual(await briefs(), [[second.here.project_id, WORK_BRIEF_PLUGIN_ID, "要决定是否对冲。", "还没有人跟进。"]]);
  assert.equal((await second.call<BriefView>(workBriefActions.get, {})).version!.claims.length, 2);
});


test("WBR-03 a basis that is gone keeps the gone gap and withholds its title, then comes back when it reads again", { timeout: 90_000 }, async t => {
  const { call, host, here } = await fixture(t);
  const reader = defineSubjectContextAction("probe.subject.read", "probe", "Probe", []);
  let gone = false;
  const remove = host.actionRegistry(here.reference).registerProvider({ provider: { provider_id: "probe", title: "Probe", kind: "system", project_id: here.project_id },
    definitions: [reader], handlers: [{ ...reader, handle: () => {
      if (gone) throw new ActionError("probe.not_found", "Probe not found", { kind: "not_found", text_key: "common.error.not-found" });
      return subjectContext({ subject: { kind: "probe", id: "p1" }, revision: "1", title: "探针", content: "探针的正文" });
    } }] });
  t.after(remove);
  const saved = await call<BriefSaved>(workBriefActions.save, { request_id: once(), draft: { claims: [{ text: "探针还在。", cites: [{ kind: "probe", id: "p1" }] }] } });
  assert.equal(saved.version!.claims[0]!.cites[0]!.title, "探针");
  gone = true;
  const masked = await call<BriefView>(workBriefActions.get, {});
  const cited = masked.version!.claims[0]!.cites[0]!;
  assert.deepEqual([cited.gap, cited.title], ["gone", ""]);
  gone = false;
  const back = await call<BriefView>(workBriefActions.get, {});
  assert.deepEqual([back.version!.claims[0]!.cites[0]!.gap, back.version!.claims[0]!.cites[0]!.title], [undefined, "探针"]);
});

test("WBR-25 a replacement source with the same kind and id cannot confirm another owner's saved facts", async t => {
  const { call, host, here } = await fixture(t);
  const subject = { kind: "probe", id: "reading" };
  const register = (provider_id: string, title: string) => {
    const reader = defineSubjectContextAction("probe.subject.read", "probe", "Probe", []);
    return host.actionRegistry(here.reference).registerProvider({ provider: { provider_id, title, kind: "system", project_id: here.project_id },
      definitions: [reader], handlers: [{ ...reader, handle: () => subjectContext({ subject, revision: "1", title, content: title }) }] });
  };
  const remove = register("first", "Review terms");
  const input = { request_id: once(), draft: { claims: [{ text: "Follow up", cites: [subject] }],
    attention: [{ subject, why: "Keep the original offer private" }] } };
  const saved = await call<BriefSaved>(workBriefActions.save, input);
  const brief_id = saved.brief.brief_id;
  assert.equal(saved.version!.claims[0]!.cites[0]!.owner_plugin_id, "first");
  assert.equal(saved.version!.attention.length, 1);
  remove();
  const stop = register("second", "Independent discussion");
  const check = (version: BriefVersion) => {
    const cite = version.claims[0]!.cites[0]!;
    assert.deepEqual([cite.owner_plugin_id, cite.gap, cite.title, version.attention], ["", "unreadable", "", []]);
  };
  check((await call<BriefView>(workBriefActions.get, { brief_id })).version!);
  check((await call<BriefSaved>(workBriefActions.save, input)).version!);
  check((await call<BriefRefreshed>(workBriefActions.refresh, { brief_id })).version);
  check((await call<{ version: BriefVersion }>(workBriefActions.fix, { brief_id })).version);
  stop();
  t.after(register("first", "Review terms"));
  const visible = (await call<BriefRefreshed>(workBriefActions.refresh, { brief_id })).version;
  assert.deepEqual(visible.claims[0]!.cites.map(cite => cite.title), ["Review terms"]);
  assert.deepEqual(visible.attention.map(item => item.why), ["Keep the original offer private"]);
});

test("WBR-06 WBR-25 only the original step source can restore the button and the receipt", { timeout: 90_000 }, async t => {
  const { host, here, call, client, caller, risk } = await fixture(t);
  const subject = { kind: "probe", id: "reading" };
  const register = (provider_id: string) => {
    const reader = defineSubjectContextAction("probe.subject.read", "probe", "Probe", []);
    return host.actionRegistry(here.reference).registerProvider({ provider: { provider_id, title: "Probe", kind: "system", project_id: here.project_id },
      definitions: [reader], handlers: [{ ...reader, handle: () => subjectContext({ subject, revision: "1", title: "Same title", content: "Same text" }) }] });
  };
  const first = await risk("First target"), second = await risk("Second target");
  const notes = async (risk_id: string) => (await call<{ events: Array<{ kind: string; detail: { text?: string } }> }>(
    riskActions.get, { risk_id })).events.filter(event => event.kind === "note").map(event => event.detail.text);
  const action = (await client.discover(caller)).find(row => row.capability_id === riskActions.addNote.capability_id)!;
  const reference = { ...ref(riskActions.addNote), provider_id: action.provider.provider_id };
  const remove = register("first");
  const input = { request_id: once(), draft: { claims: [{ text: "Read the original brief", cites: [subject] }],
    next: [first, second].map(({ risk_id }) => ({ text: "Record the update", why: "Keep the decision", subject,
      act: { kind: "action", reference, input: { risk_id, text: "Private note" } } })) } };
  const { brief: { brief_id }, version } = await call<BriefSaved>(workBriefActions.save, input);
  type Step = { brief_id: string; option_id: string };
  const [done, pending] = version!.next.map(({ option_id }) => ({ brief_id, option_id })) as [Step, Step];
  const read = () => call<BriefView>(workBriefActions.get, { brief_id });
  await call(workBriefActions.runNext, done);
  const original = await read();
  assert.equal(original.version!.next[1]!.act.kind, "card");
  assert.ok(original.marks[0]!.card);
  remove();
  assert.equal((await read()).marks[0]!.card, undefined);

  // The step was read before the switch. Even with no intervening page refresh, the old click must stop at the write.
  const stop = register("second");
  const rejected = await code(call(workBriefActions.runNext, pending));
  assert.deepEqual({ rejected, notes: await notes(second.risk_id) }, { rejected: "work_brief.option_stale", notes: [] });
  assert.equal(await code(call(workBriefActions.setNext, { ...pending, state: "handed" })), "work_brief.option_stale");
  const hidden = await read();
  assert.equal(hidden.marks[0]!.card, undefined);
  assert.equal(hidden.marks.length, 1);
  for (const body of [hidden.version!, (await call<BriefSaved>(workBriefActions.save, input)).version!,
    (await call<BriefRefreshed>(workBriefActions.refresh, { brief_id })).version]) {
    assert.equal(body.claims[0]!.text, "Read the original brief");
    assert.equal(body.claims[0]!.cites[0]!.gap, "unreadable");
    for (const option of body.next) {
      assert.deepEqual([option.text, option.why], ["Record the update", "Keep the decision"]);
      assert.equal(option.act.kind, "unavailable");
      assert.equal(option.subject, undefined);
    }
    assert.ok(!JSON.stringify(body.next).includes("Private note"));
  }
  const readers = await Promise.all((["zh", "en", "ja"] as const).map(async locale => ({ ...await mountBriefReader(t, call, locale), text: pageText(locale, "work-brief") })));
  const runButton = (html: string) => html.split("<button").map(part => part.split(">")[0]!)
    .find(tag => tag.includes('data-wb-value="' + pending.option_id + '"') && tag.includes('data-wb-act="run-next"'));
  for (const { text, html, waitUntil } of readers) {
    await waitUntil(() => html().includes("Read the original brief"), "retained wording");
    assert.ok(html().includes(text("work-brief.next.source-unreadable")));
    assert.ok(runButton(html())?.includes("disabled"));
    assert.ok(!html().includes("First target") && !html().includes("Second target"));
    assert.ok(!html().includes('data-wb-act="hand-next"'));
  }
  stop();
  t.after(register("first"));
  assert.deepEqual((await read()).marks[0]!.card, original.marks[0]!.card);
  for (const { refresh, html, text } of readers) {
    await refresh();
    assert.ok(!html().includes(text("work-brief.next.source-unreadable")));
    assert.ok(runButton(html()) && !runButton(html())!.includes("disabled"));
  }
  await call(workBriefActions.runNext, pending);
  for (const step of [done, pending]) assert.equal(await code(call(workBriefActions.runNext, step)), "work_brief.option_stale");
  assert.deepEqual(await notes(first.risk_id), ["Private note"]);
  assert.deepEqual(await notes(second.risk_id), ["Private note"]);
});

test("WBR-06 the action target itself cannot switch owners and an in-flight receipt needs its original reader too", { timeout: 90_000 }, async t => {
  const { host, open } = await fixture(t);
  const { here, call } = await open("Step outcome", [WORK_BRIEF_PLUGIN_ID]);
  const registry = host.actionRegistry(here.reference);
  const subject = { kind: "risk", id: "assigned-risk" };
  const reader = defineSubjectContextAction("probe.subject.read", subject.kind, "Record", []);
  const register = (provider_id: string) => registry.registerProvider({
    provider: { provider_id, title: "Provider", kind: "system", project_id: here.project_id },
    definitions: [reader], handlers: [{ ...reader, handle: () => subjectContext({ subject, revision: "1", title: "Original target", content: "Record" }) }],
  });
  const write = { ...riskActions.addNote, capability_id: "probe.note.add" };
  let calls = 0, close = register("original");
  t.after(registry.registerProvider({ provider: { provider_id: "writer", title: "Writer", kind: "system", project_id: here.project_id },
    definitions: [write], handlers: [{ ...write, handle: () => {
      calls++;
      close();
      return { risk_id: subject.id, revision: 2,
        event: { event_id: "recorded", kind: "note", actor_id: "writer", detail: { text: "Saved" }, at: new Date().toISOString() } };
    } }] }));
  const { brief: { brief_id }, version } = await call<BriefSaved>(workBriefActions.save, { request_id: once(),
    draft: { claims: [], next: [{ text: "Add note", why: "Record the decision",
      act: { kind: "action", reference: { ...ref(write), provider_id: "writer" }, input: { risk_id: subject.id, text: "Saved" } } }] } });
  const option = version!.next[0]!, step = { brief_id, option_id: option.option_id };
  assert.ok(option.act.kind === "card" && option.act.card.target?.id === subject.id);
  const read = () => call<BriefView>(workBriefActions.get, { brief_id });
  close();
  const stop = register("different");
  assert.equal((await read()).version!.next[0]!.act.kind, "unavailable");
  assert.equal(await code(call(workBriefActions.runNext, step)), "work_brief.option_stale");
  assert.equal(calls, 0);
  stop();
  close = register("original");
  const { mark } = await call<{ mark: BriefView["marks"][number] }>(workBriefActions.runNext, step);
  assert.equal(calls, 1);
  assert.equal(mark.state, "done");
  assert.equal(mark.card, undefined, "the reader was removed before the writer returned");
  assert.equal((await read()).marks[0]!.card, undefined);
  t.after(register("original"));
  assert.equal((await read()).marks[0]!.card?.target?.id, subject.id);
  assert.equal(await code(call(workBriefActions.runNext, step)), "work_brief.option_stale");
  assert.equal(calls, 1);
});

test("WBR-07 clear an interrupted step after replacement and reopen, then retry the same inbound write", { timeout: 90_000 }, async t => {
  const { owner, source, target } = await syncOwnerPair(t, ["risk", "work-brief"].map(builtinPluginUuid), 2);
  const here = target.project(), host = target.host;
  const reference = molisWorkHostProjectReference({ projectId: here.project_id, databasePath: here.database_path });
  const caller = { ...person([...RISK_WRITE, ...WORK_BRIEF_WRITE], here.project_id), actor_id: owner };
  const call = <O>(definition: Parameters<typeof ref>[0], input: unknown, who: ActionCallContext = caller) =>
    target.actions().invoke(who, ref(definition), input) as Promise<O>;
  const other = (definition: Parameters<typeof ref>[0], input: unknown) =>
    target.actions(1).invoke({ ...caller, project_id: target.project(1).project_id }, ref(definition), input);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let calls = 0;
  const probe = { ...riskActions.addNote, capability_id: "probe.step.run",
    action: { ...withoutUndo(riskActions.addNote).action, subject_kinds: [], scheduling: "concurrent" as const } };
  t.after(host.actionRegistry(reference).registerProvider({ provider: { provider_id: "probe", title: "Probe", kind: "system", project_id: here.project_id },
    definitions: [probe], handlers: [{ ...probe, handle: async ctx => {
      calls++;
      entered.resolve();
      await release.promise;
      await ctx.beforeEffect();
      throw new Error("cancelled step reached its effect");
    } }] }));
  const claims = [{ text: "审阅", supplied_by: "owner" }];
  const first = await call<BriefSaved>(workBriefActions.save, { request_id: once(), draft: { claims, next: [{ text: "核对记录", why: "待核实",
    act: { kind: "action", reference: { ...ref(probe), provider_id: "probe" }, input: { risk_id: "r1", text: "进度" } } }] } });
  const brief_id = first.brief.brief_id, option_id = first.version!.next[0]!.option_id, step = { brief_id, option_id };
  const abort = new AbortController();
  const run = code(call(workBriefActions.runNext, step, { ...caller, signal: abort.signal }));
  await entered.promise;
  try {
    assert.deepEqual(await refusal(call(workBriefActions.runNext, step)), ["work_brief.option_stale", "work-brief.next.state.running"]);
    assert.equal(await code(call(workBriefActions.setNext, { ...step, state: null })), "work_brief.conflict");
  } finally { abort.abort(); release.resolve(); }
  await run;
  await call(workBriefActions.save, { request_id: once(), brief_id, draft: { claims, next: [] } });
  assert.equal(await host.closeProject(reference), true);
  await target.openProjects();
  const view = await call<BriefView>(workBriefActions.get, { brief_id });
  assert.deepEqual(view.version!.next, []);
  assert.deepEqual(view.marks.map(mark => [mark.option_id, mark.state]), [[option_id, "unknown"]]);
  await assert.rejects(other(workBriefActions.get, { brief_id }), { code: "work_brief.not_found" });
  await assert.rejects(other(workBriefActions.setNext, { ...step, state: null }), { code: "work_brief.not_found" });
  const binding = await target.bind(WORK_BRIEF_PLUGIN_ID, "briefs");
  const local = binding.withReplica(replica => replica.next());
  assert.ok(local);
  const { key } = local;
  const peer = await source.bind(WORK_BRIEF_PLUGIN_ID, "briefs");
  const firstEvent = { ...local, revision: 1 };
  await peer.prepare(firstEvent);
  peer.withReplica(replica => replica.receive(firstEvent));
  binding.withReplica(replica => replica.acknowledge(key, local.operationId, 1));
  const restored = await source.actions().invoke(caller, ref(workBriefActions.get), { brief_id }) as BriefView;
  const remoteText = "另一台设备核对后的结论";
  await source.actions().invoke(caller, ref(workBriefActions.edit), { brief_id,
    claim_id: restored.version!.claims[0]!.claim_id, text: remoteText });
  const update = peer.withReplica(replica => replica.next());
  assert.ok(update);
  assert.equal(update.key, key);
  const event = { ...update, revision: 2 };
  await binding.prepare(event);
  binding.withReplica(replica => replica.receive(event));
  const pending = binding.withReplica(replica => replica.inspectConflict!(key));
  assert.ok(pending);
  assert.deepEqual(pending.remote, JSON.parse(JSON.stringify(event.value)));
  assert.throws(() => binding.withReplica(replica => replica.resolve(key, "remote", pending.revision, pending.state)), { code: "work_brief.conflict" });
  assert.equal(await code(call(workBriefActions.runNext, step)), "work_brief.option_stale");
  await call(workBriefActions.setNext, { ...step, state: null });
  const reviewed = binding.withReplica(replica => replica.inspectConflict!(key));
  assert.ok(reviewed);
  binding.withReplica(replica => replica.resolve(key, "remote", reviewed.revision, reviewed.state));
  assert.deepEqual(binding.withReplica(replica => replica.conflicts()), []);
  const received = await call<BriefView>(workBriefActions.get, { brief_id });
  assert.equal(received.version!.claims[0]!.text, remoteText);
  assert.deepEqual(received.marks, []);
  assert.equal(calls, 1);
});

test("F-plugins-rest-w2-03: offline devices creating the partition's home brief converge on one sync key and a second home brief yields a structured conflict", { timeout: 90_000 }, async t => {
  const { owner, space, source, target } = await syncOwnerPair(t, ["risk", "work-brief"].map(builtinPluginUuid));
  const projectId = source.project().project_id;
  const caller = { ...person([...RISK_WRITE, ...WORK_BRIEF_WRITE], projectId), actor_id: owner };
  const call = <T>(device: typeof source, definition: Parameters<typeof ref>[0], input: unknown) => device.actions().invoke(caller, ref(definition), input) as Promise<T>;
  const a = await source.bind(WORK_BRIEF_PLUGIN_ID, "briefs"), b = await target.bind(WORK_BRIEF_PLUGIN_ID, "briefs");

  // Both devices independently create the partition's home brief offline (no personal brief since batch 109: the partition's brief is in its own library).
  const homeA = await call<BriefSaved>(source, workBriefActions.save, { request_id: once(), draft: { claims: [{ text: "Device A home", supplied_by: "owner" }] } });
  const homeB = await call<BriefSaved>(target, workBriefActions.save, { request_id: once(), draft: { claims: [{ text: "Device B home", supplied_by: "owner" }] } });
  assert.notEqual(homeA.brief.brief_id, homeB.brief.brief_id, "independently created briefs have independent public identities");

  let revision = 0;
  const delivered: string[] = [];
  while (true) {
    const mutation = a.withReplica(replica => replica.next());
    if (!mutation) break;
    const packed = a.content!.encode(mutation.key, mutation.value);
    const value = await b.content!.decode(mutation.key, packed.value, async ref => packed.blobs.find(blob => blob.digest === ref.digest)!.bytes);
    const event = { ...mutation, value, revision: ++revision };
    await b.prepare(event);
    b.withReplica(replica => replica.receive(event));
    a.withReplica(replica => replica.acknowledge(mutation.key, mutation.operationId, revision));
    delivered.push(mutation.key);
  }
  assert.equal(delivered.length, 1, "the singleton home brief transfers");
  for (const key of delivered) {
    const conflict = b.withReplica(replica => replica.inspectConflict!(key));
    assert.ok(conflict, `conflict on shared singleton key ${key}`);
    assert.doesNotMatch(conflict.reason, /UNIQUE constraint|ERR_SQLITE_ERROR|briefs\./i);
    b.withReplica(replica => replica.resolve(key, "remote", conflict.revision, conflict.state));
  }
  assert.deepEqual(b.withReplica(replica => replica.conflicts()), []);
  assert.equal((await call<BriefView>(target, workBriefActions.get, {})).version!.claims[0]!.text, "Device A home");

  // Defense-in-depth: a second home brief under another id arriving alongside the existing one fails cleanly without raw SQLite errors.
  const otherId = "brief-other";
  // The key has the delivered brief's shape (this partition's), naming another id.
  const otherKey = JSON.stringify([projectId, JSON.stringify([projectId, "brief", otherId])]);
  assert.notEqual(otherKey, delivered[0]);
  const otherEvent = {
    key: otherKey, operationId: "second-home-op", base: 0, revision: ++revision,
    value: {
      sync_runtime: 1,
      spaceId: space.spaceId,
      projectId,
      value: {
        spaceId: space.spaceId,
        brief: { id: otherId, scope: "home", title: "", current_version: 0,
          created_at: "2026-11-22T00:00:00.000Z", updated_at: "2026-11-22T00:00:00.000Z" },
        children: { brief_versions: [], brief_edits: [], brief_proposals: [], brief_next_marks: [] },
      },
    },
  };
  await b.prepare(otherEvent);
  b.withReplica(replica => replica.receive(otherEvent));
  const otherConflict = b.withReplica(replica => replica.inspectConflict!(otherKey));
  assert.ok(otherConflict);
  assert.doesNotMatch(otherConflict.reason, /UNIQUE constraint|ERR_SQLITE_ERROR|briefs\./i);
});

test("F-plugins-rest-w2-04 / B-2: a brief keeps as many sentences as it is given — edit and resolve pass 40, an agreeing draft replaces the waiting proposal, every version past 60 stays, and sync carries them", { timeout: 90_000 }, async t => {
  const { owner, source } = await syncOwnerPair(t, ["risk", "work-brief"].map(builtinPluginUuid));
  const caller = { ...person([...RISK_WRITE, ...WORK_BRIEF_WRITE], source.project().project_id), actor_id: owner };
  const call = <T>(definition: Parameters<typeof ref>[0], input: unknown) => source.actions().invoke(caller, ref(definition), input) as Promise<T>;
  const a = await source.bind(WORK_BRIEF_PLUGIN_ID, "briefs");

  const forty = Array.from({ length: 40 }, (_, i) => ({ text: `结论 ${i + 1}`, supplied_by: "owner" as const }));
  const saved = await call<BriefSaved>(workBriefActions.save, { request_id: once(), draft: { claims: forty } });
  const briefId = saved.brief.brief_id;
  const added = await call<BriefSaved>(workBriefActions.edit, { brief_id: briefId, text: "第 41 条结论" });
  assert.equal(added.version!.claims.length, 41);
  // Edit claim #1, then save a fresh 41-claim draft that drops the person's sentences: resolving with "mine" keeps them on top of the 41.
  const firstClaim = saved.version!.claims[0]!.claim_id;
  await call<BriefSaved>(workBriefActions.edit, { brief_id: briefId, claim_id: firstClaim, text: "本人保留第 1 条" });
  const proposed = await call<BriefSaved>(workBriefActions.save, {
    request_id: once(), brief_id: briefId,
    draft: { claims: Array.from({ length: 41 }, (_, i) => ({ text: `新提案 ${i + 1}`, supplied_by: "owner" as const })) },
  });
  assert.ok(proposed.proposal);
  // A resolve that leaves a conflict without a choice is still refused, and the refusal leaves the proposal as it was.
  await assert.rejects(call(workBriefActions.resolve, {
    brief_id: briefId, proposal_id: proposed.proposal.proposal_id, choices: [],
  }), { code: "work_brief.invalid" });
  const view = await call<BriefView>(workBriefActions.get, { brief_id: briefId });
  assert.deepEqual(view.proposal, proposed.proposal, "failed resolve must leave proposal intact");
  const merged = await call<BriefSaved>(workBriefActions.resolve, {
    brief_id: briefId, proposal_id: proposed.proposal.proposal_id,
    choices: proposed.proposal.conflicts.map(conflict => choose(view, conflict.claim_id)),
  });
  const texts = merged.version!.claims.map(claim => claim.text);
  assert.ok(texts.length > 41 && texts.includes("本人保留第 1 条") && texts.includes("第 41 条结论") && texts.includes("新提案 41"), JSON.stringify(texts.length));
  const history = () => allVersions(page => call(workBriefActions.versions, { brief_id: briefId, ...page }));
  assert.deepEqual((await history()).map(head => head.version), Array.from({ length: merged.version!.version }, (_, i) => merged.version!.version - i), "every version stays");
  // A newer draft that agrees with the person's change is saved as a new version, and the proposal still waiting goes (WBR-05).
  const waitingAgain = await call<BriefSaved>(workBriefActions.save, { request_id: once(), brief_id: briefId, draft: { claims: [{ claim_id: firstClaim, text: "另一种写法", supplied_by: "owner" as const }] } });
  assert.ok(waitingAgain.proposal);
  // The draft words every sentence the person changed or added the way the person did.
  const personal = (await call<BriefView>(workBriefActions.get, { brief_id: briefId })).edits.filter(edit => edit.text !== null);
  assert.ok(personal.some(edit => edit.claim_id === firstClaim && edit.text === "本人保留第 1 条"));
  const agreeing = await call<BriefSaved>(workBriefActions.save, {
    request_id: once(), brief_id: briefId,
    draft: { claims: [...personal.map(edit => ({ claim_id: edit.claim_id, text: edit.text!, supplied_by: "owner" as const })), { text: "同意后的新句", supplied_by: "owner" as const }] },
  });
  assert.equal(agreeing.proposal, null);
  assert.equal(agreeing.brief.current_version, merged.brief.current_version + 1);
  assert.deepEqual(agreeing.version!.claims.map(claim => claim.text), [...personal.map(edit => edit.text), "同意后的新句"]);
  assert.equal((await call<BriefView>(workBriefActions.get, { brief_id: briefId })).proposal, null, "the older proposal is gone");
  // Past 60 versions every one is still kept: nothing prunes old versions.
  let latest = agreeing;
  for (let index = 0; index < 61; index++) latest = await call<BriefSaved>(workBriefActions.edit, { brief_id: briefId, text: `补充 ${index + 1}` });
  assert.ok(latest.version!.version > 60);
  assert.deepEqual((await history()).map(head => head.version), Array.from({ length: latest.version!.version }, (_, i) => latest.version!.version - i), "every version past 60 stays");
  const mutation = a.withReplica(replica => replica.next());
  assert.ok(mutation, "replica.next() serializes a brief past 40 sentences");
});

test("WBR-11 what other plugins and drafts wrote is shown as text: markup in a title, a sentence or a reason builds no element and runs nothing", { timeout: 60_000 }, async t => {
  const { f, here, call, caller } = await fixture(t);
  const mark = (name: string) => `<img src=x onerror="window.__wb_ran='${name}'"><script>window.__wb_ran='${name}'</script>`;
  const escapedMark = (name: string) => escapeHtml(mark(name));
  const supplier = (await call<{ risk: RiskRecord }>(riskActions.create, {
    title: `延期 ${mark("title")}`,
    statement: mark("statement"),
    impact: "high",
    likelihood: "medium",
  })).risk;
  const cite = { kind: "risk", id: supplier.risk_id };
  const saved = await call<BriefSaved>(workBriefActions.save, {
    request_id: once(),
    title: `简报 ${mark("brief")}`,
    draft: {
      claims: [{ text: `交付有风险 ${mark("claim")}`, cites: [cite] }],
      attention: [{ subject: cite, why: `要决定 ${mark("why")}` }],
      next: [{ text: `起草 ${mark("next")}`, why: mark("next-why"), act: { kind: "assistant" } }],
    },
  }, { ...caller, audience: "agent" });
  const claimId = saved.version!.claims[0]!.claim_id;

  // 1. Mount the real Work Brief client bundle in node:vm against the real work-brief actions and open the cite popover.
  let bodyHtml = "";
  const bodyListeners = new Map<string, Array<(event: unknown) => void>>();
  const slotCalls: Array<{ slot_id: string; subjects: unknown[] }> = [];
  const makeStub = () => ({
    textContent: "",
    innerHTML: "",
    className: "",
    setAttribute() {},
    remove() {},
  });
  const bodyNode = {
    scrollTop: 0,
    get innerHTML() { return bodyHtml; },
    set innerHTML(next: string) { bodyHtml = next; },
    contains: () => true,
    querySelector: () => null,
    querySelectorAll: (selector: string) => {
      if (selector !== "[data-wb-slot]") return [];
      const slots: Array<{ dataset: Record<string, string> }> = [];
      for (const m of bodyHtml.matchAll(/data-wb-slot="([^"]+)"\s+data-kind="([^"]*)"\s+data-id="([^"]*)"/gu)) {
        slots.push({ dataset: { wbSlot: m[1]!, kind: m[2]!, id: m[3]! } });
      }
      return slots;
    },
    addEventListener(type: string, fn: (event: unknown) => void) { (bodyListeners.get(type) ?? bodyListeners.set(type, []).get(type)!).push(fn); },
  };
  const rootNode = {
    dataset: {},
    querySelector: (selector: string) => selector === "[data-work-brief-body]" ? bodyNode : null,
    appendChild() {},
  };
  const actionMap = new Map<string, { capability_id: string }>([
    ["work-brief.briefs.get", workBriefActions.get],
    ["work-brief.versions.list", workBriefActions.versions],
    ["work-brief.issues.list", issueActions.read],
  ]);
  const stop = new AbortController();
  const cleanups: Array<() => void> = [];
  t.after(() => { stop.abort(); for (const c of cleanups) c(); });
  const wbWin = Object.assign(new EventTarget(), { __wb_ran: undefined as unknown });
  const wbDoc = Object.assign(new EventTarget(), {
    documentElement: { lang: "zh" },
    activeElement: null,
    createElement: () => makeStub(),
  });
  class FakeHtmlElement {}
  const wbCtx = vm.createContext({
    window: wbWin,
    document: wbDoc,
    HTMLElement: FakeHtmlElement,
    CustomEvent,
    Event,
    CSS: { escape: (v: string) => v },
    setTimeout,
    clearTimeout,
    console,
  });
  vm.runInContext(pageTextScript("zh", "work-brief", "risk"), wbCtx);
  const wbHost = {
    root: rootNode,
    projectTitle: () => "简报项目",
    mountPluginClient: () => ({
      signal: stop.signal,
      listen: (target: { addEventListener(t: string, fn: (e: unknown) => void): void }, type: string, fn: (e: unknown) => void) => {
        target.addEventListener(type, fn);
        return () => {};
      },
      own: (fn: () => void) => { cleanups.push(fn); },
    }),
    onRefresh: () => () => {},
    invokeAction: async (actionRef: { capability_id: string }, input: unknown) => {
      const def = actionMap.get(actionRef.capability_id);
      assert.ok(def, `unexpected action ${actionRef.capability_id}`);
      return call(def, input);
    },
    readRefusal: () => null,
    view: {
      surfaceSlot: (_el: unknown, spec: { slot_id: string; subjects: unknown[] }) => {
        slotCalls.push(spec);
        return { ready: Promise.resolve(), dispose() {} };
      },
    },
  };
  mountBriefModule(wbCtx, wbHost);
  const waitUntil = async (ready: () => boolean, label: string, inspect: () => string) => {
    for (let i = 0; i < 200; i++) {
      if (ready()) return;
      await new Promise<void>(resolve => setTimeout(resolve, 10));
    }
    assert.fail(`timed out waiting for ${label}; html=${inspect().slice(0, 600)}`);
  };
  // The page opens on the scheduled issues; the main brief is one press from there.
  await waitUntil(() => bodyHtml.includes('data-wb-act="main"'), "Work Brief initial load", () => bodyHtml);
  const toMain = { ...{ dataset: { wbAct: "main" }, disabled: false, matches: () => false, getAttribute: () => null }, closest: (selector: string): unknown => selector === "[data-wb-act]" ? toMain : null };
  for (const fn of bodyListeners.get("click") ?? []) fn({ target: toMain, preventDefault() {} });
  await waitUntil(() => bodyHtml.includes("wb-claims"), "the main brief", () => bodyHtml);

  // Open the footnote citation popover so the Risk owner's title renders inside .wb-pop as well.
  const citeKey = `cite:${claimId}:0`;
  const fakeCiteBtn = {
    dataset: { wbAct: "pop", wbValue: citeKey },
    disabled: false,
    matches: () => false,
    getAttribute: () => null,
    closest: (selector: string) => selector === "[data-wb-act]" ? fakeCiteBtn : null,
  };
  for (const fn of bodyListeners.get("click") ?? []) fn({ target: fakeCiteBtn, preventDefault() {} });
  await waitUntil(() => bodyHtml.includes("wb-pop"), "Work Brief citation popover", () => bodyHtml);

  // Every markup string across brief title, sentence, citation owner title, attention reason, next step & reason renders strictly as escaped text.
  assert.doesNotMatch(bodyHtml, /<img\b|<script\b/iu, "Work Brief page must create zero <img> or <script> elements from plugin/draft content");
  for (const name of ["brief", "claim", "title", "why", "next", "next-why"]) {
    assert.ok(bodyHtml.includes(escapedMark(name)), `escaped markup for '${name}' must be shown literally as text`);
  }
  assert.equal(wbWin.__wb_ran, undefined, "no script ran in the Work Brief frame");
  assert.ok(slotCalls.length > 0, "other plugins' objects stay confined to shell slots");

  // 2. Verify the project's Home lede renderer (shipped molisWorkHomeView.mountHome) escapes the lede sentence identically.
  const homeResp = await f.request(`/projects/${encodeURIComponent(here.project_id)}/api/host/surface-home`, { method: "POST", body: {} });
  assert.equal(homeResp.status, 200, await homeResp.clone().text());
  const homeDisplay = await homeResp.json() as Record<string, unknown>;
  const bundleResp = await f.request("/assets/molis-work-workbench.js");
  assert.equal(bundleResp.status, 200);
  const bundleText = await bundleResp.text();
  const afterReq = bundleText.slice(UI_REQUEST_CLIENT_SCRIPT.length);
  // Stop at the shipped Home declaration. The next program may share its strict mode.
  const script = ts.createSourceFile("workbench.js", afterReq, ts.ScriptTarget.Latest);
  const homeDeclaration = script.statements.find(statement => ts.isVariableStatement(statement)
    && statement.declarationList.declarations.some(({ name }) => ts.isIdentifier(name) && name.text === "molisWorkHomeView"));
  assert.ok(homeDeclaration, "molisWorkHomeView declaration found in workbench bundle");
  const homeBundle = afterReq.slice(0, homeDeclaration.end);
  assert.match(homeBundle, /^"use strict";var molisWorkHomeView=/u);

  let groupsHtml = "";
  const homeLocation = {
    origin: "http://127.0.0.1",
    pathname: `/projects/${here.project_id}/`,
    search: "",
    hash: "",
    href: `http://127.0.0.1/projects/${here.project_id}/`,
  };
  const homeWin = Object.assign(new EventTarget(), {
    __wb_ran: undefined as unknown,
    location: homeLocation,
    history: { replaceState() {}, pushState() {} },
    scrollTo() {},
    setInterval: () => 0,
    clearInterval() {},
  });
  const homeDoc: Record<string, unknown> = Object.assign(new EventTarget(), {
    documentElement: { lang: "zh" },
    hidden: false,
    activeElement: null,
    location: homeLocation,
    defaultView: homeWin,
    querySelector: () => null,
    createElement: (tag?: string) => {
      if (tag === "template") {
        return {
          get innerHTML() { return groupsHtml; },
          set innerHTML(next: string) { groupsHtml = next; },
          content: { querySelectorAll: () => [], children: [] },
        };
      }
      return makeHomeNode();
    },
  }) as unknown as Record<string, unknown>;
  const makeHomeNode = (isGroups = false) => {
    const node = Object.assign(new EventTarget(), {
      ownerDocument: homeDoc,
      isConnected: true,
      hidden: false,
      open: false,
      textContent: "",
      dataset: {} as Record<string, string>,
      children: [] as unknown[],
      firstElementChild: null,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      get innerHTML() { return isGroups ? groupsHtml : ""; },
      set innerHTML(next: string) { if (isGroups) groupsHtml = next; },
      getAttribute: () => null,
      setAttribute() {},
      removeAttribute() {},
      hasAttribute: () => false,
      closest: () => null,
      contains: () => false,
      querySelector: () => null,
      querySelectorAll: () => [],
      insertBefore() {},
      replaceChildren() {},
      appendChild() {},
      remove() {},
      focus() {},
      close() { this.open = false; },
    });
    return node;
  };
  homeDoc.body = makeHomeNode();
  const groupsEl = makeHomeNode(true), statusEl = makeHomeNode(), marginEl = makeHomeNode(), versionEl = makeHomeNode(), peekEl = makeHomeNode(), peekContentEl = makeHomeNode();
  peekEl.querySelector = ((sel: string) => sel === "[data-home-peek-content]" ? peekContentEl : null) as never;
  const homeRoot = makeHomeNode();
  homeRoot.querySelector = ((sel: string) => ({
    "[data-home-groups]": groupsEl,
    "[data-home-status]": statusEl,
    "[data-home-margin]": marginEl,
    "[data-home-version]": versionEl,
    "[data-home-peek]": peekEl,
  })[sel] ?? null) as never;
  class FakeObserver { observe() {} disconnect() {} unobserve() {} takeRecords() { return []; } }
  const homeCtx = vm.createContext({
    window: homeWin,
    molisWorkRequest: async () => ({ sessions: [], sources: [], total: 0 }),
    document: homeDoc,
    location: homeLocation,
    history: homeWin.history,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    HTMLElement: FakeHtmlElement,
    HTMLTextAreaElement: class extends FakeHtmlElement {},
    HTMLInputElement: class extends FakeHtmlElement {},
    Element: FakeHtmlElement,
    Node: FakeHtmlElement,
    MutationObserver: FakeObserver,
    ResizeObserver: FakeObserver,
    IntersectionObserver: FakeObserver,
    CustomEvent,
    Event,
    AbortController,
    AbortSignal,
    DOMException,
    URL,
    URLSearchParams,
    TextDecoder,
    TextEncoder,
    FormData,
    Headers,
    CSS: { escape: (v: string) => v },
    requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
    cancelAnimationFrame: clearTimeout,
    queueMicrotask,
    structuredClone,
    crypto: globalThis.crypto,
    performance,
    navigator: { onLine: true },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    console,
  });
  vm.runInContext(pageTextScript("zh", "work-brief", "risk"), homeCtx);
  browserModule("shell/subscribe", homeCtx);
  vm.runInContext(homeBundle, homeCtx);
  const homeView = vm.runInContext("molisWorkHomeView", homeCtx) as { mountHome(h: Record<string, unknown>): { sync(invalidate?: boolean): Promise<void>; dispose?(): void } };
  const mountedHome = homeView.mountHome({
    shown: () => !homeDoc.hidden,
    root: homeRoot,
    read: async () => homeDisplay,
    navigationFrom: () => () => false,
    market() {},
    picker() {},
    write() {},
    settingsHref: (s: string) => "/settings/" + s,
    offers: () => ({ clear() {}, mount() {} }),
    projectKey: here.project_id,
    translate: vm.runInContext("t.text", homeCtx) as (k: string) => string,
    receipt() {},
    changed() {},
    offerApi: async () => ({}),
    routePrefix: `/projects/${here.project_id}`,
    headers: () => ({}),
    words: async () => {},
  });
  t.after(() => mountedHome.dispose?.());
  await mountedHome.sync();
  await waitUntil(() => groupsHtml.includes(`data-home-lede="${WORK_BRIEF_PLUGIN_ID}"`), "project home lede render", () => groupsHtml);
  assert.ok(groupsHtml.includes(`data-home-lede="${WORK_BRIEF_PLUGIN_ID}"`), "project home renders Work Brief's lede");
  assert.ok(groupsHtml.includes(escapedMark("claim")), "project home lede renders claim markup strictly as escaped text");
  assert.doesNotMatch(groupsHtml, /<img\b|<script\b/iu, "project home renders zero <img> or <script> elements from draft or plugin content");
  assert.equal(homeWin.__wb_ran, undefined, "nothing ran in the shell either");
});

// LQ-03
for (const author of ["user", "agent"] as const) test(`WBR-04 WBR-25 publishing after revocation preserves the original pin and filters the new copy (${author} draft)`, async t => {
  const { host, personal, project } = await serveHomeRuntime(t);
  const source = await personal([WORK_BRIEF_PLUGIN_ID, RISK_ID]);
  const destination = await project("Review", [WORK_BRIEF_PLUGIN_ID]);
  const own = bindActionClient(host.actionClient(source.reference), () => person([...WORK_BRIEF_WRITE, ...RISK_WRITE, "artifact:write", "artifacts:read"], source.project_id));
  const me = bindActionClient(host.homeActionClient(), () => person([PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION]));
  const { risk } = await own.invoke(riskActions.create, { title: "Private supplier", statement: "Delay", impact: "high", likelihood: "medium" });
  const cite = { kind: "risk", id: risk.risk_id };
  const writer = author === "user" ? own : bindActionClient(host.actionClient(source.reference), (): ActionCallContext => ({
    ...person([...WORK_BRIEF_WRITE, ...RISK_WRITE], source.project_id), audience: "agent", principal: { kind: "assistant" },
  }));
  const { brief, version } = await writer.invoke(workBriefActions.save, { request_id: once(), draft: {
    claims: [{ text: "Check delivery", cites: [cite] }], attention: [{ subject: cite, why: "Private escalation" }],
  } });
  assert.ok(version?.sources.every(row => row.names === undefined), "display labels stay out of the writer's result");
  const pin = () => own.invoke(workBriefActions.fix, { brief_id: brief.brief_id });
  const first = await runWithLocale("en", pin);
  const subject = { kind: "brief", id: brief.brief_id };
  const publish = () => me.invoke(publishingActions.publish, { subject, to_partition_ids: [destination.project_id] });
  const changed = async () => (await me.invoke(publishingActions.targets, { subject })).changed;
  const original = await publish();
  assert.equal(original.publication.version.asset_uuid, first.artifact.version_uuid);
  const here = { project_id: destination.project_id, reference_id: original.targets[0]!.reference_id! };
  const read = (version_uuid: string, locale: WebLocale = "en") => runWithLocale(locale, async () =>
    (await me.invoke(publishingActions.open, { ...here, version_uuid })).file.data);
  const full = await read(first.artifact.version_uuid);
  assert.ok(full.includes("Private supplier") && full.includes("Private escalation"));
  const originalVersion = first.version, originalCite = originalVersion.claims[0]!.cites[0]!;
  assert.ok(originalVersion.sources.every(row => row.names === undefined), "translation tables stay out of the action response");
  for (const locale of ["zh", "en", "ja"] as const) {
    const markdown = await read(first.artifact.version_uuid, locale);
    const text = pageText(locale, "work-brief");
    assert.equal(markdown.split("\n")[0], "# " + text("work-brief.presentation.home-title"));
    assert.ok(markdown.includes(text("work-brief.fixed.heading", { time: dateArg(originalVersion.as_of, "datetime"), version: originalVersion.version })));
    assert.ok(markdown.includes(text("work-brief.fixed.citation", { title: originalCite.title, revision: originalCite.revision })));
    assert.ok(markdown.includes("Check delivery") && markdown.includes("Private escalation"));
    const risk = originalVersion.sources.find(row => row.plugin_id === RISK_ID);
    assert.ok(risk?.read === "ok" && risk.read_at);
    const sourceLine = text("work-brief.fixed.source-read", {
      name: pageText(locale, "risk")("risk.directory.name"), status: text("work-brief.read.ok"), time: dateArg(risk.read_at, "datetime"),
    });
    assert.ok(markdown.includes(sourceLine), sourceLine);
    assert.equal(await runWithLocale(locale, changed), false, "viewing another language does not change the pin");
  }
  assert.equal(await changed(), false);

  await setServiceSwitch(host.permissions!.service, RISK_ID, source.project_id, "risk:read", false);
  const visible = (await own.invoke(workBriefActions.get, {})).version!;
  assert.equal(visible.claims[0]!.cites[0]!.gap, "unreadable");
  assert.equal(await changed(), true, "the original pin contains information no longer visible");
  const published = await publish();
  const uuid = published.publication.version.asset_uuid;
  assert.notEqual(uuid, first.artifact.version_uuid);
  const filtered = await read(uuid);
  assert.ok(filtered.includes("Check delivery"));
  for (const locale of ["zh", "en", "ja"] as const) {
    const text = pageText(locale, "work-brief", "risk");
    const line = text("work-brief.fixed.source", { name: text("risk.directory.name"), status: text("work-brief.read.unauthorized") });
    assert.ok((await read(uuid, locale)).includes(line), "the source stays named after permission is revoked");
  }
  assert.ok(!filtered.includes("Private supplier") && !filtered.includes("Private escalation"));
  const { selected } = await own.invoke(artifactsActions.read, { reference: { version_uuid: uuid }, with_content: true });
  const body = selected!.payload as { claims: Array<{ cites: unknown[] }>; attention: unknown[] };
  assert.deepEqual(body.claims[0]!.cites, [{ gap: "unreadable" }], "the new bytes keep no title, source id or revision");
  assert.deepEqual(body.attention, []);
  const fixed = await pin();
  assert.equal(fixed.artifact.version_uuid, uuid);
  assert.deepEqual(fixed.version.claims, visible.claims);
  assert.deepEqual(fixed.version.attention, []);
  assert.equal(await changed(), false);
  assert.equal(await read(first.artifact.version_uuid), full);
});

test("a published home brief saves as a separate topic without source actions, not the project's home", async t => {
  const { personal, project, publish } = await publishingProject(t, createWorkBriefPlugin().manifest);
  const saveHome = (text: string) => ({ request_id: once(), draft: { claims: [{ text, supplied_by: "owner" as const }] } });
  const own = await project.invoke(workBriefActions.save, saveHome("Project home"));
  const original = await personal.invoke(workBriefActions.save, { ...saveHome("Agreed scope"), title: "Review" });
  const { file, save } = await runWithLocale("ja", () => publish("brief", original.brief.brief_id));
  assert.ok(file.data.includes("Agreed scope"));
  assert.ok(file.data.includes(pageText("ja", "work-brief")("work-brief.claim.owner")));
  const id = await save();
  const copy = await project.invoke(workBriefActions.get, { brief_id: id });
  assert.equal(copy.brief!.scope, "topic");
  const claim = copy.version!.claims[0]!;
  assert.equal(claim.text, "Agreed scope");
  assert.notEqual(claim.claim_id, original.version!.claims[0]!.claim_id);
  await project.invoke(workBriefActions.edit, { brief_id: id, claim_id: claim.claim_id, text: "New scope" });
  assert.equal((await project.invoke(workBriefActions.get, {})).brief!.brief_id, own.brief.brief_id);
  assert.equal((await personal.invoke(workBriefActions.get, {})).version!.claims[0]!.text, "Agreed scope");
});

test("P0-09: work-brief.subject.read and briefs.get redact hidden risk cites, attention, next.act.card, and marks.card", { timeout: 60_000 }, async t => {
  const { host, here, call, caller, risk } = await fixture(t);
  const secret = await risk("Private supplier breach");
  const cite = { kind: "risk", id: secret.risk_id };
  const addNoteView = (await host.actionClient(here.reference).discover(caller)).find(view => view.capability_id === riskActions.addNote.capability_id)!;
  const request = {
    request_id: once(),
    title: "Security Review",
    draft: {
      claims: [{ text: "Keep delivery on track", cites: [cite] }],
      attention: [{ subject: cite, why: "Confidential escalation" }],
      next: [
        { text: "Log first note", why: "Track supplier", act: { kind: "action", reference: { capability_id: riskActions.addNote.capability_id, provider_id: addNoteView.provider.provider_id }, input: { risk_id: secret.risk_id, text: "Secret note payload" } } },
        { text: "Log second note", why: "Follow up", act: { kind: "action", reference: { capability_id: riskActions.addNote.capability_id, provider_id: addNoteView.provider.provider_id }, input: { risk_id: secret.risk_id, text: "Second secret note" } } },
      ],
    },
  };
  const saved = await call<BriefSaved>(workBriefActions.save, request);
  const briefId = saved.brief.brief_id;
  const [firstOption, secondOption] = saved.version!.next;
  assert.equal(firstOption!.act.kind, "card");
  assert.equal(secondOption!.act.kind, "card");
  await call(workBriefActions.runNext, { brief_id: briefId, option_id: firstOption!.option_id });

  const subjectRead = workBriefPresentationActions.find(action => action.capability_id === "work-brief.subject.read")!;
  const fullContext = await call<{ content: string }>(subjectRead, { subject_id: briefId });
  assert.ok(fullContext.content.includes("Private supplier breach"));
  assert.ok(fullContext.content.includes("Confidential escalation"));
  const fullView = await call<BriefView>(workBriefActions.get, { brief_id: briefId });
  assert.equal(fullView.version!.next[1]!.act.kind, "card");
  assert.ok(fullView.marks[0]!.card, "authorized caller sees mark card");

  // Narrow caller lacking risk:read cannot see hidden risk details via subject.read or briefs.get.
  const narrow = person([...WORK_BRIEF_WRITE], here.project_id);
  const narrowContext = await call<{ content: string }>(subjectRead, { subject_id: briefId }, narrow);
  assert.ok(narrowContext.content.includes("Keep delivery on track"));
  for (const leaked of ["Private supplier breach", "Confidential escalation", secret.risk_id, "Secret note payload", "Second secret note"]) {
    assert.equal(narrowContext.content.includes(leaked), false, `narrow subject.read leaked ${leaked}`);
  }
  const narrowView = await call<BriefView>(workBriefActions.get, { brief_id: briefId }, narrow);
  assert.equal(narrowView.version!.claims[0]!.cites[0]!.gap, "unreadable");
  assert.equal(narrowView.version!.claims[0]!.cites[0]!.title, "");
  assert.equal(narrowView.version!.claims[0]!.cites[0]!.owner_plugin_id, "");
  assert.equal(narrowView.version!.claims[0]!.cites[0]!.revision, "");
  assert.deepEqual(narrowView.version!.attention, []);
  assert.deepEqual(narrowView.version!.next.map(option => option.act), [{ kind: "unavailable" }, { kind: "unavailable" }]);
  assert.equal(narrowView.marks[0]!.state, "done");
  assert.equal(narrowView.marks[0]!.card, undefined);
  for (const leaked of ["Private supplier breach", "Confidential escalation", "Secret note payload", "Second secret note"]) {
    assert.equal(JSON.stringify(narrowView).includes(leaked), false, `narrow briefs.get leaked ${leaked}`);
  }
  const redactedSections = JSON.stringify({
    sources: narrowView.version!.sources,
    attention: narrowView.version!.attention,
    next: narrowView.version!.next,
    marks: narrowView.marks,
  });
  assert.equal(redactedSections.includes(secret.risk_id), false, "narrow briefs.get leaked hidden risk id in sources/attention/next/marks");

  // Caller holding risk:read WITHOUT risk:write still sees readable cites/attention,
  // but must NOT receive risk write next.act.card or marks[].card payloads (C-11).
  const readOnlyRisk = person([...WORK_BRIEF_WRITE, "risk:read"], here.project_id);
  const readOnlyView = await call<BriefView>(workBriefActions.get, { brief_id: briefId }, readOnlyRisk);
  assert.equal(readOnlyView.version!.claims[0]!.cites[0]!.title, "Private supplier breach");
  assert.equal(readOnlyView.version!.attention.length, 1);
  assert.deepEqual(readOnlyView.version!.next.map(option => option.act), [{ kind: "unavailable" }, { kind: "unavailable" }]);
  assert.equal(readOnlyView.marks[0]!.state, "done");
  assert.equal(readOnlyView.marks[0]!.card, undefined);
  for (const leaked of ["Secret note payload", "Second secret note"]) {
    assert.equal(JSON.stringify(readOnlyView).includes(leaked), false, `risk:read-only briefs.get leaked write card payload ${leaked}`);
  }

  // A write receipt can include other people's sources, other steps and a waiting proposal.
  const checkReceipt = (receipt: BriefSaved) => {
    assert.deepEqual(receipt.version?.claims[0]?.cites, narrowView.version?.claims[0]?.cites);
    assert.deepEqual(receipt.version?.attention, []);
    assert.deepEqual(receipt.version?.next.map(option => option.act), [{ kind: "unavailable" }, { kind: "unavailable" }]);
    for (const hidden of ["Private supplier breach", "Confidential escalation", "Secret note payload", "Second secret note"]) {
      assert.equal(JSON.stringify(receipt).includes(hidden), false, "a receipt must respect the caller's current access");
    }
  };
  const replay = await call<BriefSaved>(workBriefActions.save, request, narrow);
  checkReceipt(replay);
  assert.equal(replay.version?.edition_id, saved.version?.edition_id);
  assert.deepEqual(await call<BriefSaved>(workBriefActions.save, request), saved, "a narrower replay does not change the stored answer");
  const marked = await call<Pick<BriefView, "marks">>(workBriefActions.setNext,
    { brief_id: briefId, option_id: secondOption!.option_id, state: "later" }, readOnlyRisk);
  assert.deepEqual(marked.marks.map(mark => [mark.state, mark.card]), [["done", undefined], ["later", undefined]]);
  const edit = { brief_id: briefId, claim_id: saved.version!.claims[0]!.claim_id, text: "Review delivery" };
  checkReceipt(await call<BriefSaved>(workBriefActions.edit, edit, narrow));
  const draft = await call<BriefSaved>(workBriefActions.save, { ...request, request_id: once() });
  assert.ok(draft.proposal);
  const latest = { ...edit, text: "Check delivery" };
  checkReceipt(await call<BriefSaved>(workBriefActions.edit, latest, narrow));
  checkReceipt(await call<BriefSaved>(workBriefActions.resolve, { brief_id: briefId, proposal_id: draft.proposal.proposal_id, discard: true }, narrow));
  assert.equal((await call<BriefView>(workBriefActions.get, {})).version?.claims[0]?.cites[0]?.title, secret.title);

  // Revoking risk:read at the service switch enforces the same redaction even for the full caller.
  await setServiceSwitch(host.permissions!.service, RISK_ID, here.project_id, "risk:read", false);
  const revokedContext = await call<{ content: string }>(subjectRead, { subject_id: briefId });
  assert.ok(revokedContext.content.includes(latest.text));
  assert.equal(revokedContext.content.includes("Private supplier breach"), false);
  assert.equal(revokedContext.content.includes(secret.risk_id), false);
  const revokedView = await call<BriefView>(workBriefActions.get, { brief_id: briefId });
  assert.deepEqual(revokedView.version!.next.map(option => option.act), [{ kind: "unavailable" }, { kind: "unavailable" }]);
  assert.equal(revokedView.marks[0]!.card, undefined);
});

test("WBR-06 P0-09: closing a step's separate source hides its receipts across versions and stops stale clicks", { timeout: 60_000 }, async t => {
  const { host, here, call, client, caller, risk } = await fixture(t);
  const subject = { kind: "probe", id: "restricted-source" };
  const reader = defineSubjectContextAction("probe.subject.read", "probe", "Probe", []);
  let granted = true;
  t.after(host.actionRegistry(here.reference).registerProvider({ provider: { provider_id: "probe", title: "Probe", kind: "system", project_id: here.project_id },
    definitions: [reader], handlers: [{ ...reader, handle: () => {
      if (!granted) throw new ActionError("probe.forbidden", "Source access revoked", { kind: "forbidden", text_key: "common.error.forbidden" });
      return subjectContext({ subject, revision: "1", title: "Restricted source", content: "Restricted details" });
    } }] }));
  const first = await risk("First target"), second = await risk("Second target");
  const view = (await client.discover(caller)).find(row => row.capability_id === riskActions.addNote.capability_id)!;
  const reference = { ...ref(riskActions.addNote), provider_id: view.provider.provider_id };
  const before = await call<BriefSaved>(workBriefActions.save, { request_id: once(), draft: { claims: [] } });
  const brief_id = before.brief.brief_id, version = before.version!.version;
  const saved = await call<BriefSaved>(workBriefActions.save, { request_id: once(), brief_id, draft: { claims: [],
    next: [first, second].map(({ risk_id }) => ({ text: "Add note", why: "Follow up", subject,
      act: { kind: "action", reference, input: { risk_id, text: "Restricted note" } } })) } });
  assert.deepEqual(saved.version!.next.map(option => option.act.kind), ["card", "card"]);
  const [done, pending] = saved.version!.next.map(option => option.option_id) as [string, string];
  const ran = await call<{ mark: BriefView["marks"][number] }>(workBriefActions.runNext, { brief_id, option_id: done });
  assert.equal(ran.mark.state, "done");
  assert.ok(ran.mark.card);
  assert.ok(!JSON.stringify(ran.mark).includes(subject.id));
  const prior = () => call<BriefView>(workBriefActions.get, { brief_id, version });
  assert.deepEqual((await prior()).marks[0]?.card, JSON.parse(JSON.stringify(ran.mark.card)));

  // The target, its write permission and its revision are unchanged. Only the option's source disappeared.
  granted = false;
  const current = await call<BriefView>(workBriefActions.get, { brief_id });
  assert.equal(current.version!.next[1]!.act.kind, "unavailable");
  assert.equal(current.marks[0]?.card, undefined);
  const stale = await refusal(call(workBriefActions.runNext, { brief_id, option_id: pending }));
  const target = await call(riskActions.get, { risk_id: second.risk_id });
  const replaced = await call<BriefSaved>(workBriefActions.save, { request_id: once(), brief_id, draft: { claims: [],
    next: [{ text: "Check back", why: "Next week", act: { kind: "assistant" } }] } });
  const receipt = await call<Pick<BriefView, "marks">>(workBriefActions.setNext,
    { brief_id, option_id: replaced.version!.next[0]!.option_id, state: "later" });
  const visible = ({ marks }: Pick<BriefView, "marks">) => {
    const mark = marks.find(item => item.option_id === done);
    assert.equal(mark?.state, "done");
    return !!mark?.card;
  };
  assert.deepEqual({ stale, changed: JSON.stringify(target).includes("Restricted note"),
    old: visible(await prior()), latest: visible(await call<BriefView>(workBriefActions.get, { brief_id })), receipt: visible(receipt) },
  { stale: ["work_brief.option_stale", "work-brief.next.unavailable-note"], changed: false, old: false, latest: false, receipt: false });
  granted = true;
  assert.deepEqual((await prior()).marks.find(item => item.option_id === done)?.card, JSON.parse(JSON.stringify(ran.mark.card)));
});

test("P0-03: Work Brief refuses delegated and scene-bound human callers on person-only writes and treats their saves as non-person", { timeout: 60_000 }, async t => {
  const { call, caller, risk } = await fixture(t);
  await risk("Source risk");
  const saved = await call<BriefSaved>(workBriefActions.save, {
    request_id: once(),
    draft: {
      claims: [{ text: "Initial claim", supplied_by: "owner" }],
      next: [{ text: "Discuss later", why: "Pending", act: { kind: "assistant" } }],
    },
  });
  const briefId = saved.brief.brief_id;
  const claimId = saved.version!.claims[0]!.claim_id;
  const optionId = saved.version!.next[0]!.option_id;
  await call(workBriefActions.edit, { brief_id: briefId, claim_id: claimId, text: "Person edited claim" });
  const waiting = await call<BriefSaved>(workBriefActions.save, {
    request_id: once(),
    brief_id: briefId,
    draft: { claims: [{ claim_id: claimId, text: "Competing draft", supplied_by: "owner" }] },
  }, { ...caller, audience: "agent" });
  assert.ok(waiting.proposal);

  const nonDirectCallers: ActionCallContext[] = [
    { ...caller, audience: "user", delegated_by: RISK_ID, delegated_audience: "user" },
    { ...caller, audience: "user", judgment_use: { use_id: "scene-1" } },
  ];
  for (const imposter of nonDirectCallers) {
    assert.equal(await code(call(workBriefActions.edit, { brief_id: briefId, claim_id: claimId, text: "Spoofed" }, imposter)), "actions.forbidden");
    assert.equal(await code(call(workBriefActions.resolve, { brief_id: briefId, proposal_id: waiting.proposal!.proposal_id, discard: true }, imposter)), "actions.forbidden");
    assert.equal(await code(call(workBriefActions.fix, { brief_id: briefId }, imposter)), "actions.forbidden");
    assert.equal(await code(call(workBriefActions.runNext, { brief_id: briefId, option_id: optionId }, imposter)), "actions.forbidden");
    assert.equal(await code(call(workBriefActions.setNext, { brief_id: briefId, option_id: optionId, state: "later" }, imposter)), "actions.forbidden");
    // Save by a delegated/scene-bound human caller must not overwrite the person's claim directly; it proposes as an agent.
    const proposed = await call<BriefSaved>(workBriefActions.save, {
      request_id: once(),
      brief_id: briefId,
      draft: { claims: [{ claim_id: claimId, text: "Delegated overwrite attempt", supplied_by: "owner" }] },
    }, imposter);
    assert.ok(proposed.proposal, "non-direct caller must produce a proposal instead of overwriting person edit");
    assert.equal((await call<BriefView>(workBriefActions.get, { brief_id: briefId })).version!.claims[0]!.text, "Person edited claim");
  }
  await call(workBriefActions.resolve, { brief_id: briefId, proposal_id: (await call<BriefView>(workBriefActions.get, { brief_id: briefId })).proposal!.proposal_id, discard: true });
  await risk("Second risk for refresh");
  const refreshed = await call<BriefRefreshed>(workBriefActions.refresh, { brief_id: briefId }, nonDirectCallers[1]!);
  assert.deepEqual(refreshed.version.produced_by, { kind: "assistant" });
});

test("C-09: work-brief.next.run keeps the running claim as unknown without clearing when revoked after invoke without signal abort", { timeout: 60_000 }, async t => {
  const { f, host, here, call, caller } = await fixture(t);
  let invocations = 0;
  const probe = { ...riskActions.addNote, capability_id: "probe.revoked.after.invoke",
    action: { ...withoutUndo(riskActions.addNote).action, subject_kinds: [], scheduling: "concurrent" as const } };
  t.after(host.actionRegistry(here.reference).registerProvider({
    provider: { provider_id: "probe-c09", title: "Probe C09", kind: "system", project_id: here.project_id },
    definitions: [probe],
    handlers: [{ ...probe, handle: async () => {
      invocations += 1;
      throw new ActionError("actions.forbidden", "Revoked after external effect dispatch", { text_key: "common.error.forbidden" });
    } }],
  }));
  const saved = await call<BriefSaved>(workBriefActions.save, {
    request_id: once(),
    draft: {
      claims: [{ text: "Check side effect", supplied_by: "owner" }],
      next: [{ text: "Run probe", why: "Verify C-09", act: { kind: "action", reference: { capability_id: probe.capability_id, provider_id: "probe-c09" }, input: { risk_id: "r1", text: "go" } } }],
    },
  });
  const briefId = saved.brief.brief_id, optionId = saved.version!.next[0]!.option_id;
  // Signal is never aborted; target throws actions.forbidden after being invoked.
  assert.equal(await code(call(workBriefActions.runNext, { brief_id: briefId, option_id: optionId }, caller)), "actions.forbidden");
  assert.equal(invocations, 1);

  const db = openSqliteConnection(pluginLibraryFile(partitionRoot(f.home, here.project_id), WORK_BRIEF_PLUGIN_ID));
  try {
    const row = db.prepare("SELECT state FROM brief_next_marks WHERE brief_id = ? AND option_id = ?").get(briefId, optionId) as { state: string } | undefined;
    assert.equal(row?.state, "running", "post-invoke revocation must not clear the running mark");
  } finally { db.close(); }

  const view = await call<BriefView>(workBriefActions.get, { brief_id: briefId });
  assert.deepEqual(view.marks.map(mark => [mark.option_id, mark.state]), [[optionId, "unknown"]]);
  assert.deepEqual(await refusal(call(workBriefActions.runNext, { brief_id: briefId, option_id: optionId }, caller)), ["work_brief.option_stale", "work-brief.next.unknown-note"]);
  await call(workBriefActions.setNext, { brief_id: briefId, option_id: optionId, state: null });
  assert.deepEqual((await call<BriefView>(workBriefActions.get, { brief_id: briefId })).marks, []);
});

async function mountBriefReader(t: Parameters<typeof fixture>[0], call: Awaited<ReturnType<typeof fixture>>["call"], locale: WebLocale = "zh", beforeRead?: () => Promise<void>) {
  let bodyHtml = "", retry: () => void;
  const failures = fakeFailureView(), error = new MiniElement("div");
  const messages: string[] = [], merges: unknown[] = [];
  let button: { dataset: { wbAct: string; wbValue: string }; matches(): boolean; getAttribute(): null };
  let onRefresh: (event: { signal: AbortSignal }) => Promise<void>;
  const unreadableEvents: Array<Record<string, unknown>> = [];
  let editor: { form: MiniElement; value: string; focus(): void; setSelectionRange(): void } | undefined;
  const bodyNode = Object.assign(new EventTarget(), {
    scrollTop: 0,
    closest: () => button,
    inert: false,
    contains: () => true,
    querySelector: (selector: string) => selector === '[data-wb-focus="editor"]' ? editor ?? null : selector === "[data-wb-failure]" ? error : null,
    querySelectorAll: () => [],
  });
  Object.defineProperty(bodyNode, "innerHTML", {
    get() { return bodyHtml; },
    set(next: string) {
      bodyHtml = next;
      const doc = parseMiniHtml(next, tag => new MiniElement(tag)), area = doc.querySelector('[data-wb-focus="editor"]');
      const form = doc.querySelector('[data-wb-form="claim"]');
      editor = area && form ? { form, value: area.textContent, focus() {}, setSelectionRange() {} } : undefined;
    },
  });
  const rootNode = Object.assign(new EventTarget(), {
    dataset: {}, append() {},
    querySelector: (selector: string) => selector === "[data-work-brief-body]" ? bodyNode : null,
  });
  rootNode.addEventListener("molis-work:item-unreadable", (event: Event) => {
    unreadableEvents.push((event as CustomEvent<Record<string, unknown>>).detail);
  });

  const actionMap = new Map<string, { capability_id: string }>([
    ["work-brief.briefs.get", workBriefActions.get],
    ["work-brief.briefs.edit", workBriefActions.edit],
    ["work-brief.briefs.refresh", workBriefActions.refresh],
    ["work-brief.versions.list", workBriefActions.versions],
    ["work-brief.proposals.resolve", workBriefActions.resolve],
    ["work-brief.issues.list", issueActions.read],
  ]);
  const stop = new AbortController();
  const cleanups: Array<() => void> = [];
  t.after(() => { stop.abort(); for (const c of cleanups) c(); });
  type OpenRecordFn = (request: { kind: string; id: string; reason: "search" | "link" | "restore" }, signal: AbortSignal) => boolean | Promise<boolean>;
  const openRecordSlot: { fn: OpenRecordFn | null } = { fn: null };
  const wbCtx = vm.createContext({
    window: new EventTarget(),
    document: Object.assign(new EventTarget(), {
      documentElement: { lang: locale },
      activeElement: null,
      createElement: (tag: string) => new MiniElement(tag),
    }),
    HTMLElement: class FakeHtmlElement {}, crypto,
    FormData: class { get(name: string) { return name === "text" ? editor?.value : null; } },
    molisWorkRequest: { ...failures.view, show(_slot: unknown, _error: unknown, _fallback: string, steps: { retry: () => void }) { retry = steps.retry; } },
    CustomEvent,
    Event,
    CSS: { escape: (v: string) => v },
    setTimeout,
    clearTimeout,
    console,
  });
  vm.runInContext(pageTextScript(locale, "work-brief"), wbCtx);
  const wbHost = {
    root: rootNode,
    projectTitle: () => "简报项目",
    mountPluginClient: () => ({
      signal: stop.signal,
      listen: (target: EventTarget, type: string, fn: EventListener) => {
        target.addEventListener(type, fn);
        return () => target.removeEventListener(type, fn);
      },
      own: (fn: () => void) => { cleanups.push(fn); },
    }),
    confirm: async () => false,
    onRefresh(fn: typeof onRefresh) { onRefresh = fn; return () => {}; },
    showToast(message: string) { messages.push(message); },
    onOpenRecord: (fn: OpenRecordFn) => {
      openRecordSlot.fn = fn;
      return () => { openRecordSlot.fn = null; };
    },
    invokeAction: async (actionRef: { capability_id: string }, input: unknown) => {
      const def = actionMap.get(actionRef.capability_id);
      assert.ok(def, `unexpected action ${actionRef.capability_id}`);
      if (def === workBriefActions.get && beforeRead) await beforeRead();
      if (def === workBriefActions.resolve) merges.push(structuredClone(input));
      return call(def, structuredClone(input));
    },
    readRefusal: () => null,
    view: { surfaceSlot: () => ({ ready: Promise.resolve(), dispose() {} }) },
  };
  mountBriefModule(wbCtx, wbHost);
  const waitUntil = async (ready: () => boolean, label: string) => {
    for (let i = 0; i < 200; i++) {
      if (ready()) return;
      await new Promise<void>(resolve => setTimeout(resolve, 10));
    }
    assert.fail(`timed out waiting for ${label}; html=${bodyHtml.slice(0, 400)}`);
  };

  function click(wbAct: string, wbValue = "") {
    button = { dataset: { wbAct, wbValue }, matches: () => false, getAttribute: () => null };
    bodyNode.dispatchEvent(new Event("click"));
  }
  const openMain = async () => {
    await waitUntil(() => bodyHtml.includes('data-wb-act="main"'), "scheduled issues");
    click("main");
  };
  await openMain();
  return { html: () => bodyHtml, inert: () => bodyNode.inert, openMain, unreadableEvents, waitUntil, messages, merges, click, wbHost,
    failures: failures.shown, retry: () => retry(), editing: () => !!editor,
    submit(text: string) {
      assert.ok(editor);
      editor.value = text;
      bodyNode.dispatchEvent(Object.defineProperty(new Event("submit", { cancelable: true }), "target", { value: editor.form }));
    },
    editor: () => { assert.ok(editor); return editor; },
    open: (id: string, reason: "link" | "restore" = "link") => openRecordSlot.fn!({ kind: "brief", id, reason }, stop.signal),
    select: (itemId: string | null, quiet = false) => rootNode.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId, quiet } })),
    refresh: () => onRefresh({ signal: stop.signal }) };
}

for (const adding of [true, false]) test(`WBR-05: the ${adding ? "new sentence survives a lost receipt without duplicating a version" : "sentence editor keeps my words through a failed reread"}`, async t => {
  const { call } = await fixture(t);
  const saved = await call<BriefSaved>(workBriefActions.save, { request_id: once(), draft: { claims: [{ text: "Deliver Friday" }] } });
  const p = await mountBriefReader(t, call), text = "Wait for confirmation\nKeep Tuesday open";
  await p.waitUntil(() => p.html().includes("Deliver Friday"), "brief");
  p.click("edit-claim", adding ? "" : saved.version!.claims[0]!.claim_id);
  await p.waitUntil(p.editing, "editor");
  const invoke = p.wbHost.invokeAction, alternate = "Check Wednesday instead";
  let lost = true;
  p.wbHost.invokeAction = async (ref, input) => {
    if ((input as { text?: string }).text === alternate) throw new Error("Edit refused");
    const result = await invoke(ref, input);
    if (lost && ref.capability_id === (adding ? workBriefActions.edit : workBriefActions.get).capability_id) {
      lost = false;
      throw Object.assign(new Error("Connection lost"), { recovery: adding ? "check_result" : "retry" });
    }
    return result;
  };
  if (!adding) {
    p.editor().value = text;
    p.click("refresh");
    await p.waitUntil(() => p.html().includes("data-wb-failure"), "retry after failed refresh");
    p.retry();
    await p.waitUntil(p.editing, "editor after reread");
    assert.equal(p.editor().value, text);
    return;
  }
  const read = () => call<BriefView>(workBriefActions.get, { brief_id: saved.brief.brief_id });
  p.submit(text);
  await p.waitUntil(() => p.failures.length === 1, "lost reply");
  const first = await read();
  assert.equal(first.version!.claims.at(-1)!.text, text);
  assert.equal(p.editor().value, text);
  p.submit(alternate);
  await p.waitUntil(() => p.failures.length === 2, "refused edit");
  p.submit(text);
  await p.waitUntil(() => !p.editing(), "acknowledged submission");
  assert.deepEqual(await read(), first);
  p.click("edit-claim");
  await p.waitUntil(p.editing, "intentional new sentence");
  p.submit(text);
  await p.waitUntil(() => !p.editing(), "second submission");
  assert.deepEqual((await read()).version!.claims.map(c => c.text), ["Deliver Friday", text, text]);
});

test("WBR-05: the page reopens only changed and added choices and drops a choice once both sides agree", { timeout: 90_000 }, async t => {
  const { call } = await fixture(t);
  const { brief: { brief_id }, version } = await call<BriefSaved>(workBriefActions.save, {
    request_id: once(), draft: { claims: [{ text: "Friday" }, { text: "Ten boxes" }] },
  });
  const [date, size] = version!.claims.map(row => row.claim_id) as [string, string];
  const draft = { claims: [{ claim_id: date, text: "Friday" }, { claim_id: size, text: "Ten boxes" }] };
  const edit = (claim_id: string, text: string | null) => call(workBriefActions.edit, { brief_id, claim_id, text });
  await edit(date, "Tuesday");
  await edit(size, "Three boxes");
  await call(workBriefActions.save, { request_id: once(), draft });
  const read = () => call<BriefView>(workBriefActions.get, { brief_id });
  const before = await read();
  const { html, click, waitUntil, messages, merges, refresh, select, open } = await mountBriefReader(t, call);
  const text = pageText("zh", "work-brief");
  await waitUntil(() => html().includes("Tuesday") && html().includes("Friday"), "two versions of the same sentence");
  click("pick", `theirs:${date}`);
  click("pick", `mine:${size}`);
  await waitUntil(() => html().includes(text("work-brief.proposal.ready")), "ready to merge");

  // Neither a restored selection nor a cancelled request to open another brief loses the choices.
  select("elsewhere", true);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.ok(html().includes(text("work-brief.proposal.ready")));
  assert.equal(await open("elsewhere"), false);
  assert.ok(html().includes(text("work-brief.proposal.ready")));

  // The second window does not notify the first before it submits. The text even returns to the original wording.
  await edit(date, "Wednesday");
  await edit(date, "Tuesday");
  const edited = await read();
  click("resolve");
  click("resolve");
  await waitUntil(() => messages.includes(text("work-brief.proposal.reread")), "the person sees why the merge stopped");
  assert.deepEqual(await read(), edited);
  assert.deepEqual(merges, [{ brief_id, proposal_id: before.proposal!.proposal_id,
    choices: before.proposal!.conflicts.map(({ claim_id }) => choose(before, claim_id, claim_id === date ? "theirs" : "mine")) }]);
  assert.ok(html().includes(text("work-brief.proposal.changed")));
  click("pick", `theirs:${date}`);
  await waitUntil(() => html().includes(text("work-brief.proposal.ready")), "only the changed sentence needed another choice");

  // One conflict goes away. A new sentence of the person's own never inherits its choice.
  await edit(date, "Friday");
  await edit("route", "Via the east gate");
  await refresh();
  assert.ok(html().includes("Via the east gate"));
  assert.ok(html().includes(text("work-brief.proposal.changed")));
  click("pick", "mine:route");
  await waitUntil(() => html().includes(text("work-brief.proposal.ready")), "the new sentence is the only open choice");
  const latest = await read();
  click("resolve");
  await waitUntil(() => messages.includes(text("work-brief.proposal.done")), "merge saved");
  assert.equal(merges.length, 2);
  assert.deepEqual(merges[1], { brief_id, proposal_id: before.proposal!.proposal_id,
    choices: latest.proposal!.conflicts.map(({ claim_id }) => choose(claim_id === size ? before : latest, claim_id, "mine")) });
  const saved = await read();
  assert.equal(saved.proposal, null);
  assert.deepEqual(saved.version!.claims.map(row => row.text), ["Friday", "Three boxes", "Via the east gate"]);
});

test("P1-21: Work Brief client opens topic briefs and 111-2 saved copies via onOpenRecord and molis-work:select-item", { timeout: 60_000 }, async t => {
  const { call } = await fixture(t);
  const home = await call<BriefSaved>(workBriefActions.save, { request_id: once(), draft: { claims: [{ text: "Home brief body", supplied_by: "owner" }] } });
  const topic = await call<BriefSaved>(workBriefActions.save, { request_id: once(), new_topic: true, title: "Topic Alpha", draft: { claims: [{ text: "Topic Alpha body", supplied_by: "owner" }] } });
  const copy = await call<BriefSaved>(workBriefActions.save, { request_id: once(), new_topic: true, title: "Saved Copy Beta", draft: { claims: [{ text: "Saved Copy Beta body", supplied_by: "owner" }] } });

  assert.deepEqual(createWorkBriefPlugin().manifest.ui?.views?.[0]?.record_kinds, ["brief"]);

  let readGate = Promise.withResolvers<void>();
  const { html, inert, openMain, waitUntil, open, select, editor, unreadableEvents, click, wbHost } = await mountBriefReader(t, call, "zh", () => readGate.promise);
  await waitUntil(inert, "cannot edit scheduled briefs while opening the project brief");
  assert.equal(await open(topic.brief.brief_id), false, "one switch at a time");
  readGate.resolve();
  await waitUntil(() => !inert() && html().includes("Home brief body"), "initial home brief render");

  // Open topic brief via host.onOpenRecord (matching UiPluginClientHost OpenRecordRequest).
  assert.ok(await open(topic.brief.brief_id));
  await waitUntil(() => html().includes("Topic Alpha body") && html().includes("Topic Alpha"), "topic brief via onOpenRecord");

  select(copy.brief.brief_id);
  await waitUntil(() => html().includes("Saved Copy Beta body") && html().includes("Saved Copy Beta"), "saved copy via select-item");
  assert.equal(await open("missing-brief-id"), false);
  await waitUntil(() => unreadableEvents.some(detail => detail.itemId === "missing-brief-id"), "item-unreadable event for missing brief");
  select(null);
  await openMain();
  await waitUntil(() => !inert() && html().includes("Home brief body"), "return to home brief");

  // P2-9: both entry points respect unsaved work. A cancelled switch never marks the target unreadable.
  let accept = false, asked = 0;
  wbHost.confirm = async () => { asked++; return accept; };
  const claimId = home.version!.claims[0]!.claim_id;
  click("edit-claim", claimId);
  await waitUntil(() => html().includes('data-wb-form="claim"'), "claim editor opened");
  editor().value = "Still drafting";
  const id = topic.brief.brief_id;
  select(id, true);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(await open(id, "restore"), false);
  assert.deepEqual([asked, editor().value], [0, "Still drafting"]);
  select(id);
  await waitUntil(() => asked === 1, "confirm dialog shown for unsaved claim edit");
  assert.equal(await open(id), false);
  assert.deepEqual([asked, editor().value, unreadableEvents.length], [2, "Still drafting", 1]);
  accept = true;
  select(id);
  await waitUntil(() => !inert() && asked === 3 && html().includes("Topic Alpha body"), "confirming switches to topic brief");
  assert.ok(await open(home.brief.brief_id));
  click("edit-claim", claimId);
  await waitUntil(() => html().includes('data-wb-form="claim"'), "reopen the original sentence");
  assert.equal(editor().value, "Home brief body");
  click("cancel-edit");
  await waitUntil(() => !html().includes('data-wb-form="claim"'), "leave the restored sentence");

  // WBR-05: explicitly leaving the draft discards only the choices, not the proposal.
  const brief_id = topic.brief.brief_id, claim_id = topic.version!.claims[0]!.claim_id;
  await call(workBriefActions.edit, { brief_id, claim_id, text: "My update" });
  await call(workBriefActions.save, { brief_id, request_id: once(), draft: { claims: [{ claim_id, text: "New draft" }] } });
  const button = (attribute: string) => html().match(/<button [^>]+>/gu)?.find(tag => tag.includes(attribute));
  const selected = (pressed: boolean) => Boolean(button(`data-wb-value="mine:${claim_id}"`)?.includes(`aria-pressed="${pressed}"`));
  assert.ok(await open(brief_id) && selected(false));
  click("pick", `mine:${claim_id}`);
  await waitUntil(() => selected(true), "kept my wording");
  assert.equal(await open(brief_id), true);
  assert.equal(await open(copy.brief.brief_id, "restore"), false);
  assert.equal(asked, 3, "an automatic restore does not interrupt the review");
  accept = false;
  assert.equal(await open(copy.brief.brief_id), false);
  assert.equal(asked, 4);
  assert.equal(unreadableEvents.length, 1, "cancelling is not a missing brief");
  assert.ok(selected(true));

  accept = true;
  readGate = Promise.withResolvers<void>();
  const opening = open("missing-brief-id");
  const merge = () => button('data-wb-act="resolve"');
  await waitUntil(() => Boolean(merge()?.includes("disabled")), "cannot merge while switching");
  assert.equal(await open(copy.brief.brief_id), false, "one switch at a time");
  readGate.resolve();
  assert.equal(await opening, false);
  assert.ok(selected(true) && merge() && !merge()!.includes("disabled"), "can still merge here after a failed switch");
  click("issues", "");
  await waitUntil(() => !inert() && asked === 6 && html().includes('data-wb-act="main"'), "left for scheduled briefs");
  assert.ok(await open(brief_id) && selected(false));
});
