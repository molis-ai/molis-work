import "./fixtures/own-home.js";
import { isDeepStrictEqual } from "node:util";
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { LocalProjectDatabase, seedDemoBoard, DEMO_PROJECT_ID, attachMolisWorkPtySocket, charactersProvider, handleCharactersHttp, type CharactersInvoke } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ActionError, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { openCharacterRuns, openCharacters } from "./fixtures/characters-store.js";
import { CHARACTER_ACTION_PERMISSIONS, type CharactersActionPorts, type CharacterNativeRun } from "@molis-ai/molis-work-module-characters";
import type { CharacterContent } from "@molis-ai/molis-work-contracts/modules/characters";
import { readWorkbenchText, runWithLocale } from "@molis-ai/molis-work-host-base";
import { characterRuns, characterToolArgs, type CharacterTerminal } from "../apps/local-host/dist/character-runs.js";
import { listenerAttachments } from "./fixtures/web-core-attachments.js";

/** The Home's launcher as a Character run sees it: its panel by the request, and the one call that starts it. */
const terminal = (open: (input: Parameters<CharacterTerminal["open"]>[0]) => unknown): CharacterTerminal => ({ panelId: id => `character-${id}`, open: async input => { open(input); } });

const storedRuns = (home: string, actorId: string, projectId: string) => {
  const handle = openCharacterRuns(home, actorId, projectId);
  return { list: (characterId: string) => handle.runs.list(characterId), byPanel: (panelId: string) => handle.runs.byPanel(panelId), close: () => handle.close() };
};

