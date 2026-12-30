import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { ActionError, bindActionClient, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Blueprint } from "@molis-ai/molis-work-contracts/platform/blueprints";
import { type ProjectDeletionResult, projectSettingsCapabilities } from "@molis-ai/molis-work-contracts/modules/projects";
import type { SettingsValues, SettingsWriteInput } from "@molis-ai/molis-work-contracts/platform/settings";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { blueprintActions as a } from "@molis-ai/molis-work-contracts/services/blueprints";
import { serveTestHost } from "./fixtures/test-home.js";

const title = { literal: "Weekly review" };
const body: Blueprint = {
  title, purpose: { audience: title, work: title, inputs: title, outputs: title, first_result: title },
  parts: [{ part_id: "engine", layer: "project", required: true, proposal: { kind: "setting", key: "projects.runtime", value: "prologue" } },
    { part_id: "note", layer: "project", required: false, proposal: { kind: "content", type: "notes.outline.v1", body: {} } }],
  steps: [{ step_id: "review", title, part_ids: ["engine", "note"] }],
  example_task: { title, input: title, step_ids: ["review"], result: { part_id: "note", location: title } },
};

async function open(home: string) {
  const host = new MolisWorkLocalHost({ homeDirectory: home });
  const web = await serveTestHost(null, { home, host });
  return { host, web, close: async () => { await web.close(); await host.close(); } };
}

const seedRuntimePick = (databasePath: string, projectId: string, runtimeId: string | null) => {
  const db = new DatabaseSync(databasePath);
  try {
    db.prepare(`INSERT INTO project_runtime_settings (project_id, runtime_id, revision) VALUES (?, ?, 1)
      ON CONFLICT(project_id) DO UPDATE SET runtime_id = excluded.runtime_id, revision = revision + 1`).run(projectId, runtimeId);
  } finally { db.close(); }
};

