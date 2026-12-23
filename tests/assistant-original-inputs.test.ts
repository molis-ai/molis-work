import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ProjectDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { randomUUID } from "node:crypto";
import { MolisWorkLocalHost, assistantServiceFor, ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_INSTALL_ID, type AssistantFolder, type AssistantHandoffPreview, type AssistantSendResult, type AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { testProjectReference, openTestHome, serveTestHost } from "./fixtures/test-home.js";
import { connectorAssistantModel, toolField, untilSetup } from "./fixtures/connector-assistant-model.js";

async function owner(home: Awaited<ReturnType<typeof openTestHome>>) {
  const system = ensureSystemAgentService(home.host, home.home); await system.ready;
  const assistant = assistantServiceFor({ localHost: home.host, homeDirectory: home.home, projectReference: testProjectReference(home.host, home.home), agentHost: system.agentHost, agentReady: () => system.ready,
    projectTitle: async () => null, pages: async () => ["home"] });
  return { ...assistant, system, adapter: system.agentHost.adapter("prologue") };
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
    if (turn === 1) return { name: "remember", input: { text, said: text, scope: "personal" } };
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

test("one-round folder writes require approval, read-only refuses the change and a later send is back in the default folder", { timeout: 90_000 }, async t => {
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
  const first = await settled(), review = first.reviews[0];
  assert.equal(first.rounds[0]?.folder?.access, "read_write");
  assert.ok(review, JSON.stringify(first.rounds.at(-1)?.activity));
  assert.equal(await readFile(file, "utf8"), "Saturday");
  const tools = (index: number) => (model.requests[index]!.tools as Array<{ name: string }>).map(tool => tool.name);
  assert.ok(tools(0).includes("write") && tools(0).includes("edit") && !tools(0).includes("run-command"));
  await home.web.post(path + "/reviews/" + review.review_id, { decision: "approve", version: review.version });
  assert.equal((await settled()).work.state, "completed");
  assert.equal(await readFile(file, "utf8"), "Sunday");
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
  const own = linked.directories.find(row => row.default)!, [again] = later.reviews;
  assert.deepEqual(later.rounds.at(-1)?.folder, { workspace_id: own.workspace_id, name: own.display_name, access: "read_write", default: true });
  assert.deepEqual(tools(6).filter(name => ["read", "list", "search", "write", "edit", "run-command"].includes(name)).sort(), ["edit", "list", "read", "search", "write"]);
  await home.web.post(path + "/reviews/" + again!.review_id, { decision: "approve", version: again!.version });
  assert.equal((await settled()).work.state, "completed");
  assert.deepEqual([await readFile(file, "utf8"), await readFile(join(own.canonical_path, "programme.txt"), "utf8")], ["Sunday", "Monday"], "the folder chosen for one round is not the next one's");
});

test("a round the person starts without naming a folder works in the project's default one, made then, and each change waits for them", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t), { project_id } = await home.createProject("Cinema"), api = `/projects/${project_id}/api`;
  const [own] = (await home.web.get<ProjectDirectories>(api + "/project-settings/directories")).directories;
  assert.deepEqual([own!.default, own!.state, existsSync(own!.canonical_path)], [true, "not_created", false]);
  const offered = await home.web.get<AssistantFolder[]>(api + "/assistant/folders");
  assert.deepEqual(offered, [{ workspace_id: own!.workspace_id, name: own!.display_name, access: "read_write" }]);
  assert.equal(existsSync(own!.canonical_path), false, "looking makes nothing");
  const model = await connectorAssistantModel(t, home.home, (_body, turn) => turn === 1 ? { name: "write", input: { path: "index.html", text: "<h1>Cinema</h1>" } } : "Done.", home.withCatalog);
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
  assert.deepEqual(await readdir(own!.canonical_path), [], "the folder is there for the round, and nothing is written before the person agrees");
  await home.web.post(path + "/reviews/" + review.review_id, { decision: "approve", version: review.version });
  assert.equal((await settled()).work.state, "completed");
  assert.equal(await readFile(join(own!.canonical_path, "index.html"), "utf8"), "<h1>Cinema</h1>");
});

test("what is due or handed over in a new project or the personal space is done in its default folder; a schedule only reads there", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t), project = await home.createProject("Cinema"), { service } = await owner(home);
  const model = await connectorAssistantModel(t, home.home, () => "Done.", home.withCatalog), PLUGIN = "4bf2ba62-9fbf-4992-afb8-a439d8224336";
  const { defaultFolder } = service["ports"], files = ["read", "list", "search", "write", "edit", "run-command"];
  const personal = await testProjectReference(home.host, home.home)(PERSONAL_SPACE_PROJECT_ID);
  for (const reference of [project.reference, personal]) {
    const { project_id } = reference, caller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id, audience: "plugin", principal: { kind: "human", entry: "workbench" }, delegated_by: PLUGIN, host_plugin: { plugin_id: PLUGIN },
      permissions: ["agent:run"], beforeEffect: async () => {}, assert_authority_current: () => {} } as unknown as ActionExecutionContext;
    const [folder] = await home.withCatalog({ homeDirectory: home.home }, catalog => catalog.projectDirectories(project_id).directories);
    assert.deepEqual([folder!.state, defaultFolder!(project_id)?.folder.workspace_id, existsSync(folder!.canonical_path)], ["not_created", folder!.workspace_id, false], "holding it makes nothing");
    for (const [works, tools] of [[service.scheduled, ["list", "read", "search"]], [service.handed, ["edit", "list", "read", "search", "write"]]] as const) {
      const from = model.requests.length;
      const { work_id } = await works.run({ request_id: randomUUID(), title: "Programme", text: "List the programme" }, reference, caller, defaultFolder!);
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
  await connectorAssistantModel(t, home.home, (_body, turn) => turn === 1 ? { name: "write", input: { path: "index.html", text: "<h1>Cinema</h1>" } } : "Done.", home.withCatalog);
  const sent = await home.web.post<AssistantSendResult>(api + "/assistant/send", { text: "Start the site", request_id: randomUUID() }), path = api + "/assistant/works/" + sent.work.work_id;
  const settled = (at: string) => untilSetup(async () => { const view = await home.web.get<AssistantWorkView>(at); return view.work.state === "running" ? undefined : view; }, "round settled");
  const [review] = (await settled(path)).reviews;
  await home.web.post(folders, { change: "set_default", input: { workspace_path: root, expected_revision: before.revision } });
  await home.web.post(path + "/reviews/" + review!.review_id, { decision: "approve", version: review!.version });
  assert.equal((await settled(path)).work.state, "completed");
  assert.deepEqual([await readdir(before.directories[0]!.canonical_path), await readdir(root)], [["index.html"], []], "what was started there goes on there");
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
