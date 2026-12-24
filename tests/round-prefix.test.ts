import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { artifactSubjectId, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { addProjectPlugin, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { boardReport, finishSteps } from "./fixtures/board-report.js";
import { openCharacters } from "./fixtures/characters-store.js";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { goalApplicationOf } from "./fixtures/goal-application.js";
import { roundSourceTexts } from "./fixtures/round-parts.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";

/**
 * A service reads a round's first request at its cached price, and takes back what the model thought, only as far as that request says, byte
 * for byte, what the last request of the round before said (decision 118). A conversation only grows until it is compacted, and what has to
 * vanish from it does. Real Home, real rounds, only the model stood in for.
 */
type Who = "Coding" | "the Assistant";
type Answer = { name: string; input: object } | string;
type Step = (said: string) => Answer | Promise<Answer>;

/** What a request tells the model, part by part, in the order it is sent. Where a cache breakpoint sits is not part of the text, nor that a message holding one is written as a list. */
function parts(request: CodingProviderRequest): string[] {
  const plain = JSON.parse(JSON.stringify(request, (key, value: unknown) => key === "cache_control" ? undefined : value)) as { system?: { text: string }[]; tools?: unknown; messages: { content: unknown }[] };
  return [...(plain.system ?? []).map(one => "system " + one.text), "tools " + JSON.stringify(plain.tools),
    ...plain.messages.map(one => JSON.stringify({ ...one, content: typeof one.content === "string" ? [{ type: "text", text: one.content }] : one.content }, (_key, value: unknown) =>
      value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1)) : value))];
}

/** The next request says all the last one did, unchanged and first. */
function goesOn(last: CodingProviderRequest, next: CodingProviderRequest, about: string): void {
  const [before, after] = [parts(last), parts(next)], at = before.findIndex((part, index) => part !== after[index]);
  assert.ok(at < 0, `${about}: part ${at} of ${before.length} changed from\n${before[at]?.slice(0, 1500)}\nto\n${after[at]?.slice(0, 1500)}`);
}

const board = (said: string) => { const { board, version } = boardReport(said, "", "", "").input; return { board, version }; };
const look: Step = said => ({ name: "board-read", input: { board: board(said).board } });
const list: Step = said => ({ name: "board-plan", input: { ...board(said), nodes: [{ id: "one", title: "Read the notes", dependsOn: [] }, { id: "two", title: "Send them", dependsOn: ["one"] }] } });
const read = (path: string): Step => () => ({ name: "read", input: { path } });
const at = (node: string, state: string): Step => said => boardReport(said, node, state, "Checked");

