import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { installHostUiText, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, runningPluginPlatform } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import type { ProjectDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import { FILE_SNAPSHOT_TYPE, FILE_TEXT_SELECTION_TYPE, FILES_COLLECTION_TYPE, workspaceFileSubjectId, workspaceFolderRevision, workspaceReadActions,
  WORKSPACE_FILE_SUBJECT_KIND, WORKSPACE_FOLDER_SUBJECT_KIND, type WorkspaceFileResult } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { ActionError, type ActionCallContext, type ActionReference, type FileContent, type FileEntriesPage } from "@molis-ai/molis-work-contracts/platform/actions";
import { knowledgeActions } from "@molis-ai/molis-work-contracts/services/knowledge";
import { MATERIALS_PROVIDER_ID, MATERIALS_SURFACE, materialsActions, materialsFileSource, type MaterialRef, type MaterialsCaptureResult, type MaterialsOpenResult,
  type MaterialsReadResult } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { PluginInputGraph } from "@molis-ai/molis-work-plugin-runtime";
import { diffActions } from "@molis-ai/molis-work-plugin-diff";
import { person } from "./fixtures/home-runtime.js";
import { keepLibraryVersion } from "./fixtures/library-versions.js";
import { pdf } from "./fixtures/material-pdf.js";
import { blankPng, pptx, wordDocument, xlsx } from "./fixtures/office-files.js";
import { openTestHome } from "./fixtures/test-home.js";

// Files retirement S1 (specs/batch-06-shared-tools §3, materials-ui-contract §1, §5; BSH-05): the platform's materials service opens a file
// of the project's folders, fixes what the person saw as a process item it alone produces, hands it on at a port in the same commit, and
// reads a reference back under the caller's current authority. A refusal at any step writes nothing.

const DIFF = "b146d5da-fb05-4e3a-9e7a-1b1038f79ceb";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const reading = ["workspace:read"];
// Opening and fixing write as well, so they ask what Files' open and capture asked (BSH-05).
const writing = ["artifact:read", "artifact:write", "storage:private", "workspace:read"];

async function materialsHome(t: TestContext, plugins: readonly string[] = [builtinPluginUuid("diff")]) {
  const f = await openTestHome(t);
  const project = await f.createProject("Materials", plugins);
  const folder = await realpath(await mkdtemp(join(tmpdir(), "materials-output-")));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, "notes.md"), "第一行\nsecond line 🙂\n");
  const settings = `/projects/${project.project_id}/api/project-settings/directories`;
  const { revision } = await f.web.get<ProjectDirectories>(settings);
  const changed = await f.web.post<ProjectDirectories>(settings, { change: "set_default", input: { workspace_path: folder, expected_revision: revision } });
  const output = changed.directories.find(row => row.default)!;
  // Opening the project page starts its plugins, so ports and Diff's inputs are live.
  assert.equal((await fetch(`${f.origin}/projects/${project.project_id}/`, { headers: { origin: f.origin, "x-molis-work-control-token": f.controlToken } })).status, 200);
  const owner = await f.host.withProject(project.reference, opened => opened);
  const platform = await runningPluginPlatform(owner.store, project.project_id, DIFF);
  assert.ok(platform, "the project's plugins are running");
  const actions = f.host.actionClient(project.reference);
  const call = <Output>(definition: ActionReference, input: unknown, caller: ActionCallContext = person(writing, project.project_id)) =>
    actions.invoke(caller, definition, input) as Promise<Output>;
  const processItems = () => owner.processItems.query.listArtifacts(project.project_id);
  return { f, project, folder, output, owner, graph: platform.wiring, call, processItems };
}

test("BSH-05 materials.open reads the file, keeps the person's reading position and hands the folder on as the platform's files collection", { timeout: 60_000 }, async t => {
  const m = await materialsHome(t);
  const opened = await m.call<MaterialsOpenResult>(materialsActions.open, { workspace_id: m.output.workspace_id, path: ["notes.md"] });
  assert.equal(opened.result.outcome, "text");
  assert.deepEqual(await m.call(materialsActions.position, {}), { position: { workspace_id: m.output.workspace_id, path: ["notes.md"] } });
  const files = m.graph.outputReference(MATERIALS_PROVIDER_ID, "files");
  assert.ok(files, "the files port carries the folder now");
  const version = m.owner.processItems.query.getArtifactVersion(m.project.project_id, files)!;
  assert.equal(version.artifact_type_id, FILES_COLLECTION_TYPE);
  assert.equal(version.producer_plugin_id, MATERIALS_PROVIDER_ID);
  assert.deepEqual((version.payload as { selection: unknown }).selection, { path: ["notes.md"] });
  // A file that is not there is answered, and nothing is written for it.
  const before = m.processItems().length;
  const missing = await m.call<MaterialsOpenResult>(materialsActions.open, { workspace_id: m.output.workspace_id, path: ["gone.md"] });
  assert.equal(missing.result.outcome, "missing");
  assert.equal(m.processItems().length, before);
  assert.deepEqual(await m.call(materialsActions.position, {}), { position: { workspace_id: m.output.workspace_id, path: ["notes.md"] } });
});

test("BSH-05/MR21-06 only the caller's own reading position is read: a project-level value from before is no one's", { timeout: 60_000 }, async t => {
  const m = await materialsHome(t);
  m.owner.store.db.prepare("INSERT INTO plugin_private_values(install_id,item_key,item_value) VALUES (?,?,?)")
    .run(MATERIALS_PROVIDER_ID, "reading-position", JSON.stringify({ workspace_id: m.output.workspace_id, path: ["notes.md"] }));
  assert.deepEqual(await m.call(materialsActions.position, {}), { position: null });
  await writeFile(join(m.folder, "other.md"), "x\n");
  await m.call<MaterialsOpenResult>(materialsActions.open, { workspace_id: m.output.workspace_id, path: ["other.md"] });
  assert.deepEqual(await m.call(materialsActions.position, {}), { position: { workspace_id: m.output.workspace_id, path: ["other.md"] } });
});

