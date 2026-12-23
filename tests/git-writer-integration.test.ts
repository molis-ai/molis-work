import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, writeFile, readFile, rm, chmod, stat, symlink, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createGitPlugin, createGitWorktreePort, gitActions, gitManifest, readWriterIntegration, prepareWriterIntegration } from "@molis-ai/molis-work-plugin-git";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginReviewRecord, PluginReviewRequest, PluginReviewsClient } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { sourceRunKey, testReadContext, testVcs } from "./fixtures/test-vcs.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { installGitWordsZh } from "./fixtures/git-words.js";

// Git words its refusals and uncertain outcomes by key (batch 109-2); these assertions read them as a Chinese reader does.
installGitWordsZh();
const run = promisify(execFile);

async function fixture(base = "original\n") {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "writer-integration-"))), root = path.join(home, "repo"); await mkdir(root);
  const git = (args: string[], cwd = root) => run("git", args, { cwd });
  await git(["init", "-q"]); await git(["config", "user.name", "Fixture"]); await git(["config", "user.email", "fixture@example.invalid"]);
  for (const [name, text] of Object.entries({ "modify.txt": base, "remove.txt": "remove\n", "no-lf.txt": "old without LF", "mode.sh": "echo ok\n" })) await writeFile(path.join(root, name), text);
  await git(["add", "."]); await git(["commit", "-qm", "base"]);
  // The child is Git's worktree in its derived directory, never a folder of the project (plan A): the project has only its output. The
  // child's round ran there; the platform answers its frozen place for `{ source_run }` (batch 109-2). A forged run names the output.
  const childRun = { session_id: "session", run_id: "run", subagent_id: "child" }, folders: Record<string, string> = { parent: root };
  const vcs = testVcs({ folders, source_runs: { [sourceRunKey(childRun)]: { workspace_id: "parent", derived: "child" },
    [sourceRunKey({ session_id: "session", run_id: "forged" })]: { workspace_id: "parent" } } });
  const context = testReadContext(vcs, folders);
  const tree = await createGitWorktreePort(vcs, "parent").create(vcs.writer({ workspace_id: "parent" }), "child"), child = tree.directory;
  const selection = { workspace_id: "parent", source_run: childRun };
  const read = () => readWriterIntegration(context, selection);
  const prepare = async (names: string[]) => {
    const view = await read();
    return prepareWriterIntegration(context, { ...selection, files: names.map(name => { const f = view.files.find(f => f.path.join("/") === name)!; return { path: [...f.path], revision: f.revision! }; }) });
  };
  return { home, root, child, tree, git, selection, context, vcs, read, prepare, revoke: () => { delete folders.parent; },
    close: async () => { vcs.close(); await rm(home, { recursive: true, force: true }); } };
}

test("APR-08: writer integration rechecks the original review after asynchronous patch validation", async t => {
  const f = await fixture(); t.after(f.close);
  await writeFile(path.join(f.child, "modify.txt"), "proposed\n");
  const prepared = await f.prepare(["modify.txt"]), index = await readFile(path.join(f.root, ".git/index"));
  const revoked = new Error("original approval revoked");
  let current = true;
  // The platform checks the review again before the execution writes; here the reviewed write asks.
  const writer = f.vcs.writer({ workspace_id: "parent", document: prepared.document });
  const executing = prepared.execute({ ...writer, writeReviewedFiles: async input => { if (!current) throw revoked; return writer.writeReviewedFiles(input); } }); current = false;
  await assert.rejects(executing, (error: unknown) => error instanceof Error && "code" in error && error.code === "EFFECT_RECONCILE_REQUIRED"
    && "text_key" in error && error.text_key === "git.error.uncertain-integration"
    && error.cause === revoked);
  assert.equal(await readFile(path.join(f.root, "modify.txt"), "utf8"), "original\n");
  assert.equal(await readFile(path.join(f.child, "modify.txt"), "utf8"), "proposed\n");
  assert.deepEqual(await readFile(path.join(f.root, ".git/index")), index);
});

