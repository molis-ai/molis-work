import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import assert from "node:assert/strict";
import { hostedPlaceOf } from "../horizontal/assistant/dist/assistant-hosted.js";
import test from "node:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ProjectDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { randomUUID } from "node:crypto";
import { RUN_PROMPTS, type createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { assistantServiceFor, ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_INSTALL_ID, type AssistantChanges, type AssistantFolder, type AssistantHandoffPreview, type AssistantSendResult, type AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { testProjectReference, openTestHome, serveTestHost } from "./fixtures/test-home.js";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import { connectorAssistantModel, toolField, untilSetup } from "./fixtures/connector-assistant-model.js";
import { roundMaterial } from "./fixtures/round-parts.js";
import { freely } from "./fixtures/work-lifetimes.js";
import { assistantAgentWork } from "@molis-ai/molis-work-service-assistant";

async function owner(home: Awaited<ReturnType<typeof openTestHome>>) {
  const system = ensureSystemAgentService(home.host, home.home); await system.ready;
  const assistant = assistantServiceFor({ localHost: home.host, homeDirectory: home.home, projectReference: testProjectReference(home.host, home.home), agentHost: system.agentHost, agentReady: () => system.ready,
    projectTitle: async () => null, });
  return { ...assistant, system, adapter: system.agentHost.adapter("prologue") as Awaited<ReturnType<typeof createPrologueNodeAdapter>> };
}
const finished = (home: Awaited<ReturnType<typeof serveTestHost>>, id: string) => untilSetup(async () => {
  const view = await home.web.get<AssistantWorkView>(`/api/assistant/works/${id}`);
  return view.work.state === "completed" ? view : undefined;
}, "Assistant completed");

test("MEM-35: protected Assistant input is available to the first real remember tool before its display round, and survives restart", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), current = await owner(home), text = "回答用要点列表", inputId = randomUUID();
  let release = () => {}, observed = false;
  const gate = new Promise<void>(resolve => { release = resolve; }); t.after(release);
  const start = current.system.agentHost.start.bind(current.system.agentHost);
  t.mock.method(current.system.agentHost, "start", async (...args: Parameters<typeof start>) => { const handle = await start(...args); await gate; return handle; });
  const model = await connectorAssistantModel(t, home.home, (body, turn) => {
    if (turn === 1) return { name: "remember", input: { text, said: text } };
    assert.equal(current.store.list(LOCAL_PERSON_ACTOR_ID).flatMap(work => current.store.rounds(work.work_id)).length, 0, "the App has not recorded a display round yet");
    assert.equal(typeof toolField(body.messages, "memory_id"), "string", "the actual tool obtained canonical words and saved memory");
    observed = true; release(); return "已按你的原话记住。";
  }, home.host.configurePersonalPlanning(home.home, withMolisWorkProjectCatalog));
  const before = Date.now();
  const sent = await home.web.post<AssistantSendResult>("/api/assistant/send", { text, request_id: inputId });
  await finished(home, sent.work.work_id); assert.equal(observed, true);
  assert.ok(sent.run_id);
  const run = await current.adapter.read({ session_id: sent.work.session_id!, run_id: sent.run_id });
  assert.deepEqual(run.original_input?.ref, { session_id: sent.work.session_id, input_id: inputId, version: 1 });
  assert.equal(run.original_input?.text, text); assert.equal(run.original_input?.written_by, "person");
  assert.ok(Date.parse(run.original_input!.occurred_at) >= before && Date.parse(run.original_input!.occurred_at) <= Date.now());
  assert.equal((await current.service.memory.memories()).find(memory => memory.text === text)?.disabled, false);
  const count = model.requests.length;
  const retried = await home.web.post<AssistantSendResult>("/api/assistant/send", { text, request_id: inputId });
  assert.equal(retried.run_id, sent.run_id); assert.equal(model.requests.length, count, "an acknowledged HTTP retry does not dispatch again");
  await home.close(); await home.host.close();
  const reopened = new MolisWorkLocalHost({ homeDirectory: home.home, completeText: null });
  try {
    const system = ensureSystemAgentService(reopened, home.home); await system.ready;
    const restored = await system.agentHost.adapter("prologue").read(run.ref);
    assert.deepEqual(restored.original_input, run.original_input, "the existing attempt owns the same identity, words and first time after restart");
  } finally { await reopened.close(); }
});