test("SPC-02/03/07, ONB-22/28/30: preview, adopt, reopen and undo through the Host preserve the real runtime setting and later edits", async () => {
  const home = await mkdtemp(join(tmpdir(), "blueprint-host-"));
  let running = await open(home);
  try {
    const project = await running.web.createProject("Weekly"), other = await running.web.createProject("Other");
    const inProject = async (ref = project.reference) => {
      // Exercise the same guarded caller as the person's settings page, including plugin authority.
      const caller = await running.host.localPersonContext(ref);
      return bindActionClient(running.host.actionClient(ref), () => caller);
    };
    let user = await inProject();
    await running.web.web.get("/projects/" + project.project_id + "/api/project-settings/runtime");
    const { draft } = await user.invoke(a.draftSave, { blueprint: body, expected_revision: null });
    assert.deepEqual((await user.invoke(a.draftRead, { draft_id: draft.source.draft_id })).draft, draft);
    assert.deepEqual((await user.invoke(a.library, {})).drafts, [{ title, source: draft.source }]);
    assert.deepEqual((await (await inProject(other.reference)).invoke(a.library, {})).drafts, []);
    await assert.rejects((await inProject(other.reference)).invoke(a.draftRead, { draft_id: draft.source.draft_id }), { code: "actions.missing" });
    await assert.rejects((await inProject(other.reference)).invoke(a.draftSave, { draft_id: draft.source.draft_id, blueprint: body }), { code: "actions.missing" });
    // D6: local blueprint draft saves succeed last-write-wins even with a stale expected_revision and return previous for undo.
    const edited = { ...body, title: { literal: "Weekly review (edited)" } };
    const staleOverwrite = await user.invoke(a.draftSave, { draft_id: draft.source.draft_id, expected_revision: draft.source.revision + 9, blueprint: edited });
    assert.equal(staleOverwrite.draft.source.revision, draft.source.revision + 1);
    assert.deepEqual(staleOverwrite.draft.blueprint, edited);
    assert.deepEqual(staleOverwrite.undo.previous, draft, "overwritten draft is returned for one-click undo");
    const restoredDraft = await user.invoke(a.draftSave, { draft_id: draft.source.draft_id, blueprint: staleOverwrite.undo.previous!.blueprint });
    assert.equal(restoredDraft.draft.source.revision, staleOverwrite.draft.source.revision + 1);
    assert.deepEqual(restoredDraft.draft.blueprint, body);
    // Taken back by name, a save is undone only while it is the last one; a draft it made goes.
    await assert.rejects(user.invoke(a.draftRestore, { change: staleOverwrite.undo }), { code: "blueprints.draft_changed" });
    await user.invoke(a.draftRestore, { change: restoredDraft.undo });
    assert.deepEqual((await user.invoke(a.draftRead, { draft_id: draft.source.draft_id })).draft.blueprint, edited);
    const latest = await user.invoke(a.draftSave, { draft_id: draft.source.draft_id, blueprint: body });
    const spare = await user.invoke(a.draftSave, { blueprint: body });
    await user.invoke(a.draftRestore, { change: spare.undo });
    await assert.rejects(user.invoke(a.draftRead, { draft_id: spare.draft.source.draft_id }), { code: "actions.missing" });
    // data-03: incomplete blueprint drafts save with non-blocking check warnings, while adoption preview still enforces validity.
    const incompleteBody = { ...body, steps: [] } as unknown as Blueprint;
    const savedIncomplete = await user.invoke(a.draftSave, { blueprint: incompleteBody });
    assert.ok(savedIncomplete.warnings && savedIncomplete.warnings.length > 0, "incomplete draft returns check warnings instead of refusing save");
    assert.deepEqual((await user.invoke(a.draftRead, { draft_id: savedIncomplete.draft.source.draft_id })).draft, savedIncomplete.draft);
    await assert.rejects(user.invoke(a.preview, { source: savedIncomplete.draft.source, target: { kind: "current_project" }, part_ids: ["engine"] }), {
      code: "blueprints.part_unsupported", text_key: "workbench.blueprints.error.draft-invalid",
    });
    const unfinished = await user.invoke(a.draftSave, { blueprint: { title: "写了一半" } as unknown as Blueprint });
    assert.deepEqual((await user.invoke(a.library, {})).drafts[0], { title: { literal: "写了一半" }, source: unfinished.draft.source });
    await assert.rejects(user.invoke(a.preview, { source: unfinished.draft.source, target: { kind: "current_project" }, part_ids: ["engine"] }), { code: "blueprints.part_unsupported" });
    const preview = () => user.invoke(a.preview, { source: latest.draft.source, target: { kind: "current_project" }, part_ids: ["engine", "note"] });
    const first = await preview();
    assert.deepEqual(first.parts.map(p => p.decision), ["update", "skip"]);
    const owner = first.parts[0]!.candidates[0];
    assert.ok(owner?.kind === "owner" && owner.current.state === "present");
    assert.equal(owner.current.setting_source, "provider_default");
    assert.equal(await user.invoke(projectSettingsCapabilities.runtime, []), null);
    const request = { preview_id: first.preview_id, part_ids: ["engine"], request_id: "apply-weekly" };
    const person = await running.host.localPersonContext(project.reference);
    await assert.rejects(running.host.actionClient(project.reference).invoke({ ...person, actor_id: "system.blueprints" }, a.apply, request), { code: "actions.forbidden" });
    assert.deepEqual((await user.invoke(a.library, { preview_id: first.preview_id })).adoptions, []);
    assert.equal(await user.invoke(projectSettingsCapabilities.runtime, []), null);
    const receiptCount = () => {
      const db = new DatabaseSync(project.database_path, { readOnly: true });
      try { return db.prepare("SELECT count(*) AS n FROM project_runtime_setting_receipts").get()!.n; } finally { db.close(); }
    };
    const [saved, repeated] = await Promise.all([user.invoke(a.apply, request), user.invoke(a.apply, request)]);
    const located = await user.invoke(a.library, { adoption_id: saved.adoption_id });
    assert.deepEqual(located.adoptions[0]?.request, request);
    assert.deepEqual(located.preview, first);
    await assert.rejects((await inProject(other.reference)).invoke(a.library, { preview_id: first.preview_id }), { code: "actions.missing" });
    assert.equal(saved.adoption_id, repeated.adoption_id);
    assert.deepEqual(saved.steps.map(step => step.state), ["applied", "skipped"]);
    assert.equal(receiptCount(), 1);
    assert.equal(await user.invoke(projectSettingsCapabilities.runtime, []), "prologue");
    await running.close();
    running = await open(home);
    user = await inProject();
    assert.equal((await user.invoke(a.apply, request)).adoption_id, saved.adoption_id);
    assert.equal(receiptCount(), 1, "the same request on a new Host does not write again");
    await assert.rejects(user.invoke(a.apply, { ...request, part_ids: ["note"] }), { code: "blueprints.step_conflict" });
    const reverted = await user.invoke(a.revert, { adoption_id: saved.adoption_id, request_id: "undo-first" });
    assert.equal(reverted.undo.steps[0]?.state, "restored");
    assert.equal(await user.invoke(projectSettingsCapabilities.runtime, []), null, "undo restores inheritance");
    assert.equal(receiptCount(), 2);
    const second = await preview();
    const adopted = await user.invoke(a.apply, { ...request, preview_id: second.preview_id, request_id: "second" });
    seedRuntimePick(project.database_path, project.project_id, "another");
    const read = await user.invoke(a.read, { adoption_id: adopted.adoption_id });
    assert.ok(read.apply_steps[0]?.state === "applied" && read.apply_steps[0].current === "changed");
    const removed = await user.invoke(a.remove, { adoption_id: adopted.adoption_id, request_id: "remove" });
    assert.deepEqual(removed.undo.steps[0], { part_id: "engine", state: "skipped", reason: "revision_changed" });
    assert.equal(await user.invoke(projectSettingsCapabilities.runtime, []), "another");
    // SPC-04/07: the owner's receipt can restore a previous offline choice, without admitting an arbitrary offline choice.
    const repaired = await preview();
    const repair = await user.invoke(a.apply, { ...request, preview_id: repaired.preview_id, request_id: "replace-offline" });
    const applied = repair.steps[0];
    assert.ok(applied?.state === "applied" && "receipt" in applied);
    const write = { capability_id: "projects.settings.write" } as ActionDefinition<Record<string, unknown>, unknown>;
    const current = { key: "projects.runtime", layer: "project", expected_revision: applied.receipt.revision, request_id: "try-other" };
    await assert.rejects(user.invoke(write, { ...current, change: { set: "unregistered" } }), { code: "host.setting_invalid" });
    await assert.rejects(user.invoke(write, { ...current, change: { set: "unregistered" }, recovery: { undo_of: repair.adoption_id + ":engine" } }), { code: "host.setting_conflict" });
    await assert.rejects(user.invoke(write, { ...current, change: { set: "prologue" }, recovery: { previous: { set: "unregistered" } } }), { code: "host.setting_conflict" });
    assert.equal(await user.invoke(projectSettingsCapabilities.runtime, []), "prologue");
    await running.close(); running = await open(home); user = await inProject();
    const restored = await user.invoke(a.revert, { adoption_id: repair.adoption_id, request_id: "restore-offline" });
    assert.equal(restored.undo.steps[0]?.state, "restored");
    await running.close(); running = await open(home);
    const choice = await running.web.web.get<{ selected: string; problem: string }>("/projects/" + project.project_id + "/api/project-settings/runtime");
    assert.equal(choice.selected, "another");
    assert.match(choice.problem, /another/);
  } finally { await running.close(); await rm(home, { recursive: true, force: true }); }
});

