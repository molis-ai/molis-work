import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import type { AgentRunRef, AgentReviewRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { DiffView } from "@molis-ai/molis-work-plugin-diff";
import { shownDiff } from "./diff-browser.js";
import type { CodingChangeSet } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { codingToolResponse } from "./fixtures/coding-sdk-runtime.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";

// W2-18-ALL-03 / S6: actual SDK edit in the read-write folder (written without a card) -> real Git approval/index -> fixed Coding/Git Diff reads.
test("S6 Coding writes the actual workspace through the installed SDK, Git stages only its approved revision, and Diff reads the same fixed bytes", { timeout: 60_000 }, async t => {
  const before = "Original tracked line\n", after = "SDK authored line 🌲\nKeep this exact final line\n";
  const f = await codingProductHost(t, (_request, turn) => turn === 1 ? codingToolResponse("read", { path: "note" })
    : turn === 2 ? codingToolResponse("write", { path: "note", text: after }) : cogniaModelResponse("The reviewed edit is complete."), { memoryExtractAside: true, plugins: ["coding", "diff"].map(builtinPluginUuid) });
  const git = async (...args: string[]) => (await promisify(execFile)("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], {
    cwd: f.directory, env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined },
  })).stdout;
  await git("init", "-b", "main"); await writeFile(join(f.directory, "note"), before); await git("add", "note"); await git("commit", "-m", "base");
  const project = f.project.project_id, coding = "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8", gitApi = "/api/plugins/920e5488-c8d1-41dc-a336-5bcfd3581a69", diff = "/api/plugins/b146d5da-fb05-4e3a-9e7a-1b1038f79ceb/state";
  const session = await f.call<{ session: { session_id: string } }>(project, coding + "/sessions", {}); assert.equal(session.status, 200);
  const started = await f.call<{ run: { ref: AgentRunRef } }>(project, coding + `/sessions/${session.body.session.session_id}/runs`, {
    task: "Change note to the specified text. Do not run commands or stage files.", intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model",
  });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  // The project's folder is read-write, so the SDK's write goes in without a card (spec §5.9 item 38, user 2026-12-15); its record names the folder.
  const run = await f.ended(started.body.run.ref); assert.equal(run.phase, "completed", run.stop_reason);
  const settled = await f.call<{ reviews: Array<{ request: AgentReviewRequest; receipt: { status: string; source?: { kind: string; owner?: string }; effect_settled: boolean; effect_error: string | null } }> }>(project, "/api/agent/reviews");
  const write = settled.body.reviews.find(row => row.request.kind === "text-edit");
  assert.ok(write, JSON.stringify(settled.body));
  assert.deepEqual([write.receipt.status, write.receipt.source?.kind === "policy" ? write.receipt.source.owner : write.receipt.source?.kind, write.receipt.effect_settled, write.receipt.effect_error],
    ["approved", "agent.folder-write", true, null]);
  // The fourth is the one look at what nothing has checked before the round ends (115-7).
  assert.equal(f.requests.length, 4); assert.equal(await readFile(join(f.directory, "note"), "utf8"), after);
  assert.equal(await git("show", ":note"), before, "the SDK writer did not stage its file");
  const fixedCoding = await f.call<{ reference: ArtifactReference; change: CodingChangeSet }>(project, coding + `/sessions/${session.body.session.session_id}/runs/${run.ref.run_id}/changeset`, {});
  assert.equal(fixedCoding.status, 200, JSON.stringify(fixedCoding.body)); assert.ok(fixedCoding.body.reference);
  assert.equal(fixedCoding.body.change.applied, true); assert.equal(fixedCoding.body.change.files.length, 1);
  const file = fixedCoding.body.change.files[0]!;
  assert.equal(file.path.split("/").at(-1), "note");
  assert.ok(file.review);
  assert.deepEqual([file.review.before_text, file.review.after_text, file.review.execution], [before, after, "applied"]);
  const fixedPath = (ref: ArtifactReference) => diff + "?version_uuid=" + encodeURIComponent(ref.version_uuid);
  const open = async (ref: ArtifactReference) => {
    const result = await f.call<{ view: DiffView }>(project, fixedPath(ref));
    assert.equal(result.status, 200);
    assert.ok(!("html" in result.body));
    const rows = result.body.view.rows;
    assert.equal(rows.filter(row => row.kind !== "insert").map(row => row.text + row.ending).join(""), before);
    assert.equal(rows.filter(row => row.kind !== "delete").map(row => row.text + row.ending).join(""), after);
    const html = await shownDiff("en", result.body.view);
    assert.match(html, /SDK authored line 🌲/);
    assert.match(html, /Keep this exact final line/);
    return result;
  };
  const codingView = await open(fixedCoding.body.reference);
  const selected = await f.call<{ result: { before: string; after: string; revision: string }; selected: { reference: ArtifactReference } }>(project, gitApi + "/diff", { workspace_id: f.workspaceId, path: ["note"], side: "worktree" });
  assert.equal(selected.status, 200, JSON.stringify(selected.body)); assert.deepEqual([selected.body.result.before, selected.body.result.after], [before, after]);
  const prepared = await f.call<{ review_id: string }>(project, gitApi + "/prepare-index", { workspace_id: f.workspaceId, files: [{ path: ["note"], revision: selected.body.result.revision }], action: "stage", operation_id: randomUUID() });
  assert.equal(prepared.status, 200, JSON.stringify(prepared.body)); assert.equal(await git("show", ":note"), before);
  const pending = await f.call<{ reviews: Array<{ request: AgentReviewRequest }> }>(project, "/api/agent/reviews?status=pending");
  const presented = pending.body.reviews.find(row => row.request.review_id === prepared.body.review_id)!.request;
  const staged = await f.call<{ receipt: { effect_settled: boolean } }>(project, "/api/agent/reviews/decide", { review_id: prepared.body.review_id, version: presented.reference.version, decision: "approve" });
  assert.equal(staged.status, 200, JSON.stringify(staged.body)); assert.equal(staged.body.receipt.effect_settled, true);
  assert.equal(await git("show", ":note"), after);
  await open(selected.body.selected.reference);
  assert.deepEqual((await f.call(project, fixedPath(fixedCoding.body.reference))).body, codingView.body, "staging cannot rewrite Coding's frozen original change set");
});