test("MEM-35: absent Host proof and page text still run without a personal original; business fields cannot forge the original", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), current = await owner(home);
  await connectorAssistantModel(t, home.home, () => "已读。", home.host.configurePersonalPlanning(home.home, withMolisWorkProjectCatalog));
  const unknown = await current.service.send({ text: "未证明作者的输入", request_id: randomUUID() }, {});
  await finished(home, unknown.work.work_id);
  assert.ok(unknown.run_id);
  assert.equal((await current.adapter.read({ session_id: unknown.work.session_id!, run_id: unknown.run_id })).original_input, undefined);
  const page = await home.web.post<AssistantSendResult>("/api/assistant/send", { text: "页面生成的要求", request_id: randomUUID(), written_by: "page" });
  await finished(home, page.work.work_id);
  assert.ok(page.run_id);
  assert.equal((await current.adapter.read({ session_id: page.work.session_id!, run_id: page.run_id })).original_input, undefined);
  const id = randomUUID(), text = "我实际发送的原文", now = Date.now();
  const forged = await home.web.post<AssistantSendResult>("/api/assistant/send", { text, request_id: id,
    original_input: { input_id: "forged", text: "假的原话", written_by: "person", occurred_at: "2000-01-01T00:00:00Z" } });
  await finished(home, forged.work.work_id);
  assert.ok(forged.run_id);
  const actual = (await current.adapter.read({ session_id: forged.work.session_id!, run_id: forged.run_id })).original_input!;
  assert.equal(actual.ref.input_id, id); assert.equal(actual.text, text); assert.ok(Date.parse(actual.occurred_at) >= now);
  await assert.rejects(current.service.send({ text, request_id: randomUUID() }, { original_input: {
    input_id: id, text, written_by: "person", occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID,
  } }), { code: "assistant.invalid", text_key: "common.error.invalid" });
});

test("one-round folder writes go ahead and can be looked at, read-only refuses the change and a later send is back in the default folder", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t);
  const { project_id } = await home.createProject("Cinema");
  const api = `/projects/${project_id}/api`, folders = api + "/project-settings/directories";
  const root = join(home.home, "Cinema"), file = join(root, "programme.txt");
  await mkdir(root);
  await writeFile(file, "Saturday");
  const { revision } = await home.web.get<ProjectDirectories>(folders);
  const linked = await home.web.post<ProjectDirectories>(folders, { change: "add", input: { workspace_path: root, access: "read_write", expected_revision: revision } });
  const workspace_id = linked.directories.find(row => !row.default)!.workspace_id;
  const model = await connectorAssistantModel(t, home.home, (_body, turn) => {
    if (turn === 1 || turn === 4) return { name: "read", input: { path: "programme.txt" } };
    if (turn === 2 || turn === 5 || turn === 7) return { name: "write", input: { path: "programme.txt", text: turn === 2 ? "Sunday" : "Monday" } };
    return "Done.";
  }, home.withCatalog);
  const sent = await home.web.post<AssistantSendResult>(api + "/assistant/send", { text: "Move the screening", request_id: randomUUID(), workspace_id });
  const path = api + "/assistant/works/" + sent.work.work_id;
  const settled = () => untilSetup(async () => {
    const view = await home.web.get<AssistantWorkView>(path);
    return view.work.state === "running" ? undefined : view;
  }, "round arrived at review or completion");
  const first = await settled();
  assert.equal(first.rounds[0]?.folder?.access, "read_write");
  assert.deepEqual([first.work.state, first.reviews.length, await readFile(file, "utf8")], ["completed", 0, "Sunday"], JSON.stringify(first.rounds.at(-1)?.activity));
  const tools = (index: number) => (model.requests[index]!.tools as Array<{ name: string }>).map(tool => tool.name);
  assert.ok(tools(0).includes("write") && tools(0).includes("edit") && !tools(0).includes("run-command"));
  const changed = (run: string) => home.web.get<AssistantChanges>(`${path}/changes?run=${run}&files=1`);
  assert.deepEqual(await changed(first.rounds[0]!.run_id), { changes: [{ name: "programme.txt", before: "Saturday", after: "Sunday" }] });
  const preview = await home.web.get<AssistantHandoffPreview>(path + "/handoff");
  assert.ok(preview.facts.some(fact => fact.kind === "file" && fact.text.endsWith("programme.txt")), JSON.stringify(preview.facts));
  assert.ok(!preview.facts.some(fact => fact.kind === "approval"));
  await home.web.post(folders, { change: "set_access", input: { workspace_id, access: "read", expected_revision: linked.revision } });
  const send = (input: { workspace_id?: string }) => home.web.post(api + "/assistant/send", {
    work_id: sent.work.work_id, text: "Check Monday", request_id: randomUUID(), ...input,
  });
  await send({ workspace_id });
  const readOnly = await settled();
  assert.equal(readOnly.rounds.at(-1)?.folder?.access, "read");
  assert.equal(readOnly.reviews.length, 0);
  assert.match(JSON.stringify(model.requests[5]?.messages), /COMMAND_DENIED: .*may not change files\./u);
  assert.equal(await readFile(file, "utf8"), "Sunday");
  await send({});
  const later = await settled();
  const own = linked.directories.find(row => row.default)!;
  assert.deepEqual(later.rounds.at(-1)?.folder, { workspace_id: own.workspace_id, name: own.display_name, access: "read_write", default: true, before: linked.directories.find(row => !row.default)!.display_name });
  assert.deepEqual(tools(6).filter(name => ["read", "list", "search", "write", "edit", "run-command"].includes(name)).sort(), ["edit", "list", "read", "search", "write"]);
  assert.deepEqual([later.work.state, later.reviews.length], ["completed", 0]);
  assert.deepEqual([await changed(readOnly.rounds.at(-1)!.run_id), await changed(later.rounds.at(-1)!.run_id)], [{ changes: [] }, { changes: [{ name: "programme.txt", before: "", after: "Monday" }] }], "each round shows what it wrote itself");
  assert.deepEqual([await readFile(file, "utf8"), await readFile(join(own.canonical_path, "programme.txt"), "utf8")], ["Sunday", "Monday"], "the folder chosen for one round is not the next one's");
});

