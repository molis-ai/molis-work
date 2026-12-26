import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { conversationRoot } from "@molis-ai/molis-work-service-agent-host/testing";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host";
import { addProjectPlugin, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { at, board, conversation, finish, goesOn, holds, list, look, read, type Step } from "./fixtures/ai-conversation.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openCharacters } from "./fixtures/characters-store.js";
import type { CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { handOut, step, world } from "./fixtures/dispatch-world.js";
import { allowClientActions } from "./fixtures/mcp-client-grants.js";
import { roundSourceTexts } from "./fixtures/round-parts.js";

/**
 * A service reads a round's first request at its cached price, and takes back what the model thought, only as far as that request says, byte
 * for byte, what the last request of the round before said (decision 118). A conversation only grows until it is compacted, and what has to
 * vanish from it does.
 */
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
  await until(() => script.length <= 1, () => `the session goes on: ${script.length} left`);
  if (who === "the Assistant") await settled();
  ends.push(requests.length);
  await say("Is all done?");
  // One thing still differs: a round the Host starts is not offered what rests on the person's asking.
  const same = (request: CodingProviderRequest) => ({ ...request, tools: request.tools!.filter(one => one.name !== "erase-from-memory") });
  assert.equal(JSON.stringify(requests.at(-1)!.messages).split("the wait on your step is over").length, 2, "what the wait brought is told once");
  goesOn(same(requests[ends[0]! - 1]!), same(requests[ends[0]!]!), "the round it goes on with");
  goesOn(same(requests[ends[1]! - 1]!), same(requests[ends[1]!]!), "the person's next round");
});

async function until(done: () => unknown, about: () => string): Promise<void> {
  for (const end = Date.now() + 90_000; !await done(); await new Promise(resolve => setTimeout(resolve, 50))) assert.ok(Date.now() < end, about());
}

/** A role of the project's to hand a part to. */
function proofreader(home: string, project: string): string {
  const people = openCharacters(home, LOCAL_PERSON_ACTOR_ID);
  try { return `project:${people.service.roles.addMember(project, people.service.create({ title: "Proofreader", instructions: "You read every line.", host_tools: ["ask-user"] }).character_id).current.member_id}`; } finally { people.close(); }
}

