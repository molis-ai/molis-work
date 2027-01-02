/**
 * What the Assistant waits for and the platform looks at itself (120-4). A file is looked at under the rules every other read of the Assistant's is held to: inside the
 * project's folders, through no link, and never where keys are kept, whether there is one or not. A look wakes nothing, and ends with what the conversation may know of.
 */
import assert from "node:assert/strict";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { StoredWork } from "@molis-ai/molis-work-service-assistant";
import { assistantServiceFor, existingPartitionPluginHost, runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
import { assistantWaitedThings } from "../apps/local-host/dist/assistant/assistant-waited-things.js";
import { type Call, conversation, type Reply, until } from "./fixtures/assistant-conversation.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { addProjectFolder, changeProjectDirectories, readProjectDirectories, setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { openTestHome } from "./fixtures/test-home.js";
import { toldNow } from "./fixtures/told-now.js";

async function folders(t: Parameters<typeof openTestHome>[0]) {
  const f = await openTestHome(t), project = await f.createProject("Reports", []), id = project.project_id, work = join(f.home, "work"), other = join(f.home, "other"), outside = join(f.home, "outside");
  for (const one of [work, other, outside]) await mkdir(one);
  const file = assistantWaitedThings(f.host).find(one => one.kind === "workspace_file")!, of = { scope: { project_id: id } } as unknown as StoredWork;
  return { f, id, work, other, outside, /** As a round names it. */ asked: (path: string, folder?: string) => file.stands(of, path, { asked: folder === undefined ? {} : { folder } }), /** By the id it was told by. */ again: (subject_id: string, to_read = false) => file.stands(of, subject_id, { to_read }),
    folder: async (path: string) => (await readProjectDirectories(f.web, id)).directories.find(one => one.canonical_path.endsWith(path))!.workspace_id };
}
const NO = { code: "actions.subject_unavailable" }, KEYS = { code: "actions.forbidden" };

test("S-workspace-credential-read C-03 120-4 whether a credential file is there is told to no wait, by its name or through a link, in a folder that is there and in one not made yet", async t => {
  const s = await folders(t);
  // The default location of a project is made as somebody writes there.
  await assert.rejects(s.asked(".env"), KEYS);
  assert.equal((await s.asked("out/report.txt"))?.absent, true);
  await setProjectDefaultFolder(s.f.web, s.id, s.work);
  await writeFile(join(s.work, ".env"), "KEY=1"); await mkdir(join(s.work, ".ssh")); await writeFile(join(s.work, ".ssh", "id_rsa"), "key");
  await symlink(join(s.work, ".env"), join(s.work, "notes.txt"));
  for (const path of [".env", ".env.production", ".ssh/id_rsa", ".ssh/id_ed25519"]) await assert.rejects(s.asked(path), KEYS, path);
  assert.equal(await s.asked("notes.txt"), undefined);
});

test("S-11 120-4 a file is waited for only inside the project's folders and through no link, and nothing is told of what is outside", async t => {
  const s = await folders(t);
  await setProjectDefaultFolder(s.f.web, s.id, s.work);
  await writeFile(join(s.outside, "secret.txt"), "x"); await symlink(s.outside, join(s.work, "link"));
  for (const path of ["link/secret.txt", "link/nothing.txt"]) assert.equal(await s.asked(path), undefined, path);
  for (const path of ["../outside/secret.txt", join(s.outside, "secret.txt"), "./report.txt", ""]) await assert.rejects(s.asked(path), NO, path);
  await assert.rejects(s.asked("another-folder:report.txt"), NO, "the id of a folder that is not here is no path");
  // What is no file, or lies under one, is not there.
  await writeFile(join(s.work, "a.txt"), "a"); await mkdir(join(s.work, "dir"));
  assert.deepEqual([(await s.asked("a.txt/b"))?.absent, await s.asked("dir")], [true, undefined]);
});

test("120-4 a path is one in the folder the round works in; the file is known by its folder from then on, also once that is no longer the project's", async t => {
  const s = await folders(t);
  await setProjectDefaultFolder(s.f.web, s.id, s.work); await addProjectFolder(s.f.web, s.id, s.other);
  const other = await s.folder("other"), there = (await s.asked("report.txt", other))!;
  assert.deepEqual([there.absent, there.subject.id], [true, `${other}:report.txt`]);
  await writeFile(join(s.work, "report.txt"), "wrong one");
  assert.equal((await s.again(there.subject.id))?.absent, true);
  await writeFile(join(s.other, "report.txt"), "here");
  const first = (await s.again(there.subject.id))!;
  assert.deepEqual([first.state, first.title], ["present", "report.txt"]);
  assert.ok(Date.parse(first.changed_at!) > Date.now() - 60_000);
  await writeFile(join(s.other, "report.txt"), "here, and longer");
  const second = (await s.again(there.subject.id))!;
  assert.notEqual(second.revision, first.revision);
  assert.match((await second.digest!())!, /^[0-9a-f]{64}$/u);
  await changeProjectDirectories(s.f.web, s.id, "remove", { workspace_id: other });
  await assert.rejects(s.again(there.subject.id), NO);
  await rm(s.work, { recursive: true });
  assert.equal(await s.again(`${await s.folder("work")}:report.txt`), undefined, "a folder that is not there now tells nothing");
});

const TODO = builtinPluginUuid("todo"), PAGES = builtinPluginUuid("pages");
const watch = (input: object): Call => ({ name: "change-reversible", input: { capability_id: "assistant.waits.watch", provider_id: "system.assistant.rules", input } });
const waits = (reason: string) => (said: string): Call => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.change-arrived", params: { change_id: [...said.matchAll(/change_id\\*":\s*\\*"([\w-]+)/gu)].at(-1)![1] } }], onFailure: "continue", reason } });
/** A conversation that waits for something no model has to judge. */
async function world(t: Parameters<typeof conversation>[0], script: Reply[]) {
  const c = await conversation(t, script, undefined, { plugins: [TODO, PAGES], judge: () => assert.fail("where it stands needs no model") });
  return { ...c, ...assistantServiceFor({ localHost: c.f.host, homeDirectory: c.f.home } as never), /** As if it had been quiet for two minutes. */ quiet: () => runningPartitionPlatformServices(c.f.home)!.timer.fire(new Date(Date.now() + 120_000)) };
}

test("120-4 a file in the project's own default location is looked at also once another folder is the default", async t => {
  const s = await folders(t), there = (await s.asked("report.txt"))!, own = (await readProjectDirectories(s.f.web, s.id)).directories.find(one => one.default)!.canonical_path;
  await setProjectDefaultFolder(s.f.web, s.id, s.work);
  assert.equal((await s.again(there.subject.id))?.absent, true);
  await mkdir(own, { recursive: true }); await writeFile(join(own, "report.txt"), "here");
  assert.equal((await s.again(there.subject.id))?.state, "present");
  // It is no folder of the project any more: what is in it can be read by nobody here, and no other wait begins there.
  await assert.rejects(s.again(there.subject.id, true), NO);
  await assert.rejects(s.asked(there.subject.id), NO);
});

test("S-27 C-09 120-4 a file is out of reach once the person refuses its folder, and not while a team that is not reached for the moment refuses everything", async t => {
  const s = await folders(t), { host } = s.f;
  await setProjectDefaultFolder(s.f.web, s.id, s.work); await writeFile(join(s.work, "report.txt"), "here");
  const id = (await s.asked("report.txt"))!.subject.id, workspace = await s.folder("work"), of = { scope: { project_id: s.id } } as unknown as StoredWork;
  const unreached = assistantWaitedThings({ ...host, permissions: host.permissions, sessions: undefined, assistantFileAccess: (project: string) => ({ ...host.assistantFileAccess(project), authorizePath: () => { throw new ActionError("actions.forbidden", "No", { text_key: "common.error.forbidden", details: { floor: "explicit_deny" } }); } }) } as never)[0]!;
  await assert.rejects(unreached.stands(of, id), { code: "actions.service_unavailable" });
  await assert.rejects(unreached.stands(of, "report.txt", { asked: {} }), KEYS, "a round that asks is told no");
  host.permissions!.service.applySync({ principal: { kind: "human", entry: "workbench" }, project_id: null } as never, [{ kind: "answer", input: { scope: { kind: "partition", partitionId: s.id }, subjectKey: "assistant", capability: capability.dirRead(workspace), answer: "deny" } }]);
  await assert.rejects(s.again(id), KEYS);
  await assert.rejects(unreached.stands(of, id), KEYS);
});

test("S-27 C-09 120-4 a session the project's AI may no longer read ends the wait: the person is told, and the conversation does not go on from it", { timeout: 240_000 }, async t => {
  const session = "codex:one", c = await world(t, [watch({ waits_for: "那边有了新进展", kind: "external_session", id: session }), waits("Codex 那边"), "等着。"]);
  const { follows } = c.f.host.sessions!.service, known = follows.stands.bind(follows), { service, store } = c;
  let readable = true;
  t.mock.method(follows, "stands", async (session_key: string, project_id: string) => readable ? { total: 4, stopped: true, title: "修登录" } : await known(session_key, project_id));
  await c.say("Codex 那边有新进展就告诉我。");
  await c.stands(1, "waiting");
  readable = false;
  await service.changeWaits.lookAfter();
  await until("the wait to be over", async () => (await c.waits()).length === 0, c.look);
  assert.deepEqual(toldNow(store.notices).flatMap(({ text }) => "key" in text ? [text.key] : []), ["workbench.assistant-notice.waited-out-of-reach"]);
  assert.equal((await c.read()).rounds.length, 1);
});

test("S-partition-wake-scope 120-4 while a file is waited for the platform looks at it and nothing else: the project stays closed and no plugin is started", { timeout: 240_000 }, async t => {
  const c = await world(t, [watch({ waits_for: "导出的报表", kind: "workspace_file", id: "out/report.txt", states: ["present"] }), waits("导出的报表"), "等着。", "报表到了。"]), { f, project, service: { changeWaits } } = c;
  await c.say("报表导出来了就告诉我。");
  await c.stands(1, "waiting");
  const plugins = existingPartitionPluginHost(f.home)!;
  await f.host.closeProject(project.reference);
  await plugins.stopPlugin(undefined);
  const awake = () => [f.host.projects().some(one => one.project_id === project.project_id && one.state === "ready"), [TODO, PAGES].some(id => plugins.platform(id, project.project_id) !== undefined)];
  await changeWaits.lookAfter();
  assert.deepEqual(awake(), [false, false]);
  await c.arrives("out/report.txt", "报表");
  await changeWaits.lookAfter();
  assert.deepEqual(awake(), [false, false]);
  await c.quiet();
  await c.stands(2, "completed");
});