test("a round the person starts without naming a folder works in the project's default one, made then; only a file later rounds read as instructions waits for them", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t), { project_id } = await home.createProject("Cinema"), api = `/projects/${project_id}/api`;
  const [own] = (await home.web.get<ProjectDirectories>(api + "/project-settings/directories")).directories;
  assert.deepEqual([own!.default, own!.state, existsSync(own!.canonical_path)], [true, "not_created", false]);
  const offered = await home.web.get<AssistantFolder[]>(api + "/assistant/folders");
  assert.deepEqual(offered, [{ workspace_id: own!.workspace_id, name: own!.display_name, access: "read_write" }]);
  assert.equal(existsSync(own!.canonical_path), false, "looking makes nothing");
  const model = await connectorAssistantModel(t, home.home, (_body, turn) => turn === 1 ? { name: "write", input: { path: "index.html", text: "<h1>Cinema</h1>" } } : turn === 2 ? { name: "write", input: { path: "AGENTS.md", text: "Keep it short." } } : "Done.", home.withCatalog);
  const sent = await home.web.post<AssistantSendResult>(api + "/assistant/send", { text: "Start the site", request_id: randomUUID() });
  const path = api + "/assistant/works/" + sent.work.work_id;
  const settled = () => untilSetup(async () => {
    const view = await home.web.get<AssistantWorkView>(path);
    return view.work.state === "running" ? undefined : view;
  }, "round arrived at review or completion");
  const first = await settled(), [review] = first.reviews;
  assert.ok(review, JSON.stringify(first.problem ?? first.rounds.at(-1)?.activity));
  assert.deepEqual(first.rounds[0]?.folder, { workspace_id: own!.workspace_id, name: own!.display_name, access: "read_write", default: true });
  assert.deepEqual((model.requests[0]!.tools as { name: string }[]).map(tool => tool.name).filter(name => ["read", "list", "search", "write", "edit", "run-command"].includes(name)).sort(), ["edit", "list", "read", "search", "write"]);
  assert.deepEqual(await readdir(own!.canonical_path), ["index.html"], "the page is written, the instructions are not before the person agrees");
  await home.web.post(path + "/reviews/" + review.review_id, { decision: "approve", version: review.version });
  assert.equal((await settled()).work.state, "completed");
  assert.equal(await readFile(join(own!.canonical_path, "index.html"), "utf8"), "<h1>Cinema</h1>");
});