test("BSH-05 materials.capture fixes what was seen as the platform's process item, hands it to Diff in the same commit, and reads back exactly", { timeout: 60_000 }, async t => {
  const m = await materialsHome(t);
  const text = "第一行\nsecond line 🙂\n";
  const captured = await m.call<MaterialsCaptureResult>(materialsActions.capture, { workspace_id: m.output.workspace_id, path: ["notes.md"], fingerprint: sha(text), port: "before" });
  assert.equal(captured.port, "before");
  assert.equal(captured.ref.subject.id, workspaceFileSubjectId(m.output.workspace_id, ["notes.md"]));
  assert.equal(captured.ref.pin.mode, "snapshot");
  const pinned = captured.ref.pin.mode === "snapshot" ? captured.ref.pin.version : assert.fail("a snapshot");
  assert.deepEqual(m.graph.outputReference(MATERIALS_PROVIDER_ID, "before"), pinned);
  assert.deepEqual(m.graph.reference(DIFF, "before"), pinned, "Diff's before reads the platform's snapshot by its default source");
  const record = m.owner.processItems.query.getArtifactVersion(m.project.project_id, pinned)!;
  assert.deepEqual([record.artifact_type_id, record.producer_plugin_id, record.scope], [FILE_SNAPSHOT_TYPE, MATERIALS_PROVIDER_ID, "personal"]);
  assert.equal(m.owner.artifacts.query.listArtifacts(m.project.project_id).length, 0, "a snapshot never enters the 成果库");

  const read = await m.call<MaterialsReadResult>(materialsActions.read, { ref: captured.ref, mode: "text" });
  assert.deepEqual([read.text, read.state, read.comparable], [text, "ok", true]);

  // A selection without a port: only its reference, with the UTF-16 range the owner recorded; no port moves.
  const start = text.indexOf("second"), end = text.indexOf("\n", start);
  const selection = await m.call<MaterialsCaptureResult>(materialsActions.capture, { workspace_id: m.output.workspace_id, path: ["notes.md"], fingerprint: sha(text), start, end });
  assert.equal(selection.port, null);
  assert.equal(m.graph.outputReference(MATERIALS_PROVIDER_ID, "selection"), null);
  const cut = await m.call<MaterialsReadResult>(materialsActions.read, { ref: selection.ref, mode: "text" });
  assert.deepEqual([cut.text, cut.selection], ["second line 🙂", { start, end }]);
  assert.equal(m.owner.processItems.query.getArtifactVersion(m.project.project_id, selection.ref.pin.mode === "snapshot" ? selection.ref.pin.version : assert.fail())!.artifact_type_id, FILE_TEXT_SELECTION_TYPE);

  // A current reference reads the file as it is now, and says when it has moved on; the fixed one does not change.
  const current: MaterialRef = { subject: captured.ref.subject, pin: { mode: "current", read_revision: sha(text) } };
  assert.equal((await m.call<MaterialsReadResult>(materialsActions.read, { ref: current, mode: "head" })).state, "ok");
  await writeFile(join(m.folder, "notes.md"), "rewritten\n");
  const moved = await m.call<MaterialsReadResult>(materialsActions.read, { ref: current, mode: "text" });
  assert.deepEqual([moved.state, moved.text, moved.read_revision], ["changed", "rewritten\n", sha("rewritten\n")]);
  assert.equal((await m.call<MaterialsReadResult>(materialsActions.read, { ref: captured.ref, mode: "text" })).text, text);
});

test("BSH-05 the snapshots the materials service fixes reach Diff by its default sources, and Diff compares those, not the disk", { timeout: 60_000 }, async t => {
  const m = await materialsHome(t, [builtinPluginUuid("diff")]);
  const first = "中文🙂\nfirst\n", second = "中文🙂\nsecond\n";
  const compared = async () => (await m.call<{ view: { phase: string; rows: ReadonlyArray<{ kind: string; text: string }> } }>(diffActions.state, {}, person(["artifact:read"], m.project.project_id))).view;
  assert.equal((await compared()).phase, "waiting", "nothing fixed yet");
  await writeFile(join(m.folder, "notes.md"), first);
  await m.call<MaterialsCaptureResult>(materialsActions.capture, { workspace_id: m.output.workspace_id, path: ["notes.md"], fingerprint: sha(first), port: "before" });
  await writeFile(join(m.folder, "notes.md"), second);
  await m.call<MaterialsCaptureResult>(materialsActions.capture, { workspace_id: m.output.workspace_id, path: ["notes.md"], fingerprint: sha(second), port: "after" });
  const view = await compared();
  assert.equal(view.phase, "ready");
  assert.deepEqual(view.rows.filter(row => row.kind !== "equal").map(row => [row.kind, row.text]), [["delete", "first"], ["insert", "second"]]);
  await writeFile(join(m.folder, "notes.md"), "rewritten on disk\n");
  assert.deepEqual(await compared(), view, "Diff keeps comparing the fixed snapshots, not the file as it is now");
});

test("BSH-05 a refused capture writes no process item, no port value and no event", { timeout: 60_000 }, async t => {
  const m = await materialsHome(t);
  const text = "第一行\nsecond line 🙂\n";
  const events = () => Number((m.owner.store.db.prepare("SELECT count(*) AS n FROM events").get() as { n?: number } | undefined)?.n);
  const quiet = () => ({ items: m.processItems().length, before: m.graph.outputReference(MATERIALS_PROVIDER_ID, "before"), events: events() });
  const start = quiet();
  const input = { workspace_id: m.output.workspace_id, path: ["notes.md"], fingerprint: sha(text), port: "before" };
  const refused = async (what: string, run: () => Promise<unknown>, code: string, text_key?: string) => {
    await assert.rejects(run(), text_key ? { code, text_key } : { code }, what);
    assert.deepEqual(quiet(), start, `${what}: nothing written`);
  };
  await refused("a fingerprint the person did not see", () => m.call(materialsActions.capture, { ...input, fingerprint: sha("other") }), "actions.subject_changed", "workbench.materials-stage.error.snapshot-changed");
  await refused("a folder not in this project", () => m.call(materialsActions.capture, { ...input, workspace_id: "workspace-elsewhere" }), "actions.subject_unavailable", "workbench.materials-stage.error.folder-missing");
  await refused("a path outside the folder", () => m.call(materialsActions.capture, { ...input, path: ["..", "secret"] }), "work.workspace.invalid_path");
  await refused("a range past the text", () => m.call(materialsActions.capture, { ...input, port: "selection", start: 0, end: text.length + 1 }), "actions.input_invalid", "workbench.materials-stage.error.selection-stale");
  await refused("a selection port without a range", () => m.call(materialsActions.capture, { ...input, port: "selection" }), "actions.input_invalid", "common.error.invalid");
  await refused("no workspace:read", () => m.call(materialsActions.capture, input, person([], m.project.project_id)), "actions.forbidden");
  // A folder read alone is not a write: fixing a version, handing it to Diff or moving the reading folder asks what Files asked.
  await refused("only workspace:read", () => m.call(materialsActions.capture, input, person(reading, m.project.project_id)), "actions.forbidden");
  await refused("open with only workspace:read", () => m.call(materialsActions.open, { workspace_id: m.output.workspace_id, path: ["notes.md"] }, person(reading, m.project.project_id)), "actions.forbidden");
  // Only the person, directly or through a plugin's page, opens and fixes: an Agent, a workflow or an MCP client holding every
  // permission is refused, as Files refused every caller but its own page.
  for (const audience of ["agent", "workflow", "mcp"] as const) {
    const other: ActionCallContext = { ...person(writing, m.project.project_id), audience };
    await refused(`capture from ${audience}`, () => m.call(materialsActions.capture, input, other), "actions.forbidden");
    await refused(`open from ${audience}`, () => m.call(materialsActions.open, { workspace_id: m.output.workspace_id, path: ["notes.md"] }, other), "actions.forbidden");
  }

  // Revoked after its last wait: the reads went through, the authority is gone by the write window.
  let read = false;
  const revoking: ActionCallContext = { ...person(writing, m.project.project_id),
    validate_authority: async (reference: ActionReference) => {
      if (reference.capability_id === workspaceReadActions.file.capability_id) read = true;
      else if (read && reference.capability_id === materialsActions.capture.capability_id) throw new ActionError("actions.forbidden", "revoked", { text_key: "" });
    } };
  await refused("revoked after the read", () => m.call(materialsActions.capture, input, revoking), "actions.forbidden");
  assert.ok(read, "the file was read before the refusal");

  // Cancelled after the read (the person closed the page, the run stopped): nothing is written either.
  const controller = new AbortController();
  const cancelling: ActionCallContext = { ...person(writing, m.project.project_id), signal: controller.signal,
    validate_authority: async (reference: ActionReference) => { if (reference.capability_id === workspaceReadActions.file.capability_id) controller.abort(); } };
  await assert.rejects(m.call(materialsActions.capture, input, cancelling), (error: unknown) => (error as Error).name === "AbortError", "cancelled after the read");
  assert.ok(controller.signal.aborted);
  assert.deepEqual(quiet(), start, "cancelled after the read: nothing written");

  // The port fails inside the commit: the version recorded with it rolls back too.
  const publish = t.mock.method(PluginInputGraph.prototype, "publish", () => { throw new Error("port write failed"); });
  await assert.rejects(m.call(materialsActions.capture, input), /port write failed/u);
  publish.mock.restore();
  assert.deepEqual(quiet(), start, "a failed port write leaves no process item or event behind");
});

