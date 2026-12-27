/**
 * The sample as an outside author ships it: packed, installed from the package and run in the ExtensionHost, with only the model's replies written
 * here. It declares a role, a Skill, an action every AI finds and that it takes work, and writes nothing that runs, keeps or resumes any of it
 * (docs/platform/PLUGIN-DEVELOPMENT.md, "Your plugin and AI").
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginAgentWork } from "@molis-ai/molis-work-contracts/platform/plugin";
import { openWaits } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentReviewRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { packPluginProject } from "@molis-ai/molis-work-plugin-cli";
import { finishSteps } from "./fixtures/board-report.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { sandboxTimeout } from "./fixtures/installed-package-host.js";
import { systemTextOf } from "./fixtures/prompt-body.js";
import { recordingTextModel, type ModelWire } from "./fixtures/recording-text-model.js";
import { createPackageProject, openTestHome, testProjectReference } from "./fixtures/test-home.js";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { agentWorkRows } from "../apps/local-host/dist/agent-works-store.js";

const SAMPLE = "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9", HELPER = `plugin:${SAMPLE}/helper`, action = (name: string) => `com.example.notes.${name}`;
type Call = { name: string; input: object };
type Reply = (said: string, body: ModelWire) => string | Call;
const write = (title: string): Call => ({ name: "change-capability", input: { capability_id: action("notes.write"), provider_id: SAMPLE, input: { title } } });
const timeout = { ...sandboxTimeout, timeout: 180_000 };

/** A project with the packed sample. `script`: what the rounds of the sample's helper, and those of the Assistant, answer their model calls with. */
async function world(t: TestContext, script: { helper?: Reply[] | Reply; assistant?: Reply[] }) {
  const problems: unknown[] = [], seen: Record<"helper" | "assistant", string[]> = { helper: [], assistant: [] };
  const h = await openTestHome(t, { host: { completeText: undefined } });
  await recordingTextModel(t, h.home, body => {
    if (!(body.tools as unknown[] | undefined)?.length) return "Title";
    const who = systemTextOf(body as never).includes("You keep the person's notes.") ? "helper" : "assistant", said = JSON.stringify(body.messages);
    seen[who].push(said);
    let next: string | Call = "Done.";
    const replies = script[who];
    try { next = (typeof replies === "function" ? replies : replies?.shift())?.(said, body) ?? "Done."; } catch (error) { problems.push(error); }
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  }, h.withCatalog);
  const system = ensureSystemAgentService(h.host, h.home); await system.ready;
  const project = await createPackageProject(h, "Packed notes"), base = `/projects/${project.project_id}/api`;
  const bundle = await packPluginProject(fileURLToPath(new URL("../examples/plugin-sample/", import.meta.url)), join(h.home, "sample.bundle.json"));
  await project.install(bundle);
  const reference = await testProjectReference(h.host, h.home)(project.project_id), client = h.host.actionClient(reference);
  const adapter = system.agentHost.adapter("prologue"), { reviews } = system.agentHost;
  // The person anew each time: what they may do is read as it is now.
  const call = async <O>(name: string, input: unknown) => { const person = await h.host.localPersonContext(reference); return client.invoke({ ...person, permissions: [...person.permissions, "agent:run", "storage:private"] }, { capability_id: action(name), provider_id: SAMPLE }, input) as Promise<O>; };
  const until = async <T>(what: string, read: () => T | Promise<T>): Promise<NonNullable<T>> => {
    for (const end = Date.now() + 30_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 25))) {
      if (problems.length) throw problems.shift();
      const value = await read();
      if (value) return value as NonNullable<T>;
    }
    throw new Error(`Never came: ${what} ${JSON.stringify(Object.values(seen).map(all => all.at(-1)?.slice(-700)))}`);
  };
  const read = (id: string) => call<PluginAgentWork>("helper.read", { id });
  return { ...h, seen, project, bundle, base, call, until, read, adapter, reviews, agentHost: system.agentHost,
    /** The person's yes to the one card there is, which says `what` is to be done. */
    approve: async (what: string) => {
      const [card] = await until(`a card for ${what}`, () => { const all = reviews.list(project.project_id, "pending"); return all.length ? all : undefined; });
      assert.match(JSON.stringify(card!.document), new RegExp(what, "u"));
      await reviews.respond({ review_id: card!.review_id, version: card!.reference.version, actor_id: LOCAL_PERSON_ACTOR_ID, decision: "approve" });
    },
    ask: async (request: string, request_id = request) => (await call<{ id: string }>("helper.run", { request_id, request })).id,
    notes: async () => (await call<{ items: { title: string }[] }>("notes.list", {})).items.map(note => note.title),
    stands: (id: string, state: PluginAgentWork["state"]) => until(`the work to be ${state}`, async () => { const at = await read(id); return at.state === state ? at : undefined; }),
    session: (session_id: string) => adapter.readSession({ runtime_id: "prologue", session_id }),
    told: () => (withPersonNotices(h.home, false, ({ all }) => all.current()) ?? []).filter(row => row.content.by === SAMPLE).map(row => ({ key: row.key.split(":")[3], open: row.content.open?.id })),
    /** The sample's own conversations, as its page lists them. */
    list: async () => (await adapter.sessionsOf!({ project_id: project.project_id, plugin_id: SAMPLE, install_id: (await project.overview()).find(one => one.plugin_id === SAMPLE)!.install_id, actor_id: LOCAL_PERSON_ACTOR_ID } as never)).sessions };
}