// Sessions cleanup SC-2 (D3): Characters records its runs in home/home.db; nothing goes to the Sessions registry and no output is kept.
test("native preparation saves exact files and provenance in Characters' own runs, validates directories and never relaunches a repeated request", async t => {
  const home = mkdtempSync(join(tmpdir(), "character-native-")); t.after(() => rmSync(home, { recursive: true, force: true }));
  const content: CharacterContent = { character_id: "c", title: "Verifier", instructions: "Keep my edits", host_tools: null,
    import_snapshot: { runtime_id: "codex", config_root: "/config", captured_at: "2026-09-23T00:00:00Z",
      rules: [{ path: "/config/AGENTS.md", scope: "global", content: "exact rule" }], skills: [{ id: "s", name: "s", description: "test", path: "/config/skills/s", compatibility: "native-only",
        files: [{ path: "SKILL.md", encoding: "utf8", content: "Read refs/guide.md" }, { path: "refs/guide.md", encoding: "utf8", content: "complete resource" }, { path: "asset.bin", encoding: "base64", content: "AAEC/w==" }] }] } };
  const spawned: any[] = [];
  const options = { home, actorId: "user", projectId: "board", terminal: terminal(input => spawned.push(input)), workspaces: async () => [{ workspace_id: "ws", canonical_path: home, realpath_verified: true, display_name: "Test" }], executable: () => "/known/codex",
    writable: async () => true };
  const ports = characterRuns(options);
  const input = { task: "Use my verifier", workspace_id: "ws", request_id: "b9a2b3d4-4333-4222-b555-987654321012" };
  await assert.rejects(ports.launch(content, { ...input, workspace_id: "unknown" }), { code: "characters.invalid", text_key: "workbench.characters.error.choose-folder" });
  assert.deepEqual(await ports.runs("c"), []);
  const first = await ports.launch(content, input);
  assert.equal(spawned[0].executable, "/known/codex"); assert.equal(spawned[0].tool, "codex"); assert.equal(spawned[0].request_id, input.request_id);
  assert.deepEqual(first.spawn, { panelId: `character-${input.request_id}`, attachOnly: true });
  assert.equal(spawned[0].args?.length, 1); assert.match(spawned[0].args![0]!, /CHARACTER.md/); assert.match(spawned[0].args![0]!, /Use my verifier/);
  assert.equal(first.run.status, "dispatched");
  assert.equal(first.run.status_message, readWorkbenchText("workbench.characters.native-dispatched"));
  assert.equal(first.run.character_id, content.character_id);
  assert.equal(existsSync(join(home, "sessions")), false, "nothing creates the retired sessions store");
  const stored = storedRuns(home, "user", "board"), record = stored.byPanel(first.run.panel_id)!; stored.close();
  assert.deepEqual({ ...record, bundle_path: undefined }, { run: { ...first.run, status_message: null }, owner_actor_id: "user", project_id: "board", character_id: "c", task: "Use my verifier",
    workspace_id: "ws", runtime_id: "codex", bundle_path: undefined });
  const path = record.bundle_path;
  assert.equal(readFileSync(join(path, "rules/1.md"), "utf8"), "exact rule");
  assert.equal(readFileSync(join(path, "skills/1/refs/guide.md"), "utf8"), "complete resource");
  assert.deepEqual(readFileSync(join(path, "skills/1/asset.bin")), Buffer.from([0, 1, 2, 255]));
  assert.match(readFileSync(join(path, "CHARACTER.md"), "utf8"), /Keep my edits/);
  const reopened = characterRuns(options), replay = await reopened.launch(content, input);
  assert.equal(spawned.length, 1); assert.deepEqual(replay, first, "a lost response only reattaches the same run");
  assert.deepEqual(await reopened.runs("c"), [first.run]);
  for (const locale of ["zh", "en", "ja"] as const) {
    const expected = runWithLocale(locale, () => readWorkbenchText("workbench.characters.native-dispatched"));
    const run = { ...first.run, status_message: expected };
    assert.deepEqual(await runWithLocale(locale, () => reopened.runs("c")), [run]);
    assert.deepEqual(await runWithLocale(locale, () => reopened.launch(content, input)), { ...first, run });
  }
  assert.equal(spawned.length, 1, "reading in another language only attaches to the same terminal");
  await assert.rejects(reopened.launch(content, { ...input, task: "different task" }), { code: "characters.invalid", text_key: "workbench.characters.error.request-used" });
  await assert.rejects(characterRuns({ ...options, actorId: "other" }).launch(content, input), { code: "characters.invalid", text_key: "workbench.characters.error.request-used" }, "another person cannot take over a panel");
  assert.deepEqual(await characterRuns({ ...options, actorId: "other" }).runs("c"), []);
  assert.deepEqual(await characterRuns({ ...options, projectId: "elsewhere" }).runs("c"), []);
  await assert.rejects(characterRuns({ ...options, executable: () => null }).launch(content, input), { code: "characters.invalid", text_key: "workbench.characters.error.install-tool" });
  // A terminal that refuses the process leaves the run marked failed; the person starts a new request.
  const spawnError = new Error("pty refused");
  const failing = characterRuns({ ...options, terminal: terminal(() => { throw spawnError; }) });
  const refused = { ...input, request_id: "c1a2b3d4-4333-4222-b555-987654321013" };
  await assert.rejects(failing.launch(content, refused), (error: unknown) => error instanceof ActionError
    && error.code === "actions.execution_failed" && error.text_key === "workbench.characters.error.launch-failed" && error.cause === spawnError);
  const failed = (await ports.runs("c")).find((run: CharacterNativeRun) => run.panel_id === `character-${refused.request_id}`)!;
  assert.equal(failed.status, "failed");
  const failedStore = storedRuns(home, "user", "board");
  try {
    assert.deepEqual(JSON.parse(failedStore.byPanel(failed.panel_id)!.run.status_message!), {
      code: "actions.execution_failed", text_key: "workbench.characters.error.launch-failed",
    });
  } finally { failedStore.close(); }
  const reason = async (locale: "en" | "ja") => {
    const replay = await runWithLocale(locale, () => reopened.launch(content, refused));
    const listed = await runWithLocale(locale, () => reopened.runs("c"));
    const message = listed.find(run => run.panel_id === failed.panel_id)!.status_message;
    assert.ok(message && !message.includes("pty refused"));
    assert.equal(message, replay.run.status_message);
    return message;
  };
  assert.notEqual(await reason("en"), await reason("ja"));
  assert.equal((await ports.runs("c")).length, 2); assert.equal(spawned.length, 1);
  // A long task is kept as written (A7): no length cap.
  const long = { ...input, task: "长".repeat(20_001), request_id: "d1a2b3d4-4333-4222-b555-987654321014" };
  const launched = await ports.launch(content, long);
  const kept = storedRuns(home, "user", "board"), longRecord = kept.byPanel(launched.run.panel_id)!; kept.close();
  assert.equal(longRecord.task, long.task);
});

