import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { QUESTION_CARD_TYPES, createHostSessionsPorts } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import type { AgentSessionRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { SessionsService } from "@molis-ai/molis-work-service-sessions";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { createHostSessionAsksPort } from "../apps/local-host/dist/session-asks.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { codingPrompts, registeredCodingPrompts } from "./fixtures/shipped-prompts.js";
import { reviewDecisionStorage } from "./fixtures/review-decision-storage.js";
import { writeSessionTools } from "./fixtures/session-tools.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const PERSON: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8", OTHER = "11111111-1111-4111-8111-111111111111", SECRET = ["ghp", "a1B2".repeat(9)].join("_");
const owner = (project_id: string, plugin_id = CODING) => ({ project_id, plugin_id, install_id: "i", actor_id: LOCAL_PERSON_ACTOR_ID });

/** A Claude Code session in project `web`, and the Agent runtime with its boards. The tool and the model are stand-ins. */
async function setup(t: TestContext) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "molis-session-follow-")));
  const user = path.join(root, "user"), bin = path.join(root, "bin"), folder = path.join(root, "web"), id = randomUUID();
  for (const dir of [path.join(root, "home"), path.join(user, ".claude/projects/p"), bin, folder]) await mkdir(dir, { recursive: true });
  await writeSessionTools(bin);
  await writeFile(path.join(user, ".claude/projects/p", `${id}.jsonl`), `${JSON.stringify({ type: "user", uuid: randomUUID(), sessionId: id, cwd: folder, timestamp: "2026-12-21T06:00:00Z",
    message: { role: "user", content: `Fix the signup button ${SECRET}` } })}\n`);
  const sent: string[] = [];
  let reads = 0;
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body = String(init.body);
    sent.push(body);
    const project = reads-- > 0 && /Project board: (\S+)/u.exec(body)?.[1];
    return cogniaScriptedResponse(project ? { name: "board-read", input: { board: project } } : undefined, "Done.");
  });
  const runtime = async () => {
    const adapter = await createPrologueNodeAdapter({
      budgets: DEFAULT_ASSISTANT_BUDGETS, permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "60b14a55-d147-43c6-bb07-01a4e6ae4aaf", appVersion: "1.0.0" },
      storageRoot: path.join(root, "runtime"), questionTypes: QUESTION_CARD_TYPES, reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
      modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only",
    });
    const hostOf = async (plugin: string) => {
      const prompts = path.join(root, "prompts", plugin);
      await mkdir(prompts, { recursive: true });
      const host = new AgentHost({ prompts: await registeredCodingPrompts(prompts, plugin), permissions: testPermissionService() });
      host.register(adapter);
      return host;
    };
    return { adapter, hosts: new Map([[CODING, await hostOf(CODING)], [OTHER, await hostOf(OTHER)]]) };
  };
  let now = await runtime();
  const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store });
  const service = new SessionsService(path.join(root, "home"), {
    ...createHostSessionsPorts(path.join(root, "home"), () => undefined, () => {}, { homeRoot: user, env: { PATH: bin, HOME: user } }),
    projects: { read: async op => op({ projects: [{ project_id: "web", display_name: "Riverside" }, { project_id: "other", display_name: "Other" }], directories: [], bindings: [] }) },
    board: { ready: async () => now.adapter.conversationBoard!.followed, plugins: async () => [CODING] },
    asks: createHostSessionAsksPort(() => ({ ready: Promise.resolve(), agentHost: { reviews: queue } }) as never),
  });
  const commands = async () => (await readFile(path.join(user, "commands"), "utf8").catch(() => "")).split("\n").filter(Boolean);
  t.after(async () => {
    service.close();
    for (const pid of await commands()) try { process.kill(Number(pid), "SIGKILL"); } catch { /* already gone */ }
    await now.adapter.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const allow = (allowed: boolean) => service.scopeSet({ sources: [{ entry_id: "claude-code", allowed, directories: { mode: "all" } }] }, PERSON);
  await allow(true);
  await service.waitForDiscoveryIdle();
  const session_key = (await service.list({ view: "all" }, PERSON)).sessions[0]!.session_key;
  const file = (project_id: string) => service.attributionSet({ session_key, decision: { kind: "project", project_id } }, PERSON);
  const round = async (session: AgentSessionRef, by: ReturnType<typeof owner>, task: string) => {
    const { ref } = await now.hosts.get(by.plugin_id)!.start("prologue", { ...by, session, directory: { canonical_path: folder, realpath_verified: true }, role_id: "builder", task },
      { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [folder] });
    await wait(async () => (await now.adapter.read(ref)).phase === "completed");
  };
  /** A conversation someone has worked in. */
  const conversation = async (title: string, by = owner("web")) => {
    const session = await now.adapter.createSession({ ...by, title });
    await round(session, by, title);
    return session;
  };
  const tasks = async (session: AgentSessionRef) => (await now.adapter.conversationBoard!.read(session)).tasks;
  return {
    queue,
    service, session_key, allow, file, conversation, tasks, sent, round,
    adapter: () => now.adapter,
    follow: (follow = true) => service.pins.set({ session_key, shown: follow }, PERSON),
    where: () => service.pins.read({ session_key }, PERSON),
    state: async (session: AgentSessionRef, state: string) => { await wait(async () => (await tasks(session))[0]?.state === state); },
    say: (text: string) => service.control.send({ session_key, message_id: randomUUID(), text }, PERSON),
    /** What a model finds on the project's board. */
    async projectBoard(session: AgentSessionRef) {
      sent.length = 0;
      reads = 1;
      await round(session, owner("web"), "Look at the project's board");
      const answered = sent.map(body => (JSON.parse(body) as { messages?: Array<{ content: unknown }> }).messages?.at(-1)?.content).filter(Array.isArray).flat() as Array<{ type?: string }>;
      return JSON.stringify(answered.filter(block => block.type === "tool_result"));
    },
    async restart() { service.pins.disconnect(); await now.adapter.close(); now = await runtime(); await service.pins.connect(); },
  };
}

const wait = async (check: () => Promise<boolean>) => {
  for (const end = Date.now() + 20_000; !await check();) { if (Date.now() > end) throw new Error("timed out"); await new Promise(resolve => setTimeout(resolve, 25)); }
};

test("a followed session is one task on the project's latest conversation: it says where the session stands, and is nobody's to take up", { timeout: 60_000 }, async t => {
  const s = await setup(t);
  assert.deepEqual(await s.where(), { session_key: s.session_key, on: null, offered: null, handed_by: null }, "in no project, there is nowhere to put it");
  await s.file("web");
  await s.conversation("Someone else's", owner("web", OTHER));
  await assert.rejects(s.follow(), { code: "sessions.board_unavailable" }, "a plugin that carries no work has no board for it");
  const first = await s.conversation("Signup page"), second = await s.conversation("Entry details");
  await s.conversation("Elsewhere", owner("other"));
  assert.deepEqual((await s.where()).offered, { title: "Entry details" });
  await s.round(first, owner("web"), "Again");
  assert.deepEqual((await s.follow()).on, { title: "Signup page" }, "the one last worked in, not the one last made");

  const [task, ...more] = await s.tasks(first);
  assert.deepEqual(more, []);
  assert.equal((await s.tasks(second)).length, 0);
  assert.deepEqual(task!.holder, { kind: "external", entry_id: "claude-code", session_key: s.session_key, tool: "Claude Code", new_count: 0, open: { surface: "sessions", id: s.session_key } }, "the task names the tool and leads back to the session; nobody follows the project, so nothing is new");
  assert.ok(task!.title.startsWith("Fix the signup button") && !task!.title.includes(SECRET), "its title carries no secret");
  await s.state(first, "held");
  assert.deepEqual((await s.adapter().projectBoard!.read("web")).items.find(item => item.session_id === first.session_id)?.state, "idle", "a session that goes on by itself leaves nothing for the person there");

  // The model reads it as data that is not its own, and its round ends without waiting for it.
  s.sent.length = 0;
  await s.round(first, owner("web"), "What is left?");
  const given = s.sent.map(body => body.replaceAll("\\", "")).find(body => body.includes('"holder":"external"'));
  assert.ok(given?.includes("A task held by external"));
  assert.ok(!s.sent.some(body => body.includes(SECRET)));

  // Its own cell on the project's board says it there. Whoever waits for the conversation does not wait for it.
  assert.match(await s.projectBoard(second), /Fix the signup button/u);
  await assert.rejects(s.adapter().projectBoard!.queue("web", { session: second, directory: "/", task: "After that one", after: first.session_id }, LOCAL_PERSON_ACTOR_ID), { code: "agent.collaboration_conflict" });

  await s.say("ask");
  await s.state(first, "waiting");
  assert.equal((await s.adapter().projectBoard!.read("web")).items.find(item => item.session_id === first.session_id)?.state, "waiting-person");
  const [asked] = s.queue.list("web", "pending");
  await s.queue.respond({ review_id: asked!.review_id, version: asked!.reference.version, decision: "approve", actor_id: LOCAL_PERSON_ACTOR_ID });
  await s.state(first, "held");
  await s.say("slow");
  await s.state(first, "running");
  await s.service.control.stop({ session_key: s.session_key }, PERSON);
  await s.state(first, "held");

  assert.deepEqual(await s.follow(), await s.where(), "followed twice is followed once");
  assert.equal((await s.tasks(first)).length, 1);
  assert.equal((await s.follow(false)).on, null);
  assert.deepEqual(await s.tasks(first), []);
  assert.doesNotMatch(await s.projectBoard(second), /Fix the signup button/u);
  await s.say("slow");
  assert.deepEqual(await s.tasks(first), [], "a session not followed is reported nowhere");
  await s.round(first, owner("web"), "Once more");
  assert.deepEqual((await s.follow()).on, { title: "Signup page" });
  await s.state(first, "running");
});

test("what is followed outlives a restart, and ends with the reading permission, another project or the conversation", { timeout: 60_000 }, async t => {
  const s = await setup(t);
  await s.file("web");
  const talk = await s.conversation("Signup page");
  await s.follow();
  await s.say("slow");
  await s.state(talk, "running");
  await s.restart();
  assert.deepEqual((await s.where()).on, { title: "Signup page" });
  await s.state(talk, "running");

  await s.allow(false);
  assert.deepEqual(await s.tasks(talk), [], "closed to reading, it is off the board when the person is told it is closed");
  await s.allow(true);
  await s.service.waitForDiscoveryIdle();
  assert.equal((await s.where()).on, null, "opened again, it is not followed by itself");

  await s.follow();
  await s.file("other");
  assert.deepEqual(await s.tasks(talk), [], "moved to another project, it leaves this one's board");
  await s.file("web");

  await s.follow();
  await s.adapter().sessionLifecycle!.end!(talk);
  assert.equal((await s.where()).on, null, "it ended with the conversation");
  await s.say("ask").catch(() => undefined);
  assert.deepEqual(await s.tasks(talk), [], "and news of the session does not bring it back");
});