test("what is due or handed over in a new project or the personal space is done in its default folder; a schedule only reads there", { timeout: 90_000 }, async t => {
  // Schedule, which declares that it reads the project's files: what is done for a plugin that does not is done in no folder (S-15).
  const PLUGIN = "4bf2ba62-9fbf-4992-afb8-a439d8224336", home = await openTestHome(t), project = await home.createProject("Cinema", [PLUGIN]), { service } = await owner(home);
  const model = await connectorAssistantModel(t, home.home, () => "Done.", home.withCatalog);
  await addProjectPlugin(home.web, PERSONAL_SPACE_PROJECT_ID, PLUGIN);
  const { defaultFolder } = service["ports"], files = ["read", "list", "search", "write", "edit", "run-command"];
  const personal = await testProjectReference(home.host, home.home)(PERSONAL_SPACE_PROJECT_ID);
  for (const reference of [project.reference, personal]) {
    const { project_id } = reference, caller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id, audience: "plugin", principal: { kind: "human", entry: "workbench" }, delegated_by: PLUGIN, host_plugin: { plugin_id: PLUGIN },
      permissions: ["agent:run"], beforeEffect: async () => {}, assert_authority_current: () => {} } as unknown as ActionExecutionContext;
    const [folder] = await home.withCatalog({ homeDirectory: home.home }, catalog => catalog.projectDirectories(project_id).directories);
    assert.deepEqual([folder!.state, defaultFolder!(project_id)?.folder.workspace_id, existsSync(folder!.canonical_path)], ["not_created", folder!.workspace_id, false], "holding it makes nothing");
    const request_id = randomUUID(), title = "Programme", text = "List the programme";
    const due = () => service.scheduled.run({ request_id, title, text }, reference, caller, defaultFolder!), handedOver = () => hostedPlaceOf.get(home.home)!.start({ plugin_id: PLUGIN, request_id, title, task: text, materials: [] }, reference, caller);
    for (const [opened, tools] of [[due, ["list", "read", "search"]], [handedOver, ["edit", "list", "read", "search", "write"]]] as const) {
      const from = model.requests.length;
      const { work_id } = await opened();
      const round = await untilSetup(async () => { const view = await service.read(work_id); return view.work.state === "completed" ? view.rounds[0] : undefined; }, "round done");
      assert.deepEqual([round.folder?.workspace_id, round.folder?.default, existsSync(folder!.canonical_path)], [folder!.workspace_id, true, true]);
      assert.deepEqual((model.requests[from]!.tools as { name: string }[]).map(tool => tool.name).filter(name => files.includes(name)).sort(), tools);
    }
  }
});

test("another folder made the default in the middle of a round does not end it, and a personal conversation started from a project works in the personal space's own", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t), { project_id } = await home.createProject("Cinema"), api = `/projects/${project_id}/api`, folders = api + "/project-settings/directories";
  const before = await home.web.get<ProjectDirectories>(folders), root = join(home.home, "Venue");
  await mkdir(root);
  await connectorAssistantModel(t, home.home, (_body, turn) => turn === 1 ? { name: "write", input: { path: "AGENTS.md", text: "Keep it short." } } : "Done.", home.withCatalog);
  const sent = await home.web.post<AssistantSendResult>(api + "/assistant/send", { text: "Start the site", request_id: randomUUID() }), path = api + "/assistant/works/" + sent.work.work_id;
  const settled = (at: string) => untilSetup(async () => { const view = await home.web.get<AssistantWorkView>(at); return view.work.state === "running" ? undefined : view; }, "round settled");
  const [review] = (await settled(path)).reviews;
  await home.web.post(folders, { change: "set_default", input: { workspace_path: root, expected_revision: before.revision } });
  await home.web.post(path + "/reviews/" + review!.review_id, { decision: "approve", version: review!.version });
  assert.equal((await settled(path)).work.state, "completed");
  assert.deepEqual([await readdir(before.directories[0]!.canonical_path), await readdir(root)], [["AGENTS.md"], []], "what was started there goes on there");
  // Let go is not taken back; a place the Assistant may no longer read is.
  const left = before.directories[0]!, replaced = (folder: { workspace_id: string; canonical_path: string }) => home.host.assistantFolderReplaced(project_id, folder);
  assert.deepEqual([replaced(left), replaced({ workspace_id: "another", canonical_path: root })], [true, false]);
  await home.host.permissions!.service.recordGrant({ principal: { kind: "human", entry: "workbench" }, project_id }, { scope: { kind: "partition", partitionId: project_id }, subjectKey: "assistant",
    capability: capability.dirRead(left.workspace_id), origin: "explicit_grant", effect: "deny" });
  assert.equal(replaced(left), false);

  const personal = await home.web.post<AssistantSendResult>(api + "/assistant/send", { text: "Keep a note", request_id: randomUUID(), scope: "personal" });
  const [own] = await home.withCatalog({ homeDirectory: home.home }, catalog => catalog.projectDirectories(PERSONAL_SPACE_PROJECT_ID).directories);
  assert.equal((await settled("/api/assistant/works/" + personal.work.work_id)).rounds[0]?.folder?.workspace_id, own!.workspace_id);
});