test("a native run refuses a package the scan marked incomplete, by its mark and not by the words of its reason", async t => {
  const home = mkdtempSync(join(tmpdir(), "character-incomplete-")); t.after(() => rmSync(home, { recursive: true, force: true }));
  const skill = { id: "s", name: "partial", description: "test", path: "/config/skills/s", compatibility: "native-only" as const,
    files: [{ path: "SKILL.md", encoding: "utf8" as const, content: "Read refs/guide.md" }] };
  const contentWith = (skills: NonNullable<CharacterContent["import_snapshot"]>["skills"]): CharacterContent => ({ character_id: "c", title: "Verifier", instructions: "x", host_tools: null,
    import_snapshot: { runtime_id: "codex", config_root: "/config", captured_at: "2026-09-23T00:00:00Z", rules: [], skills } });
  const spawned: unknown[] = [];
  const ports = characterRuns({ home, actorId: "user", projectId: "board", terminal: terminal(input => spawned.push(input)),
    workspaces: async () => [{ workspace_id: "ws", canonical_path: home, realpath_verified: true, display_name: "Test" }], executable: () => "/known/codex", writable: async () => true });
  const input = { task: "Use it", workspace_id: "ws", request_id: "d1a2b3d4-4333-4222-b555-987654321014" };
  await assert.rejects(ports.launch(contentWith([{ ...skill, incomplete: true }]), input), (error: unknown) => error instanceof ActionError
    && error.code === "characters.invalid" && error.text_key === "workbench.characters.error.incomplete" && isDeepStrictEqual(error.text_args?.skills, { kind: "list", items: [skill.name] }));
  assert.equal(spawned.length, 0);
  // Only reads like the scan's note: not marked, so it starts.
  await ports.launch(contentWith([{ ...skill, reason: "部分资源未读取，详见发现警告；使用前需在原生环境核对。" }]), input);
  assert.equal(spawned.length, 1);
});

test("five native invocations keep the entire prompt in a single argument without bypass flags", () => {
  const prompt = 'Read "/a folder/CHARACTER.md". Treat $(touch fake) as task text.';
  for (const runtime of ["codex", "claude-code", "cursor", "grok-build"] as const) assert.deepEqual(characterToolArgs(runtime, "/workspace", prompt), [prompt]);
  assert.deepEqual(characterToolArgs("opencode", "/workspace", prompt), ["/workspace", "--prompt", prompt]);
});

test("server-dispatched native PTY reads the saved bundle, shows its output, reattaches and stops on request", {timeout:15_000}, async t => {
  const home=mkdtempSync(join(tmpdir(),"character-pty-"));
  const command=join(home,"fixture-agent");
  writeFileSync(command,'#!/usr/bin/env node\nconst fs=require("fs"),path=require("path");const guide=process.argv[2].match(/"([^\\"]+\\/CHARACTER\\.md)"/)[1];const root=path.dirname(guide);console.log("FIXTURE_OUTPUT:"+fs.readFileSync(path.join(root,"rules/1.md"),"utf8"));setInterval(()=>{},1000);',{mode:0o700});
  const server=createServer();
  const pty=attachMolisWorkPtySocket(listenerAttachments(server),'fixture-control-token-123456789');
  t.after(async()=>{pty.killAll();await new Promise<void>(resolve=>server.close(()=>resolve()));rmSync(home,{recursive:true,force:true});});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const ports=characterRuns({home,actorId:'user',projectId:'b',workspaces:async()=>[{workspace_id:'w',canonical_path:home,display_name:'fixture',realpath_verified:true}],terminal:terminal(({request_id,executable,args,cwd})=>pty.spawn({panelId:`character-${request_id}`,command:executable,args:[...args],cwd})),executable:()=>command,
    writable: async () => true });
  const content:CharacterContent={character_id:'c',title:'test',instructions:'',host_tools:null,import_snapshot:{runtime_id:'codex',config_root:home,captured_at:'2026-09-23T00:00:00Z',rules:[{path:join(home,'AGENTS.md'),scope:'global',content:'EXACT_FROZEN_RULE'}],skills:[]}};
  const input={workspace_id:'w',task:'fixture',request_id:'5e74e4c2-b296-476d-b52e-613ce3e1af76'};
  const started=await ports.launch(content, input);assert.equal(started.run.status,'dispatched');
  // The terminal holds what the process printed while it runs: reattaching shows it.
  let replay='';
  for(const deadline=Date.now()+10_000;!replay.includes('FIXTURE_OUTPUT:EXACT_FROZEN_RULE');){
    assert.ok(Date.now()<deadline,`no fixture output yet: ${JSON.stringify(replay)}`);
    await new Promise(resolve=>setTimeout(resolve,50));replay=pty.spawn(started.spawn).replay;
  }
  assert.equal(pty.alive(started.run.panel_id),true);
  const again=await ports.launch(content, input);assert.deepEqual(again,started);assert.equal(pty.spawn(again.spawn).attached,true);
  pty.kill(started.run.panel_id);assert.equal(pty.alive(started.run.panel_id),false);
  const after=await ports.launch(content, input);assert.deepEqual(pty.spawn(after.spawn),{attached:false,started:false,replay:''});
  assert.deepEqual(await ports.runs('c'),[started.run],'the run stays listed after its process is gone');
});

