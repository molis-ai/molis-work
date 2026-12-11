import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, writeFile, readFile, rm, chmod, stat, symlink, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createGitWorktreePort, readWriterIntegration, prepareWriterIntegration } from "@molis-ai/molis-work-plugin-git";
import { sourceRunKey, testReadContext, testVcs } from "./fixtures/test-vcs.js";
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
    return prepareWriterIntegration(context, { ...selection, files: names.map(name => { const f = view.files.find(f => f.path.join("/") === name)!; return { path: f.path, revision: f.revision! }; }) });
  };
  return { home, root, child, tree, git, selection, context, vcs, read, prepare, revoke: () => { delete folders.parent; },
    close: async () => { vcs.close(); await rm(home, { recursive: true, force: true }); } };
}

test("APR-08: writer integration rechecks the original review after asynchronous patch validation", async t => {
  const f = await fixture(); t.after(f.close);
  await writeFile(path.join(f.child, "modify.txt"), "proposed\n");
  const prepared = await f.prepare(["modify.txt"]), index = await readFile(path.join(f.root, ".git/index"));
  let current = true;
  // The platform checks the review again before the execution writes; here the reviewed write asks.
  const writer = f.vcs.writer({ workspace_id: "parent", document: prepared.document });
  const executing = prepared.execute({ ...writer, writeReviewedFiles: async input => { assert.ok(current, "original approval revoked"); return writer.writeReviewedFiles(input); } }); current = false;
  await assert.rejects(executing, /original approval revoked/);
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
    await assert.rejects(prepared.execute(f.vcs.writer({ workspace_id: "parent", document: prepared.document })),/相同内容|改变|冲突/);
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
  const files = view.files.map(file => ({ path: file.path, revision: file.revision!, ...(file.conflict ? { resolution } : {}) }));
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
  assert.match(view.files.find(file=>file.path[0]==="modify.txt")!.reason!,/暂存区/);
  await assert.rejects(f.prepare(["modify.txt"]),/冲突/);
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
  const view=await f.read();assert.equal(view.files[0]!.selectable,false);assert.match(view.files[0]!.reason!,/转换/);
  await assert.rejects(readFile(marker),{code:"ENOENT"});
  await assert.rejects(readWriterIntegration(f.context,{workspace_id:"parent",source_run:{session_id:"session",run_id:"forged"}}),/不属于/);
 }finally{await f.close();}
});