const FOLDER_TOOLS = ["edit", "list", "read", "search", "write"];
const folderToolsOf = (body: Record<string, unknown> | undefined) => (body!.tools as { name: string }[]).map(tool => tool.name).filter(name => FOLDER_TOOLS.includes(name)).sort();
const settledAt = (home: Awaited<ReturnType<typeof openTestHome>>, path: string) => (rounds: number, state?: string) => untilSetup(async () => {
  const view = await home.web.get<AssistantWorkView>(path);
  return view.rounds.length === rounds && view.work.state !== "running" && (!state || view.work.state === state) ? view : undefined;
}, `${rounds} rounds settled`);

test("a question asked again, a round done again and what the Host goes on with stay in the folder theirs had, the default one or one the person chose until they speak again; a page's own words bring none", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t), { project_id } = await home.createProject("Cinema"), api = `/projects/${project_id}/api`, root = join(home.home, "Venue");
  await mkdir(root);
  const { revision } = await home.web.get<ProjectDirectories>(api + "/project-settings/directories");
  const linked = await home.web.post<ProjectDirectories>(api + "/project-settings/directories", { change: "add", input: { workspace_path: root, access: "read_write", expected_revision: revision } });
  const model = await connectorAssistantModel(t, home.home, (_body, turn) => turn === 1 ? { name: "ask-user", input: { why: "Style", questions: [{ id: "style", type: "text", prompt: "Which style?" }] } } : "Done.", home.withCatalog);
  const sent = await home.web.post<AssistantSendResult>(api + "/assistant/send", { text: "Start the site", request_id: randomUUID() }), work_id = sent.work.work_id;
  const path = api + "/assistant/works/" + work_id, settled = settledAt(home, path);
  const send = (body: Record<string, unknown>) => home.web.post(api + "/assistant/send", { work_id, request_id: randomUUID(), ...body });
  const [asked] = (await settled(1, "waiting-input")).rounds, own = asked!.folder;
  assert.equal(own?.default, true);
  // Stopped, its question is closed; the person lets the work go on again, as they would before pressing for anything in it.
  await home.web.post(path + "/control", { kind: "stop" }); await settled(1, "stopped");
  const { service, store, adapter } = await owner(home), { subject } = assistantAgentWork(store.get(LOCAL_PERSON_ACTOR_ID, work_id))!;
  await adapter.workLifetimes.resume(subject, freely);
  const again = (body: Record<string, unknown>) => ({ written_by: "page", text: "Start the site", ...body });
  const cases: [Record<string, unknown>, boolean][] = [
    [again({ reask: { run_id: asked!.run_id, pending_id: asked!.awaiting_input[0]!.pending_id } }), true],
    [again({ goes_on_run: asked!.run_id }), true],
    [again({}), false],
  ];
  for (const [at, [body, kept]] of cases.entries()) {
    const from = model.requests.length, folder: AssistantFolder | undefined = kept ? own : undefined;
    await send(body);
    const view = await settled(at + 2);
    assert.deepEqual([view.rounds.at(-1)!.folder, folderToolsOf(model.requests[from])], [folder, folder ? FOLDER_TOOLS : []]);
  }
  await send({ text: "Look here", workspace_id: linked.directories.find(row => !row.default)!.workspace_id });
  const chosen = (await settled(5)).rounds.at(-1)!;
  const { before, ...venue } = chosen.folder!, back = { ...own, before: venue.name };
  assert.deepEqual([venue.default, before], [undefined, own!.name]);
  await send(again({ goes_on_run: chosen.run_id }));
  assert.deepEqual((await settled(6)).rounds.at(-1)!.folder, venue);
  // What the Host goes on with by itself is there too. Once the person has spoken again, that round done again is back in the default folder.
  await service.dispatcher.dispatch(store.get("web-user", work_id), "", [], null, "host", undefined, undefined, undefined, { byHost: true, event: { source: "handback", results: ["Done"], pending: 0 } });
  assert.deepEqual((await settled(7)).rounds.at(-1)!.folder, venue);
  await send({ text: "Now the title" }); assert.deepEqual((await settled(8)).rounds.at(-1)!.folder, back);
  await send(again({ goes_on_run: chosen.run_id })); assert.deepEqual((await settled(9)).rounds.at(-1)!.folder, back, "and it says that the round done again was in another");
  await assert.rejects(send({ text: "Mine", goes_on_run: asked!.run_id }), { status: 400 });
  // Only the workbench's own entry may bring a folder along: the same request from anywhere else goes on without one.
  await service.send({ work_id, request_id: randomUUID(), text: "Start the site", written_by: "page", goes_on_run: asked!.run_id! }, {});
  assert.equal((await settled(10)).rounds.at(-1)!.folder, undefined);
});

