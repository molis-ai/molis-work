import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { changeMcpClientCredential, MolisWorkLocalHost, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { configureMemberActions, gatewayFactory, hostContinuityActions } from "@molis-ai/molis-work-app-local-host";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";

test("local administrator grants through the protected owner API and gateway keeps member actors separate",{timeout:120000},async()=>{
  const home=await mkdtemp(join(tmpdir(),'continuity-gateway-'));
  const project=await withCatalog({homeDirectory:home},async c => { const created = await c.createProject({display_name:'Shared gateway',actor_id:'user'}); c.addProjectPlugin({ project_id: created.project_id, plugin_id: "goals", actor_id: 'user' }); return created; });
  const host=new MolisWorkLocalHost({homeDirectory:home,membersWithoutCatalog:"every shipped plugin",completeText:null});
  const ref=molisWorkHostProjectReference({projectId: project.project_id,databasePath:project.database_path});
  const local=host.actionClient(ref),owner={actor_id:'owner',project_id:project.project_id,audience:'user' as const, principal: { kind: "human" as const, entry: "workbench" as const },permissions:['goals:read','goals:write']};
  await local.invoke(owner,goalsActions.create,{goal_id:'gateway-goal',title:'跨进程记录',idempotency_key:'seed'});
  const web=createMolisWorkWebServer({homeDirectory:home,localHost:host});
  await new Promise<void>(resolve=>web.listen(0,'127.0.0.1',resolve));
  const address=web.address();assert.ok(address && typeof address==='object');const url=`http://127.0.0.1:${address.port}`;
  const factory=gatewayFactory({url,homeDirectory:home});
  const first=factory({projectId:project.project_id,memberId:'member-a',validate:()=>{},signal:new AbortController().signal});
  const second=factory({projectId:project.project_id,memberId:'member-b',validate:()=>{},signal:new AbortController().signal});
  const admin={homeDirectory:home,hostUrl:url,controlTokenFile:join(home,'config/web-control-token'),projectId:project.project_id};
  const continuityActions=hostContinuityActions();
  const action=(id:string)=>continuityActions.find(a=>a.capability_id===id)!;
  try {
    await assert.rejects(first.client.discover(first.caller),{code:"actions.connection_required"});
    changeMcpClientCredential(home,first.caller.actor_id,"connect");
    assert.equal((await first.client.discover(first.caller)).some(a=>a.capability_id==='goals.progress.record'),false);
    await configureMemberActions({...admin,memberId:'member-a',role:'editor'});
    await configureMemberActions({...admin,memberId:'member-b',role:'viewer'});
    assert.ok((await first.client.discover(first.caller)).some(a=>a.capability_id==='goals.progress.record'));
    assert.equal((await second.client.discover(second.caller)).some(a=>a.capability_id==='goals.progress.record'),false);
    const states=await first.client.invoke(first.caller,action('goals.states.read'),{goal_ids:['gateway-goal']}) as Array<{state:{goal_event_cursor:number}}>;
    const state=states[0]!.state;
    const input={goal_id:'gateway-goal',idempotency_key:randomUUID(),based_on_cursor:state.goal_event_cursor,expected_goal_cursor:state.goal_event_cursor,summary:'真实Gateway跨进程进展'};
    const saved=await first.client.invoke(first.caller,action('goals.progress.record'),input) as {event_id:string;progress_summary:{actor_id:string}};
    assert.equal(saved.progress_summary.actor_id,'runtime:cross-device:member-a');
    const receipt=await first.client.invoke(first.caller,action('goals.progress.receipt'),{goal_id:input.goal_id,idempotency_key:input.idempotency_key}) as {event_id:string};
    assert.equal(receipt.event_id,saved.event_id);
    assert.equal(await second.client.invoke(second.caller,action('goals.progress.receipt'),{goal_id:input.goal_id,idempotency_key:input.idempotency_key}),null);
    await assert.rejects(second.client.invoke(second.caller,action('goals.progress.record'),{...input,idempotency_key:randomUUID()}));
    await configureMemberActions({...admin,memberId:'member-a',role:'revoked'});
    await assert.rejects(first.client.invoke(first.caller,action('goals.progress.record'),{...input,idempotency_key:randomUUID()}));
  } finally {await new Promise<void>(resolve=>{web.closeAllConnections();web.close(()=>resolve());});await host.close();await rm(home,{recursive:true,force:true});}
});

// Security invariant S-09 (docs/system/SECURITY-INVARIANTS.md): the administrator command talks to a numeric loopback origin only,
// and says no before it reads the control token file.
test("the administrator command refuses everything but a numeric loopback origin before reading the token file", async () => {
  for (const hostUrl of ["https://127.0.0.1:4173", "http://localhost:4173", "http://evil.example:4173", "http://127.0.0.1:4173/path", "http://127.0.0.1:4173/?x=1", "http://127.0.0.1:4173/#x",
    "http://user:pass@127.0.0.1:4173", "http://0.0.0.0:4173", "http://[::ffff:127.0.0.1]:4173"]) {
    await assert.rejects(configureMemberActions({ hostUrl, homeDirectory: "/unused", controlTokenFile: "/nonexistent/web-control-token", memberId: "m", projectId: "p", role: "viewer" }), /numeric loopback HTTP origin/, hostUrl);
  }
});

test("configureMemberActions fails closed for viewer on third-party command or unknown actions", async () => {
  const { createServer } = await import("node:http");
  const { writeFile } = await import("node:fs/promises");
  const home = await mkdtemp(join(tmpdir(), "continuity-viewer-fail-closed-"));
  const tokenFile = join(home, "control-token");
  const switches: boolean[] = [];
  const posted: Array<{ capability_id: string; enabled: boolean }> = [];
  await writeFile(tokenFile, "a".repeat(48), "utf8");
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.method === "GET") {
      res.end(JSON.stringify({
        grants: [],
        entries: [
          { capability_id: "thirdparty.states.read", version: 1, provider_id: "3f7aec5c-88da-4fb1-b64a-3b73ac2ddc8a", kind: "query" },
          { capability_id: "thirdparty.progress.record", version: 1, provider_id: "3f7aec5c-88da-4fb1-b64a-3b73ac2ddc8a", kind: "operation" },
        ],
      }));
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { client_switch?: boolean; capability_id?: string; enabled?: boolean };
      if (typeof body.client_switch === "boolean") switches.push(body.client_switch);
      else posted.push({ capability_id: body.capability_id!, enabled: body.enabled! });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  try {
    await configureMemberActions({
      hostUrl: `http://127.0.0.1:${address.port}`, homeDirectory: home, controlTokenFile: tokenFile,
      memberId: "viewer-1", projectId: "proj-1", role: "viewer",
      actions: [
        { capability_id: "thirdparty.states.read", version: 1, provider_id: "3f7aec5c-88da-4fb1-b64a-3b73ac2ddc8a" },
        { capability_id: "thirdparty.progress.record", version: 1, provider_id: "3f7aec5c-88da-4fb1-b64a-3b73ac2ddc8a" },
        { capability_id: "thirdparty.unknown.write", version: 1, provider_id: "3f7aec5c-88da-4fb1-b64a-3b73ac2ddc8a" },
      ],
    });
    assert.deepEqual(switches, [true]);
    assert.deepEqual(posted, [
      { capability_id: "thirdparty.states.read", enabled: true },
      { capability_id: "thirdparty.progress.record", enabled: false },
      { capability_id: "thirdparty.unknown.write", enabled: false },
    ]);
  } finally {
    await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });
    await rm(home, { recursive: true, force: true });
  }
});
