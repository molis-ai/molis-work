import { runStreamState } from "../horizontal/agent-host/dist/adapters/prologue-stream.js";
import { roundReadResults } from "../horizontal/agent-host/dist/adapters/prologue-action-invocation.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SkillCatalog, homeAgentDefinitions, type CatalogSkill } from "@molis-ai/molis-work-app-local-host/testing";
import type { ActionCallContext, ActionSkillRound } from "@molis-ai/molis-work-contracts/platform/actions";
import { SKILL_AUTHORED_PLUGIN_UUIDS, skillAutoChars, SKILLS_PERMISSIONS, SKILLS_PROVIDER_ID, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { createHash } from "node:crypto";
import { applyRunEvent, emptyPrologueStreamState, type PrologueEvent } from "@molis-ai/molis-work-service-agent-host/testing";

// Skill selection (specs/prologue-strategies/skill.md): the AI picks by the task, the catalog keeps the text budget and the person's choices.

const skillOf = (id: string): CatalogSkill => ({
  ref: { source: { kind: "plugin", plugin_id: "242f7cad-0dfb-433e-9cec-78141a7051e4" }, install_id: "install", skill_id: id },
  declaration: { skill_id: id, name: `Skill ${id}`, summary: id, description: `Does ${id}`, applies_to: "both", tools: [] }, body: `Body of ${id}`,
  pack: { plugin_id: "242f7cad-0dfb-433e-9cec-78141a7051e4", title: "Examples", publisher_label: "Example", scope: "project" }, availability: { available: true },
  assertCurrent: () => undefined });

async function withCatalog(run: (catalog: SkillCatalog, skills: CatalogSkill[], definitions: ReturnType<typeof homeAgentDefinitions>) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), "skill-selection-"));
  try {
    const definitions = homeAgentDefinitions(home), skills = ["a", "b", "c", "d", "e", "m"].map(skillOf);
    for (const skill of skills) definitions.skills.set("project-a", "install", skill.ref.skill_id, skill.ref.skill_id === "m" ? "manual" : "auto", "person");
    await run(new SkillCatalog({ definitions, withSkills: async (_caller, use) => use(skills), resource: () => new Uint8Array() }), skills, definitions);
  } finally { await rm(home, { recursive: true, force: true }); }
}
const agent = (round: ActionSkillRound): ActionCallContext => ({ actor_id: "assistant", project_id: "project-a", audience: "agent", principal: { kind: "assistant" }, permissions: [...SKILLS_PERMISSIONS], skill_round: round });
const outcome = async (catalog: SkillCatalog, caller: ActionCallContext, ...skills: CatalogSkill[]) =>
  (await catalog.readBodies(caller, skills.map(skill => skill.ref))).results.map(result => result.ok ? "ok" : result.reason);
/** Code points of one test Skill's body (`Body of a`). */
const BODY = [..."Body of a"].length;

test("S-skill-catalog: readSource strips frontmatter only from an installed package, not from a system pack or a Skill written in settings", async () => {
  await withCatalog(async (catalog, [system, mine, installed]) => {
    system!.body = "---\n\n# system body";
    mine!.pack.plugin_id = SKILL_AUTHORED_PLUGIN_UUIDS.project; mine!.pack.authored_here = true; mine!.body = "---\n\n# written body";
    installed!.body = "---\nversion: 1\n---\n\n# imported body";
    const caller = agent({ consumer: "assistant", named: [], round: "source-round" });
    assert.equal((await catalog.readSource(caller, system!.ref)).body, "---\n\n# system body");
    assert.equal((await catalog.readSource(caller, mine!.ref)).body, "---\n\n# written body");
    assert.equal((await catalog.readSource(caller, installed!.ref)).body, "# imported body");
  });
});