test("the Assistant is told which folder its round is in, whose choice that was and which one the round before had, or that it cannot be used", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t), { project_id } = await home.createProject("Cinema"), api = `/projects/${project_id}/api`, folders = api + "/project-settings/directories", root = join(home.home, "Venue");
  await mkdir(root);
  const before = await home.web.get<ProjectDirectories>(folders);
  const linked = await home.web.post<ProjectDirectories>(folders, { change: "add", input: { workspace_path: root, access: "read_write", expected_revision: before.revision } }), venue = linked.directories.find(row => !row.default)!;
  const model = await connectorAssistantModel(t, home.home, () => "Done.", home.withCatalog);
  const sent = await home.web.post<AssistantSendResult>(api + "/assistant/send", { text: "Look at the site", request_id: randomUUID(), workspace_id: venue.workspace_id }), work_id = sent.work.work_id;
  const settled = settledAt(home, api + "/assistant/works/" + work_id), more = () => home.web.post(api + "/assistant/send", { work_id, text: "Change the title", request_id: randomUUID() });
  /** What the round's own facts say of its folder: the newest situation, for those of the rounds before stay where they were told. */
  const told = (turn: number) => (roundMaterial(JSON.stringify(model.requests[turn]), "situation") as { folder?: Record<string, string> } | undefined)?.folder ?? null;
  const goesOn = async (rounds: number) => home.web.post(api + "/assistant/send", { work_id, text: "Look at the site", request_id: randomUUID(), written_by: "page", goes_on_run: (await settled(rounds)).rounds.at(-1)!.run_id });
  await settled(1);
  assert.deepEqual([told(0)?.name, told(0)?.chosen_by === "the person", told(0)?.before], [venue.display_name, true, undefined]);
  // What goes on with the round in the folder they chose is told that this one is gone, and is not put in another.
  await rename(root, root + "-away"); await goesOn(1);
  assert.deepEqual([(await settled(2)).rounds.at(-1)!.folder, told(1)?.unavailable], [undefined, venue.display_name]);
  // Back again, what goes on from there is in it.
  await rename(root + "-away", root); await goesOn(2); await settled(3);
  assert.deepEqual([told(2)?.name, told(2)?.chosen_by === "the person"], [venue.display_name, true]);
  await more(); await settled(4);
  assert.deepEqual([told(3)?.name, told(3)?.chosen_by?.startsWith("nobody"), told(3)?.before], [before.directories[0]!.display_name, true, venue.display_name]);
  // Another folder made the default since: what goes on is there, as the person set it, and is told where the round before was.
  const { revision } = await home.web.get<ProjectDirectories>(folders);
  await home.web.post(folders, { change: "set_default", input: { workspace_id: venue.workspace_id, expected_revision: revision } });
  await goesOn(4);
  assert.equal((await settled(5)).rounds.at(-1)!.folder?.workspace_id, venue.workspace_id);
  assert.deepEqual([told(4)?.chosen_by?.startsWith("nobody"), told(4)?.before], [true, before.directories[0]!.display_name]);
  await rm(root, { recursive: true });
  await more();
  assert.deepEqual([(await settled(6)).rounds.at(-1)!.folder, folderToolsOf(model.requests[5]), typeof told(5)?.unavailable], [undefined, [], "string"]);
});