test("the packed sample's own button has its helper work until its own check finds the note, asks the person on the way, and reads and stops the work by its id", timeout, async t => {
  const w = await world(t, { helper: [() => "It is written already.", () => ({ name: "ask-user", input: { purpose: "person", why: "Friday of which week?" } }), said => { assert.match(said, /This week\./u); return write("Hand in the form by Friday"); }, () => "It says to hand in the form by Friday.",
    () => ({ name: "ask-user", input: { purpose: "person", why: "Which form?" } })] });
  // One that was there before says nothing of what is asked for now.
  await w.call("notes.create", {});
  const id = await w.ask("Note that the form is due on Friday"), asking = await w.stands(id, "waiting");
  assert.equal(w.seen.helper.length, 2, "a reply that only claims the note did not end it");
  assert.equal(await w.ask("Note that the form is due on Friday"), id);
  assert.equal(asking.open?.surface, SAMPLE, "the person opens it on the plugin's own page");
  await w.until("the question to be told", () => w.told().length === 1);
  const session_id = asking.open!.id, { latest_run } = await w.session(session_id), [question] = latest_run!.awaiting_input;
  // The card its page shows for it, made by the platform for whoever asks.
  const { questions: [card] } = await w.call<{ questions: { view: { title?: string } }[] }>("helper.questions", { questions: [question] });
  assert.match(JSON.stringify(card!.view), /Friday of which week\?/u);
  await w.adapter.control(latest_run!.ref, { kind: "answer", pending_id: question!.pending_id, pending_revision: question!.pending_revision!, text: "This week." });
  await w.approve("Hand in the form by Friday");
  assert.equal((await w.stands(id, "succeeded")).reply, "It says to hand in the form by Friday.");
  assert.deepEqual((await w.notes()).slice(1), ["Hand in the form by Friday"]);
  assert.deepEqual(await w.until("only its end to be told", () => w.told().every(one => one.key === "round-done") && w.told()), [{ key: "round-done", open: session_id }], "by the platform, once, in the plugin's name");
  const other = await w.ask("Another one");
  await w.stands(other, "waiting");
  await w.call("helper.stop", { id: other });
  assert.equal((await w.stands(other, "failed")).open?.surface, SAMPLE);
});

const open = (id: string): Call => ({ name: "read-round-text", input: { id, offset: 0 } });
const hand = (title: string, brief: string): Call => ({ name: "delegate-work", input: { title, brief, acceptance: "One note says it.", role: HELPER } });