test("SPC-16, ONB-22/29: a new project starts with inherited settings and resumes using its own grants and stable catalog identity", async () => {
  const home = await mkdtemp(join(tmpdir(), "blueprint-new-project-"));
  const running = await open(home);
  try {
    const existing = await running.host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: home },
      catalog => catalog.createProject({ project_id: "project-onboarding-06289a80-a1c6-41df-9124-3963bc2e3289", display_name: "Existing", actor_id: "web-user" }));
    const origin = { ...existing, reference: molisWorkHostProjectReference({ projectId: existing.project_id, databasePath: existing.database_path }) };
    const person = await running.host.localPersonContext(origin.reference);
    const from = bindActionClient(running.host.actionClient(origin.reference), () => person);
    seedRuntimePick(origin.database_path, origin.project_id, "unavailable-in-existing-project");
    const { draft } = await from.invoke(a.draftSave, { blueprint: body, expected_revision: null });
    const preview = await from.invoke(a.preview, { source: draft.source, target: { kind: "new_project", display_name: "Weekly" }, part_ids: ["engine"] });
    assert.equal(preview.parts[0]!.decision, "update", "new projects use provider defaults independent of the origin project");
    const request = { preview_id: preview.preview_id, part_ids: ["engine"], request_id: "new-scene" };
    const first = await from.invoke(a.apply, request);
    assert.equal(first.steps[0]?.state, "not_started");
    assert.ok(first.target.kind === "project");
    const id = first.target.project_id;
    assert.deepEqual((await from.invoke(a.apply, request)).target, first.target);
    await assert.rejects(from.invoke(a.revert, { adoption_id: first.adoption_id, request_id: "wrong-project" }), { code: "actions.scope_mismatch" });
    const managed = await running.host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: home }, catalog => {
      assert.equal(catalog.listProjects().filter(row => row.display_name === "Weekly").length, 1); return catalog.getProject(id);
    });
    const reference = molisWorkHostProjectReference({ projectId: id, databasePath: managed.database_path });
    const targetCaller = await running.host.localPersonContext(reference), inside = bindActionClient(running.host.actionClient(reference), () => targetCaller);
    assert.deepEqual((await inside.invoke(a.library, {})).adoptions[0]?.request, request);
    assert.equal((await inside.invoke(a.apply, request)).steps[0]?.state, "applied");
    assert.equal(await inside.invoke(projectSettingsCapabilities.runtime, []), "prologue");
    assert.equal(await from.invoke(projectSettingsCapabilities.runtime, []), "unavailable-in-existing-project");
    const deletion = await running.web.web.post<ProjectDeletionResult>("/api/settings/projects/" + origin.project_id + "/delete",
      { delete_confirmed: true, idempotency_key: "delete-scene-origin", output_files: "keep" });
    assert.equal(deletion.deletion.cleanup_state, "complete");
    await running.host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: home }, catalog =>
      catalog.createProject({ project_id: origin.project_id, display_name: "Restored origin", actor_id: person.actor_id }));
    const recreatedCaller = await running.host.localPersonContext(origin.reference);
    const recreated = bindActionClient(running.host.actionClient(origin.reference), () => recreatedCaller);
    assert.deepEqual((await recreated.invoke(a.library, {})).adoptions, []);
    await assert.rejects(recreated.invoke(a.library, { adoption_id: first.adoption_id }), { code: "actions.missing" });
    assert.equal((await inside.invoke(a.library, { adoption_id: first.adoption_id })).adoptions[0]?.adoption_id, first.adoption_id);
    const deletedTarget = await running.web.web.post<ProjectDeletionResult>("/api/settings/projects/" + id + "/delete",
      { delete_confirmed: true, idempotency_key: "delete-scene-target", output_files: "keep" });
    assert.equal(deletedTarget.deletion.cleanup_state, "complete");
    const db = new DatabaseSync(homeSqlitePath(home, "home"), { readOnly: true });
    try {
      assert.equal(db.prepare("SELECT count(*) AS count FROM adoptions WHERE adoption_id=?").get(first.adoption_id)!.count, 0);
    } finally { db.close(); }
  } finally { await running.close(); await rm(home, { recursive: true, force: true }); }
});