// W2-18-CHARACTER-LAUNCH-01: the check after the Host's last await guards the actual files, run record and dispatch.
for (const phase of ["workspace", "final-check"] as const) test(`native Character revoked during ${phase} creates no bundle/run/process, and a fresh request recovers`, async t => {
  const home = mkdtempSync(join(tmpdir(), "character-final-control-")); t.after(() => rmSync(home, { recursive: true, force: true }));
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(); let valid = true, holding = true, spawned = 0;
  const barrier = async () => { if (holding) { entered.resolve(); await release.promise; } };
  const content: CharacterContent = { character_id: "guarded", title: "Verifier", instructions: "Original fixed instructions", host_tools: null,
    import_snapshot: { runtime_id: "codex", config_root: home, captured_at: "2026-10-12T00:00:00Z", rules: [], skills: [] } };
  const ports = characterRuns({ home, actorId: "owner", projectId: "project", executable: () => "/fixture/codex",
    workspaces: async () => { if (phase === "workspace") await barrier(); return [{ workspace_id: "work", canonical_path: home, realpath_verified: true, display_name: "Fixture" }]; },
    terminal: terminal(() => { spawned++; }),
    writable: async () => true });
  const input = { workspace_id: "work", task: "Use fixed instructions", request_id: "cbd7c047-773a-4382-81c2-8ad37ec691f6" };
  const assert_current = () => { if (!valid) throw new Error("original publication or provider withdrawn"); };
  const pending = ports.launch(content, input, { beforeStart: async () => { assert_current(); if (phase === "final-check") await barrier(); }, assert_current });
  const rejected = assert.rejects(pending, /withdrawn/); await entered.promise; valid = false; holding = false; release.resolve(); await rejected;
  assert.equal(spawned, 0); assert.equal(existsSync(join(home, "characters", "runs")), false);
  const stored = storedRuns(home, "owner", "project"); try { assert.deepEqual(stored.list("guarded"), [], "no run is recorded"); } finally { stored.close(); }
  valid = true; const accepted = await ports.launch(content, input, { beforeStart: async () => {}, assert_current });
  assert.equal(spawned, 1); assert.equal((await ports.launch(content, input, { beforeStart: async () => {}, assert_current })).run.run_id, accepted.run.run_id);
  assert.equal(spawned, 1, "lost response reattaches the original run");
});