test("SKL-02 D-15: a round's own automatic Skills have a text budget from its model's window, not a count", async () => {
  await withCatalog(async (catalog, [a, b, c, d, e], definitions) => {
    assert.ok(skillAutoChars(8_000) >= 1 && skillAutoChars(200_000) > skillAutoChars(8_000), "a larger window gives a larger budget");
    // Within the budget there is no count: five different ones in one round.
    const wide = agent({ consumer: "assistant", named: [], round: "wide", auto_chars: skillAutoChars(200_000) });
    const all = await catalog.readBodies(wide, [a!, b!, c!, d!, e!].map(skill => skill.ref));
    assert.deepEqual([all.results.map(result => result.ok), all.cut], [[true, true, true, true, true], undefined], "more than three, nothing cut");
    // Past the budget the rest are cut in the order asked — the AI's order of relevance — and the answer says how many.
    const narrow = agent({ consumer: "assistant", named: [], round: "narrow", auto_chars: 2 * BODY });
    const first = await catalog.readBodies(narrow, [a!, b!, c!, d!].map(skill => skill.ref));
    assert.deepEqual([first.results.map(result => result.ok ? "ok" : result.reason), first.cut], [["ok", "ok", "over_limit", "over_limit"], 2]);
    assert.deepEqual(await outcome(catalog, narrow, a!), ["ok"], "reading one again takes nothing more");
    assert.deepEqual(await outcome(catalog, narrow, e!), ["over_limit"], "and the budget stays spent for the rest of the round");
    assert.deepEqual(await outcome(catalog, agent({ consumer: "assistant", named: [], round: "next", auto_chars: 2 * BODY }), c!), ["ok"], "another round starts from zero");
    // Each pick is recorded as used once; a cut one is not.
    assert.deepEqual(["a", "b", "c", "d", "e"].map(id => definitions.skills.uses("install", id).length), [2, 2, 2, 1, 1]);
    assert.equal(definitions.skills.uses("install", "a")[0]?.caller, "assistant");
  });
});

test("SKL-02 D-15: the cut follows the order asked — after the first that does not fit, a smaller one behind it is cut too", async () => {
  await withCatalog(async (catalog, [a, b, c, d], definitions) => {
    // Bodies of different sizes: the second is too big for what is left, the third and fourth would still fit on their own.
    b!.body = `Body of b ${"x".repeat(40)}`;
    const round = agent({ consumer: "assistant", named: [], round: "mixed", auto_chars: 3 * BODY });
    const answer = await catalog.readBodies(round, [a!, b!, c!, d!].map(skill => skill.ref));
    assert.deepEqual([answer.results.map(result => result.ok ? "ok" : result.reason), answer.cut], [["ok", "over_limit", "over_limit", "over_limit"], 3]);
    assert.deepEqual(await outcome(catalog, round, c!), ["over_limit"], "a later call in the same round does not slip a less relevant one in");
    assert.deepEqual(await outcome(catalog, round, a!), ["ok"], "the one already read can be read again");
    assert.deepEqual(["a", "b", "c", "d"].map(id => definitions.skills.uses("install", id).length), [1, 0, 0, 0]);
  });
});

test("SKL-02 D-15 S-skill-catalog: a round without a budget reads no Skill of its own choice; the ones the person named still open", async () => {
  await withCatalog(async (catalog, [a, b, c], definitions) => {
    // Fail closed: a round number with no `auto_chars` is a round whose budget nobody set, not an unlimited one.
    const round = agent({ consumer: "assistant", named: [b!.ref], round: "no-budget" });
    const answer = await catalog.readBodies(round, [a!, b!, c!].map(skill => skill.ref));
    assert.deepEqual([answer.results.map(result => result.ok ? "ok" : result.reason), answer.cut], [["over_limit", "ok", "over_limit"], 2]);
    a!.declaration.resources = [{ path: "skills/a/references/x.md", role: "reference", media_type: "text/markdown", bytes: 0, sha256: createHash("sha256").update("").digest("hex") }];
    await assert.rejects(catalog.readResource(round, a!.ref, "skills/a/references/x.md"), (error: { details?: { reason?: string } }) => error.details?.reason === "over_limit",
      "its attached files neither");
    assert.equal(definitions.skills.uses("install", "a").length, 0, "nothing of its own choice is recorded as used");
  });
});

test("SKL-02 D-15: the budget counts the complete body and the separate account bindings the model receives", async () => {
  await withCatalog(async (catalog, [a]) => {
    a!.declaration.connector_categories = ["mail"];
    a!.body = "Body of a, sent from ~~mail";
    a!.category_accounts = new Map([["mail", [{ service_id: "mail", service_title: "Mail", connection_id: "conn-1", account_label: "me@example.com" }]]]);
    const wide = await catalog.readBodies(agent({ consumer: "assistant", named: [], round: "measure", auto_chars: skillAutoChars(200_000) }), [a!.ref]);
    const result = wide.results[0]!;
    assert.ok(result.ok);
    assert.equal(result.body, a!.body, "the account label must not be able to change instructions");
    assert.deepEqual(result.connections, [{ category: "mail", placeholders: ["~~mail"], selected: true,
      choices: [{ connection_id: "conn-1", label: "Mail · me@example.com" }] }]);
    const received = [...result.body].length + [...JSON.stringify(result.connections)].length;
    assert.ok(received > [...a!.body].length, "the separate binding uses part of the same budget");
    assert.deepEqual(await outcome(catalog, agent({ consumer: "assistant", named: [], round: "short", auto_chars: received - 1 }), a!), ["over_limit"],
      "a budget the stored body fits but the received one does not");
    assert.deepEqual(await outcome(catalog, agent({ consumer: "assistant", named: [], round: "exact", auto_chars: received }), a!), ["ok"]);
  });
});