test("the packed sample's role, Skill and action are every AI's: the Assistant is shown them, has the helper do some work once the person said yes, and goes on when that is done", timeout, async t => {
  const w = await world(t, {
    // What this space has, as the platform gives it to every AI: its Skills, and who can be handed some work.
    assistant: [() => open("methods"), said => { assert.match(said, /Short notes/u); return open("roles"); }, said => { assert.ok(said.includes(HELPER)); return hand("The form", "Note when the form is due."); }, () => "Handed over.", said => { assert.match(said, /The form is noted\./u); return write("From the Assistant"); }, () => "All noted."],
    helper: [said => { for (const words of [/Note when the form is due\./u, /What counts as done/u, /One note says it\./u]) assert.match(said, words); return write("The form is due on Friday"); }, () => "The form is noted."],
  });
  const { work: { work_id } } = await w.web.post<{ work: { work_id: string } }>(`${w.base}/assistant/send`, { text: "Note what is due.", request_id: crypto.randomUUID() });
  for (const what of ["Note when the form is due", "The form is due on Friday", "From the Assistant"]) await w.approve(what);
  await w.until("the Assistant to go on", async () => (await w.web.get<{ rounds: { turns: { text?: string }[] }[] }>(`${w.base}/assistant/works/${work_id}`)).rounds.at(-1)?.turns.at(-1)?.text === "All noted.");
  assert.deepEqual(await w.notes(), ["The form is due on Friday", "From the Assistant"]);
  const [part, ...others] = await w.list();
  assert.deepEqual([others.length, "title" in part! && part.title], [0, "The form"], "the part is one of the sample's own conversations, there on its page");
});

test("the packed sample's helper hands a part on, waits for it and goes on by itself, with nothing of that written in the plugin", timeout, async t => {
  const w = await world(t, { helper(said, body) {
    // The one that was handed the part, by what it was given to do.
    if (!said.includes("Note what is due.")) return said.includes(`"name":"change-capability","type":"tool_use"`) ? "The form is noted." : write("The form is due on Friday");
    if (!said.includes("Find out about the form")) return { name: "board-open", input: { id: "form", title: "Find out about the form", onFailure: "block-for-human" } };
    if (!said.includes("Note when the form is due.")) return hand("The form", "Note when the form is due.");
    return said.includes("The form is noted.") ? finishSteps(body.messages as never) ?? "All noted." : "Handed over.";
  } });
  const id = await w.ask("Note what is due.");
  await w.approve("The form is due on Friday");
  assert.equal((await w.stands(id, "succeeded")).reply, "All noted.");
  const { open } = await w.read(id), { handouts } = w.adapter.collaboration!.boards!;
  await handouts.load(open!.id);
  assert.deepEqual([await w.notes(), handouts.of(open!.id).map(one => one.role), (await w.session(open!.id)).runs.length], [["The form is due on Friday"], [HELPER], 2]);
});

for (const [how, { act, code }] of Object.entries({ "switched off": { act: "disable", code: "actions.plugin_disabled" }, "taken off": { act: "uninstall", code: "actions.missing" } } as const)) test(`the packed sample's work ends when it is ${how}, and nothing of it goes on`, timeout, async t => {
  const w = await world(t, { helper: [() => ({ name: "ask-user", input: { purpose: "person", why: "Which form?" } })] }), id = await w.ask("Note what is due."), { open } = await w.stands(id, "waiting"), { ref } = (await w.session(open!.id)).latest_run!;
  await w.project[act](SAMPLE);
  assert.equal((await w.until("its round to end", async () => { const at = await w.adapter.read(ref); return at.ended_at ? at : undefined; })).phase, "cancelled");
  await assert.rejects(w.read(id), { code });
  assert.deepEqual([(await w.session(open!.id)).runs.length, w.seen.helper.length], [1, 1]);
  // Switched on again it is the same plugin, with the work it had; put on anew it has none, and the same request begins anew.
  if (act === "disable") await w.project.enable(SAMPLE); else await w.project.install(w.bundle);
  assert.equal((await w.read(id)).state, act === "disable" ? "failed" : "gone");
  assert.equal(await w.ask("Note what is due.") === id, act === "disable");
});

