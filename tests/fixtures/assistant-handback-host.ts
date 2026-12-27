import { roundEvent } from "./round-parts.js";
import { declaredPrompts } from "./agent-prompts.js";
import { personalSpace } from "./assistant-partition.js";
// The Host of tests/assistant-delegation-handback.test.ts's restart case: a work hands one part out and ends its round;
// once that is over, the part's round answers, and this process is killed at the first task-graph write after it — so
// the part's step end is not on disk, the way a Host that stops between a round's end and its step's end leaves it.

// The Assistant words every round's materials in the language it runs in (`format.date`): the process needs the
// Host's text context installed, as a running Host has it.
installHostUiText();
import { join } from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { AssistantService, AssistantStore, LocalHost, assistantRoundActions } from "@molis-ai/molis-work-app-local-host/testing";
import { reply } from "./fixture-replies.js";
import { sameProjectBoards } from "./board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { persistedTestPermissions, withTestPermissions } from "./test-permissions.js";

const [home, database] = process.argv.slice(2);
if (!home || !database || !process.send) throw new Error("Expected a Home, a database and IPC");
const send = (message: object) => process.send!(message);

let dying = false;
const run = StatementSync.prototype.run;
// The SDK keeps every record as a row of its own SQLite store (kind, id, envelope): the graph's next row is the one lost.
StatementSync.prototype.run = function (this: StatementSync, ...args: unknown[]) {
  if (dying && typeof args[0] === "string" && args[0].endsWith("~taskboards")) process.kill(process.pid, "SIGKILL");
  return Reflect.apply(run, this, args) as ReturnType<StatementSync["run"]>;
};

const parentDone = Promise.withResolvers<void>();
let parentStep = 0;
const parentScript = [() => reply({ name: "delegate-work", input: { title: "开头", brief: "起草「开头」。", acceptance: "一段话" } }), () => reply(undefined, "已交给子任务，做完我再汇总。")];
const modelEndpoint = await loopbackModel({ after() {} }, async (_url: unknown, init?: RequestInit) => {
  const said = JSON.stringify(JSON.parse(typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body as Uint8Array)).messages);
  if (roundEvent(said)?.source !== "delegation") return (parentScript[parentStep++] ?? (() => reply(undefined, "不该有这一轮。")))();
  await parentDone.promise;
  dying = true;
  return reply(undefined, "「开头」的草稿：三句话。");
});

const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
const db = new DatabaseSync(database);
const queue = new AgentReviewQueue({ permissions: persistedTestPermissions(db) }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "08cc60c4-83a1-4a7e-86f1-3f8418845fc1", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
  modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
host.register(adapter);
const store = new AssistantStore(db);
const service: AssistantService = new AssistantService(store, { personalSpace, host: async () => host,
  authority: async work => assistantRoundActions(local, work, () => new Set(), undefined, undefined, service.delegation(work)), projectTitle: async () => "项目" }, "web-user");
const sent = await service.send({ text: "把开头分给子任务起草，做完汇总", request_id: "req-handback-restart" }, { project_ref: { project_id: "board", storage_key: "memory:project" } });
// The work's round is over once its root waits (the SDK has closed the round's attempt on it): no graph write is left of it.
const rootWaits = async () => (await adapter.collaboration!.boards!.read(store.get("web-user", sent.work.work_id).taskboard_id!)).find(node => node.node_id === "work")?.state === "waiting";
for (let i = 0; i < 600 && ((await service.read(sent.work.work_id)).work.state !== "completed" || !await rootWaits()); i++) await new Promise(resolve => setTimeout(resolve, 20));
send({ parent: sent.work.work_id });
parentDone.resolve();
// Killed by now; a part's round that wrote no graph would leave this process to say so.
setTimeout(() => { send({ survived: true }); process.exit(3); }, 30_000);