/** One conversation of one AI, its model answering from `script`. `say` runs a round to its end. `part`: what it hands to a role, told by its brief, answers from a script of its own. */
async function conversation(t: TestContext, who: Who, script: Step[], { part, ...options }: { chatCompletions?: true; thinking?: true; plugins?: string[]; part?: { brief: string; asked: string; script: Step[] } } = {}) {
  // The rounds' own requests: choosing among memories is a call beside them.
  const requests: CodingProviderRequest[] = [], parts: CodingProviderRequest[] = [];
  const f = await codingProductHost(t, async request => {
    const all = JSON.stringify(request.messages);
    if (part && request.tools?.length && all.includes(part.brief) && !all.includes(part.asked)) {
      parts.push(request);
      const next = await part.script.shift()?.(all) ?? "Not in the script.";
      return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
    }
    if (!JSON.stringify(request.tools ?? []).includes('"name":"read-round-text"')) return cogniaModelResponse(JSON.stringify({ positions: [...JSON.stringify(request.messages).matchAll(/position\W+(\d+)/g)].map(([, position]) => Number(position)) }));
    requests.push(request);
    const next = await script.shift()?.(JSON.stringify(request.messages)) ?? "Not in the script.";
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  }, { memoryExtractAside: true, ...options });
  const project = f.project.project_id, coding = `/api/plugins/${builtinPluginUuid("coding")}/sessions`;
  let id: string | undefined;
  const ends: number[] = [];
  /** The Assistant's work once nothing of it runs. */
  const settled = async () => {
    for (let state = "running"; ["running", "queued"].includes(state); await new Promise(resolve => setTimeout(resolve, 30)))
      state = (await f.call<{ work: { state: string } }>(project, `/api/assistant/works/${id}`)).body.work.state;
  };
  /** The session, made if there is none yet. */
  const open = async () => id ??= (await f.call<{ session: { session_id: string } }>(project, coding, {})).body.session.session_id;
  /** Every round of the session is over: those it went on with by itself too. */
  const quiet = async () => {
    if (who === "the Assistant") return settled();
    while (!(await f.call<{ runs: { ended_at?: string }[] }>(project, `${coding}/${await open()}/runs`)).body.runs.every(run => run.ended_at)) await new Promise(resolve => setTimeout(resolve, 50));
  };
  return { f, project, requests, parts, script, ends, settled, open, quiet,
    async say(text: string, extra: object = {}) {
      if (who === "Coding") {
        const { status, body } = await f.call<{ run: { ref: Parameters<typeof f.ended>[0] } }>(project, `${coding}/${await open()}/runs`, { task: text, intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model", ...extra });
        assert.equal(status, 200, JSON.stringify(body));
        assert.equal((await f.ended(body.run.ref)).phase, "completed");
      } else {
        const { status, body } = await f.call<{ work: { work_id: string } }>(project, "/api/assistant/send", { text, request_id: randomUUID(), workspace_id: f.workspaceId, ...(id ? { work_id: id } : {}), ...extra });
        assert.equal(status, 200, JSON.stringify(body));
        id = body.work.work_id;
        await settled();
      }
      ends.push(requests.length);
    } };
}

for (const who of ["Coding", "the Assistant"] as const) for (const chatCompletions of [undefined, true] as const) for (const thinking of [undefined, true] as const) {
  test(`every round of ${who} opens with all the last one sent, thinking ${thinking ? "on" : "off"} (${chatCompletions ? "Chat Completions" : "Messages"})`, { timeout: 120_000 }, async t => {
    // The Assistant's round holds the step of its work already, and reports on what is under it.
    const take = (node: string): Step => who === "Coding" ? () => ({ name: "board-open", input: { node } }) : at(node, "running");
    const { f, requests, script, say, ends } = await conversation(t, who, [
      look, list, take("one"), read("a.txt"), read("b.txt"), at("one", "succeeded"), take("two"), at("two", "blocked"), () => "One is done. Two waits for you.",
      read("c.txt"), () => "Looked at the third.", () => "Yes."], { ...(chatCompletions ? { chatCompletions } : {}), ...(thinking ? { thinking } : {}) });
    for (const name of ["a", "b", "c"]) await writeFile(join(f.directory, `${name}.txt`), `NOTE_${name}\n`.repeat(40));
    await say("Do the first."); await say("Look at the third."); await say("Is all done?");
    assert.equal(script.length, 0, "the rounds went as scripted");
    for (const [round, end] of ends.slice(0, -1).entries()) goesOn(requests[end - 1]!, requests[end]!, `round ${round + 2}`);
    const last = JSON.stringify(requests.at(-1)), thoughts = new Set([...last.matchAll(/THOUGHT_\d+/g)].map(([thought]) => thought));
    assert.equal(thoughts.size, thinking ? requests.length - 1 : 0, "what the model thought at each step of every round is with it still");
    assert.equal(last.split("Task board as the Host read it").length, 2, "the board was read into the conversation once it held something, and not again unchanged");
  });
}

for (const who of ["Coding", "the Assistant"] as const) test(`a round ${who} goes on with by itself once a wait is over opens with all the last one sent`, { timeout: 120_000 }, async t => {
  const { f, requests, script, say, ends, settled } = await conversation(t, who, [
    look, said => ({ name: "board-plan", input: { ...board(said), nodes: [{ id: "one", title: "Read the export", dependsOn: [] }] } }), who === "Coding" ? () => ({ name: "board-open", input: { node: "one" } }) : at("one", "running"),
    () => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.file-present", params: { path: "ready.txt" } }], reason: "The export" } }), () => "Waiting for the export.",
    read("ready.txt"), look, at("one", "succeeded"), () => "It is there.", () => "Yes."]);
  await say("Read the export once it is there.");
  await writeFile(join(f.directory, "ready.txt"), "EXPORT\n");
  for (const until = Date.now() + 60_000; script.length > 1; await new Promise(resolve => setTimeout(resolve, 50))) assert.ok(Date.now() < until, `the session goes on: ${script.length} left`);
  if (who === "the Assistant") await settled();
  ends.push(requests.length);
  await say("Is all done?");
  // One thing still differs: a round the Host starts is not offered what rests on the person's asking.
  const same = (request: CodingProviderRequest) => ({ ...request, tools: request.tools!.filter(one => one.name !== "erase-from-memory") });
  assert.equal(JSON.stringify(requests.at(-1)!.messages).split("the wait on your step is over").length, 2, "what the wait brought is told once");
  goesOn(same(requests[ends[0]! - 1]!), same(requests[ends[0]!]!), "the round it goes on with");
  goesOn(same(requests[ends[1]! - 1]!), same(requests[ends[1]!]!), "the person's next round");
});

for (const who of ["Coding", "the Assistant"] as const) test(`${who} hands a part to a role and calls it back: every round of the two goes on from the last one of its own`, { timeout: 180_000 }, async t => {
  let role = "";
  // What came back is still to be finished on the board, a call at a time; the step of the Assistant's work ends with the work.
  const finish: Step = who === "the Assistant" ? () => "The notes are complete." : said => { const next = finishSteps(JSON.parse(said) as Parameters<typeof finishSteps>[0]); if (next) script.unshift(finish); return next ?? "The notes are complete."; };
  const { f, project, requests, parts, script, say, quiet } = await conversation(t, who, [
    ...(who === "Coding" ? [() => ({ name: "board-open", input: { id: "notes", title: "Check the notes", onFailure: "block-for-human" } })] : []),
    () => ({ name: "delegate-work", input: { title: "Release notes", brief: "CHECK_THE_NOTES against the change list.", acceptance: "EVERY_FIX_IS_IN", role, materials: [{ title: "Change list", text: "THE_CHANGE_LIST" }] } }),
    () => "The proofreader is checking them.",
    said => ({ name: "follow-up-delegated-work", input: { work_id: /work_id\\*":\\*"([^"\\]+)/.exec(said)?.[1], text: "ADD_IT_TOO" } }), () => "It is adding the fix.",
    // The tools of a round the Host starts for the Assistant differ (below), so what it thought before one does not go into it.
    finish, () => "Yes."], { ...(who === "Coding" ? { thinking: true } : {}), part: { brief: "CHECK_THE_NOTES", asked: "HAVE_THEM_CHECKED", script: [() => "ONE_FIX_IS_MISSING", () => "NOW_IT_IS_THERE"] } });
  const people = openCharacters(f.home, LOCAL_PERSON_ACTOR_ID);
  role = `project:${people.service.roles.addMember(project, people.service.create({ title: "Proofreader", instructions: "You read every line.", host_tools: ["ask-user"] }).character_id).current.member_id}`;
  people.close();
  await say("HAVE_THEM_CHECKED");
  for (const until = Date.now() + 120_000; script.length > 1; await new Promise(resolve => setTimeout(resolve, 50))) assert.ok(Date.now() < until, `it goes on by itself: ${script.length} left, ${parts.length} of the part`);
  await quiet();
  await say("Is all done?");
  // One thing still differs: a round the Host starts is not offered what rests on the person's asking.
  const same = (request: CodingProviderRequest) => ({ ...request, tools: request.tools!.filter(one => one.name !== "erase-from-memory") });
  for (const [whose, all] of [["the conversation", requests], ["the part", parts]] as const) for (const [at, request] of all.slice(1).entries()) goesOn(same(all[at]!), same(request), `request ${at + 2} of ${whose}`);
  const told = JSON.stringify(requests.at(-1)!.messages), given = JSON.stringify(parts.at(-1)!.messages);
  for (const result of ["ONE_FIX_IS_MISSING", "NOW_IT_IS_THERE"]) assert.equal(told.split(result).length, 2, `${result} came back once`);
  assert.equal(parts.length, 2);
  for (const handed of ["CHECK_THE_NOTES", "EVERY_FIX_IS_IN", "THE_CHANGE_LIST", "ADD_IT_TOO"]) assert.equal(given.split(handed).length, 2, `${handed} stands where the part was told it`);
  assert.doesNotMatch(given, /Nothing is given under this name now/, "what it was handed holds for all of its rounds");
});

test("a note of the platform's in the middle of a round stands where it was read, in the same words", { timeout: 120_000 }, async t => {
  const { f, project, requests, script, say, ends } = await conversation(t, "Coding", [
    () => ({ name: "write", input: { path: "package.json", text: JSON.stringify({ name: "sample", dependencies: { "left-pad": "1.0.0" } }) } }), read("package.json"),
    // The platform looks at what was written beside the round, and its note is read at the next step.
    async () => { await new Promise(resolve => setTimeout(resolve, 400)); return { name: "read", input: { path: "package.json" } }; }, () => "Written.", () => "Yes."]);
  await f.host.permissions!.service.setProjectTrustTier({ principal: { kind: "human", entry: "workbench" }, project_id: project }, project, "workspace-auto");
  await say("Add the package."); await say("Is all done?");
  assert.equal(script.length, 0);
  assert.match(JSON.stringify(requests.at(-1)!.messages), /Platform notice, not from the person/);
  goesOn(requests[ends[0]! - 1]!, requests[ends[0]!]!, "the next round");
});

test("what a round has nothing to say of any more is said to hold no longer, once, and nothing before it changes", { timeout: 120_000 }, async t => {
  const { requests, say, ends } = await conversation(t, "the Assistant", [() => "I see it.", () => "All right.", () => "Yes."]);
  await say("What am I looking at?", { context: { source: { surface: "files", title: "PRICE_LIST" }, captured_at: new Date().toISOString() } });
  await say("I closed it."); await say("Is it still open?");
  for (const [round, end] of ends.slice(0, -1).entries()) goesOn(requests[end - 1]!, requests[end]!, `round ${round + 2}`);
  const now = (request: CodingProviderRequest) => roundSourceTexts(JSON.stringify(request)).filter(text => /"material_id":"page"|Nothing is given under this name now/.test(text)).length;
  assert.deepEqual(ends.map(end => now(requests[end - 1]!)), [1, 2, 2]);
});

test("a goal that moved on is said again as it is now, and nothing before it changes", { timeout: 120_000 }, async t => {
  const { f, project, requests, say, ends, open } = await conversation(t, "Coding", [() => "Noted.", () => "I see.", () => "Yes."], { plugins: ["coding", "goals"].map(builtinPluginUuid) });
  const events = <T>(use: (goalEvents: ReturnType<typeof goalApplicationOf>["goalEvents"]) => T) =>
    f.host.withProject(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId: project }), async runtime => use(goalApplicationOf(runtime).goalEvents));
  await events(all => all.createIntent({ project_id: project, goal_id: "printer", title: "Printer", outcome: "PRINT_IN_BLUE", why: "It is due", business_logic: "Ask first", actor_id: "web-user", idempotency_key: "printer" }));
  const coding = `/api/plugins/${builtinPluginUuid("coding")}`, { body: { digest } } = await f.call<{ digest: string }>(project, `${coding}/goals/printer`);
  const linked = await f.call(project, `${coding}/sessions/${await open()}/goal`, { goal_id: "printer", expected_digest: digest }, "en", "PUT");
  assert.equal(linked.status, 200, JSON.stringify(linked.body));
  await say("Keep to the goal.");
  assert.ok(holds(requests[0]!, "PRINT_IN_BLUE"));
  await events(all => { const now = all.readState(project, "printer");
    all.setAgreement({ project_id: project, goal_id: "printer", actor_id: "web-user", actor_kind: "user", idempotency_key: "green", expected_config_version: now.config.version, expected_agreement_version: now.agreement.version, outcome: "PRINT_IN_GREEN" }); });
  await say("I changed it."); await say("Do you see it?");
  for (const [round, end] of ends.slice(0, -1).entries()) goesOn(requests[end - 1]!, requests[end]!, `round ${round + 2}`);
  assert.equal(roundSourceTexts(JSON.stringify(requests.at(-1))).filter(text => text.includes("PRINT_IN_GREEN") && text.includes("goal_snapshot")).length, 1, "said once as it is now");
});

/** What a request holds, wherever it stands and however deep it is quoted. */
const holds = (request: CodingProviderRequest, text: string) => JSON.stringify(request).includes(text);

for (const who of ["Coding", "the Assistant"] as const) test(`what ${who} was given to read stays in the conversation until its source is kept from it, and then goes with all it was thought to`, { timeout: 120_000 }, async t => {
  const { f, project, requests, say, ends } = await conversation(t, who, [() => "Noted.", () => "Still here.", () => "Fine.", () => "Yes."], { thinking: true });
  const admitted = await f.call<{ item: { item_id: string } }>(project, "/api/platform/shelf/items", { filename: "terms.md", bytes_base64: Buffer.from("THE_TERMS are thirty days.").toString("base64") });
  const path = `/api/platform/shelf/items/${admitted.body.item.item_id}/project-material`, preview = await f.call<{ fingerprint: string }>(project, path);
  const { body: { reference } } = await f.call<{ reference: ArtifactReference }>(project, path, { expected_fingerprint: preview.body.fingerprint });
  const subject = { kind: "artifact", id: artifactSubjectId(reference) };
  await say("Keep to these terms.", { materials: [who === "Coding" ? { ref: { subject, pin: { mode: "fixed", version: reference } }, title: "Terms" }
    : { material_id: "terms", kind: "object", title: "Terms", explicit: true, reference: { subject }, object: { ...subject, title: "Terms" } }] });
  await say("Do you still have them?");
  assert.ok(holds(requests[0]!, "THE_TERMS") && holds(requests.at(-1)!, "THE_TERMS"), "given once, it is there in the next round too");
  goesOn(requests[ends[0]! - 1]!, requests[ends[0]!]!, "the next round");
  assert.ok(holds(requests.at(-1)!, "THOUGHT_"));
  // The project's list of materials is up to date before the person takes one out of it.
  await f.call(project, "/api/knowledge/states");
  assert.equal((await f.call(project, "/api/knowledge/exclude", { subject, excluded: true })).status, 200);
  await say("And now?");
  assert.ok(!holds(requests.at(-1)!, "THE_TERMS"), "a source the person keeps from the AI is not sent again");
  assert.ok(!holds(requests.at(-1)!, "THOUGHT_"), "nor what the model thought with it in sight");
  assert.ok(holds(requests.at(-1)!, "Do you still have them?"), "what was said is");
  await say("Anything else?");
  assert.ok(!holds(requests.at(-1)!, "THE_TERMS"));
  goesOn(requests[ends[2]! - 1]!, requests[ends[2]!]!, "from there the conversation only grows again");
});

test("a piece of a plugin the person turned off goes from the conversation", { timeout: 120_000 }, async t => {
  const { f, project, requests, say } = await conversation(t, "Coding", [() => "Noted.", () => "Yes.", () => "No."]), todo = builtinPluginUuid("todo");
  await addProjectPlugin(f.web, project, todo);
  const { body: { item } } = await f.call<{ item: { id: string } }>(project, `/api/plugins/${todo}/items`, { title: "CALL_THE_PRINTER" });
  await say("Keep this in mind.", { materials: [{ ref: { subject: { kind: "todo_item", id: item.id }, pin: { mode: "current", read_revision: "picked" } }, title: "To-do", changed: "read-latest" }] });
  await say("Do you still have it?");
  assert.ok(holds(requests[0]!, "CALL_THE_PRINTER") && holds(requests.at(-1)!, "CALL_THE_PRINTER"));
  await f.web.delete(`/api/settings/projects/${encodeURIComponent(project)}/plugins`, { plugin_id: todo, expected_revision: await projectPluginRevision(f.web, project) });
  await say("And now?");
  assert.ok(!holds(requests.at(-1)!, "CALL_THE_PRINTER") && holds(requests.at(-1)!, "Do you still have it?"));
});

for (const who of ["Coding", "the Assistant"] as const) test(`a memory ${who} was given stays in the conversation until the person deletes it, and then goes with all it was thought to`, { timeout: 120_000 }, async t => {
  const { f, project, requests, say, ends } = await conversation(t, who, [() => "Noted.", () => "Still so.", () => "Fine."], { thinking: true });
  const kept = await f.call<{ memory: { memory_id: string } }>(project, "/api/memory/items", { operation_id: randomUUID(), scope: "project", kind: "preference", text: "Release notes are written in SHORT_SENTENCES." });
  assert.equal(kept.status, 200, JSON.stringify(kept.body));
  await say("Write the release notes for this week.");
  assert.ok(holds(requests[0]!, "SHORT_SENTENCES"), "recalled for the round");
  await say("Write the release notes for last week too.");
  goesOn(requests[ends[0]! - 1]!, requests[ends[0]!]!, "the next round");
  assert.equal(JSON.stringify(requests.at(-1)).split("SHORT_SENTENCES").length, 2, "and said once");
  assert.ok(holds(requests.at(-1)!, "THOUGHT_"));
  const removed = await f.call(project, "/api/memory/change", { operation_id: randomUUID(), action: "remove", memory_id: kept.body.memory.memory_id });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  await say("Write the release notes for next week.");
  assert.ok(!holds(requests.at(-1)!, "SHORT_SENTENCES"), "a deleted memory is gone from the next request");
  assert.ok(!holds(requests.at(-1)!, "THOUGHT_"), "and so is what the model thought with it in sight");
});