test("BSH-05 materials.read refuses what is not this person's, not the platform's own, or not the file the reference names", { timeout: 60_000 }, async t => {
  const m = await materialsHome(t);
  const text = "第一行\nsecond line 🙂\n";
  const captured = await m.call<MaterialsCaptureResult>(materialsActions.capture, { workspace_id: m.output.workspace_id, path: ["notes.md"], fingerprint: sha(text) });
  const code = (expected: string) => (error: unknown) => (error as ActionError).code === expected;
  const someoneElse = { ...person(reading, m.project.project_id), actor_id: "someone-else" };
  await assert.rejects(m.call(materialsActions.read, { ref: captured.ref, mode: "text" }, someoneElse), code("actions.forbidden"));
  // A fixed version is the 成果库's, so only workspace:read is not enough even for the person's own (the source owner asks artifact:read).
  await assert.rejects(m.call(materialsActions.read, { ref: { ...captured.ref, pin: { mode: "fixed", version: { version_uuid: "2850856f-6b46-4d6b-b993-76e19a941622" } } }, mode: "head" },
    person(reading, m.project.project_id)), code("actions.forbidden"));
  // A caller that declares the artifacts service's own read (Goals does) gets past the permission; the missing version is then a
  // different refusal, not `actions.forbidden`.
  await assert.rejects(m.call(materialsActions.read, { ref: { ...captured.ref, pin: { mode: "fixed", version: { version_uuid: "2850856f-6b46-4d6b-b993-76e19a941622" } } }, mode: "head" },
    person(["artifacts:read", "workspace:read"], m.project.project_id)), error => (error as ActionError).code !== "actions.forbidden");
  await assert.rejects(m.call(materialsActions.read, { ref: { ...captured.ref, subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(m.output.workspace_id, ["other.md"]) } }, mode: "text" }),
    code("actions.subject_mismatch"));
  // A snapshot of the same type and shape that another producer wrote is not the platform's, and is not read back as one.
  const foreign = m.owner.processItems.commands.registerVersion({ project_id: m.project.project_id, actor_id: person(reading).actor_id, artifact_id: "foreign-snapshot", version: 1,
    artifact_type_id: FILE_SNAPSHOT_TYPE, schema_version: 1, content: { kind: "inline", payload: { workspace: { workspace_id: m.output.workspace_id, name: "x" }, path: ["notes.md"], text: "foreign" } },
    producer: { plugin_id: MATERIALS_PROVIDER_ID } });
  m.owner.store.db.prepare("UPDATE artifacts SET producer_plugin_id = ? WHERE artifact_id = ?").run("4d58cf59-d69d-4fb8-8bfe-246a66520f93", "foreign-snapshot");
  await assert.rejects(m.call(materialsActions.read, { ref: { subject: captured.ref.subject, pin: { mode: "snapshot", version: { version_uuid: foreign.artifact.version_uuid } } }, mode: "text" }),
    code("actions.subject_incompatible"));
  // The platform writes no 成果: its producer is refused by the 成果库, even with a body the 成果库 would keep itself (batch 111-3b).
  await assert.rejects(keepLibraryVersion(m.f.home, m.owner.artifacts, { project_id: m.project.project_id, actor_id: person(reading).actor_id, artifact_id: "system-artifact", version: 1,
    artifact_type_id: FILE_SNAPSHOT_TYPE, schema_version: 1, payload: { workspace: { workspace_id: m.output.workspace_id, name: "x" }, path: ["notes.md"], text: "x" },
    producer: { plugin_id: MATERIALS_PROVIDER_ID },
    origin: { kind: "pinned", subject: captured.ref.subject, revision: sha(text) }, title: "notes.md", media_type: "text/markdown" }),
    code("artifacts.artifact.type_undeclared"));
  await assert.rejects(m.call(materialsActions.read, { ref: { subject: captured.ref.subject, pin: { mode: "snapshot", version: { version_uuid: "2850856f-6b46-4d6b-b993-76e19a941622" } } }, mode: "head" }),
    code("actions.subject_unavailable"));
});

test("BSH-05 a file longer than one read is read whole in windows that never cut a character, and any change ends the reading", { timeout: 60_000 }, async t => {
  const m = await materialsHome(t);
  // 3-byte and 4-byte characters at every offset, so window edges fall inside them; well over the 256 KiB window.
  const line = "资料 🙂 abc\n", long = line.repeat(Math.ceil((600 * 1024) / Buffer.byteLength(line)));
  await writeFile(join(m.folder, "long.md"), long);
  const ref: MaterialRef = { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(m.output.workspace_id, ["long.md"]) }, pin: { mode: "current", read_revision: `size:${Buffer.byteLength(long)}` } };
  const head = await m.call<MaterialsReadResult>(materialsActions.read, { ref, mode: "head" });
  assert.deepEqual([head.read_revision, head.comparable, head.state], [`size:${Buffer.byteLength(long)}`, false, "ok"]);
  const windows: MaterialsReadResult[] = [];
  for (let cursor: string | undefined; ;) {
    const window = await m.call<MaterialsReadResult>(materialsActions.read, { ref, mode: "text", ...(cursor ? { cursor } : {}) });
    windows.push(window);
    assert.ok(window.window && Buffer.byteLength(window.text!) <= 256 * 1024, "one window at most 256 KiB");
    if (!window.window.next_cursor) break;
    cursor = window.window.next_cursor;
  }
  assert.ok(windows.length >= 3);
  assert.equal(windows.map(window => window.text).join(""), long, "the windows put together are the file, character for character");
  let offset = 0;
  for (const window of windows) { assert.equal(window.window!.start, offset, "each window says where in the file it starts (UTF-16)"); offset += window.text!.length; }

  // A selection in the second window, fixed by naming that window: the owner reads it again and cuts the same text.
  const second = windows[1]!.window!, start = second.start + 3, end = start + 7;
  const fixed = await m.call<MaterialsCaptureResult>(materialsActions.capture, { workspace_id: m.output.workspace_id, path: ["long.md"], cursor: second.cursor, start, end });
  assert.equal((await m.call<MaterialsReadResult>(materialsActions.read, { ref: fixed.ref, mode: "text" })).text, long.slice(start, end));
  const code = (expected: string) => (error: unknown) => (error as ActionError).code === expected;
  await assert.rejects(m.call(materialsActions.capture, { workspace_id: m.output.workspace_id, path: ["long.md"], cursor: second.cursor, start: 0, end: 4 }), code("actions.input_invalid"),
    "a range outside the named window");
  await assert.rejects(m.call(materialsActions.capture, { workspace_id: m.output.workspace_id, path: ["long.md"], fingerprint: "x".repeat(64) }), code("actions.input_too_large"),
    "a long file is not fixed whole");

  // A cursor is this person's, for this file, as signed: another person, a forged one and another file are refused.
  const next = windows[0]!.window!.next_cursor!;
  await assert.rejects(m.call(materialsActions.read, { ref, mode: "text", cursor: next }, { ...person(reading, m.project.project_id), actor_id: "someone-else" }), code("actions.input_invalid"));
  const damaged = Buffer.from(next, "base64url");
  damaged[damaged.length - 1] = damaged.at(-1)! ^ 1;
  await assert.rejects(m.call(materialsActions.read, { ref, mode: "text", cursor: damaged.toString("base64url") }), code("actions.input_invalid"));
  await writeFile(join(m.folder, "other.md"), long);
  const other: MaterialRef = { ...ref, subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(m.output.workspace_id, ["other.md"]) } };
  await assert.rejects(m.call(materialsActions.read, { ref: other, mode: "text", cursor: next }), code("actions.input_invalid"));

  // The file changes between two windows (same size, rewritten): the next window is refused, never a mix of old and new.
  await writeFile(join(m.folder, "long.md"), long.replaceAll("abc", "xyz"));
  await assert.rejects(m.call(materialsActions.read, { ref, mode: "text", cursor: next }), code("actions.subject_changed"));
  const again = await m.call<MaterialsReadResult>(materialsActions.read, { ref, mode: "text" });
  assert.equal(again.window!.start, 0, "reading from the start again works");
});