test("the person types into a conversation of the packed sample, a new one too: their words are theirs, and what cannot be told for theirs is refused by its name", timeout, async t => {
  const w = await world(t, { helper: [said => { assert.match(said, /What is due\?/u); return "The form."; }, said => { assert.match(said, /When\?/u); return "On Friday."; }] });
  // As the page does it: a conversation is made, and what they say goes through the sample's own route.
  const { install_id } = (await w.project.overview()).find(one => one.plugin_id === SAMPLE)!, { session_id } = await w.agentHost.createSession("prologue", { title: "Talk", role_id: "helper", project_id: w.project.project_id, plugin_id: SAMPLE, install_id, actor_id: LOCAL_PERSON_ACTOR_ID }, { manifest: w.bundle.payload.manifest.agent } as never);
  const say = async (original_input?: unknown) => {
    const answer = await fetch(`${w.origin}${w.base}/plugins/${SAMPLE}/helper/say`, { method: "POST", headers: { origin: w.origin, "content-type": "application/json", "x-molis-work-control-token": w.controlToken, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify({ session_id, original_input }) });
    return { status: answer.status, ...await answer.json() as { code?: string; details?: { field?: string } } };
  };
  for (const [given, field] of [[{ request_id: "a", text: "What is due?" }, "original_input.request_id"], [{ input_id: "a", text: "What is due?", written_by: "person" }, "original_input.written_by"], [{ input_id: "a b", text: "What is due?" }, "original_input.input_id"], [{ input_id: "a", text: " " }, "original_input.text"], ["What is due?", "original_input"]] as const)
{ const { status, code, details } = await say(given); assert.deepEqual([status, code, details], [400, "actions.input_invalid", { field }]); }
  assert.equal((await say()).code, "notes.words_missing", "words of the page's own are not passed off as the person's");
  assert.equal((await w.session(session_id)).runs.length, 0);
  for (const [text, reply] of [["What is due?", "The form."], ["When?", "On Friday."]] as const) {
    assert.equal((await say({ input_id: `say-${text.length}`, text })).status, 200);
    const round = await w.until("the reply", async () => { const { latest_run } = await w.session(session_id); return latest_run?.phase === "completed" && latest_run.turns.some(turn => turn.text === reply) ? latest_run : undefined; });
    assert.deepEqual([round.original_input?.text, round.original_input?.written_by, round.frozen.role_id], [text, "person", "helper"]);
  }
});
test("what a part of the packed sample's work asks and nobody above it answers is told once, and opens the conversation that handed it out, which waits for them too", timeout, async t => {
  const w = await world(t, { helper: said => !said.includes("Note what is due.") ? { name: "ask-user", input: { purpose: "person", why: "Which form is it?" } }
    : !said.includes("Find out about the form") ? { name: "board-open", input: { id: "form", title: "Find out about the form", onFailure: "block-for-human" } }
      : !said.includes("Note when the form is due.") ? hand("The form", "Note when the form is due.") : "I cannot tell." });
  const id = await w.ask("Note what is due."), { open } = await w.read(id);
  await w.until("the question to be told", () => w.told().length > 0);
  assert.deepEqual([w.told().map(one => one.open), (await w.read(id)).state], [[open!.id], "waiting"]);
});
/** The sample's next package, changed by `change`. */
async function updated(w: Awaited<ReturnType<typeof world>>, change: (manifest: { permissions: { permission: string }[]; agent: { conversation: { takes_work?: object } }; actions: { action: { permissions: string[] } }[] }) => void) {
  const next = join(w.home, "next"), manifest = join(next, "manifest.json");
  cpSync(fileURLToPath(new URL("../examples/plugin-sample/", import.meta.url)), next, { recursive: true, filter: from => !from.includes("node_modules") });
  const now = JSON.parse(readFileSync(manifest, "utf8"));
  change(now);
  writeFileSync(manifest, JSON.stringify(now, null, 2));
  await w.project.install(await packPluginProject(next, join(w.home, "next.bundle.json")));
}
/** The helper waits for a part of the work, which waits for the person's yes to a note. */
const waitsForThem = async (t: TestContext) => {
  const w = await world(t, { helper: said => !said.includes("Note what is due.") ? said.includes(`"name":"change-capability","type":"tool_use"`) ? "The form is noted." : write("The form is due on Friday")
    : !said.includes("Find out about the form") ? { name: "board-open", input: { id: "form", title: "Find out about the form", onFailure: "block-for-human" } }
      : !said.includes("Note when the form is due.") ? hand("The form", "Note when the form is due.") : "Handed over." });
  const id = await w.ask("Note what is due."), { open } = await w.read(id);
  await w.until("the helper to wait for the part, and the part for the person", async () => (await w.session(open!.id)).latest_run!.ended_at && w.reviews.list(w.project.project_id, "pending").length === 1);
  return { w, id, session_id: open!.id };
};
test("what a part of the packed sample's work waits for is the person's to give in the conversation they know: the work says it waits, the notice names that conversation, and its card is there", timeout, async t => {
  const { w, id, session_id } = await waitsForThem(t), notices = () => (withPersonNotices(w.home, false, ({ all }) => all.current()) ?? []).filter(({ key }) => key.startsWith("review:")).map(({ content }) => content.open);
  const asked = async (session: string) => (await w.web.get<{ reviews: { request: AgentReviewRequest }[] }>(`${w.base}/agent/reviews?limit=0&run_session_id=${session}`)).reviews.map(({ request }) => request);
  const [card, ...more] = await asked(session_id);
  assert.ok(card && !more.length && card.run!.session_id !== session_id, "it is asked by the part, a step below");
  assert.deepEqual([(await w.read(id)).state, notices()], ["waiting", [{ surface: SAMPLE, project_id: w.project.project_id, id: session_id, title: (await w.session(session_id)).title }]]);
  const other = await w.ask("Something else."), { open } = await w.read(other);
  await w.until("another of its conversations to ask", async () => (await asked(open!.id)).length === 1);
  assert.deepEqual((await asked(session_id)).map(one => one.review_id), [card.review_id], "each has its own");
  await w.web.post(`${w.base}/agent/reviews/decide`, { review_id: card.review_id, version: card.reference.version, decision: "approve" });
  await w.until("the helper to go on", async () => (await w.session(session_id)).runs.length === 2);
  assert.deepEqual(await asked(session_id), []);
});
test("updated to a package that asks for agent:run no more, the packed sample has none of its work going on, though the person switched nothing off", timeout, async t => {
  const { w, id, session_id } = await waitsForThem(t);
  await updated(w, now => {
    now.permissions = now.permissions.filter(one => one.permission !== "agent:run");
    delete now.agent.conversation.takes_work;
    for (const { action } of now.actions) action.permissions = action.permissions.filter(one => one !== "agent:run");
  });
  await w.until("the work to be over", () => agentWorkRows(w.home, "id = ?", id)[0]?.over === "ended");
  assert.deepEqual([(await w.session(session_id)).runs.length, openWaits((await w.adapter.collaboration!.read(w.project.project_id, session_id))[0])], [1, []], "nothing of it is left to go on");
});
test("any other update leaves the packed sample's work to it", timeout, async t => {
  const { w, id, session_id } = await waitsForThem(t);
  await updated(w, now => { (now.permissions[0] as { reason?: string }).reason += " now"; });
  // The new one is at work itself by then.
  await w.ask("Something else.");
  await w.until("its work to ask", () => w.reviews.list(w.project.project_id, "pending").length === 2);
  assert.deepEqual([agentWorkRows(w.home, "id = ?", id)[0]!.over, (await w.read(id)).state, openWaits((await w.adapter.collaboration!.read(w.project.project_id, session_id))[0]).length], [null, "waiting", 1]);
});