test("a sub-task with no file tools is not said to share the folder, and goes on after another one became the default", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t), { project_id } = await home.createProject("Cinema"), api = `/projects/${project_id}/api`, folders = api + "/project-settings/directories", root = join(home.home, "Venue");
  await mkdir(root);
  const before = await home.web.get<ProjectDirectories>(folders);
  let dispatched = false;
  const model = await connectorAssistantModel(t, home.home, body => {
    const raw = JSON.stringify(body);
    if (raw.includes("CHILD_TASK") && !raw.includes("Sub-tasks you can hand out")) return "A sentence.";
    if (dispatched) return "Done.";
    dispatched = true;
    return { name: "delegate-work", input: { subagent: { instruction: "CHILD_TASK: draft one sentence.", tools: [], idempotencyKey: "child-1" } } };
  }, home.withCatalog);
  const sent = await home.web.post<AssistantSendResult>(api + "/assistant/send", { text: "Have it drafted", request_id: randomUUID() }), path = api + "/assistant/works/" + sent.work.work_id;
  const child = await untilSetup(async () => { const view = await home.web.get<AssistantWorkView>(path), tasks = view.sdk_subtasks, one = tasks && "children" in tasks ? tasks.children[0] : undefined; return view.work.state === "completed" && one?.state === "completed" ? one : undefined; }, "the sub-task done");
  const first = JSON.stringify(model.requests[0]), says = (id: string) => first.includes(JSON.stringify(RUN_PROMPTS.find(prompt => prompt.prompt_id === id)!.body).slice(1, -1));
  assert.deepEqual([says("children.shared"), says("children.no-folder")], [false, true]);
  await home.web.post(folders, { change: "set_default", input: { workspace_path: root, expected_revision: before.revision } });
  const went = await home.web.post<{ state: string }>(`${path}/subtasks/${encodeURIComponent(JSON.stringify([child.parent_run.run_id, child.subagent_id]))}`, { command: { kind: "continue", child_run: child.child_run, request_id: randomUUID(), text: "Shorter" } });
  assert.notEqual(went.state, "not-applied", JSON.stringify(went));
});

test("work a plugin handed over asks about each change and each check until a round there starts with the person's own words", { timeout: 90_000 }, async t => {
  const PLUGIN = "4bf2ba62-9fbf-4992-afb8-a439d8224336", home = await openTestHome(t), { project_id, reference } = await home.createProject("Cinema", [PLUGIN]), path = `/projects/${project_id}/api/assistant/works/`, { system } = await owner(home);
  const [own] = (await home.web.get<ProjectDirectories>(`/projects/${project_id}/api/project-settings/directories`)).directories;
  await home.web.post(`/projects/${project_id}/api/agent/checks?workspace=${own!.workspace_id}`, { save: { display_name: "Pages", when: "after-changes", pace: "batch", command: "true", files: [".html"] }, shared: false });
  await connectorAssistantModel(t, home.home, (_body, turn) => turn === 1 || turn === 3 ? { name: "write", input: { path: `${turn}.html`, text: "<h1>Cinema</h1>" } } : "Done.", home.withCatalog);
  const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id, audience: "plugin", principal: { kind: "human", entry: "workbench" }, delegated_by: PLUGIN, host_plugin: { plugin_id: PLUGIN },
    permissions: ["agent:run"], beforeEffect: async () => {}, assert_authority_current: () => {} } as unknown as ActionExecutionContext;
  const { work_id } = await hostedPlaceOf.get(home.home)!.start({ plugin_id: PLUGIN, request_id: randomUUID(), title: "Site", task: "Start the site", materials: [] }, reference, caller);
  const handed = await settledAt(home, path + work_id)(1), [review] = handed.reviews, folder = own!.canonical_path;
  assert.deepEqual([handed.work.state, handed.reviews.length, await readdir(folder)], ["waiting-review", 1, []], "the plugin's words change nothing by themselves");
  await home.web.post(`${path}${work_id}/reviews/${review!.review_id}`, { decision: "approve", version: review!.version });
  const check = await untilSetup(async () => (await home.web.get<AssistantWorkView>(path + work_id)).reviews.find(one => one.review_id !== review!.review_id), "the check asked about");
  assert.equal(system.agentHost.reviews.get(check.review_id)!.document.kind, "command");
  await home.web.post(`${path}${work_id}/reviews/${check.review_id}`, { decision: "approve", version: check.version });
  await settledAt(home, path + work_id)(1, "completed");
  await home.web.post(`/projects/${project_id}/api/assistant/send`, { work_id, text: "And the second page", request_id: randomUUID() });
  const theirs = await settledAt(home, path + work_id)(2);
  assert.deepEqual([theirs.work.state, theirs.reviews.length, (await readdir(folder)).sort()], ["completed", 0, ["1.html", "3.html"]]);
});