test("one work item link follows the readable folder, including newly added children, and unlink never removes files", async t => {
  const { folder, f: { web }, project, output, call } = await materialsHome(t);
  await mkdir(join(folder, "方案", "设计"), { recursive: true });
  const prefix = `/projects/${project.project_id}/api`;
  type Subject = { kind: string; id: string };
  type Listing = { entries: { title: string; subject: Subject }[] };
  const browse = (folder_id: string) => web.post<Listing>(prefix + "/materials/browse", { folder_id });
  const { entries: roots } = await web.post<Listing>(prefix + "/materials/roots", {});
  const root = roots.find(row => row.subject.id === workspaceFileSubjectId(output.workspace_id, []))!;
  assert.deepEqual(root, { title: output.display_name, subject: { kind: WORKSPACE_FOLDER_SUBJECT_KIND, id: workspaceFileSubjectId(output.workspace_id, []) } });
  await assert.rejects(call(materialsActions.roots, {}, person([], project.project_id)), { code: "actions.forbidden" });
  await assert.rejects(web.post(prefix + "/materials/browse", {}), { code: "actions.input_invalid" });
  const plans = (await browse(root.subject.id)).entries.find(row => row.title === "方案")!;
  assert.equal(plans.subject.kind, WORKSPACE_FOLDER_SUBJECT_KIND);
  const { item: { item_id } } = await web.post<{ item: { item_id: string } }>(prefix + "/mainline/items/create", { name: "Launch" });
  const link = (subject: Subject) => ({ subject, target: { kind: "work_item", id: item_id } });
  const bind = (subject: Subject) => web.post(prefix + "/mainline/holds/bind", link(subject));
  const contents = async () => (await web.post<{ entries: { state: string; title: string; subject: Subject }[] }>(prefix + "/mainline/items/contents/view", { item_id })).entries;
  await bind(plans.subject);
  await writeFile(join(folder, "方案", "launch.md"), "draft");
  assert.deepEqual((await contents()).map(entry => [entry.state, entry.title, entry.subject]), [["ok", "方案", plans.subject]]);
  const children = await browse(plans.subject.id);
  assert.deepEqual(children.entries.map(entry => entry.title).sort(), ["launch.md", "设计"]);
  await web.post(prefix + "/mainline/holds/release", link(plans.subject));
  assert.deepEqual(await contents(), []);
  assert.deepEqual(await browse(plans.subject.id), children);
  await bind(root.subject);
  assert.equal((await contents())[0]?.title, output.display_name);
  const fake = { kind: WORKSPACE_FOLDER_SUBJECT_KIND, id: workspaceFileSubjectId(output.workspace_id, [".."]) };
  await assert.rejects(browse(fake.id), { code: "actions.subject_unavailable" });
  await assert.rejects(bind(fake), { code: "mainline.subject_unreadable" });
  await assert.rejects(browse("other-project:"), { code: "actions.subject_unavailable" });
  await assert.rejects(call(materialsActions.browse, { folder_id: plans.subject.id }, person([], project.project_id)), { code: "actions.forbidden" });
  assert.deepEqual((await contents()).map(entry => entry.subject), [root.subject]);
});