test("SKL-01 SKL-02: Skills the person named are outside the count, and a manual Skill opens only by name", async () => {
  await withCatalog(async (catalog, [a, b, c, d, , manual]) => {
    assert.deepEqual(await outcome(catalog, agent({ consumer: "assistant", named: [], round: "r" }), manual!), ["not_named"], "an exact reference does not get past 仅手动");
    const round = agent({ consumer: "assistant", named: [manual!.ref, a!.ref], round: "named", auto_chars: 2 * BODY });
    assert.deepEqual(await outcome(catalog, round, manual!, a!, b!, c!, d!), ["ok", "ok", "ok", "ok", "over_limit"], "two named, outside the budget, and two of its own choice within it");
  });
});

test("SKL-11: a round the person asked to run without automatic Skills reads only the ones they named", async () => {
  await withCatalog(async (catalog, [a, b], definitions) => {
    const round = agent({ consumer: "coding", named: [b!.ref], round: "plain", auto: false });
    assert.deepEqual(await outcome(catalog, round, a!, b!), ["not_named", "ok"]);
    await assert.rejects(catalog.readResource(round, a!.ref, "skills/a/references/x.md"), (error: { details?: { reason?: string } }) => error.details?.reason === "not_named");
    assert.equal(definitions.skills.uses("install", "a").length, 0, "a refused read is no use");
  });
});

