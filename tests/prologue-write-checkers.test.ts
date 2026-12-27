import "./fixtures/own-home.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { composeAgentHost, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentWriteCheckerActions, type AgentWriteCheckerList } from "@molis-ai/molis-work-contracts/services/agent-host";
import { sameProjectBoards } from "./fixtures/board-permission.js";

test("BL221-REFUSAL-03 a malformed persisted checker is refused without rewriting it or another workspace", { timeout: 30_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "bl221-write-checkers-"));
  const home = join(root, "home"), storageRoot = join(root, "runtime");
  const workspaces = ["broken", "healthy"].map(id => ({ workspace_id: id, canonical_path: join(root, id), realpath_verified: true, display_name: id }));
  await Promise.all(workspaces.map(workspace => mkdir(workspace.canonical_path)));
  const reference = molisWorkHostProjectReference({ databasePath: join(root, "project.db"), projectId: "checkers" });
  const person = { actor_id: "web-user", project_id: reference.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: ["projects:settings"] };
  const checker = { checker_id: "node", display_name: "Node", executable: "node", args: ["--check", "{file}"], applies_to: [".js"], cwd: ".", timeout_ms: 30_000 };
  let models = 0;
  const open = () => {
    const host = new MolisWorkLocalHost({ completeText: null });
    const composition = composeAgentHost({ prompts: declaredPrompts, localHost: host, homeDirectory: home, workspaceFor: () => workspaces[0]!, workspacesFor: () => workspaces,
      prologue: { boardPermission: sameProjectBoards, storageRoot, modelConfiguration: async () => { models++; throw new Error("this checker test never calls a model"); } } });
    return { host, composition, client: host.actionClient(reference) };
  };
  let active: ReturnType<typeof open> | undefined;
  const close = async () => { if (active) { const current = active; active = undefined; await current.composition.dispose(); await current.host.close(); } };
  try {
    active = open();
    for (const workspace of workspaces) await active.client.invoke(person, agentWriteCheckerActions.save, {
      workspace_id: workspace.workspace_id, expected_version: 0, checkers: [checker],
    });
    const expected = { lists: workspaces.map(workspace => ({ workspace_id: workspace.workspace_id, version: 1, checkers: [checker] })) };
    assert.deepEqual(await active.client.invoke(person, agentWriteCheckerActions.list, {}), expected, "both valid records use the production list");
    await close();
    // The runtime keeps every record as one row of its own SQLite store; its kinds are scoped by the app identity.
    type Row = { kind: string; id: string; text: string; record: { metadata: { __header: { workspace_id: string; checkers: Array<Record<string, unknown>> } } } };
    const store = () => new DatabaseSync(join(storageRoot, "records.sqlite"));
    const rows = (): Row[] => {
      const db = store();
      try {
        return (db.prepare("SELECT kind,id,envelope FROM records WHERE kind LIKE '%~app.molis-write-checkers'").all() as Array<{ kind: string; id: string; envelope: Uint8Array }>)
          .map(row => { const text = Buffer.from(row.envelope).toString("utf8"); return { kind: row.kind, id: row.id, text, record: JSON.parse(text) }; });
      } finally { db.close(); }
    };
    const put = (row: Row, text: string) => {
      const db = store();
      try { db.prepare("UPDATE records SET envelope=? WHERE kind=? AND id=?").run(Buffer.from(text), row.kind, row.id); } finally { db.close(); }
    };
    const saved = rows();
    const broken = saved.find(row => row.record.metadata.__header.workspace_id === "broken")!;
    const healthy = saved.find(row => row.record.metadata.__header.workspace_id === "healthy")!;
    assert.ok(broken && healthy, "the save produced records for both workspaces, without reproducing the private record id");
    broken.record.metadata.__header.checkers[0]!.args = [17];
    const malformed = JSON.stringify(broken.record);
    put(broken, malformed);
    active = open();
    await assert.rejects(active.client.invoke(person, agentWriteCheckerActions.list, {}), (error: unknown) => {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, "agent.write_checker_unreadable");
      assert.equal(error.kind, "internal");
      return true;
    });
    await close();
    const after = rows();
    assert.equal(after.find(row => row.id === broken.id)?.text, malformed, "rejecting an unreadable record does not repair or replace it");
    assert.equal(after.find(row => row.id === healthy.id)?.text, healthy.text, "the healthy workspace is unchanged");
    put(broken, broken.text);
    active = open();
    assert.deepEqual(await active.client.invoke(person, agentWriteCheckerActions.list, {}) as { lists: AgentWriteCheckerList[] }, expected,
      "after restoring valid persisted data, the same public list returns both original versions and checkers");
    assert.equal(models, 0, "listing checkers never calls the model configuration");
  } finally { try { await close(); } finally { await rm(root, { recursive: true, force: true }); } }
});