test("SPC-07, ONB-30: removing the original scene retains a setting that a second scene reused in the same project", async () => {
  const home = await mkdtemp(join(tmpdir(), "blueprint-shared-"));
  const running = await open(home);
  try {
    const project = await running.web.createProject("Shared work");
    const person = await running.host.localPersonContext(project.reference);
    const user = bindActionClient(running.host.actionClient(project.reference), () => person);
    const adopt = async (name: string) => {
      const { draft } = await user.invoke(a.draftSave, { expected_revision: null, blueprint: { ...body, title: { literal: name } } });
      const { preview_id } = await user.invoke(a.preview, { source: draft.source, target: { kind: "current_project" }, part_ids: ["engine"] });
      return user.invoke(a.apply, { preview_id, part_ids: ["engine"], request_id: name });
    };
    const first = await adopt("Writing"), second = await adopt("Editing");
    assert.deepEqual(second.steps[0], { part_id: "engine", state: "applied", outcome: "reused" });
    const removed = await user.invoke(a.remove, { adoption_id: first.adoption_id, request_id: "remove-writing" });
    assert.deepEqual(removed.undo.steps[0], { part_id: "engine", state: "skipped", reason: "shared" });
    assert.equal(await user.invoke(projectSettingsCapabilities.runtime, []), "prologue");
    assert.deepEqual((await user.invoke(a.read, { adoption_id: second.adoption_id })).apply_steps, second.steps);
    const detached = await user.invoke(a.remove, { adoption_id: second.adoption_id, request_id: "remove-editing" });
    assert.equal(detached.undo.steps[0]?.state, "detached", "a scene which only reused a value cannot claim the original write");
    assert.deepEqual((await user.invoke(a.remove, { adoption_id: first.adoption_id, request_id: "remove-writing" })).undo, removed.undo);
    assert.equal(await user.invoke(projectSettingsCapabilities.runtime, []), "prologue");

    seedRuntimePick(project.database_path, project.project_id, null);
    assert.equal((await adopt("Previously modified")).steps[0]?.state, "applied");
    const earlierReuse = await adopt("Previously reused");
    assert.deepEqual(earlierReuse.steps[0], { part_id: "engine", state: "applied", outcome: "reused" });
    const { draft } = await user.invoke(a.draftSave, { blueprint: body });
    const reuse = await user.invoke(a.preview, { source: draft.source, target: { kind: "current_project" }, part_ids: ["engine"] });
    assert.equal(reuse.parts[0]!.decision, "reuse");
    seedRuntimePick(project.database_path, project.project_id, null);
    const stale = await user.invoke(a.apply, { preview_id: reuse.preview_id, part_ids: ["engine"], request_id: "stale-reuse" });
    assert.deepEqual(stale.steps, [{ part_id: "engine", state: "skipped", reason: "revision_changed" }]);
    assert.deepEqual((await user.invoke(a.read, { adoption_id: stale.adoption_id })).apply_steps, stale.steps);
    assert.equal(await user.invoke(projectSettingsCapabilities.runtime, []), null);
    assert.deepEqual((await user.invoke(a.read, { adoption_id: earlierReuse.adoption_id })).apply_steps[0],
      { part_id: "engine", state: "applied", outcome: "reused", current: "changed" });
    const latest = await adopt("New writing");
    const undone = await user.invoke(a.revert, { adoption_id: latest.adoption_id, request_id: "undo-new-writing" });
    assert.equal(undone.undo.steps[0]?.state, "restored", "older revisions of the same value have no claim on the new adoption");
    assert.equal(await user.invoke(projectSettingsCapabilities.runtime, []), null, "restores the person’s choice to inherit");
    const interrupted = await adopt("Write before interruption");
    const tracking = new DatabaseSync(homeSqlitePath(home, "home"), { readOnly: true });
    const undo = { adoption_id: interrupted.adoption_id, request_id: "resume-before-owner-undo" };
    try {
      const watched = tracking.prepare(`SELECT json_extract(undo_json,'$.state') AS state FROM adoption_steps
        JOIN adoptions USING(preview_id) WHERE adoption_id=? AND part_id='engine'`);
      const cutoff = bindActionClient(running.host.actionClient(project.reference), () => ({
        ...person, assert_authority_current(ref, permissions) {
          person.assert_authority_current?.(ref, permissions);
          if (watched.get(interrupted.adoption_id)?.state === "pending_verification") throw new ActionError("actions.cancelled", "页面已关闭", { text_key: "" });
        },
      }));
      await assert.rejects(cutoff.invoke(a.revert, undo), { code: "actions.cancelled" });
    } finally { tracking.close(); }
    const afterInterruption = await adopt("Reuse before undo resumes");
    assert.equal(afterInterruption.steps[0]?.state === "applied" && afterInterruption.steps[0].outcome, "reused");
    const resumed = await user.invoke(a.revert, undo);
    assert.deepEqual(resumed.undo.steps[0], { part_id: "engine", state: "skipped", reason: "shared" });
    assert.equal(await user.invoke(projectSettingsCapabilities.runtime, []), "prologue");

  } finally { await running.close(); await rm(home, { recursive: true, force: true }); }
});