test("S-skill-catalog: a refused resource read takes no choice and records no use", async () => {
  const home = await mkdtemp(join(tmpdir(), "skill-selection-resource-"));
  try {
    const definitions = homeAgentDefinitions(home), skills = ["a", "b", "c", "d"].map(skillOf), a = skills[0]!;
    a.declaration.resources = [{ path: "skills/a/references/x.md", role: "reference", media_type: "text/markdown", bytes: 3, sha256: "0".repeat(64) }];
    for (const skill of skills) definitions.skills.set("project-a", "install", skill.ref.skill_id, "auto", "person");
    const catalog = new SkillCatalog({ definitions, withSkills: async (_caller, use) => use(skills), resource: () => { throw new Error("the file is missing"); } });
    const round = agent({ consumer: "assistant", named: [], round: "resource-round", auto_chars: 3 * BODY });
    await assert.rejects(catalog.readResource(round, a.ref, "skills/a/references/x.md"),
      (error: { details?: { reason?: string } }) => error.details?.reason === "resource_invalid");
    assert.equal(definitions.skills.uses("install", "a").length, 0, "a refused resource read is no use");
    assert.deepEqual(await outcome(catalog, round, skills[1]!, skills[2]!, skills[3]!), ["ok", "ok", "ok"],
      "the refused read took none of the round's budget");
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("SKL-02: a read that is no round's own (no round number) is neither counted nor recorded", async () => {
  await withCatalog(async (catalog, [a, b, c, d], definitions) => {
    // The freeze of a round's list and the person's preview read with a `skill_round` that carries no number.
    assert.deepEqual(await outcome(catalog, agent({ consumer: "assistant", named: [] }), a!, b!, c!, d!), ["ok", "ok", "ok", "ok"]);
    assert.equal(definitions.skills.uses("install", "a").length, 0);
  });
});

const READ = { capability_id: skillCatalogActions.readBodies.capability_id, provider_id: SKILLS_PROVIDER_ID };

test("SKL-11: what a round read from the catalog comes from its own tool calls, never from another tool's look-alike result", () => {
  const state = emptyPrologueStreamState(), at = "2026-11-14T00:00:00.000Z";
  const a = skillOf("a").ref, b = skillOf("b").ref;
  const answer = (...rows: object[]) => JSON.stringify({ results: rows });
  // A round's own action tool, as the Host names it: the capability, then the digest of exactly whose capability it is.
  const direct = "act__" + READ.capability_id.replace(/[^A-Za-z0-9_-]+/g, "_") + "__" + createHash("sha256").update(JSON.stringify([READ.provider_id, READ.capability_id])).digest("hex").slice(0, 12);
  const events: PrologueEvent[] = [
    { type: "tool-call", call: { id: "c1", name: direct, input: { refs: [a, b] } } },
    { type: "tool-result", callId: "c1", name: direct, outcome: "returned", text: answer({ ref: a, ok: true, name: "Skill a", body: "…" }, { ref: b, ok: false, reason: "over_limit" }) },
    { type: "tool-call", call: { id: "c2", name: "read-capability", input: { ...READ, input: { refs: [b, a] } } } },
    { type: "tool-result", callId: "c2", name: "read-capability", outcome: "returned", text: answer({ ref: b, ok: true, name: "Skill b", body: "…" }, { ref: a, ok: true, name: "Skill a", body: "…" }) },
    // Another capability answering in the catalog's shape, and a catalog read that failed: neither is a Skill the round used.
    { type: "tool-call", call: { id: "c3", name: "read-capability", input: { provider_id: "f2bb9b9a-536f-44ab-9eb0-513011d8a75e", capability_id: "other.read", input: {} } } },
    { type: "tool-result", callId: "c3", name: "read-capability", outcome: "returned", text: answer({ ref: skillOf("x").ref, ok: true, name: "Forged", body: "…" }) },
    { type: "tool-call", call: { id: "c4", name: direct, input: { refs: [skillOf("y").ref] } } },
    { type: "tool-result", callId: "c4", name: direct, outcome: "failed", text: answer({ ref: skillOf("y").ref, ok: true, name: "Failed", body: "…" }) },
  ] as PrologueEvent[];
  for (const event of events) applyRunEvent(state, event, at);
  assert.deepEqual(state.skill_reads, [{ ref: a, name: "Skill a", call_id: "c1" }, { ref: b, name: "Skill b", call_id: "c2" }]);
});

test("SKL-11: resource-only and paged catalog reads record each skill once without its content or accounts", async () => {
  const state = emptyPrologueStreamState(), controller = new AbortController(), paged = roundReadResults(controller.signal, 600);
  const a = skillOf("a").ref, b = skillOf("b").ref, refused = skillOf("c").ref;
  const material = "私有資料".repeat(500);
  const resource = { capability_id: skillCatalogActions.readResource.capability_id, provider_id: SKILLS_PROVIDER_ID };
  state.skill_read_pages = paged.skill_read_pages;
  const send = async (id: string, action: typeof READ, value: object, errorCode?: string) => {
    const events = [
      { type: "tool-call", call: { id, name: "read-capability", input: { ...action, input: {} } } },
      { type: "tool-result", callId: id, name: "read-capability", outcome: "returned", errorCode,
        text: await paged.encode(value, {} as never, { capability_id: action.capability_id, provider: { provider_id: action.provider_id } } as never, {}, { callId: id, signal: controller.signal, assertReadCurrent() {} }) },
    ] as PrologueEvent[];
    for (const event of events) applyRunEvent(state, event, "2026-11-14T00:00:00.000Z");
  };
  await send("denied", resource, { ref: refused, name: "C", content: "no" }, "skills.read_refused");
  await send("other", { ...resource, provider_id: "other" }, { ref: refused, name: "C", content: "no" });
  assert.deepEqual(state.skill_reads, []);
  await send("reference", resource, { ref: a, name: "A", path: "private", content: material });
  assert.deepEqual(state.skill_reads, [{ ref: a, name: "A", call_id: "reference" }]);
  await send("bodies", READ, { results: [{ ref: b, ok: true, name: "B", body: material, connections: [{ label: "private" }] },
    { ref: refused, ok: false, reason: "over_limit" }] });
  await send("again", resource, { ref: b, name: "B", path: "private", content: "short" });
  assert.deepEqual(state.skill_reads, [{ ref: a, name: "A", call_id: "reference" }, { ref: b, name: "B", call_id: "bodies" }]);
  controller.abort();
});

test("SKL-11: multiple successful reads fit one small pointer, with identities kept through replay and no contents on the receipt", async () => {
  const a = skillOf("a").ref, b = skillOf("b").ref;
  const controller = new AbortController();
  const budget = 400;
  const saved: NonNullable<ReturnType<typeof emptyPrologueStreamState>["skill_read_pages"]> = {};
  const pages = roundReadResults(controller.signal, budget, async (id, receipt) => { saved[id] = structuredClone(receipt); });
  const name = "非公開の実行記録".repeat(40);
  const body = "secret account data".repeat(500);
  const encoded = await pages.encode({ results: [{ ref: a, ok: true, name, body }, { ref: b, ok: true, name: "B", body }] },
    {} as never, { capability_id: READ.capability_id, provider: { provider_id: READ.provider_id } } as never, {}, { callId: "both", signal: controller.signal, assertReadCurrent() {} });
  assert.ok(Buffer.byteLength(encoded) <= budget, "an oversized pointer would be clipped by the SDK");
  assert.ok(!encoded.includes(name) && !encoded.includes("secret account data"));
  const events = [
    { type: "tool-call", call: { id: "both", name: "read-capability", input: { ...READ, input: { refs: [a, b] } } } },
    { type: "tool-result", callId: "both", name: "read-capability", outcome: "returned", text: encoded },
  ] satisfies PrologueEvent[];
  const state = runStreamState(false, pages);
  for (const event of events) applyRunEvent(state, event, null);
  assert.deepEqual(state.skill_reads, [{ ref: a, name, call_id: "both" }, { ref: b, name: "B", call_id: "both" }]);
  assert.ok(!JSON.stringify(saved).includes("secret account data"));
  controller.abort();
  const restored = runStreamState(false, { skill_read_pages: saved });
  for (const event of events) applyRunEvent(restored, event, null);
  assert.deepEqual(restored.skill_reads, state.skill_reads);
  const failed = runStreamState(false, { skill_read_pages: saved });
  for (const event of events) applyRunEvent(failed, event.type === "tool-result" ? { ...event, outcome: "failed" } : event, null);
  assert.deepEqual(failed.skill_reads, []);
  const invalid = runStreamState(false, { skill_read_pages: saved });
  for (const event of events) applyRunEvent(invalid, event.type === "tool-result" ? { ...event, callId: "other" }
    : event.type === "tool-call" ? { ...event, call: { ...event.call, id: "other" } } : event, null);
  assert.deepEqual(invalid.skill_reads, []);
  await assert.rejects(roundReadResults(new AbortController().signal, 24).encode({ body }, {} as never,
    { capability_id: READ.capability_id, provider: { provider_id: READ.provider_id } } as never, {}, { callId: "tiny", signal: new AbortController().signal }), /budget/);
});

test("S-skill-catalog: a multi-Skill page keeps precisely its successful reads and rechecks settings after discovery", async () => {
  await withCatalog(async (catalog, [a, b, c], definitions) => {
    a!.body = "a".repeat(2000);
    const controller = new AbortController(), pages = roundReadResults(controller.signal, 512);
    let check: (() => void) | undefined;
    const held = agent({ consumer: "assistant", named: [], round: "page", auto_chars: 2000 + BODY, hold_read: guard => { check = guard; } });
    const input = { refs: [a!.ref, b!.ref, c!.ref] };
    const result = await catalog.readBodies(held, input.refs);
    assert.deepEqual(result.results.map(row => row.ok), [true, true, false]);
    assert.ok(check);
    const view = { ...skillCatalogActions.readBodies, provider: { kind: "system", provider_id: SKILLS_PROVIDER_ID, title: "Skills" },
      availability: { available: true } } as const;
    let change = "c";
    const client = {
      discover: async () => [view],
      check: async () => definitions.skills.set("project-a", "install", change, "manual", "person"),
      invoke: async () => assert.fail("must not rerun the action"),
    };
    const tool = { callId: "many", signal: controller.signal };
    await assert.rejects(pages.encode(result, client, view, input, tool), /authority/u);
    assert.equal(Object.keys(pages.skill_read_pages).length, 0);
    const { id } = JSON.parse(await pages.encode(result, client, view, input, { ...tool, assertReadCurrent: check }));
    assert.ok((await pages.read(id, 0, 500))?.text, "a refused Skill was never part of the page's grant");
    change = "b";
    await assert.rejects(pages.read(id, 500, 500), { code: "skills.read_refused" });
    assert.deepEqual(["a", "b", "c"].map(key => definitions.skills.uses("install", key).length), [1, 1, 0]);
    controller.abort();
  });
});