test("selected child changes integrate exact text, modes and deletions while preserving index, unrelated edits and child work", async () => {
  const f = await fixture();
  try {
    await writeFile(path.join(f.child,"modify.txt"),"new\nsecond\n"); await rm(path.join(f.child,"remove.txt"));
    await writeFile(path.join(f.child,"no-lf.txt"),"new without LF"); await chmod(path.join(f.child,"mode.sh"),0o755);
    await writeFile(path.join(f.child,'中文 空格 "引号".txt'),"new file\n"); await writeFile(path.join(f.child,"empty.txt"),"");
    await writeFile(path.join(f.child,"unselected.txt"),"leave here\n");
    await writeFile(path.join(f.root,"local.txt"),"unrelated staged\n"); await f.git(["add","local.txt"]);
    const index = await readFile(path.join(f.root,".git/index"));
    const names=["modify.txt","remove.txt","no-lf.txt","mode.sh",'中文 空格 "引号".txt',"empty.txt"];
    const prepared=await f.prepare(names);
    assert.equal(await readFile(path.join(f.root,"modify.txt"),"utf8"),"original\n","preparing must not write");
    await prepared.execute(f.vcs.writer({ workspace_id: "parent", document: prepared.document }));
    for(const name of names.filter(n=>n!=="remove.txt")) assert.deepEqual(await readFile(path.join(f.root,name)),await readFile(path.join(f.child,name)));
    assert.equal((await stat(path.join(f.root,"mode.sh"))).mode & 0o111,0o111);
    await assert.rejects(readFile(path.join(f.root,"remove.txt")),{code:"ENOENT"});
    await assert.rejects(readFile(path.join(f.root,"unselected.txt")),{code:"ENOENT"});
    assert.equal(await readFile(path.join(f.child,"unselected.txt"),"utf8"),"leave here\n");
    assert.deepEqual(await readFile(path.join(f.root,".git/index")),index);
    await assert.rejects(prepared.execute(f.vcs.writer({ workspace_id: "parent", document: prepared.document })), { code: "git.changed", text_key: "git.error.integration-same" });
    assert.equal((await createGitWorktreePort(f.vcs, "parent").list()).length,1);
  } finally { await f.close(); }
});

test("an integration reviews and writes a large conflict resolution together with other large files", async t => {
  const shared = "The file's existing text stays here 🟢\n".repeat(240_000);
  const base = "original\n" + shared;
  assert.ok(Buffer.byteLength(base) > 8 * 1024 * 1024);
  const f = await fixture(base); t.after(f.close);
  const included = "child 🟢\n".repeat(160_000);
  const resolution = "merged\r\n  🟢\n" + shared + "last line";
  await writeFile(path.join(f.child, "modify.txt"), "child\n" + shared);
  await writeFile(path.join(f.root, "modify.txt"), "parent\n" + shared);
  await writeFile(path.join(f.child, "large.txt"), included);
  const view = await f.read();
  const conflict = view.files.find(file => file.path.join("/") === "modify.txt")?.conflict;
  assert.ok(conflict?.base_text === base && conflict.merged_text.endsWith(shared), "the complete base and marked merge exceed the subprocess buffer");
  const files = view.files.map(file => ({ path: [...file.path], revision: file.revision!, ...(file.conflict ? { resolution } : {}) }));
  const prepared = await prepareWriterIntegration(f.context, { ...f.selection, files });
  assert.equal(prepared.document.files.find(file => file.path === "modify.txt")!.after_text, resolution);
  assert.equal(prepared.document.files.find(file => file.path === "large.txt")!.after_text, included);
  assert.ok(await readFile(path.join(f.root, "modify.txt"), "utf8") === "parent\n" + shared);
  await prepared.execute(f.vcs.writer({ workspace_id: "parent", document: prepared.document }));
  assert.ok(await readFile(path.join(f.root, "modify.txt"), "utf8") === resolution);
  assert.equal(await readFile(path.join(f.root, "large.txt"), "utf8"), included);
});

for(const change of ["source","target","grant","branch"] as const) test(`a ${change} change after preparation invalidates the selected integration`, async()=>{
  const f=await fixture();try{
    await writeFile(path.join(f.child,"modify.txt"),"proposed\n");const prepared=await f.prepare(["modify.txt"]);
    if(change==="source")await writeFile(path.join(f.child,"modify.txt"),"different\n");
    if(change==="target")await writeFile(path.join(f.root,"modify.txt"),"user edit\n");
    if(change==="grant")f.revoke();
    if(change==="branch")await f.git(["checkout","-b","other"]);
    await assert.rejects(prepared.execute(f.vcs.writer({ workspace_id: "parent", document: prepared.document })),{code:change==="grant"?"vcs.directory_denied":"git.changed"});
    assert.equal(await readFile(path.join(f.root,"modify.txt"),"utf8"),change==="target"?"user edit\n":"original\n");
  }finally{await f.close();}
});