test("62-4B-1a materials.read reads a folder as its listing under the revision of that listing, and a file's whole lines by their range", { timeout: 60_000 }, async t => {
  const m = await materialsHome(t), workspace_id = m.output.workspace_id;
  const code = (expected: string) => (error: unknown) => (error as ActionError).code === expected;
  await mkdir(join(m.folder, "src", "nested"), { recursive: true });
  const text = "第一行\r\nsecond\nthird 🙂\nfourth";
  await writeFile(join(m.folder, "src", "b.ts"), "export const b = 1;\n");
  await writeFile(join(m.folder, "src", "a.ts"), text);

  // A folder: its one-level listing, folders first with a trailing "/", pinned to the sha256 of what the workspace read lists.
  const listing = await m.call<Extract<WorkspaceFileResult, { outcome: "directory" }>>(workspaceReadActions.file, { workspace_id, path: ["src"], kind: "directory" });
  const revision = await workspaceFolderRevision(listing.entries);
  const folder: MaterialRef = { subject: { kind: WORKSPACE_FOLDER_SUBJECT_KIND, id: workspaceFileSubjectId(workspace_id, ["src"]) }, pin: { mode: "current", read_revision: revision } };
  const read = await m.call<MaterialsReadResult>(materialsActions.read, { ref: folder, mode: "text" });
  assert.deepEqual([read.ref, read.title, read.read_revision, read.comparable, read.state, read.text, read.truncated], [folder, "src", revision, true, "ok", "nested/\na.ts\nb.ts", undefined]);
  // Another entry is another revision: a live pick of the folder says it moved on.
  await writeFile(join(m.folder, "src", "c.ts"), "");
  const moved = await m.call<MaterialsReadResult>(materialsActions.read, { ref: folder, mode: "head" });
  assert.deepEqual([moved.state, moved.text, moved.read_revision === revision], ["changed", undefined, false]);
  // Every name the workspace read lists goes: the service sets no count of its own, and says `truncated` only when that read stopped short.
  await mkdir(join(m.folder, "many"));
  for (let index = 0; index < 205; index += 1) await writeFile(join(m.folder, "many", `f${String(index).padStart(3, "0")}.txt`), "");
  const many = await m.call<MaterialsReadResult>(materialsActions.read, { ref: { ...folder, subject: { kind: WORKSPACE_FOLDER_SUBJECT_KIND, id: workspaceFileSubjectId(workspace_id, ["many"]) } }, mode: "text" });
  assert.deepEqual([many.state, many.text!.split("\n").length, many.text!.split("\n").at(-1), many.truncated], ["changed", 205, "f204.txt", undefined]);
  // A folder is only read as it is now and whole; a file is not a folder, and a folder that is gone is not found.
  await assert.rejects(m.call(materialsActions.read, { ref: { ...folder, range: { line: 1 } }, mode: "head" }), code("actions.input_invalid"));
  await assert.rejects(m.call(materialsActions.read, { ref: { ...folder, pin: { mode: "current", read_revision: "size:3" } }, mode: "head" }), code("actions.input_invalid"));
  await assert.rejects(m.call(materialsActions.read, { ref: { ...folder, subject: { kind: WORKSPACE_FOLDER_SUBJECT_KIND, id: workspaceFileSubjectId(workspace_id, ["notes.md"]) } }, mode: "head" }),
    code("actions.subject_incompatible"));
  await assert.rejects(m.call(materialsActions.read, { ref: { ...folder, subject: { kind: WORKSPACE_FOLDER_SUBJECT_KIND, id: workspaceFileSubjectId(workspace_id, ["gone"]) } }, mode: "head" }),
    code("actions.subject_unavailable"));

  // Whole lines of a file (split at line feeds, a carriage return kept in its line), and where they fall in it.
  const file: MaterialRef = { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(workspace_id, ["src", "a.ts"]) }, pin: { mode: "current", read_revision: sha(text) },
    range: { anchor: "second", line: 2, length: 2 } };
  const lines = await m.call<MaterialsReadResult>(materialsActions.read, { ref: file, mode: "text" });
  const start = text.indexOf("second");
  assert.deepEqual([lines.ref, lines.state, lines.text, lines.selection], [file, "ok", "second\nthird 🙂", { start, end: start + "second\nthird 🙂".length }]);
  assert.deepEqual((await m.call<MaterialsReadResult>(materialsActions.read, { ref: file, mode: "head" })).selection, lines.selection, "a check names the same lines");
  const at = async (line: number, length?: number) => (await m.call<MaterialsReadResult>(materialsActions.read, { ref: { ...file, range: { line, ...(length ? { length } : {}) } }, mode: "text" })).text;
  assert.deepEqual([await at(1), await at(4, 3)], ["第一行\r", "fourth"], "one line when no length is given; lines past the end are not there to give");
  await assert.rejects(m.call(materialsActions.read, { ref: { ...file, range: { line: 5 } }, mode: "text" }), code("actions.input_invalid"), "in the file as picked they were never there");
  // The file shrank since the pick: the lines are gone because it changed, and that is what the service says, in a check and a read.
  await writeFile(join(m.folder, "src", "a.ts"), "第一行\r\nsecond");
  for (const mode of ["head", "text"]) await assert.rejects(m.call(materialsActions.read, { ref: { ...file, range: { line: 4 } }, mode }), code("actions.subject_changed"));
  // A file too long for one read has no whole lines to cut, in a check or a read.
  const long = "资料 🙂 abc\n".repeat(60_000);
  await writeFile(join(m.folder, "long.md"), long);
  const windowed: MaterialRef = { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(workspace_id, ["long.md"]) },
    pin: { mode: "current", read_revision: `size:${Buffer.byteLength(long)}` }, range: { line: 1 } };
  for (const mode of ["head", "text"]) await assert.rejects(m.call(materialsActions.read, { ref: windowed, mode }), code("actions.input_too_large"));
});

