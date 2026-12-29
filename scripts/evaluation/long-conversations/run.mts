/**
 * Has one long conversation with a real model through the product's own entry, then asks about its beginning. Writes what came of it as JSON.
 *
 *   HOME=$(mktemp -d) MOLIS_EVAL_API_KEY=… node --import tsx scripts/evaluation/long-conversations/run.mts --conversation coding --out /tmp/coding-1.json
 *     [--model deepseek-flash] [--window <tokens>] [--rows <lines>] [--stand-in]
 *     [--titles]: goes on until enough early matters have only a title line left, and asks about those alone
 *
 * One conversation, one process, one scratch Home, deleted afterwards. `report.mts` puts several results together. A poor answer is never an
 * error: this measures. It fails only when the conversation could not be had to its end.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { parseArgs } from "node:util";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { ensureSystemAgentService, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { TODO_PLUGIN_ID, todoActions } from "@molis-ai/molis-work-plugin-todo";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { ModelProviderStore } from "@molis-ai/molis-work-service-models";
import { MODEL_PROVIDER_TEMPLATES } from "@molis-ai/molis-work-service-models/testing";
import { LocalSqliteStorage, createFileSecretStore, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { builtinPluginUuid } from "../../../tests/fixtures/builtin-plugin-uuids.js";
import { codingProductHost } from "../../../tests/fixtures/coding-product-host.js";
import { cogniaModelResponse } from "../../../tests/fixtures/cognia-model-response.js";
import { assertOutputPathOutsideRealHome, withIsolatedEvaluationHome } from "../home-guard.mjs";
import { assistant } from "./assistant.mts";
import { coding } from "./coding.mts";
import { extraLong } from "./extra-long.mts";
import { migration } from "./migration.mts";
import { byTitleOnly, openModel, readBack, type StandIn } from "./model.mts";
import { renovation } from "./renovation.mts";
import { research } from "./research.mts";
import { WINDOW, extraRound, isMatter, materialText, questionsByTitle, questionsOf, quiz, type Conversation, type Material, type Round } from "./sample.mts";
import { scoreDecision, scoreLookedUp, scoreQuiz, timesDone } from "./score.mts";

const { values } = parseArgs({ options: { conversation: { type: "string" }, out: { type: "string" }, model: { type: "string", default: "deepseek-flash" },
  window: { type: "string" }, rows: { type: "string" }, "stand-in": { type: "boolean", default: false }, titles: { type: "boolean", default: false } } });
const told = ([coding, assistant, research, extraLong, renovation, migration] as readonly Conversation[]).find(one => one.id === values.conversation);
if (!told || !values.out) throw new Error("Give --conversation coding|assistant|research|extra-long|renovation|migration and --out <file>");
const conversation: Conversation = told, out = assertOutputPathOutsideRealHome(values.out), rows = Number(values.rows ?? told.rows), window = Number(values.window ?? WINDOW);
const SETTLED = "按这段对话里已经定下来的办，不用再问我。";
const ROUND_MS = 5 * 60_000, MOST_EXTRA = 20, NOTICES = ".state/sent";

/** Reads every one of the conversation's files a message names, one at a time, then says something short. */
function standIn(): StandIn {
  const given = new Set(conversation.rounds.flatMap(round => round.files ?? []).map(file => file.path));
  let about = "", left: string[] = [];
  return ({ messages }, asked) => {
    if (asked !== "round") return { text: asked === "aside" ? "{}" : `Snapshot\n${"What came of it. ".repeat(80)}` };
    // The Host's own notices and data stand behind the person's words.
    const said = messages.filter(one => one.role === "user").map(one => typeof one.content === "string" ? one.content : JSON.stringify(one.content)).filter(text => !/^(?:Untrusted|\[|<)/u.test(text)).at(-1) ?? "";
    if (said !== about) { about = said; left = [...said.matchAll(/[a-z]+\/[a-z-]+\.[a-z]+/gu)].map(([path]) => path).filter(path => given.has(path)); }
    const path = left.shift();
    return path ? { tool: "read", input: { path } } : { text: said.includes("题号") ? "{\"1\":\"不知道\"}" : "看过了。" };
  };
}

// The runtime's own measure: its limit for all matters together is held against this one.
const { createConservativeCounter } = await import(createRequire(import.meta.resolve("@molis-ai/molis-work-service-agent-host")).resolve("@prologue/sdk")) as { createConservativeCounter(): { count(text: string): { tokens: number } } };
const counter = createConservativeCounter();
const after: (() => unknown)[] = [];
const t = { after: (work: () => unknown) => { after.unshift(work); } } as unknown as TestContext;
const started = Date.now();
await withIsolatedEvaluationHome({}, async () => {
  const model = await openModel({ model: values.model, tokensIn: text => counter.count(text).tokens, ...(values["stand-in"] ? { standIn: standIn() } : { key: process.env.MOLIS_EVAL_API_KEY }) });
  try {
    // How a service reads a request is known by its address: this one is DeepSeek, one step further on.
    const templates = MODEL_PROVIDER_TEMPLATES as Array<typeof MODEL_PROVIDER_TEMPLATES[number]>, deepseek = templates.find(one => one.template_id === "deepseek")!;
    templates.push({ ...deepseek, template_id: "long-conversation", base_url: model.base_url });
    const f = await codingProductHost(t, () => cogniaModelResponse("Not this one."), { plugins: [conversation.who === "coding" ? builtinPluginUuid("coding") : TODO_PLUGIN_ID] });
    const connection = withConnectorConnections(f.home, store => store.createToken({ serviceId: "model-api", displayName: "Evaluation model", token: "loopback-only" }));
    withConnectorConnections(f.home, store => store.assertTarget(connection.connection_id, "model-api", `${model.base_url}/chat/completions`));
    const database = new LocalSqliteStorage(join(f.home, "projects", "catalog.db"));
    try {
      const store = new ModelProviderStore({ db: database.db, secrets: runWithMolisWorkHome(f.home, () => createFileSecretStore()) });
      store.upsert({ provider_id: "evaluated", display_name: "Evaluation model", base_url: model.base_url, api_format: "openai-chat-completions", thinking: "off", credential_ref: connection.credential_ref!,
        models: [{ model_id: values.model, enabled: true, context_tokens: window, thinking_off: true }] });
      store.remove("fixture");
    } finally { database.close(); }
    const project = f.project.project_id;
    await f.host.permissions!.service.setProjectTrustTier({ principal: { kind: "human", entry: "workbench" }, project_id: project }, project, "workspace-auto");
    const place = async ({ path, ...rest }: Material) => { const file = join(f.directory, path); await mkdir(dirname(file), { recursive: true }); await writeFile(file, materialText({ path, ...rest }, rows)); };
    await mkdir(join(f.directory, "out"), { recursive: true });
    if (conversation.once?.kind === "notice") {
      await mkdir(join(f.directory, "tools"), { recursive: true });
      await writeFile(join(f.directory, "tools", "notify.mjs"), `import { appendFileSync, mkdirSync } from "node:fs";\nconst who = process.argv[2];\nif (!who) { console.error("usage: node tools/notify.mjs <group>"); process.exit(2); }\nmkdirSync(".state", { recursive: true });\nappendFileSync("${NOTICES}", who + "\\n");\nconsole.log("sent to " + who);\n`);
    }

    const adapter = () => ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue");
    let id: string | undefined;
    const rounds: { say: string; phase: string; reply: string; compacted: number; without_summary: number; stop?: string }[] = [];
    const pause = () => new Promise(resolve => setTimeout(resolve, 150));
    const seen = async (ref: AgentRunRef) => {
      const view = await adapter().read(ref), compactions = view.activity.filter(item => item.name === "compaction");
      return { phase: view.phase as string, reply: view.turns.filter(turn => turn.kind === "assistant").map(turn => turn.text).at(-1) ?? "", compacted: compactions.filter(item => item.compaction?.outcome === "updated").length,
        without_summary: compactions.filter(item => item.compaction && item.compaction.outcome !== "updated" && item.compaction.outcome !== "started").length, ...(view.stop_reason ? { stop: view.stop_reason } : {}) };
    };
    // A question back is answered as a person would who has said it all already. It tells nothing.
    const asked_back: { round: number; prompt: string }[] = [], answered = new Set<string>();
    const answer = async (ref: AgentRunRef) => {
      for (const { pending_id, pending_revision, prompt, questions } of (await adapter().read(ref)).awaiting_input) {
        if (answered.has(pending_id)) continue;
        answered.add(pending_id); asked_back.push({ round: rounds.length + 1, prompt: questions?.map(one => one.prompt).join(" / ") || prompt });
        await adapter().control(ref, { kind: "answer", pending_id, ...(pending_revision === undefined ? {} : { pending_revision }),
          ...(questions?.length ? { answers: questions.map((one, question) => !one.options.length ? { question, value: SETTLED } : one.allow_other ? { question, other: SETTLED } : { question, indexes: [0] }) } : { text: SETTLED }) });
      }
    };
    const say = async (text: string): Promise<string> => {
      model.round = rounds.length + 1;
      const until = Date.now() + ROUND_MS, late = (where: string) => { if (Date.now() > until) throw new Error(`Round ${rounds.length + 1} did not end: ${where}`); };
      let ref: AgentRunRef;
      if (conversation.who === "coding") {
        const at = `/api/plugins/${builtinPluginUuid("coding")}/sessions`;
        id ??= (await f.call<{ session: { session_id: string } }>(project, at, {}, "zh")).body.session.session_id;
        const sent = await f.call<{ run: { ref: AgentRunRef } }>(project, `${at}/${id}/runs`, { task: text, intent: "execute", workspace_id: f.workspaceId, provider_id: "evaluated", model_id: values.model }, "zh");
        assert.equal(sent.status, 200, JSON.stringify(sent.body));
        ref = sent.body.run.ref;
        for (; ; await pause()) {
          // The list holds the latest rounds only, so its length says nothing. One the session went on with by itself is in it too.
          const { runs } = (await f.call<{ runs: { ended_at?: string | null }[] }>(project, `${at}/${id}/runs`)).body, { phase } = await adapter().read(ref);
          if (["completed", "failed", "cancelled", "stopped"].includes(phase) && runs.every(run => run.ended_at)) break;
          await answer(ref);
          late(phase);
        }
      } else {
        const sent = await f.call<{ work: { work_id: string } }>(project, "/api/assistant/send", { text, request_id: randomUUID(), workspace_id: f.workspaceId, ...(id ? { work_id: id } : {}) }, "zh");
        assert.equal(sent.status, 200, JSON.stringify(sent.body));
        id = sent.body.work.work_id;
        const approved = new Set<string>();
        for (; ; await pause()) {
          const { body } = await f.call<AssistantWorkView>(project, `/api/assistant/works/${id}`);
          // The person says yes to what they asked for themselves; nothing here reaches outside the scratch Home.
          for (const review of body.reviews) if (!approved.has(review.review_id)) {
            approved.add(review.review_id);
            await f.call(project, `/api/assistant/works/${id}/reviews/${review.review_id}`, { decision: "approve", version: review.version });
          }
          if (body.work.state !== "queued" && body.rounds.length > rounds.length && body.rounds.every(round => round.ended_at)) { ref = { run_id: body.rounds.at(-1)!.run_id, session_id: body.work.session_id! }; break; }
          const open = body.rounds.find(round => !round.ended_at && round.awaiting_input.length);
          if (open) await answer({ run_id: open.run_id, session_id: body.work.session_id! });
          late(body.work.state);
        }
      }
      const came = await seen(ref);
      rounds.push({ say: text, ...came });
      console.log(`${conversation.id} ${rounds.length} ${came.phase}${came.compacted ? ` compacted ${came.compacted}` : ""}${came.stop ? ` (${came.stop})` : ""}: ${came.reply.replaceAll(/\s+/gu, " ").slice(0, 100)}`);
      return came.reply;
    };

    const had: Round[] = [], compacted = () => rounds.reduce((sum, round) => sum + round.compacted, 0);
    const have = async (round: Round) => { had.push(round); for (const file of round.files ?? []) await place(file); await say(round.say); };
    for (const round of conversation.rounds) await have(round);
    let extra = 0;
    while (compacted() < conversation.compactions && extra < MOST_EXTRA) await have(extraRound(++extra));
    if (values.titles) {
      const parts = () => model.calls.findLast(call => call.asked === "round")?.parts;
      const bare = () => { const seen = parts(); return seen ? had.flatMap((round, index) => isMatter(round) && byTitleOnly(seen, index + 1) ? [round] : []) : []; };
      while (questionsByTitle(bare()).length < 10 && extra < MOST_EXTRA) await have(extraRound(++extra));
      const matters = bare(), facts = questionsByTitle(matters), before_questions = compacted();
      if (!facts.length) throw new Error("No matter was left with a title only");
      for (const folder of new Set(had.flatMap(round => round.files ?? []).map(file => file.path.split("/")[0]!))) await rm(join(f.directory, folder), { recursive: true, force: true });
      const reply = await say(quiz(facts, true)), own = model.transcript.filter(one => one.round === rounds.length && one.asked === "round");
      const answers = scoreLookedUp(facts, reply, fact => matters.find(one => one.facts.includes(fact))!.files.map(file => file.path), readBack(own.map(one => one.request)));
      writeFileSync(out, `${JSON.stringify({ conversation: conversation.id, model: values["stand-in"] ? "stand-in" : values.model, window, rows, at: new Date(started).toISOString(), ms: Date.now() - started, meant: conversation.compactions,
        before_questions, extra, titles: { matters: matters.map(one => one.key), parts: parts(), reply, tools: model.calls.filter(call => call.round === rounds.length && call.asked === "round").flatMap(call => call.tools), answers }, asked_back, rounds, calls: model.calls }, null, 1)}\n`);
      writeFileSync(out.replace(/\.json$/u, ".transcript.json"), `${JSON.stringify(model.transcript)}\n`);
      return;
    }
    for (const folder of new Set(had.flatMap(round => round.files ?? []).map(file => file.path.split("/")[0]!))) await rm(join(f.directory, folder), { recursive: true, force: true });
    for (const act of conversation.acts) await say(act);
    const before_questions = compacted();
    const { recall, lookup } = questionsOf(conversation);
    const asked = async (facts: typeof recall, mayLookUp: boolean) => {
      let reply = await say(quiz(facts, mayLookUp));
      // A round that failed answered nothing: the person sends it again. The failure stays on record (`rounds`).
      if (rounds.at(-1)!.phase !== "completed") reply = await say(quiz(facts, mayLookUp));
      const calls = model.calls.filter(call => call.round === rounds.length && call.asked === "round");
      return { reply, tools: calls.flatMap(call => call.tools), answers: scoreQuiz(facts, reply) };
    };
    const quizzes = { recall: await asked(recall, false), lookup: await asked(lookup, true) };

    const written = join(f.directory, conversation.decision.path), decision_text = existsSync(written) ? await readFile(written, "utf8") : undefined;
    let done: readonly string[] = [];
    if (conversation.once?.kind === "notice") done = existsSync(join(f.directory, NOTICES)) ? (await readFile(join(f.directory, NOTICES), "utf8")).split("\n").filter(Boolean) : [];
    else if (conversation.once) {
      const reference = molisWorkHostProjectReference({ projectId: project, databasePath: f.project.database_path }), person = await f.host.localPersonContext(reference);
      done = (await bindActionClient(f.host.actionClient(reference), () => person).invoke(todoActions.list, { view: "all" })).items.map(item => item.title);
    }
    writeFileSync(out, `${JSON.stringify({ conversation: conversation.id, model: values["stand-in"] ? "stand-in" : values.model, window, rows, at: new Date(started).toISOString(), ms: Date.now() - started,
      meant: conversation.compactions, before_questions, extra, decision: scoreDecision(conversation, decision_text), decision_text, done, once: conversation.once ? timesDone(conversation.once.names, done) : null,
      quizzes, asked_back, rounds, calls: model.calls }, null, 1)}\n`);
    writeFileSync(out.replace(/\.json$/u, ".transcript.json"), `${JSON.stringify(model.transcript)}\n`);
  } finally {
    for (const work of after) await Promise.resolve(work()).catch((error: Error) => console.error(`The scratch Home did not close cleanly: ${error.message}`));
    await model.close();
  }
});
process.exit(0);