test("SPC-05/ONB-29: cancel after the owner commits, reopen, and reconcile the original receipt without overwriting a later choice", async () => {
  const home = await mkdtemp(join(tmpdir(), "blueprint-resume-"));
  let running = await open(home);
  try {
    const project = await running.web.createProject("Review");
    const person = await running.host.localPersonContext(project.reference);
    const client = running.host.actionClient(project.reference);
    const user = bindActionClient(client, () => person);
    const { draft } = await user.invoke(a.draftSave, { blueprint: body, expected_revision: null });
    const { preview_id } = await user.invoke(a.preview, { source: draft.source, target: { kind: "current_project" }, part_ids: ["engine"] });
    const request = { preview_id, part_ids: ["engine"], request_id: "apply-before-close" };
    const db = new DatabaseSync(project.database_path, { readOnly: true });
    try {
      const committed = db.prepare("SELECT count(*) AS n FROM project_runtime_setting_receipts");
      const stop = new AbortController();
      const original = person.assert_authority_current;
      const interrupted = bindActionClient(client, () => ({
        ...person, signal: stop.signal, assert_authority_current(ref, permissions) {
          original?.(ref, permissions);
          if (committed.get()!.n === 1) stop.abort(new ActionError("actions.cancelled", "关闭了采用页面", { text_key: "" }));
          stop.signal.throwIfAborted();
        },
      }));
      await assert.rejects(interrupted.invoke(a.apply, request), { code: "actions.cancelled" });
      assert.equal(committed.get()!.n, 1, "owner committed even though the coordinator has not acknowledged it");
      assert.equal(await user.invoke(projectSettingsCapabilities.runtime, []), "prologue");
      seedRuntimePick(project.database_path, project.project_id, "another");
    } finally { db.close(); }
    await running.close();
    running = await open(home);
    const personAfter = await running.host.localPersonContext(project.reference);
    const resumed = bindActionClient(running.host.actionClient(project.reference), () => personAfter);
    const recovered = await resumed.invoke(a.apply, request);
    const step = recovered.steps[0];
    assert.ok(step?.state === "applied" && "receipt" in step && step.current === "changed");
    const dbAfter = new DatabaseSync(project.database_path, { readOnly: true });
    try {
      const receipts = dbAfter.prepare("SELECT request_id, result_json FROM project_runtime_setting_receipts").all();
      assert.equal(receipts.length, 1);
      assert.equal(receipts[0]!.request_id, recovered.adoption_id + ":engine");
      assert.equal(step.receipt.revision, JSON.parse(String(receipts[0]!.result_json)).values[0].revision);
    } finally { dbAfter.close(); }
    assert.equal(await resumed.invoke(projectSettingsCapabilities.runtime, []), "another");
  } finally { await running.close(); await rm(home, { recursive: true, force: true }); }
});