test("the round that sent a sub-task hears that the person stopped it in the workbench", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t), { project_id } = await home.createProject("Cinema"), api = `/projects/${project_id}/api`;
  let dispatched = false, asked = false, over = () => {};
  const held = new Promise<void>(resolve => { over = resolve; });
  t.after(() => over());
  const heard: string[] = [];
  await connectorAssistantModel(t, home.home, async body => {
    const raw = JSON.stringify(body);
    if (raw.includes("CHILD_TASK") && !raw.includes("Sub-tasks you can hand out")) { asked = true; await held; return "A sentence."; }
    heard.push(raw);
    if (dispatched) return "Done.";
    dispatched = true;
    return { name: "delegate-work", input: { subagent: { instruction: "CHILD_TASK: draft one sentence.", tools: [], idempotencyKey: "child-1" } } };
  }, home.withCatalog);
  const sent = await home.web.post<AssistantSendResult>(api + "/assistant/send", { text: "Have it drafted", request_id: randomUUID() }), path = api + "/assistant/works/" + sent.work.work_id;
  const child = await untilSetup(async () => { const tasks = (await home.web.get<AssistantWorkView>(path)).sdk_subtasks, one = tasks && "children" in tasks ? tasks.children[0] : undefined; return asked && one?.state === "running" ? one : undefined; }, "the sub-task at work");
  const stopped = await home.web.post<{ state: string }>(`${path}/subtasks/${encodeURIComponent(JSON.stringify([child.parent_run.run_id, child.subagent_id]))}`, { command: { kind: "stop", child_run: child.child_run, request_id: randomUUID() } });
  assert.equal(stopped.state, "applied", JSON.stringify(stopped));
  await settledAt(home, path)(1, "completed");
  const said = "The person themselves stopped the subtasks";
  // The round may have been over before the stop: then the next one hears of it.
  if (!heard.some(raw => raw.includes(said))) { await home.web.post(api + "/assistant/send", { work_id: sent.work.work_id, text: "What is left?", request_id: randomUUID() }); await settledAt(home, path)(2, "completed"); }
  assert.ok(heard.at(-1)!.includes(said));
});

test("a conversation that only waits for an answer does not hold the folder it could change; a change it asked for does", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t), { project_id } = await home.createProject("Cinema"), api = `/projects/${project_id}/api`, { adapter } = await owner(home);
  const [own] = (await home.web.get<ProjectDirectories>(api + "/project-settings/directories")).directories, idle = () => adapter.assertDirectoriesIdle!([own!.canonical_path]);
  await connectorAssistantModel(t, home.home, (_body, turn) => turn === 1 ? { name: "ask-user", input: { why: "Time", questions: [{ id: "when", type: "text", prompt: "When?" }] } }
    : turn === 2 ? { name: "write", input: { path: "AGENTS.md", text: "Keep it short." } } : "Done.", home.withCatalog);
  const send = async (text: string, state: string) => { const { work } = await home.web.post<AssistantSendResult>(api + "/assistant/send", { text, request_id: randomUUID() }); await settledAt(home, api + "/assistant/works/" + work.work_id)(1, state); };
  await send("Set up a review", "waiting-input");
  await idle();
  await send("Start the site", "waiting-review");
  await assert.rejects(idle(), { code: "agent.directory_busy", text_key: "workbench.prologue.error.folder-busy" });
});

test("the Assistant has no command of its own; a check the person has on for that folder runs after its changes without asking, and what it finds goes back to it", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t), { project_id } = await home.createProject("Cinema"), api = `/projects/${project_id}/api`, { system } = await owner(home);
  const [own] = (await home.web.get<ProjectDirectories>(api + "/project-settings/directories")).directories;
  await home.web.post(`${api}/agent/checks?workspace=${own!.workspace_id}`, { save: { display_name: "Seats", when: "after-changes", pace: "batch", command: "grep -q 48 seats.js || { echo 'still 40 seats' >&2; exit 1; }", files: [".js"] }, shared: false });
  const model = await connectorAssistantModel(t, home.home, (_body, turn) => turn === 1 ? { name: "write", input: { path: "seats.js", text: "const seats = 40;\n" } } : "Done.", home.withCatalog);
  const sent = await home.web.post<AssistantSendResult>(api + "/assistant/send", { text: "Start the script", request_id: randomUUID() }), path = api + "/assistant/works/" + sent.work.work_id;
  const done = await settledAt(home, path)(1, "completed");
  assert.deepEqual([done.reviews.length, system.agentHost.reviews.list(project_id, "approved").map(one => one.document.kind).sort(), done.rounds[0]!.checks?.amiss.map(one => one.name)], [0, ["command", "text-edit"], ["Seats"]], "both are on record, and neither was asked about");
  assert.equal((model.requests[0]!.tools as { name: string }[]).some(tool => tool.name === "run-command"), false);
  assert.match(JSON.stringify(model.requests.at(-1)!.messages), /still 40 seats/, "what did not pass went back to it");
});