for (const who of ["Coding", "the Assistant"] as const) test(`${who} hands a part to a role and calls it back: every round of the two goes on from the last one of its own`, { timeout: 180_000 }, async t => {
  let role = "";
  const { f, project, requests, parts, script, say, quiet } = await conversation(t, who, [
    ...(who === "Coding" ? [() => ({ name: "board-open", input: { id: "notes", title: "Check the notes", onFailure: "block-for-human" } })] : []),
    () => ({ name: "delegate-work", input: { title: "Release notes", brief: "CHECK_THE_NOTES against the change list.", acceptance: "EVERY_FIX_IS_IN", role, materials: [{ title: "Change list", text: "THE_CHANGE_LIST" }] } }),
    () => "The proofreader is checking them.",
    said => ({ name: "follow-up-delegated-work", input: { work_id: /work_id\\*":\\*"([^"\\]+)/.exec(said)?.[1], text: "ADD_IT_TOO" } }), () => "It is adding the fix.",
    // What came back is still to be finished on the board, a call at a time; the step of the Assistant's work ends with the work. The tools of a
    // round the Host starts for the Assistant differ (below), so what it thought before one does not go into it.
    said => who === "Coding" ? finish(script, "The notes are complete.")(said) : "The notes are complete.", () => "Yes."], { ...(who === "Coding" ? { thinking: true } : {}), part: { brief: "CHECK_THE_NOTES", asked: "HAVE_THEM_CHECKED", script: [() => "ONE_FIX_IS_MISSING", () => "NOW_IT_IS_THERE"] } });
  role = proofreader(f.home, project);
  await say("HAVE_THEM_CHECKED");
  await until(() => script.length <= 1, () => `it goes on by itself: ${script.length} left, ${parts.length} of the part`);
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

const BIG = "BIG line of text\n".repeat(40_000), search: Step = () => ({ name: "search", input: { query: "BIG" } });
for (const who of ["Coding", "the Assistant"] as const) for (const [what, long] of [["read", read("big.txt")], ["search", search]] as const) test(`a long ${what} of ${who}, sent only in part, stands in the next round as it was`, { timeout: 120_000 }, async t => {
  const { f, requests, say, ends } = await conversation(t, who, [read("a.txt"), long, read("a.txt"), () => "Done.", () => "Yes."], { thinking: true });
  await writeFile(join(f.directory, "a.txt"), "NOTE_a\n".repeat(400)); await writeFile(join(f.directory, "big.txt"), BIG);
  await say("Look at both."); await say("Is all done?");
  goesOn(requests[ends[0]! - 1]!, requests[ends[0]!]!, "the next round");
  assert.ok(holds(requests.at(-1)!, "BIG line") && JSON.stringify(requests.at(-1)).length < BIG.length);
  assert.equal(new Set([...JSON.stringify(requests.at(-1)).matchAll(/THOUGHT_\d+/g)].map(([thought]) => thought)).size, requests.length - 1);
});

for (const idle of [false, true]) test(`a compaction ${idle ? "between two rounds" : "in the middle of a round"} has a long result to sum up, and the next rounds go on from the summary`, { timeout: 120_000 }, async t => {
  let compact: () => Promise<unknown> = async () => undefined;
  const { f, project, coding, requests, summaries, say, ends, open } = await conversation(t, "Coding", [read("big.txt"), read("a.txt"), read("b.txt"), async () => { if (!idle) assert.deepEqual(await compact(), { status: "requested" }); return { name: "read", input: { path: "a.txt" } }; }, () => "Done.", () => "Yes.", () => "Yes."]);
  await writeFile(join(f.directory, "big.txt"), BIG); for (const name of ["a", "b"]) await writeFile(join(f.directory, `${name}.txt`), `NOTE_${name}\n`.repeat(1500));
  compact = async () => (await f.call(project, `${coding}/${await open()}/compact`, {})).body;
  await say("Read them.");
  if (idle) assert.deepEqual(await compact(), { status: "compacted" });
  assert.ok(summaries.length === 1 && holds(summaries[0]!, "BIG line"));
  await say("Is all done?"); await say("Sure?");
  for (const end of ends.slice(0, -1)) assert.ok(holds(requests[end]!, "THE_SNAPSHOT"));
  goesOn(requests[ends[1]! - 1]!, requests[ends[1]!]!, "the round after");
  assert.equal(summaries.length, 1, "nothing is summed up twice");
});

test("what was read in a folder stands while the conversation works there, whatever way it works; another folder, or one it may no longer work in, ends it", { timeout: 180_000 }, async t => {
  const list: Step = () => ({ name: "list", input: { path: "." } }), { f, project, coding, requests, summaries, say, open } = await conversation(t, "Coding", [
    read("big.txt"), () => "Seen.", list, () => ({ name: "write", input: { path: "out.txt", text: "OUT" } }), () => "Written.", () => "Yes.", () => "Another place.", read("big.txt"), read("a.txt"), read("a.txt"), () => "Read."]);
  const other = join(f.home, "other"), folders = async (change: string, input: object) => { const { status, body } = await f.call<{ directories: { workspace_id: string; canonical_path: string }[] }>(project, "/api/project-settings/directories", { change, input }); assert.equal(status, 200, JSON.stringify(body)); return body.directories; };
  await mkdir(other); for (const folder of [f.directory, other]) { await writeFile(join(folder, "big.txt"), BIG); await writeFile(join(folder, "a.txt"), "NOTE_a\n".repeat(1500)); }
  const { workspace_id } = (await folders("add", { workspace_path: other, access: "read_write" })).find(one => one.canonical_path === other)!;
  await f.host.permissions!.service.setProjectTrustTier({ principal: { kind: "human", entry: "workbench" }, project_id: project }, project, "workspace-auto");
  const stands = () => holds(requests.at(-1)!, "BIG line");
  await say("Look at it.", { intent: "discuss" });
  await writeFile(join(f.directory, ".gitignore"), "big.txt\n");
  await say("Now write.");
  assert.ok(stands() && !JSON.stringify(requests.at(-2)!.messages.at(-1)).includes("big.txt"), "the ignore files are as they are now, and what was read before stands");
  assert.equal(await readFile(join(f.directory, "out.txt"), "utf8"), "OUT");
  await say("Look again.", { intent: "discuss" }); assert.ok(stands());
  await say("Work over there.", { workspace_id }); assert.ok(!stands(), "it was read in another folder");
  await say("Read it there.", { workspace_id }); assert.ok(stands());
  await folders("set_access", { workspace_id, access: "read" });
  assert.deepEqual((await f.call(project, `${coding}/${await open()}/compact`, {})).body, { status: "nothing" });
  assert.equal(summaries.length, 0, "nor is a summary paid for that no round could go on from");
});

test("a conversation's handle on a folder is its last round's, with the posture of each round, and a sub-task keeps the posture it was handed", async () => {
  const roots = new Map<string, { ref: { kind: string; id: string; revision: number }; posture: string }>(), index = { attempts: [] as object[] };
  let ignoreLines: string[] = [], anew = 0;
  const register = (id: string, posture = "workspace-write") => { const root = { ref: { kind: "authorized-root", id, revision: 1 }, posture, ignoreLines, workingDirectory: ".", trusted: false }; roots.set(id, root); return root; };
  const runtime = { workspace: { get: ({ id }: { id: string }) => roots.get(id), authorize: async ({ posture }: { posture?: string }) => register(`root-${roots.size + 1}`, posture),
    adopt: async ({ ref }: { ref: { id: string } }, { posture }: { posture?: string }) => { anew++; return register(ref.id, posture); } } };
  const round = async (path: string, readOnly = false, more: object = { run_id: "run" }, of = index) => {
    const { ref, posture } = await conversationRoot(runtime as never, of as never, path, readOnly);
    of.attempts.push({ root_ref: ref, frozen: { directory: { canonical_path: path } }, ...more });
    return `${ref.id} ${posture}`;
  };
  assert.deepEqual([await round("/a"), await round("/a", true), await round("/a")], ["root-1 workspace-write", "root-1 read-only", "root-1 workspace-write"]);
  assert.deepEqual([await round("/a"), anew], ["root-1 workspace-write", 2], "where nothing changed it stays as it is, with what was read under it");
  ignoreLines = ["big.txt"];
  assert.deepEqual([await round("/a"), anew], ["root-1 workspace-write", 3], "the ignore files are as they are now");
  assert.notEqual(await round("/a", false, { run_id: "run" }, { attempts: [] }), "root-1 workspace-write", "another conversation has its own");
  assert.notEqual(await round("/b", false, { refused: {} }), "root-1 workspace-write");
  assert.equal(await round("/a", false, { run_id: "run", child_openings: [{}] }), "root-1 workspace-write", "a start that was refused worked nowhere");
  const [on, only, then] = [await round("/a"), await round("/a", true), await round("/a")];
  assert.deepEqual([on, only.endsWith(" read-only"), then], ["root-1 workspace-write", true, only.replace("read-only", "workspace-write")]);
  assert.ok(!only.startsWith("root-1 "), "what was handed on may still be written in");
  assert.equal(roots.get("root-1")!.posture, "workspace-write");
  const [there, back] = [await round("/b"), await round("/a")];
  assert.equal(new Set(["root-1 workspace-write", then, there, back]).size, 4, "a round in another folder ends it");
  roots.clear();
  assert.equal(await round("/a"), "root-1 workspace-write", "none is there after a restart");
});

test("a sub-task tried again after the person's next message changes a file it had read", { timeout: 120_000 }, async t => {
  const { f, project, coding, parts, say, open } = await conversation(t, "Coding", [
    () => ({ name: "board-open", input: { id: "notes", title: "Change the notes", onFailure: "block-for-human" } }),
    () => ({ name: "delegate-work", input: { subagent: { instruction: "CHANGE_A of the notes", idempotencyKey: "change", tools: ["read", "write"], maxTurns: 1 } } }), at("notes", "blocked"), () => "It is not done.", () => "Two."],
    { part: { brief: "CHANGE_A", asked: "HAVE_IT_CHANGED", script: [read("a.txt"), () => ({ name: "write", input: { path: "a.txt", text: "NEW" } }), () => "Changed."] } });
  await writeFile(join(f.directory, "a.txt"), "OLD");
  await f.host.permissions!.service.setProjectTrustTier({ principal: { kind: "human", entry: "workbench" }, project_id: project }, project, "workspace-auto");
  const run = (await say("HAVE_IT_CHANGED"))!;
  await say("HAVE_IT_CHANGED, and what is one and one?");
  const [child] = await ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue").subagents!.list(run);
  const { status, body } = await f.call(project, `${coding}/${await open()}/runs/${run.run_id}/subagents/${child!.subagent_id}`, { action: "retry", child_run: child!.child_run, request_id: randomUUID() });
  assert.equal(status, 200, JSON.stringify(body));
  await until(() => parts.length === 3, () => `it is tried again: ${parts.length} of the sub-task`);
  assert.equal(await readFile(join(f.directory, "a.txt"), "utf8"), "NEW", JSON.stringify(parts.at(-1)!.messages.at(-1)));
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
  const { requests, say, ends, goal } = await conversation(t, "Coding", [() => "Noted.", () => "I see.", () => "Yes."], { plugins: ["coding", "goals"].map(builtinPluginUuid) });
  const printer = await goal("printer", "PRINT_IN_BLUE");
  await say("Keep to the goal.");
  assert.ok(holds(requests[0]!, "PRINT_IN_BLUE"));
  await printer.change("PRINT_IN_GREEN");
  await say("I changed it."); await say("Do you see it?");
  for (const [round, end] of ends.slice(0, -1).entries()) goesOn(requests[end - 1]!, requests[end]!, `round ${round + 2}`);
  assert.equal(roundSourceTexts(JSON.stringify(requests.at(-1))).filter(text => text.includes("PRINT_IN_GREEN") && text.includes("goal_snapshot")).length, 1, "said once as it is now");
  assert.ok(!holds(requests.at(-1)!, "Nothing is given under this name now"), "in place of what it was: it is one thing");
});

for (const who of ["Coding", "the Assistant"] as const) test(`what ${who} was given to read stays in the conversation until its source is kept from it, and then goes with all it was thought to`, { timeout: 120_000 }, async t => {
  const { requests, say, ends, shelved } = await conversation(t, who, [() => "Noted.", () => "Still here.", () => "Fine.", () => "Yes."], { thinking: true });
  const terms = await shelved("terms.md", "THE_TERMS are thirty days.", "Terms");
  await say("Keep to these terms.", { materials: [terms.pick] });
  await say("Do you still have them?");
  assert.ok(holds(requests[0]!, "THE_TERMS") && holds(requests.at(-1)!, "THE_TERMS"), "given once, it is there in the next round too");
  goesOn(requests[ends[0]! - 1]!, requests[ends[0]!]!, "the next round");
  assert.ok(holds(requests.at(-1)!, "THOUGHT_"));
  await terms.exclude();
  await say("And now?");
  assert.ok(!holds(requests.at(-1)!, "THE_TERMS"), "a source the person keeps from the AI is not sent again");
  assert.ok(!holds(requests.at(-1)!, "THOUGHT_"), "nor what the model thought with it in sight");
  assert.ok(holds(requests.at(-1)!, "Do you still have them?"), "what was said is");
  await say("Anything else?");
  assert.ok(!holds(requests.at(-1)!, "THE_TERMS"));
  goesOn(requests[ends[2]! - 1]!, requests[ends[2]!]!, "from there the conversation only grows again");
});

for (const [whose, skill_id, words] of [["Coding's own", "coding-review-change", "do not invent findings"], ["another plugin's", "work-report", "at most three next steps"]] as const) test(`${whose} Skill picked for a message is told there, once while it is picked, and holds no longer after`, { timeout: 120_000 }, async t => {
  const { f, requests, say, ends, skill } = await conversation(t, "Coding", [() => "Hello.", read("a.txt"), () => "So.", read("a.txt"), () => "Again.", () => "Plain.", () => "Yes."], { thinking: true }), pick = await skill(skill_id);
  await writeFile(join(f.directory, "a.txt"), "NOTE_a\n".repeat(40));
  const told = () => JSON.stringify(requests.at(-1)!.messages).split(words).length - 1, none = () => JSON.stringify(requests.at(-1)!.messages).split("Nothing is given under this name now").length - 1;
  await say("Hello?"); assert.equal(told(), 0);
  const before = none();
  await say("Do it that way.", pick.now); assert.equal(told(), 1);
  await say("And this one.", pick.now); assert.deepEqual([told(), none()], [1, before], "picked again, it stands");
  await say("Now without it."); assert.deepEqual([told(), none()], [1, before + 1]);
  await say("Fine?"); assert.equal(none(), before + 1);
  for (const [round, end] of ends.slice(0, -1).entries()) goesOn(requests[end - 1]!, requests[end]!, `round ${round + 2}`);
  assert.equal(new Set([...JSON.stringify(requests.at(-1)).matchAll(/THOUGHT_\d+/g)].map(([thought]) => thought)).size, requests.length - 1);
});

test("a Skill that still applies is told again after a compaction took it out; one that was for that message alone is not", { timeout: 180_000 }, async t => {
  const { f, project, coding, requests, say, ends, open, skill } = await conversation(t, "Coding", [read("a.txt"), read("a.txt"), () => "So.", () => "Again.", read("a.txt"), read("a.txt"), () => "Still.", () => "Plain."]);
  const words = "do not invent findings", pick = await skill("coding-review-change"), compact = async () => assert.deepEqual((await f.call(project, `${coding}/${await open()}/compact`, {})).body, { status: "compacted" });
  const has = () => { const last = requests.at(-1)!; assert.ok(holds(last, "THE_SNAPSHOT")); return holds(last, words); };
  await writeFile(join(f.directory, "a.txt"), "NOTE_a\n".repeat(1500));
  await say("Do it that way.", pick.now); await compact();
  await say("And this one.", pick.now); assert.ok(has(), "it applies here too");
  await say("Read on.", pick.now); goesOn(requests[ends[1]! - 1]!, requests[ends[1]!]!, "the next round"); await compact();
  await say("Now without it."); assert.ok(!has());
});

for (const [who, compacted] of [["Coding", false], ["Coding", true], ["the Assistant", false]] as const) test(`a round ${who} goes on with by itself once a wait is over works by the Skill picked for the one that waited${compacted ? ", compacted meanwhile" : ""}`, { timeout: 120_000 }, async t => {
  // Coding chooses its session's Skills for the round that goes on too. The Assistant's is with the message it was picked for.
  const [skill_id, words] = who === "Coding" ? ["coding-review-change", "do not invent findings"] : ["work-report", "at most three next steps"];
  const { f, project, coding, requests, script, say, ends, open, skill, settled } = await conversation(t, who, [read("a.txt"), read("a.txt"),
    look, said => ({ name: "board-plan", input: { ...board(said), nodes: [{ id: "one", title: "Read the export", dependsOn: [] }] } }), who === "Coding" ? () => ({ name: "board-open", input: { node: "one" } }) : at("one", "running"),
    () => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.file-present", params: { path: "ready.txt" } }], reason: "The export" } }), () => "Waiting for the export.",
    look, at("one", "succeeded"), () => "It is there.", () => "Yes."]), pick = await skill(skill_id);
  await writeFile(join(f.directory, "a.txt"), "NOTE_a\n".repeat(1500));
  await say("Report on the export once it is there.", pick.now);
  if (compacted) assert.deepEqual((await f.call(project, `${coding}/${await open()}/compact`, {})).body, { status: "compacted" });
  await writeFile(join(f.directory, "ready.txt"), "EXPORT\n");
  await until(() => script.length <= 1, () => `the session goes on: ${script.length} left`);
  if (who === "the Assistant") await settled();
  const on = requests[ends[0]!]!, given = roundSourceTexts(JSON.stringify(on)).filter(text => text.includes(words));
  assert.ok(given.length === 1 && holds(on, "THE_SNAPSHOT") === compacted);
  assert.ok(!roundSourceTexts(JSON.stringify(on)).some(text => text.startsWith("Nothing is given under this name now")), "it is not said to hold no longer");
  await say("Is all done?");
  assert.ok(roundSourceTexts(JSON.stringify(requests.at(-1)!)).some(text => text.startsWith("Nothing is given under this name now")), "it was not picked for this one");
});

for (const [who, meanwhile] of [["Coding", "nothing"], ["Coding", "another"], ["Coding", "compacted"], ["the Assistant", "nothing"], ["the Assistant", "another"], ["the Assistant", "off"]] as const) test(`${who} goes on with what a part brought by the Skill picked for the round that handed it out, whatever the person asked in between (${meanwhile})`, { timeout: 180_000 }, async t => {
  let role = "";
  const back = Promise.withResolvers<void>(), none = "Nothing is given under this name now";
  // Coding carries what its session chose of another plugin's into the round that goes on; its own is with the message it was picked for.
  const report = ["work-report", "at most three next steps"] as const, [[picked, words], [another, others]] = who === "Coding" ? [["coding-review-change", "do not invent findings"], report] as const : [report, ["summarize", "Write one brief paragraph covering"]] as const;
  t.after(() => back.resolve());
  const { f, project, coding, requests, parts, script, say, skill, open, quiet } = await conversation(t, who, [
    ...(who === "Coding" ? [() => ({ name: "board-open", input: { id: "notes", title: "Check the notes", onFailure: "block-for-human" } })] : []),
    () => ({ name: "delegate-work", input: { title: "Release notes", brief: "CHECK_THE_NOTES against the change list.", acceptance: "EVERY_FIX_IS_IN", role } }),
    () => "The proofreader is checking them.", () => "Two.", said => who === "Coding" ? finish(script, "The notes are complete.")(said) : "The notes are complete.", () => "Yes."],
    { part: { brief: "CHECK_THE_NOTES", asked: "HAVE_THEM_CHECKED", script: [async () => { await back.promise; return "ONE_FIX_IS_MISSING"; }] } });
  role = proofreader(f.home, project);
  const pick = await skill(picked), other = await skill(another);
  await say("HAVE_THEM_CHECKED", pick.now);
  await say("HAVE_THEM_CHECKED, and what is one and one?", meanwhile === "another" ? other.now : {});
  if (meanwhile === "compacted") assert.deepEqual((await f.call(project, `${coding}/${await open()}/compact`, {})).body, { status: "compacted" });
  if (meanwhile === "off") await pick.off();
  const before = requests.length;
  back.resolve();
  await until(() => script.length <= 1, () => `it goes on by itself: ${script.length} left, ${parts.length} of the part`);
  await quiet();
  // What the conversation says last of each: the Skill's text stands where nothing after it ends it.
  const said = (request: CodingProviderRequest) => roundSourceTexts(JSON.stringify(request)).flatMap(text => text.includes(words) ? ["picked"] : text.includes(others) ? ["other"] : text.startsWith(none) ? ["none"] : []);
  const on = requests[before]!;
  assert.ok(holds(on, "ONE_FIX_IS_MISSING"));
  assert.deepEqual(said(on), { nothing: ["picked", "none", "picked"], another: ["picked", "other", "none", "picked", "none"], compacted: ["none", "picked"], off: ["none"] }[meanwhile]);
  // One thing still differs: a round the Host starts is not offered what rests on the person's asking.
  const same = (request: CodingProviderRequest) => ({ ...request, tools: request.tools!.filter(one => one.name !== "erase-from-memory") });
  if (meanwhile === "nothing" || meanwhile === "another") goesOn(same(requests[before - 1]!), same(on), "the round it goes on with");
  await say("Is all done?");
  assert.deepEqual(said(requests.at(-1)!), [...said(on), ...(meanwhile === "off" ? [] : ["none"])], "it was not picked for this one");
});

for (const another of [false, true]) test(`a plugin that only declares its AI goes on with what a part brought by the Skill picked for the round that handed it out, ${another ? "not by another picked" : "whatever the person asked"} in between`, { timeout: 60_000 }, async t => {
  const back = Promise.withResolvers<string>(), w = await world(t, { parent: [() => step, () => handOut(), () => "Handed out.", () => "Two."], part: [() => back.promise] });
  t.after(() => back.resolve("Too late."));
  const way = (skill_id: string): SkillSelection => ({ source: { kind: "plugin", plugin_id: "fa7e1fbf-0390-47e5-858a-02820dd16f03" }, skill_id, install_id: "writing-install" });
  // The person's pick for one message, as their page names it to the Host.
  const say = async (task: string, ...skills: SkillSelection[]) => {
    w.holds({ skillCatalog: { consumer: "agent", named: skills, list: async (_consumer, refs = []) => refs.map(ref => ({ ref, name: ref.skill_id, description: "", applies_to: "both", user_invocable: true, tools: [], resources: [], connector_categories: [], runs_scripts: false,
      excerpt: "", state: "auto", settings_revision: 1, pack: { plugin_id: ref.source.plugin_id, title: "Writing", publisher_label: "Example", scope: "project" }, availability: { available: true } })),
      readBodies: async (_consumer, refs) => refs.map(ref => ({ ok: true, ref, name: ref.skill_id, body: `THE_WAY_OF_${ref.skill_id}` })) } });
    w.asks({ skills });
    await w.ended((await w.start(task)).ref);
  };
  await say("WRITE_THE_REPORT", way("figures"));
  await say("What is one and one?", ...another ? [way("letters")] : []);
  const at = w.seen.parent.length;
  back.resolve("The figure is right.");
  await until(async () => (await w.rounds())[2]?.ended_at, () => "it goes on");
  const on = JSON.stringify(w.seen.parent[at]), told = roundSourceTexts(on).flatMap(text => /THE_WAY_OF_\w+/u.exec(text) ?? (text.startsWith("Nothing is given under this name now") ? ["none"] : []));
  assert.ok(on.includes("The figure is right."));
  assert.deepEqual(told, another ? ["THE_WAY_OF_figures", "THE_WAY_OF_letters", "none", "THE_WAY_OF_figures", "none"] : ["THE_WAY_OF_figures", "none", "THE_WAY_OF_figures"]);
  assert.deepEqual(w.failures, []);
});

test("a round Coding goes on with goes by the Goal of the one that waited, read by range where it is long; while that is archived none starts, and the person hears why", { timeout: 180_000 }, async t => {
  const read = (length: number): Step => () => ({ name: "read-round-text", input: { id: "coding-goal", offset: 30_000, length } }), heard: string[] = [], ASKED = "Report on the export once it is there.";
  // The Host's own look at what is new in the project answers from beside the script.
  const own = (next: Step): Step => said => said.includes(ASKED) ? next(said) : (script.unshift(own(next)), "{}");
  const { f, project, coding, requests, script, say, open, goal } = await conversation(t, "Coding", ([look, said => ({ name: "board-plan", input: { ...board(said), nodes: [{ id: "one", title: "Read the export", dependsOn: [] }] } }), () => ({ name: "board-open", input: { node: "one" } }),
    () => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.file-present", params: { path: "ready.txt" } }], reason: "The export" } }), () => "Waiting for the export.", read(8_000), said => { heard.push(said); return "It is there."; }] as Step[]).map(own), { plugins: ["coding", "goals"].map(builtinPluginUuid) });
  const kept = await goal("g1", "every endpoint keeps its shape. ".repeat(1_000) + "THE_LAST_OF_IT"), sent = () => requests.filter(request => holds(request, ASKED)).length;
  await say(ASKED);
  const page = `${coding}/${await open()}`, before = sent(), queued = async () => (await f.call<{ session: { queued: { wait_id: string; note?: string } | null } }>(project, page)).body.session.queued;
  assert.ok(!requests.some(request => holds(request, ASKED) && holds(request, "THE_LAST_OF_IT")), "it is too long to be said");
  await kept.archive(true);
  await writeFile(join(f.directory, "ready.txt"), "EXPORT\n");
  await until(async () => Boolean((await queued())?.note), () => "it is held");
  const { wait_id, note } = (await queued())!, press = () => f.call<{ code?: string; error?: string }>(project, `${page}/queued`, { action: "start", wait_id }), refused = await press();
  assert.deepEqual([refused.body.code, note!.includes(refused.body.error!), sent()], ["agent.material_unreadable", true, before]);
  await kept.archive(false);
  assert.equal((await press()).status, 200);
  await until(() => script.length === 0, () => `it goes on: ${script.length} left`);
  assert.ok(heard[0]!.includes("THE_LAST_OF_IT"));
});

test("the list of the project's materials Coding was given leaves the conversation once the person turns listing off for its AI: a round that goes on is not given it either", { timeout: 120_000 }, async t => {
  const { f, project, requests, script, say, shelved } = await conversation(t, "Coding", [look, said => ({ name: "board-plan", input: { ...board(said), nodes: [{ id: "one", title: "Read the export", dependsOn: [] }] } }), () => ({ name: "board-open", input: { node: "one" } }),
    () => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.file-present", params: { path: "ready.txt" } }], reason: "The export" } }), () => "Waiting for the export.", () => "It is there."]);
  await shelved("terms.txt", "Pay within a month.", "TERMS_OF_SALE");
  await say("Report on the export once it is there.");
  const lists = (request: CodingProviderRequest) => roundSourceTexts(JSON.stringify(request)).filter(text => text.includes("knowledge_catalog")).length;
  assert.equal(lists(requests.at(-1)!), 1);
  await allowClientActions(f.host, "agent:prologue", project, [{ capability_id: "knowledge.list", provider_id: "system.knowledge" }], false);
  await writeFile(join(f.directory, "ready.txt"), "EXPORT\n");
  await until(() => script.length === 0, () => `it goes on: ${script.length} left`);
  assert.equal(lists(requests.at(-1)!), 0);
});

test("a round the person has Coding go on with before its wait is over works by the Skill picked for the one that waited", { timeout: 120_000 }, async t => {
  const words = "do not invent findings";
  const { f, project, coding, requests, say, open, skill } = await conversation(t, "Coding", [
    look, said => ({ name: "board-plan", input: { ...board(said), nodes: [{ id: "one", title: "Read the export", dependsOn: [] }] } }), () => ({ name: "board-open", input: { node: "one" } }),
    () => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.file-present", params: { path: "never.txt" } }], reason: "The export" } }), () => "Waiting for the export.", () => "Without it, then.", () => "Yes."]), pick = await skill("coding-review-change");
  await say("Report on the export once it is there.", pick.now);
  const at = `${coding}/${await open()}`, before = requests.length;
  const { body: { session: { queued } } } = await f.call<{ session: { queued: { wait_id: string } } }>(project, at);
  const started = await f.call(project, `${at}/queued`, { action: "start", wait_id: queued.wait_id });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  await until(() => requests.length > before, () => "it goes on");
  const told = (request: CodingProviderRequest) => roundSourceTexts(JSON.stringify(request)), none = "Nothing is given under this name now";
  assert.deepEqual([told(requests[before]!).filter(text => text.includes(words)).length, told(requests[before]!).some(text => text.startsWith(none))], [1, false]);
  await say("Is all done?");
  assert.ok(told(requests.at(-1)!).some(text => text.startsWith(none)), "it was not picked for this one");
});

for (const who of ["Coding", "the Assistant"] as const) test(`a Skill ${who} was given goes from the conversation, with all it was thought to, once the person turns it off`, { timeout: 120_000 }, async t => {
  const { requests, say, ends, skill } = await conversation(t, who, [() => "So.", () => "Plain.", () => "Yes.", () => "No."], { thinking: true }), pick = await skill("work-report"), words = "at most three next steps";
  await say("Do it that way.", pick.now); await say("Now without it.");
  assert.ok(holds(requests[0]!, words) && holds(requests.at(-1)!, words) && holds(requests.at(-1)!, "THOUGHT_"));
  goesOn(requests[ends[0]! - 1]!, requests[ends[0]!]!, "the next round");
  await pick.off();
  await say("And now?");
  assert.ok(!holds(requests.at(-1)!, words) && !holds(requests.at(-1)!, "THOUGHT_") && holds(requests.at(-1)!, "Now without it."));
  await say("Fine?");
  goesOn(requests[ends[2]! - 1]!, requests[ends[2]!]!, "from there it only grows again");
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