test("conflicted, staged, binary and symlink entries remain visible but cannot be selected",async()=>{
 const f=await fixture();try{
  await writeFile(path.join(f.child,"modify.txt"),"child\n");await writeFile(path.join(f.root,"modify.txt"),"staged\n");await f.git(["add","modify.txt"]);await writeFile(path.join(f.root,"modify.txt"),"original\n");
  await writeFile(path.join(f.child,"binary.bin"),Buffer.from([0,1,2]));await symlink("modify.txt",path.join(f.child,"link.txt"));
  const view=await f.read();assert.equal(view.files.length,3);assert.ok(view.files.every(file=>!file.selectable&&file.reason));
  assert.equal(view.files.find(file=>file.path[0]==="modify.txt")!.reason, uiText.text("git.error.integration-staged-conflict"));
  await assert.rejects(f.prepare(["modify.txt"]), { code: "git.changed", text_key: "git.error.integration-staged-conflict" });
  await assert.rejects(prepareWriterIntegration(f.context,{...f.selection,files:[{path:["..","outside"],revision:"fake"}]}), { code: "work.workspace.invalid_path" });
 }finally{await f.close();}
});

test("content conversion is refused before filters can run, and other worktree provenance cannot be forged",async()=>{
 const f=await fixture();try{
  const marker=path.join(f.home,"filter-called"), filter=path.join(f.home,"filter.sh");
  await writeFile(filter,`#!/bin/sh\nprintf called > '${marker}'\ncat\n`);await chmod(filter,0o755);
  await f.git(["config","filter.probe.clean",filter]);
  await writeFile(path.join(f.root,".gitattributes"),"modify.txt filter=probe\n");
  await writeFile(path.join(f.child,"modify.txt"),"child\n");
  const view=await f.read();assert.equal(view.files[0]!.selectable,false);assert.equal(view.files[0]!.reason, uiText.text("git.error.integration-filtered"));
  await assert.rejects(readFile(marker),{code:"ENOENT"});
  await assert.rejects(readWriterIntegration(f.context,{workspace_id:"parent",source_run:{session_id:"session",run_id:"forged"}}), { code: "git.worktree.not_owned", text_key: "git.error.worktree-branch-mismatch" });
 }finally{await f.close();}
});