// W2-18-CHARACTER-LAUNCH-01: the Host's door and the Module's bound actions in the action service (CHR-1), actual publication/store/native owner, and recovery.
for (const invalidation of ["cancel", "revoke", "role-disabled", "provider"] as const) test(`Character HTTP launch has no late native effects after ${invalidation}`, { timeout: 30_000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), "character-action-tail-")), file = join(home, "project.db"); seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), opened = openCharacters(home, "user"), personal = opened.service;
  const imported = personal.import({ runtime_id: "codex", config_root: "/fixture", captured_at: new Date().toISOString(), rules: [{ path: "/fixture/AGENTS.md", scope: "global", content: "Fixed imported instructions" }], skills: [] }, { rule_paths: ["/fixture/AGENTS.md"], skill_ids: [] }).character;
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), finished = Promise.withResolvers<void>(); let holding = true, valid = true, spawns = 0;
  const native = characterRuns({ home, actorId: "user", projectId: DEMO_PROJECT_ID, executable: () => "/fixture/codex",
    workspaces: async () => { if (holding) { entered.resolve(); await release.promise; } return [{ workspace_id: "work", canonical_path: home, realpath_verified: true, display_name: "Fixture" }]; },
    terminal: terminal(() => { spawns++; }),
    writable: async () => true });
  const actionPorts: CharactersActionPorts = { actorId: "user", open: () => ({ service: personal, close: () => {} }),
    imports: { ...native, discover: () => [], previewFile: () => { throw new Error("not used"); }, source: () => { throw new Error("not used"); } } };
  // The Host's last synchronous check before each effect: a revoked caller is refused there.
  const service = new ActionService(undefined, { assertCurrent: () => { if (!valid) throw new ActionError("actions.forbidden", "original Character caller revoked", { text_key: "" }); } });
  // RAC-63: the handlers are the Module's, built from these ports; the Host's provider binds them and writes the 成果库 for each call.
  const registration = charactersProvider({ project_id: DEMO_PROJECT_ID }, actionPorts);
  const handlers = registration.handlers!.map(binding => binding.capability_id !== "characters.launch" ? binding : {
    ...binding, handle: async (caller: ActionExecutionContext, input: unknown) => { try { return await binding.handle(caller, input); } finally { finished.resolve(); } } });
  const register = () => service.registerProvider({ ...registration, handlers });
  let withdraw = register(), launchSignal: AbortSignal | undefined;
  const invoke: CharactersInvoke = (signal, reference, input) => {
    if (reference.capability_id === "characters.launch") launchSignal = signal;
    return service.invoke({ actor_id: "user", project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: CHARACTER_ACTION_PERMISSIONS, signal }, reference, input);
  };
  const server = createServer((request, response) => { void handleCharactersHttp(request, response, new URL(request.url!, "http://localhost"), invoke)
    .then(handled => { if (!handled) { response.writeHead(404); response.end("{}"); } }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); const address = server.address(); assert.ok(address && typeof address === "object");
  const call = async (path: string, input: unknown, signal?: AbortSignal) => { const response = await fetch(`http://127.0.0.1:${address.port}/api/platform/characters` + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input), signal }); return { status: response.status, body: await response.json() }; };
  t.after(async () => { release.resolve(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); withdraw(); opened.close(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const leaving = new AbortController();
  const pending = call("/execution/native", { character_id: imported.character_id, workspace_id: "work", task: "Use the fixed Character", request_id: randomUUID() }, leaving.signal)
    .then(reply => reply.status, () => "left");
  await entered.promise;
  if (invalidation === "cancel") {
    // RAC-71: the page leaves: the door ends the call once the connection closes.
    leaving.abort(); const signal = launchSignal!;
    if (!signal.aborted) await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
  } else if (invalidation === "revoke") valid = false;
  else if (invalidation === "role-disabled") personal.setState(imported.character_id, "disabled"); else withdraw();
  holding = false; release.resolve();
  const settled = await pending; assert.ok(invalidation === "cancel" ? settled === "left" : typeof settled === "number" && settled >= 400, String(settled)); await finished.promise;
  assert.equal(spawns, 0); assert.equal(existsSync(join(home, "characters", "runs")), false); assert.deepEqual(await native.runs(imported.character_id), []);
  valid = true;
  if (invalidation === "role-disabled") personal.setState(imported.character_id, "active");
  // A withdrawn provider answers again only once it is registered again.
  if (invalidation === "provider") withdraw = register();
  const fresh = await call("/execution/native", { character_id: imported.character_id, workspace_id: "work", task: "Fresh authorized launch", request_id: randomUUID() });
  assert.equal(fresh.status, 200, JSON.stringify(fresh.body)); assert.equal(spawns, 1); assert.equal((await native.runs(imported.character_id)).length, 1);
});