test("ONB-28/SPC-04: the Assistant keeps the setting and original receipt together through rollback and a Home restart", async () => {
  const home = await mkdtemp(join(tmpdir(), "blueprint-assistant-"));
  let running = await open(home);
  try {
    const key = "assistant.lookback", provider_id = "system.assistant-settings";
    async function invoke(action: "read" | "write", input: SettingsWriteInput | { keys: string[] }) {
      const who = await running.host.localPersonContext();
      return await running.host.homeActionClient().invoke(who, { capability_id: "assistant.preferences." + action, provider_id }, input) as SettingsValues;
    }
    const original = (await invoke("read", { keys: [key] })).values[0]!;
    const request: SettingsWriteInput = { key, layer: "personal", request_id: "resume-assistant", expected_revision: original.revision, change: { set: { count: 3, unit: "days" } } };
    const db = new DatabaseSync(homeSqlitePath(home, "home"));
    try {
      db.exec("CREATE TRIGGER interrupt_receipt BEFORE INSERT ON assistant_settings WHEN NEW.key LIKE 'preferences/receipt/%' BEGIN SELECT RAISE(ABORT,'interrupted'); END");
      await assert.rejects(invoke("write", request), { code: "ERR_SQLITE_ERROR", errcode: 1811 });
      assert.deepEqual((await invoke("read", { keys: [key] })).values[0], original);
      assert.equal(db.prepare("SELECT count(*) AS n FROM assistant_settings WHERE key LIKE 'preferences/receipt/%'").get()!.n, 0);
      db.exec("DROP TRIGGER interrupt_receipt");
    } finally { db.close(); }
    const accepted = await invoke("write", request);
    await invoke("write", { ...request, expected_revision: accepted.values[0]!.revision, request_id: "shorter",
      change: { set: { count: 4, unit: "hours" } } });
    await running.close(); running = await open(home);
    const later = (await invoke("read", { keys: [key] })).values[0]!;
    assert.deepEqual(later.state === "ok" && later.value, { count: 4, unit: "hours" });
    assert.deepEqual(await invoke("write", request), accepted);
    assert.deepEqual((await invoke("read", { keys: [key] })).values[0], later);
    await assert.rejects(invoke("write", { ...request, change: { inherit: true } }), { code: "assistant.setting_conflict" });
  } finally { await running.close(); await rm(home, { recursive: true, force: true }); }
});

