import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { projectPluginRevisionAt } from "./fixtures/project-plugin-settings.js";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { gitActions } from "@molis-ai/molis-work-plugin-git";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { directoriesWebOf, setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { openTestHome } from "./fixtures/test-home.js";
const exec = promisify(execFile);

test("Coding formal worktree preparation requires the original review, grants only the created directory and retains results across restart", async () => {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "coding-directories-"))), root = path.join(home, "repo");
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  await mkdir(root);
  const git = (...args: string[]) => exec("git", args, { cwd: root });
  const token = "worktrees-control-0123456789abcdef";
  let server: ReturnType<typeof createMolisWorkWebServer>, origin = "";
  const start = async () => { server = createMolisWorkWebServer({ homeDirectory: home, controlToken: token }); await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve)); const a=server.address(); assert.ok(a&&typeof a==='object'); origin=`http://127.0.0.1:${a.port}`; };
  const close = () => new Promise<void>(resolve => server.close(()=>resolve()));
  const request = async (url: string, method="GET", body?: unknown, authorized=true) => {
    const response = await fetch(origin+url,{method,headers:{origin,"content-type":"application/json","x-molis-work-idempotency-key":randomUUID(),...(authorized?{"x-molis-work-control-token":token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,body:await response.json()};
  };
  try {
    await git("init","-b","main");await git("config","user.name","Fixture");await git("config","user.email","fixture@example.invalid");
    await writeFile(path.join(root,"sample.txt"),"original\n");await git("add",".");await git("commit","-m","base");
    await start();const projects:string[]=[];
    for(const display_name of ["Writers A","Writers B"]){const created=await request("/api/settings/projects","POST",{display_name,user_confirmed:true});assert.equal(created.status,201);projects.push(created.body.project.project_id);await request(`/api/settings/projects/${projects.at(-1)}/plugins`,"POST",{plugin_id:builtinPluginUuid("coding"), expected_revision: await projectPluginRevisionAt(origin, projects.at(-1)!) });}
    // A worktree is made from the repository by writing in it, so the repository is the project's default directory (SSC-15).
    await setProjectDefaultFolder(directoriesWebOf(request),projects[0],root);
    const state=()=>request(`/projects/${projects[0]}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/state`);
    const originalState=await state();assert.equal(originalState.status,200,JSON.stringify(originalState));const workspace=originalState.body.workspaces.find((w:any)=>w.canonical_path===root);assert.ok(workspace,JSON.stringify(originalState));
    const endpoint=(project=projects[0])=>`/projects/${project}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/workspaces/${workspace.workspace_id}/worktrees`;
    const reviews=(suffix="",project=projects[0])=>`/projects/${project}/api/agent/reviews${suffix}`;
    const prepare=(operation_id=randomUUID())=>request(endpoint(),"POST",{operation_id});
    const decide=async(review_id:string,decision="approve",project=projects[0])=>{
      const list=(await request(reviews("?workspace_id="+workspace.workspace_id))).body.reviews as Array<{request:{review_id:string;reference:{version:string}}}>;
      const version=list.find(row=>row.request.review_id===review_id)?.request.reference.version??"missing";
      return request(reviews("/decide",project),"POST",{review_id,version,decision});
    };
    assert.equal((await request(endpoint(projects[1]))).status,400);
    assert.equal((await request(endpoint(),"POST",{operation_id:randomUUID()},false)).status,403);
    const operation_id=randomUUID(), first=await prepare(operation_id);assert.equal(first.status,200,JSON.stringify(first));
    assert.equal((await prepare(operation_id)).body.review_id,first.body.review_id);
    assert.equal((await request(endpoint())).body.worktrees.length,0);
    assert.equal((await state()).body.workspaces.length,1,"preparation grants nothing");
    assert.equal((await decide(first.body.review_id,"approve",projects[1])).status,404);
    assert.equal((await decide(first.body.review_id,"reject")).status,200);
    assert.equal((await request(endpoint())).body.worktrees.length,0);
    const stale=await prepare();assert.equal(stale.status,200);
    await writeFile(path.join(root,"sample.txt"),"new commit\n");await git("add","sample.txt");await git("commit","-m","changed after review");
    await decide(stale.body.review_id);
    let rows=(await request(reviews("?workspace_id="+workspace.workspace_id))).body.reviews;
    assert.ok(rows.find((row:any)=>row.request.review_id===stale.body.review_id).receipt.effect_error);
    assert.equal((await request(endpoint())).body.worktrees.length,0);
    const ready=await prepare();assert.equal(ready.status,200);
    const approved=await decide(ready.body.review_id);assert.equal(approved.status,200,JSON.stringify(approved));
    const dirs=(await request(endpoint())).body.worktrees;assert.equal(dirs.length,1);assert.ok(dirs[0].worktree_id);assert.equal(Object.hasOwn(dirs[0],"workspace_id"),false);
    assert.equal(await readFile(path.join(dirs[0].canonical_path,"sample.txt"),"utf8"),"new commit\n");
    assert.equal((await git("status","--porcelain")).stdout,"");
    // A worktree is named by its own id and is never linked as a folder of the project: the project still works in its one output.
    const after:Array<{workspace_id:string;canonical_path:string}>=(await state()).body.workspaces;
    assert.deepEqual(after.map(w=>w.workspace_id),[workspace.workspace_id]);assert.ok(!after.some(w=>w.canonical_path===dirs[0].canonical_path));
    rows=(await request(reviews("?workspace_id="+workspace.workspace_id))).body.reviews;
    assert.equal(rows.find((row:any)=>row.request.review_id===ready.body.review_id).receipt.effect_settled,true);
    const pending=await prepare();assert.equal(pending.status,200);
    await close();await start();
    assert.deepEqual((await request(endpoint())).body.worktrees,dirs);
    assert.notEqual((await decide(pending.body.review_id)).status,200,"a restored pending has no live executor");
    assert.notEqual((await decide(ready.body.review_id)).status,200,"old approval cannot create another worktree");
    assert.deepEqual((await request(endpoint())).body.worktrees,dirs);
    assert.equal((await request(endpoint(projects[1]))).status,400);
    // A session keeps its selected worktree until a persisted removal receipt succeeds.
    const sessions = `/projects/${projects[0]}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions`;
    const createdSession = await request(sessions, "POST", { title: "保留绑定直到实际删除" });
    assert.equal(createdSession.status, 200, JSON.stringify(createdSession));
    const session = sessions + "/" + createdSession.body.session.session_id;
    const configuration = { intent: "discuss", workspace_id: workspace.workspace_id, provider_id: "", model_id: "",
      worktree: { worktree_id: dirs[0].worktree_id, canonical_path: dirs[0].canonical_path } };
    const saved = await request(session, "PATCH", { configuration, expected_input_revision: 0 });
    assert.equal(saved.status, 200, JSON.stringify(saved));
    const remove = () => request(endpoint() + "/" + dirs[0].worktree_id + "/remove", "POST", { operation_id: randomUUID() });
    const cleanRemoval = await remove(); assert.equal(cleanRemoval.status, 200, JSON.stringify(cleanRemoval));
    assert.deepEqual((await request(session)).body.configuration, configuration, "pending review preserves the selection");
    await writeFile(path.join(dirs[0].canonical_path, "dirty.txt"), "never discard without confirmation");
    await decide(cleanRemoval.body.review_id);
    assert.deepEqual((await request(endpoint())).body.removed, [], "failed execution cannot claim removal");
    assert.deepEqual((await request(session)).body.configuration, configuration, "failure preserves binding");
    const dirtyRemoval = await remove(); assert.equal(dirtyRemoval.status, 200, JSON.stringify(dirtyRemoval));
    const dirtyReview = (await request(reviews("?workspace_id=" + workspace.workspace_id))).body.reviews.find((row:any) => row.request.review_id === dirtyRemoval.body.review_id);
    assert.ok(JSON.stringify(dirtyReview.request.document).includes("dirty.txt"), "the approval identifies the uncommitted file that will be lost");
    // The page is absent while the person approves through the project review queue.
    await decide(dirtyRemoval.body.review_id);
    await close(); await start();
    assert.deepEqual((await request(endpoint())).body.removed, [dirs[0].worktree_id], "success receipt survives Host restart");
    const reopened = (await request(session)).body.configuration;
    assert.equal(reopened.worktree, undefined, "reopened session excludes the worktree that was really removed");
  } finally { await close(); await rm(home,{recursive:true,force:true}); }
});

test("Coding preserves the saved worktree when removal receipts cannot be read", async () => {
  const { withoutRemovedWorktree } = await import("../plugins/native/coding/dist/worktrees.js");
  const configuration = { workspace_id: "workspace", worktree: { worktree_id: "writer", canonical_path: "/fixture/writer" } };
  const context = { services: { actions: { availability: () => ({ available: true }), invoke: async () => { throw new Error("receipts unavailable"); } } } } as unknown as Parameters<typeof withoutRemovedWorktree>[0];
  assert.equal(await withoutRemovedWorktree(context, configuration, Object.assign(async () => {}, { assert_current() {} })), configuration);
});

test("QEA-54 · a broken Git index remains unavailable until repaired", { timeout: 60_000 }, async t => {
  let modelCalls = 0;
  const home = await openTestHome(t, { host: { completeText: async () => { modelCalls += 1; throw new Error("must not run"); } } });
  const project = await home.createProject("Broken git index", [builtinPluginUuid("coding"), builtinPluginUuid("git")]);
  const directory = path.join(home.home, "broken-git-repo");
  await mkdir(directory);
  const git = (...args: string[]) => exec("git", args, { cwd: directory });
  await git("init", "-b", "main");
  await git("config", "user.name", "Fixture");
  await git("config", "user.email", "fixture@example.test");
  await writeFile(path.join(directory, ".env"), "LOCAL_URL=fixture-private-value\n");
  await git("add", ".");
  await git("commit", "-m", "fixture");
  const { workspace_id: workspaceId } = await setProjectDefaultFolder(home.web, project.project_id, directory);
  const client = home.host.actionClient(project.reference);
  const caller: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["workspace:read", "vcs:run"] };
  const indexPath = path.join(directory, ".git/index");
  const original = await readFile(indexPath);
  await writeFile(indexPath, "invalid index");
  const publicRead = await client.invoke(caller, gitActions.inspect, { workspace_id: workspaceId, kind: "summary" });
  assert.equal((publicRead as { outcome: string }).outcome, "error");
  type State = { sessions: unknown[]; environment_readiness: { workspace_id: string; status: string; [field: string]: unknown } };
  const statePath = `/projects/${project.project_id}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/state`;
  const state = await home.web.get<State>(statePath);
  assert.ok(Array.isArray(state.sessions));
  assert.equal(JSON.stringify(state).includes("fixture-private-value"), false);
  const unavailable = state.environment_readiness;
  assert.equal(unavailable.workspace_id, workspaceId);
  assert.equal(unavailable.status, "unavailable");
  for (const invented of ["is_git_repo", "languages", "worktrees"]) assert.equal(Object.hasOwn(unavailable, invented), false);
  await writeFile(indexPath, original);
  const recovered = await home.web.get<State>(statePath);
  assert.equal(recovered.environment_readiness.is_git_repo, true);
  assert.equal(modelCalls, 0, "inspection and repair never execute a model or a command");
});