test("BSH-08 the side panel's folder source is the platform's: every project folder listed under its name, a file previewed in place, nothing without the read", { timeout: 60_000 }, async t => {
  const m = await materialsHome(t);
  const input = await realpath(await mkdtemp(join(tmpdir(), "materials-input-")));
  t.after(() => rm(input, { recursive: true, force: true }));
  await mkdir(join(input, "docs")); await mkdir(join(input, "node_modules")); await mkdir(join(input, ".cache"));
  await writeFile(join(input, "docs", "brief.txt"), "简报\n"); await writeFile(join(input, "node_modules", "skip.js"), "x"); await writeFile(join(input, ".cache", "skip.txt"), "x");
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  await writeFile(join(input, "chart.png"), png);
  const settings = `/projects/${m.project.project_id}/api/project-settings/directories`;
  const { revision } = await m.f.web.get<ProjectDirectories>(settings);
  const added = await m.f.web.post<ProjectDirectories>(settings, { change: "add", input: { workspace_path: input, expected_revision: revision } });
  const inputFolder = added.directories.find(row => !row.default)!;

  const page = await m.call<FileEntriesPage>(materialsFileSource.entries, { cursor: null, limit: 500 });
  const listed = page.entries.map(entry => [...entry.folder, entry.title].join("/")).sort();
  assert.deepEqual(listed, [`${inputFolder.display_name}/chart.png`, `${inputFolder.display_name}/docs/brief.txt`, `${m.output.display_name}/notes.md`].sort(),
    "both folders, under their names; dependency caches and dot-folders are not walked");
  assert.ok(page.entries.every(entry => entry.subject.kind === WORKSPACE_FILE_SUBJECT_KIND && entry.open?.surface === MATERIALS_SURFACE && entry.open.id === entry.subject.id),
    "previewed in place, and opened in the main area by the platform's own reader: no plugin page opens them");

  const brief = page.entries.find(entry => entry.title === "brief.txt")!;
  const text = await m.call<FileContent>(materialsFileSource.content, { subject: brief.subject });
  assert.deepEqual([text.encoding, text.data, text.revision], ["utf8", "简报\n", sha("简报\n")]);
  const chart = page.entries.find(entry => entry.title === "chart.png")!;
  const picture = await m.call<FileContent>(materialsFileSource.content, { subject: chart.subject });
  assert.deepEqual([picture.encoding, picture.media_type, Buffer.from(picture.data, "base64")], ["base64", "image/png", png]);

  // Without the read permission neither the list nor a picture is reached; a file outside the project's folders is not found.
  const without = person([], m.project.project_id);
  await assert.rejects(m.call(materialsFileSource.entries, { cursor: null, limit: 500 }, without), (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden");
  await assert.rejects(m.call(materialsFileSource.content, { subject: chart.subject }, without), (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden");
  await assert.rejects(m.call(materialsFileSource.content, { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId("another-folder", ["x.txt"]) } }),
    (error: unknown) => error instanceof ActionError && error.code === "actions.subject_unavailable");
});

test("sweep-02 P1-10: side panel file entries paginate past 2,000 files and >8 directory levels without silently dropping tail files", { timeout: 60_000 }, async t => {
  const m = await materialsHome(t);
  const bulk = await realpath(await mkdtemp(join(tmpdir(), "materials-bulk-")));
  t.after(() => rm(bulk, { recursive: true, force: true }));
  // Create 2,050 files across subdirectories plus one file 10 directory levels deep.
  for (let dir = 0; dir < 21; dir++) {
    const sub = join(bulk, `g${String(dir).padStart(2, "0")}`);
    await mkdir(sub);
    const count = dir < 20 ? 100 : 50;
    await Promise.all(Array.from({ length: count }, (_, idx) => writeFile(join(sub, `f${String(idx).padStart(3, "0")}.txt`), "x")));
  }
  const deepDir = join(bulk, "d1", "d2", "d3", "d4", "d5", "d6", "d7", "d8", "d9", "d10");
  await mkdir(deepDir, { recursive: true });
  await writeFile(join(deepDir, "deepest.txt"), "deep");

  const settings = `/projects/${m.project.project_id}/api/project-settings/directories`;
  const { revision } = await m.f.web.get<ProjectDirectories>(settings);
  await m.f.web.post<ProjectDirectories>(settings, { change: "add", input: { workspace_path: bulk, expected_revision: revision } });

  const collected: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const page: FileEntriesPage = await m.call<FileEntriesPage>(materialsFileSource.entries, { cursor, limit: 500 });
    collected.push(...page.entries.map(entry => [...entry.folder.slice(1), entry.title].join("/")));
    cursor = page.next_cursor;
    pages++;
  } while (cursor !== null && pages < 20);
  assert.equal(cursor, null, "pagination reached the real end");
  assert.ok(collected.length >= 2051, `expected >= 2051 listed files, got ${collected.length}`);
  assert.ok(collected.includes("g20/f049.txt"), "final file past the retired 2,000-file cap is returned");
  assert.ok(collected.includes("d1/d2/d3/d4/d5/d6/d7/d8/d9/d10/deepest.txt"), "file 10 levels deep past retired 8-level cap is returned");
});

test("BSH-08 the side panel's reader reaches the materials service as the person: open, read, quote, position; a write without the page's token is refused", { timeout: 60_000 }, async t => {
  const m = await materialsHome(t);
  const prefix = `/projects/${m.project.project_id}/api/materials`;
  const text = "第一行\nsecond line 🙂\n";
  const opened = await m.f.web.post<MaterialsOpenResult>(`${prefix}/open`, { workspace_id: m.output.workspace_id, path: ["notes.md"] });
  assert.equal(opened.result.outcome, "text");
  assert.deepEqual(await m.f.web.get(`${prefix}/position`), { position: { workspace_id: m.output.workspace_id, path: ["notes.md"] } });
  const quoted = await m.f.web.post<MaterialsCaptureResult>(`${prefix}/capture`, { workspace_id: m.output.workspace_id, path: ["notes.md"], fingerprint: sha(text), start: 4, end: 15 });
  assert.equal(quoted.port, null, "a quote names no port");
  const back = await m.f.web.post<MaterialsReadResult>(`${prefix}/read`, { ref: quoted.ref, mode: "text" });
  assert.equal(back.text, "second line");
  // An action refuses as itself; the route passes the refusal on.
  await assert.rejects(m.f.web.post(`${prefix}/capture`, { workspace_id: m.output.workspace_id, path: ["notes.md"], fingerprint: "0".repeat(64) }),
    (error: unknown) => (error as { code?: string }).code === "actions.subject_changed", "a file seen otherwise is not fixed");
  const before = m.processItems().length;
  const forged = await fetch(`${m.f.origin}${prefix}/capture`, { method: "POST", headers: { origin: m.f.origin, "content-type": "application/json" },
    body: JSON.stringify({ workspace_id: m.output.workspace_id, path: ["notes.md"], fingerprint: sha(text) }) });
  assert.equal(forged.status, 403, await forged.text());
  assert.equal(m.processItems().length, before, "nothing fixed without the token");
  assert.equal((await fetch(`${m.f.origin}${prefix}/delete`, { headers: { origin: m.f.origin, "x-molis-work-control-token": m.f.controlToken } })).status !== 200, true);
});

test("BSH-08 a Goal takes a fixed version of a project-folder file by its exact reference: checked with the materials service, kept by version UUID, read back as the reader", { timeout: 60_000 }, async t => {
  const m = await materialsHome(t, ["diff", "goals"].map(builtinPluginUuid));
  const prefix = `/projects/${m.project.project_id}`, goalId = "goal-materials";
  await m.f.web.post(`${prefix}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals`, { title: "资料目标", goal_id: goalId, idempotency_key: goalId });
  const fixed = await m.f.web.post<MaterialsCaptureResult>(`${prefix}/api/materials/capture`, { workspace_id: m.output.workspace_id, path: ["notes.md"], fingerprint: sha("第一行\nsecond line 🙂\n") });
  type Bound = { binding_id: string; subject: { kind: string; id: string }; title: string; snapshot_digest?: string | null; ref?: MaterialRef; readable?: boolean };
  const bind = (body: object) => m.f.web.post<{ binding: Bound; replayed: boolean }>(`${prefix}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/${goalId}/inputs`, { action: "bind", ...body });
  const first = await bind({ ref: fixed.ref });
  assert.deepEqual([first.replayed, first.binding.subject, first.binding.title, first.binding.ref, first.binding.readable], [false, fixed.ref.subject, "notes.md", fixed.ref, true]);
  assert.match(String(first.binding.snapshot_digest), /^sha256:[0-9a-f]{64}$/u, "the digest the materials service read");
  const again = await bind({ ref: fixed.ref, title: "别的名字" });
  assert.deepEqual([again.replayed, again.binding.binding_id], [true, first.binding.binding_id], "the same fixed version is bound once");

  // Listed back as the reader: the full reference for one who may read the folder; only the opaque version, no path, for one who may not.
  const list = (permissions: string[]) => m.call<{ items: Bound[]; next_cursor: string | null }>({ capability_id: "goals.inputs.list" }, { goal_id: goalId }, person(permissions, m.project.project_id));
  const shown = (await list([...reading, "goals:read"])).items.find(item => item.binding_id === first.binding.binding_id)!;
  assert.deepEqual([shown.subject, shown.ref, shown.readable], [fixed.ref.subject, fixed.ref, true]);
  const hidden = (await list(["goals:read"])).items.find(item => item.binding_id === first.binding.binding_id)!;
  assert.deepEqual([hidden.subject.kind, hidden.readable, hidden.ref], ["material_snapshot", false, undefined]);
  assert.ok(!hidden.subject.id.includes("notes.md") && !JSON.stringify(hidden).includes(m.folder), "no path in what is kept or shown without the read");

  // A version the platform did not fix, and a live reference, are refused and nothing is bound.
  const count = async () => (await list([...reading, "goals:read"])).items.length;
  const before = await count();
  await assert.rejects(bind({ ref: { subject: fixed.ref.subject, pin: { mode: "snapshot", version: { version_uuid: crypto.randomUUID() } } } }),
    (error: unknown) => (error as { code?: string }).code === "actions.subject_unavailable");
  await assert.rejects(bind({ ref: { subject: fixed.ref.subject, pin: { mode: "current", read_revision: sha("第一行\nsecond line 🙂\n") } } }),
    (error: unknown) => (error as { code?: string }).code === "actions.input_invalid");
  assert.equal(await count(), before);
});

test("the side panel identifies Office documents in the list and preview without exposing binary data as text", async t => {
  installHostUiText();
  const m = await materialsHome(t);
  const files = [
    ["Brief.DOCX", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["data.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    ["slides.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  ] as const;
  for (const [name] of files) {
    const bytes = Buffer.from("PK\x03\x04\0private bytes");
    await writeFile(join(m.folder, name), name === "slides.pptx" ? Buffer.concat([bytes, Buffer.alloc(300 * 1024)]) : bytes);
  }
  const long = "x".repeat(300 * 1024);
  await writeFile(join(m.folder, "long.md"), long);
  await writeFile(join(m.folder, "app.tsx"), "export const value = 3");
  await writeFile(join(m.folder, "icon.svg"), "<svg/>");
  const page = await m.call<FileEntriesPage>(materialsFileSource.entries, { cursor: null, limit: 500 });
  for (const [name, type] of files) {
    const file = page.entries.find(item => item.title === name)!;
    assert.equal(file.media_type, type);
    const preview = await m.call<FileContent>(materialsFileSource.content, { subject: file.subject });
    assert.equal(preview.media_type, type);
    assert.equal(preview.encoding, "utf8");
    assert.equal(preview.revision, "unreadable");
    assert.ok(preview.data && !preview.data.includes("private bytes"));
  }
  const markdown = page.entries.find(item => item.title === "long.md")!;
  const windowed = await m.call<FileContent>(materialsFileSource.content, { subject: markdown.subject });
  assert.equal(windowed.revision, `size:${Buffer.byteLength(long)}`);
  for (const [name, type, text] of [["app.tsx", "text/typescript", "export const value = 3"], ["icon.svg", "image/svg+xml", "<svg/>"]]) {
    const file = page.entries.find(item => item.title === name)!;
    const preview = await m.call<FileContent>(materialsFileSource.content, { subject: file.subject });
    assert.deepEqual([file.media_type, preview.media_type, preview.encoding, preview.data], [type, type, "utf8", text]);
  }
});

test("F-hc2-23 & F-hc2-27: Object.prototype property extensions stay text/plain and binary preview messages localize in en and ja", { timeout: 60_000 }, async t => {
  installHostUiText();
  const m = await materialsHome(t);
  await writeFile(join(m.folder, "foo.constructor"), "constructor body\n");
  await writeFile(join(m.folder, "bar.__proto__"), "proto body\n");
  await writeFile(join(m.folder, "raw.bin"), Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04]));

  const page = await m.call<FileEntriesPage>(materialsFileSource.entries, { cursor: null, limit: 500 });
  for (const name of ["foo.constructor", "bar.__proto__"]) {
    const entry = page.entries.find(item => item.title === name);
    assert.ok(entry, `${name} is listed`);
    assert.equal(entry.media_type, "text/plain", `${name} must not inherit Object.prototype property as media_type`);
    const content = await m.call<FileContent>(materialsFileSource.content, { subject: entry.subject });
    assert.equal(content.media_type, "text/plain");
    assert.equal(content.encoding, "utf8");
  }

  const binary = page.entries.find(item => item.title === "raw.bin")!;
  const enBinary = await runWithLocale("en", () => m.call<FileContent>(materialsFileSource.content, { subject: binary.subject }));
  const jaBinary = await runWithLocale("ja", () => m.call<FileContent>(materialsFileSource.content, { subject: binary.subject }));
  assert.doesNotMatch(enBinary.data, /这是二进制文件|侧栏只预览文本/u);
  assert.doesNotMatch(jaBinary.data, /这是二进制文件|侧栏只预览文本/u);
  assert.notEqual(enBinary.data, jaBinary.data);
});

test("M15: materialsFileSource lists and reads .docx, .xlsx, .pptx, .pdf, .md, and .png with accurate catalog MIME types and falls back safely for unlisted text", { timeout: 60_000 }, async t => {
  installHostUiText();
  const home = await mkdtemp(join(tmpdir(), "materials-mime-home-"));
  const folder = await realpath(await mkdtemp(join(tmpdir(), "materials-mime-dir-")));
  const projectId = "project-m15-mimes";
  const host = new MolisWorkLocalHost({
    homeDirectory: home,
    completeText: null,
    workspacesFor: async id => id === projectId
      ? [{ workspace_id: "ws-m15", display_name: "Materials", canonical_path: folder, realpath_verified: true }]
      : [],
    directoriesFor: async id => ({
      project_id: id,
      directories: id === projectId
        ? [{
            workspace_id: "ws-m15",
            display_name: "Materials",
            canonical_path: folder,
            realpath_verified: true,
            access: "read_write",
            default: true,
            state: "ok",
          }]
        : [],
      source_links: [],
      instructions: { off: true, trusted: false, why_not: "off" },
      revision: "rev-m15",
    }),
  });
  t.after(async () => {
    await host.close();
    await rm(folder, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  });

  const docxBytes = wordDocument("季度计划");
  const xlsxBytes = xlsx([["Item", "Owner"], ["M15", "Materials"]]);
  const pptxBytes = pptx("Roadmap Review");
  const pdfBytes = pdf(["Page one"]);
  const pngBytes = blankPng();
  await writeFile(join(folder, "notes.md"), "# 标题\n正文\n");
  await writeFile(join(folder, "plan.docx"), docxBytes);
  await writeFile(join(folder, "sheet.xlsx"), xlsxBytes);
  await writeFile(join(folder, "slides.pptx"), pptxBytes);
  await writeFile(join(folder, "report.pdf"), pdfBytes);
  await writeFile(join(folder, "diagram.png"), pngBytes);
  await writeFile(join(folder, "script.ts"), "export const answer = 42;\n");
  await writeFile(join(folder, "notes.customext"), "plain fallback\n");

  const expectedMimes: Record<string, string> = {
    "notes.md": "text/markdown",
    "plan.docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "sheet.xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "slides.pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "report.pdf": "application/pdf",
    "diagram.png": "image/png",
    "script.ts": "text/typescript",
    "notes.customext": "text/plain",
  };

  const reference = molisWorkHostProjectReference({ projectId, databasePath: join(home, "m15.sqlite") });
  const actions = host.actionClient(reference);
  const caller = person(writing, projectId);
  const page = await actions.invoke(caller, materialsFileSource.entries, { cursor: null, limit: 500 }) as FileEntriesPage;
  for (const [title, expectedMime] of Object.entries(expectedMimes)) {
    const entry = page.entries.find(item => item.title === title);
    assert.ok(entry, `${title} is listed`);
    assert.equal(entry.media_type, expectedMime, `${title} entry media_type`);
    const content = await actions.invoke(caller, materialsFileSource.content, { subject: entry.subject }) as FileContent;
    assert.equal(content.media_type, expectedMime, `${title} content media_type`);
    if (title === "report.pdf" || title === "diagram.png") {
      assert.equal(content.encoding, "base64", `${title} reads whole bytes as base64`);
      assert.deepEqual(Buffer.from(content.data, "base64"), Buffer.from(title === "report.pdf" ? pdfBytes : pngBytes));
    } else {
      assert.equal(content.encoding, "utf8", `${title} reads text or preview notice as utf8`);
    }
  }
});

// What a project file says is read one way, whoever takes it in: a mention, an object read, the project's knowledge, a snapshot.
test("a project file reads the same as the one dropped into a conversation: a text in GB18030, a Word file, a PDF and a scan", { timeout: 120_000 }, async t => {
  const m = await materialsHome(t), chinese = "预算,金额\n设计,三千\n", gbk = Buffer.from("d4a4cbe32cbdf0b6ee0ac9e8bcc62cc8fdc7a70a", "hex");
  const recognizer = join(m.f.home, "recognizer"), previous = process.env.MOLIS_MATERIAL_NATIVE_HELPER;
  await writeFile(recognizer, `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(JSON.stringify({ text: "Signed", extractor: "macos-pdfkit-vision",
    pages: [{ number: 1, text: "Signed contract", method: "vision-ocr", confidence: 0.9 }], coverage: { status: "sufficient", processed_pages: 1, total_pages: 1, issues: [] } }))});\n`, { mode: 0o700 });
  process.env.MOLIS_MATERIAL_NATIVE_HELPER = recognizer;
  t.after(() => { if (previous === undefined) delete process.env.MOLIS_MATERIAL_NATIVE_HELPER; else process.env.MOLIS_MATERIAL_NATIVE_HELPER = previous; });
  const long = Buffer.concat(Array.from({ length: 20_000 }, () => gbk));
  const files = { "budget.csv": gbk, "long.csv": long, "plan.docx": wordDocument("Launch on Friday"), "terms.pdf": pdf(["Thirty days"]), "scan.pdf": pdf([""]) };
  for (const [name, bytes] of Object.entries(files)) await writeFile(join(m.folder, name), bytes);
  const subject = (name: string) => ({ kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(m.output.workspace_id, [name]) });
  const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const says = { "budget.csv": /^预算,金额\n设计,三千\n$/u, "plan.docx": /Launch on Friday/u, "terms.pdf": /Thirty days/u, ...(process.platform === "darwin" ? { "scan.pdf": /Signed contract/u } : {}) };
  for (const [name, words] of Object.entries(says)) {
    const fingerprint = digest(files[name as keyof typeof files]), ref: MaterialRef = { subject: subject(name), pin: { mode: "current", read_revision: fingerprint } };
    const read = await m.call<MaterialsReadResult>(materialsActions.read, { ref, mode: "text" });
    assert.match(read.text!, words, name);
    assert.deepEqual([read.state, read.read_revision], ["ok", fingerprint], "the file is known by its bytes, not by what was read out of it");
    assert.deepEqual([(await m.call<MaterialsReadResult>(materialsActions.read, { ref, mode: "head" })).state], ["ok"], name);
    assert.match((await m.call<{ content: string }>(materialsFileSource.subject, { subject_id: subject(name).id })).content, words, name);
    assert.match((await m.call<{ text: string }>(knowledgeActions.read, { subject: subject(name) }, person(["knowledge:read", ...reading], m.project.project_id))).text, words, name);
  }
  // Too long for one read, it comes in windows that never cut a character; together they are the whole.
  const wide = "预算😀\n".repeat(60_000);
  await writeFile(join(m.folder, "wide.txt"), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(wide, "utf16le")]));
  for (const [name, expected] of [["long.csv", chinese.repeat(20_000)], ["wide.txt", wide]] as const) {
    let whole = "", cursor: string | undefined;
    const ref: MaterialRef = { subject: subject(name), pin: { mode: "current", read_revision: "size:0" } };
    do {
      const part = await m.call<MaterialsReadResult>(materialsActions.read, { ref, mode: "text", ...(cursor ? { cursor } : {}) });
      whole += part.text; cursor = part.window?.next_cursor ?? undefined;
    } while (cursor);
    assert.ok(whole === expected, name);
  }
  // Nobody can read the pictures of words now: the scan is said not to be readable and why, never given as an empty file, and the page beside it is given as not all.
  process.env.MOLIS_MATERIAL_NATIVE_HELPER = join(m.f.home, "missing");
  await writeFile(join(m.folder, "later.pdf"), pdf(["", ""]));
  await writeFile(join(m.folder, "half.pdf"), pdf(["Page one", ""]));
  const now = (name: string) => m.call<MaterialsReadResult>(materialsActions.read, { ref: { subject: subject(name), pin: { mode: "current", read_revision: "size:0" } }, mode: "text" });
  await assert.rejects(now("later.pdf"), { code: "actions.subject_incompatible", text_key: "workbench.materials-stage.error.no-words" });
  await assert.rejects(m.call(knowledgeActions.read, { subject: subject("later.pdf") }, person(["knowledge:read", ...reading], m.project.project_id)), { code: "actions.subject_incompatible", text_key: "workbench.materials-stage.error.no-words" });
  const half = await now("half.pdf");
  assert.deepEqual([half.text!.includes("Page one"), half.truncated, half.issues!.length > 0], [true, true, true]);
  if (process.platform === "darwin") {
    process.env.MOLIS_MATERIAL_NATIVE_HELPER = recognizer;
    assert.match((await now("later.pdf")).text!, /Signed contract/u, "tried again once it can be");
  }
  // Whoever writes a file back reads its exact UTF-8 text, or is told there is none.
  const text = await m.call<WorkspaceFileResult>(workspaceReadActions.file, { workspace_id: m.output.workspace_id, path: ["budget.csv"], kind: "text" });
  assert.equal(text.outcome, "unsupported");
});

test("a file reference never widens a requested excerpt or changes its source", { timeout: 90_000 }, async t => {
  const m = await materialsHome(t), workspace_id = m.output.workspace_id;
  const text = "第一行\nsecond line 🙂\n";
  const fixed = await m.call<MaterialsCaptureResult>(materialsActions.capture, { workspace_id, path: ["notes.md"], fingerprint: sha(text) });
  const live: MaterialRef = { subject: fixed.ref.subject, pin: { mode: "current", read_revision: sha(text) } };
  const read = (ref: MaterialRef, mode: "head" | "text" = "text", cursor?: string) =>
    m.call<MaterialsReadResult>(materialsActions.read, { ref, mode, ...(cursor && { cursor }) });
  await t.test("a saved version cannot silently discard a requested line", async () => {
    for (const mode of ["text","head"] as const)
      await assert.rejects(read({ ...fixed.ref, range: { line: 2 } }, mode), { code: "actions.input_invalid" });
  });
  await t.test("no whole file for a page, anchor or length without a supported line range", async () => {
    for (const range of [{ page: 2 }, { length: 1 }, { anchor: "unknown" }, { line: 1, page: 1 }])
      await assert.rejects(read({ ...live, range }), { code: "actions.input_invalid" });
  });
  await t.test("a snapshot is bound to the original file kind as well as its id", async () => {
    await assert.rejects(read({ ...fixed.ref, subject: { ...fixed.ref.subject, kind: "memo" } }), { code: "actions.subject_mismatch" });
  });
  await t.test("a cursor cannot be ignored to give the first page instead", async () => {
    await assert.rejects(read(fixed.ref, "text", "other-page"), { code: "actions.input_invalid" });
    await assert.rejects(read(live, "head", "other-page"), { code: "actions.input_invalid" });
  });
  await t.test("document metadata checks and actual reads agree on the lines", async () => {
    const doc = wordDocument("Launch on Friday");
    await writeFile(join(m.folder, "launch.docx"), doc);
    const ref: MaterialRef = { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(workspace_id, ["launch.docx"]) },
      pin: { mode: "current", read_revision: createHash("sha256").update(doc).digest("hex") }, range: { line: 1 } };
    const excerpt = await read(ref);
    assert.ok(excerpt.text);
    assert.ok(excerpt.selection);
    const { text: _words, ...metadata } = excerpt;
    assert.deepEqual(await read(ref, "head"), metadata);
  });
  await t.test("a line read reports any document extraction limits", async () => {
    const previous = process.env.MOLIS_MATERIAL_NATIVE_HELPER;
    process.env.MOLIS_MATERIAL_NATIVE_HELPER = join(m.f.home, "missing");
    try {
      const file = pdf(["First page", ""]);
      await writeFile(join(m.folder, "review.pdf"), file);
      const ref: MaterialRef = { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(workspace_id, ["review.pdf"]) },
        pin: { mode: "current", read_revision: createHash("sha256").update(file).digest("hex") } };
      const whole = await read(ref);
      assert.ok(whole.truncated && whole.issues?.length);
      const excerpt = await read({ ...ref, range: { line: 1 } });
      assert.deepEqual([excerpt.truncated, excerpt.issues], [true, whole.issues]);
    } finally {
      if (previous === undefined) delete process.env.MOLIS_MATERIAL_NATIVE_HELPER;
      else process.env.MOLIS_MATERIAL_NATIVE_HELPER = previous;
    }
  });
  assert.equal((await read(fixed.ref)).text, text);
  assert.equal((await read({ ...live, range: { line: 2, anchor: "second" } })).text, "second line 🙂");
});