test("ONB-28/30: an unknown runtime leaves the project usable and the other adopted settings can be undone", async () => {
  const home = await mkdtemp(join(tmpdir(), "blueprint-missing-runtime-"));
  const running = await open(home);
  try {
    const project = await running.web.createProject("Editing");
    const caller = await running.host.localPersonContext(project.reference);
    const person = bindActionClient(running.host.actionClient(project.reference), () => caller);
    const key = "assistant.lookback";
    const layers = () => {
      const snapshot = running.host.assistantStore!().preferences.read(caller.actor_id, [key])[0]!;
      assert.ok(snapshot.state === "ok");
      return snapshot.layers;
    };
    const original = layers();
    const lookback = { count: 2, unit: "weeks" };
    const { draft } = await person.invoke(a.draftSave, { expected_revision: null, blueprint: { ...body, parts: [
      { part_id: "engine", layer: "project", required: true, proposal: { kind: "setting", key: "projects.runtime", value: "missing-runtime" } },
      { part_id: "lookback", layer: "personal", required: true, proposal: { kind: "setting", key, value: lookback } }, body.parts[1]!,
    ] } });
    const part_ids = ["engine", "lookback"];
    const preview = await person.invoke(a.preview, { source: draft.source, target: { kind: "current_project" }, part_ids });
    const accepted = await person.invoke(a.apply, { preview_id: preview.preview_id, part_ids, request_id: "new-project-engine" });
    const engine = accepted.steps.find(step => step.part_id === "engine");
    assert.ok(engine?.state === "failed" && engine.error.code.endsWith(".setting_invalid"));
    assert.equal(accepted.steps.find(step => step.part_id === "lookback")?.state, "applied");
    assert.deepEqual(layers().personal, lookback);
    assert.equal(await person.invoke(projectSettingsCapabilities.runtime, []), null);
    const db = new DatabaseSync(project.database_path, { readOnly: true });
    try { assert.equal(db.prepare("SELECT count(*) AS n FROM project_runtime_setting_receipts").get()!.n, 0); } finally { db.close(); }
    const reverted = await person.invoke(a.revert, { adoption_id: accepted.adoption_id, request_id: "restore-lookback" });
    assert.equal(reverted.undo.steps.find(step => step.part_id === "lookback")?.state, "restored");
    assert.deepEqual(layers(), original);
  } finally { await running.close(); await rm(home, { recursive: true, force: true }); }
});

test("ONB-22/29/30: adopting a Shelf device preference from a project and continuing at Home uses one local owner", async t => {
  const home = await mkdtemp(join(tmpdir(), "device-scene-"));
  const running = await open(home);
  t.after(async () => { await running.close(); await rm(home, {recursive:true, force:true}); });
  const project = await running.web.createProject("Device scene");
  const caller = await running.host.localPersonContext(project.reference);
  const client = bindActionClient(running.host.actionClient(project.reference), () => caller);
  const homeCaller = await running.host.localPersonContext();
  const local = bindActionClient(running.host.homeActionClient(), () => homeCaller);
  const { shelfActions, shelfManifest } = await import("@molis-ai/molis-work-module-shelf/surface");
  const key = "shelf.drop_wheel";
  const proposal = {kind:"setting" as const, key, value:false};
  const {draft} = await client.invoke(a.draftSave, {expected_revision:null, blueprint:{
    ...body, parts:[{part_id:"engine", layer:"personal", required:true, proposal}, body.parts[1]!],
  }});
  for (const target of [{kind:"current_project" as const}, {kind:"personal" as const}]) {
    const preview = await client.invoke(a.preview, {source:draft.source,target,part_ids:["engine"]});
    assert.equal(preview.parts[0]?.decision, "update", JSON.stringify(preview));
    assert.equal(preview.parts[0]?.device_only,true);
    const request = {preview_id:preview.preview_id,part_ids:["engine"],request_id:"adopt-wheel-" + target.kind};
    const runner = target.kind === "personal" ? local : client;
    const first = await runner.invoke(a.apply, request);
    assert.equal(first.steps[0]?.state,"applied",JSON.stringify(first.steps));
    assert.equal((await local.invoke(shelfActions.settings, {})).drop_wheel_enabled,false);
    const accepted = await runner.invoke(a.apply, request);
    assert.deepEqual(accepted,first);
    if (target.kind === "current_project") {
      const undo = await runner.invoke(a.revert,{adoption_id:first.adoption_id,request_id:"restore-wheel"});
      assert.equal(undo.undo.steps[0]?.state,"restored",JSON.stringify(undo));
    } else {
      const prefs = shelfManifest.settings_entries!;
      const current = await local.invoke(prefs.read as ActionDefinition<{ keys: string[] }, SettingsValues>, { keys: [key] });
      await local.invoke(prefs.write as ActionDefinition<Record<string, unknown>, unknown>, { key, layer: "personal", change: { set: true }, expected_revision: current.values[0]!.revision, request_id: "manual-wheel" });
      const undo = await runner.invoke(a.revert,{adoption_id:first.adoption_id,request_id:"keep-manual"});
      assert.deepEqual(undo.undo.steps[0],{part_id:"engine",state:"skipped",reason:"revision_changed"});
    }
    assert.equal((await local.invoke(shelfActions.settings, {})).drop_wheel_enabled,true);
  }
  await assert.rejects(running.host.homeActionClient().invoke({...homeCaller,audience:"agent"},shelfManifest.settings_entries!.read,{keys:[key]}), {code:"actions.forbidden"});
  // SPC-09/16, ONB-33: a stopped owner cannot accept a new setting or undo a previously adopted one.
  const target = { kind: "personal" as const };
  const previewWheel = () => client.invoke(a.preview, { source: draft.source, target, part_ids: ["engine"] });
  const preview = await previewWheel();
  const accepted = await local.invoke(a.apply, { preview_id: preview.preview_id, part_ids: ["engine"], request_id: "before-stop" });
  assert.equal(accepted.steps[0]?.state, "applied");
  await running.host.shelf!.ready();
  await running.host.shelf!.close();
  assert.equal((await previewWheel()).parts[0]?.decision, "skip");
  const unavailable = await local.invoke(a.revert, { adoption_id: accepted.adoption_id, request_id: "after-stop" });
  assert.deepEqual(unavailable.undo.steps[0], { part_id: "engine", state: "skipped", reason: "owner_unavailable" });
});