test("P0-08 S-50 colliding operation_id from another plugin cannot hijack Git integration or operation metadata", async t => {
  const f = await fixture();
  t.after(f.close);
  await writeFile(path.join(f.child, "modify.txt"), "plugin-A-secret-diff\n");

  const storage = new Map<string, string>();
  const storedReviews = new Map<string, { fingerprint: string; record: PluginReviewRecord }>();
  const reviews: PluginReviewsClient = {
    withdraw: async () => assert.fail("Nothing is taken back here"),
    async prepare(request: PluginReviewRequest) {
      const key = `${request.kind}:${request.operation_id}`;
      const existing = storedReviews.get(key);
      if (existing) {
        if (existing.fingerprint !== request.proposal_fingerprint) {
          throw Object.assign(new Error("这次操作标识已对应另一份审查，不能替换"), { code: "actions.conflict" });
        }
        return { review_id: existing.record.review_id };
      }
      const review_id = `review-${storedReviews.size + 1}`;
      storedReviews.set(key, {
        fingerprint: request.proposal_fingerprint,
        record: {
          review_id,
          kind: request.kind,
          workspace_id: request.workspace_id,
          operation_id: request.operation_id,
          outcome: "succeeded",
          document: request.document,
          requested_at: "2026-12-13T00:00:00.000Z",
          decided_by: "web-user",
          decided_at: "2026-12-13T00:00:01.000Z",
        },
      });
      return { review_id };
    },
    async list(query) {
      return [...storedReviews.values()]
        .map(item => item.record)
        .filter(record => (!query?.kind || record.kind === query.kind) && (!query?.workspace_id || record.workspace_id === query.workspace_id));
    },
  };

  const directories = {
    project_id: "p1",
    revision: "rev-1",
    source_links: [],
    instructions: { off: false, trusted: false },
    directories: [{ workspace_id: "parent", canonical_path: f.root, realpath_verified: true, display_name: "repo", access: "read_write" as const, default: true, state: "ok" as const }],
  };

  const context: PluginStartContext = {
    install_id: "git-install",
    installation_generation: "1",
    provider_id: "git-install",
    plugin_id: gitManifest.plugin_uuid,
    deployment: "local",
    grants: gitManifest.permissions.map(item => item.permission),
    project_id: "p1",
    actor_id: "web-user",
    requireGrant: () => {},
    services: {
      ui: { register: () => {}, unregister: () => {}, invalidate: () => {} },
      vcs: f.vcs,
      reviews,
      storage: {
        get: (key: string) => storage.get(key) ?? null,
        set: (key: string, value: string) => { storage.set(key, value); },
        delete: (key: string) => { storage.delete(key); },
      } as unknown as NonNullable<PluginStartContext["services"]>["storage"],
      actions: {
        availability: () => ({ available: true }),
        discoverOne: async (ref: { capability_id: string }) => ({
          capability_id: ref.capability_id,
          provider: { provider_id: "git-install", plugin_install_id: "git-install" },
          availability: { available: true },
        }),
        invoke: async (ref: { capability_id: string }, input: unknown) => {
          if (ref.capability_id === "projects.directories.get") return directories;
          return f.context.files(input as never);
        },
      } as unknown as NonNullable<PluginStartContext["services"]>["actions"],
    },
  };

  const contribution = await createGitPlugin().start(context);
  const handler = (capability_id: string) => contribution.actions!.find(item => item.capability_id === capability_id)!;
  const pluginCaller = (installId: string): ActionExecutionContext => ({
    actor_id: "web-user",
    project_id: "p1",
    audience: "plugin",
    principal: { kind: "plugin", plugin_uuid: "11111111-1111-4111-8111-111111111111" },
    calling_install_id: installId,
    permissions: ["workspace:read", "vcs:run"],
    beforeEffect: async () => {},
  });

  const view = await f.read();
  const modify = view.files.find(file => file.path.join("/") === "modify.txt")!;
  const sharedOperationId = "op-shared-hijack-01";
  const callerA = pluginCaller("install-plugin-a");
  const callerB = pluginCaller("install-plugin-b");

  // 1. Plugin A prepares integration with sharedOperationId.
  const ticketA = await handler(gitActions.integrationPrepare.capability_id).handle(callerA, {
    operation_id: sharedOperationId,
    ...f.selection.source_run,
    files: [{ path: modify.path, revision: modify.revision! }],
  });
  assert.ok((ticketA as { review_id: string }).review_id);

  // 2. Plugin B tries to prepare integration with the SAME operation_id -> refused on conflict AND metadata stays owned by A!
  await assert.rejects(
    async () => handler(gitActions.integrationPrepare.capability_id).handle(callerB, {
      operation_id: sharedOperationId,
      ...f.selection.source_run,
      files: [{ path: modify.path, revision: modify.revision! }],
    }),
    { code: "actions.conflict" },
  );

  // 3. Cross-kind git-operation using the same operation_id must NOT clobber git-integration metadata either.
  const summary = await handler(gitActions.inspect.capability_id).handle(callerB, { workspace_id: "parent", kind: "summary" }) as { revision: string };
  await handler(gitActions.prepareOperation.capability_id).handle(callerB, {
    workspace_id: "parent",
    operation_id: sharedOperationId,
    revision: summary.revision,
    operation: { action: "branch-create", name: "other-branch", checkout: false },
  });

  // 4. Plugin B must get ZERO integration results, while Plugin A keeps its full integration result.
  const resultsB = await handler(gitActions.integrationResults.capability_id).handle(callerB, { workspace_id: "parent" }) as Array<{ operation_id: string }>;
  assert.deepEqual(resultsB, [], "Plugin B must never hijack Plugin A's integration results");
  const resultsA = await handler(gitActions.integrationResults.capability_id).handle(callerA, { workspace_id: "parent" }) as Array<{ operation_id: string; files: Array<{ after_text: string | null }> }>;
  assert.equal(resultsA.length, 1);
  assert.equal(resultsA[0]!.operation_id, sharedOperationId);
  assert.equal(resultsA[0]!.files[0]!.after_text, "plugin-A-secret-diff\n");

  // 5. Same for writersRemove: Plugin B replaying Plugin A's operation_id is refused and never steals writersRemoved ownership.
  const removeOpId = "op-remove-hijack-01";
  await handler(gitActions.writersRemove.capability_id).handle(callerA, {
    workspace_id: "parent",
    operation_id: removeOpId,
    worktree_id: f.tree.worktree_id,
  });
  await assert.rejects(
    async () => handler(gitActions.writersRemove.capability_id).handle(callerB, {
      workspace_id: "parent",
      operation_id: removeOpId,
      worktree_id: f.tree.worktree_id,
    }),
    { code: "actions.conflict" },
  );
  assert.deepEqual(await handler(gitActions.writersRemoved.capability_id).handle(callerB, { workspace_id: "parent" }), []);
  assert.deepEqual(await handler(gitActions.writersRemoved.capability_id).handle(callerA, { workspace_id: "parent" }), [f.tree.worktree_id]);
});