test("P1-10: the scene library pages drafts and adoptions by cursor, so every record past the first page stays reachable", async () => {
  const home = await mkdtemp(join(tmpdir(), "blueprint-library-pages-"));
  const running = await open(home);
  try {
    const project = await running.web.createProject("Paged");
    const caller = await running.host.localPersonContext(project.reference);
    const user = bindActionClient(running.host.actionClient(project.reference), () => caller);
    const count = 57;
    const saved: string[] = [];
    for (let index = 0; index < count; index++) {
      const { draft } = await user.invoke(a.draftSave, { blueprint: { ...body, title: { literal: "Draft " + index } }, expected_revision: null });
      saved.push(draft.source.draft_id);
    }
    const db = new DatabaseSync(homeSqlitePath(home, "home"));
    try {
      const add = db.prepare(`INSERT INTO adoptions (preview_id, actor_id, origin_project, project_id, preview_json, title_json, adoption_id, apply_request, selection_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (let index = 0; index < count; index++) {
        add.run("preview-" + index, caller.actor_id, caller.project_id, caller.project_id, JSON.stringify({ target: { kind: "current_project" }, parts: [] }),
          JSON.stringify({ literal: "Adoption " + index }), "adoption-" + index, "request-" + index, "[]");
      }
    } finally { db.close(); }

    const first = await user.invoke(a.library, {});
    assert.equal(first.drafts.length, 50, "the owner's default page");
    assert.equal(first.adoptions.length, 50);
    assert.equal(first.drafts[0]!.source.draft_id, saved.at(-1), "newest first");
    assert.ok(first.drafts_next_cursor && first.adoptions_next_cursor, "more follow on both lists");
    const drafts = [...first.drafts.map(item => item.source.draft_id)], adoptions = [...first.adoptions.map(item => item.adoption_id)];
    for (let cursor: string | null = first.drafts_next_cursor; cursor;) {
      const page: typeof first = await user.invoke(a.library, { drafts_cursor: cursor, page_size: 3 });
      drafts.push(...page.drafts.map(item => item.source.draft_id));
      cursor = page.drafts_next_cursor;
    }
    for (let cursor: string | null = first.adoptions_next_cursor; cursor;) {
      const page: typeof first = await user.invoke(a.library, { adoptions_cursor: cursor });
      adoptions.push(...page.adoptions.map(item => item.adoption_id));
      cursor = page.adoptions_next_cursor;
    }
    assert.deepEqual(drafts, [...saved].reverse(), "every draft once, newest first");
    assert.deepEqual(adoptions, Array.from({ length: count }, (_, index) => "adoption-" + (count - 1 - index)), "every adoption once, newest first");
    const whole = await user.invoke(a.library, { page_size: count });
    assert.equal(whole.drafts.length, count);
    assert.equal(whole.drafts_next_cursor, null, "the last page says none follow");
    await assert.rejects(user.invoke(a.library, { drafts_cursor: "not-a-cursor" }), { code: "actions.input_invalid" });
    const located = await user.invoke(a.library, { adoption_id: "adoption-3" });
    assert.deepEqual(located.adoptions.map(item => item.adoption_id), ["adoption-3"]);
    assert.equal(located.adoptions_next_cursor, null);
  } finally {
    await running.close();
    await rm(home, { recursive: true, force: true });
  }
});
