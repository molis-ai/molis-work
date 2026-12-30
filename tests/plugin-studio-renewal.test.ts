import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { PLUGIN_STUDIO_HOME_TABLES, PLUGIN_STUDIO_PERMISSIONS, PLUGIN_STUDIO_PROVIDER_ID, pluginStudioActionProvider, StudioDrafts, StudioQa, type PluginStudioPorts, type StudioRenewal, type StudioRound } from "@molis-ai/molis-work-plugin-studio";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { writeExpenses } from "./fixtures/studio-expenses.js";

// Batch 114-2: once the work is done and QA has seen it, the plugin the person tries takes the new version. The Studio says when; what the
// person agreed to, the swap and the way back are the installation service's (tests/security-invariants-plugin-trial.test.ts).
registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);

async function studio(t: TestContext, given: { trial?: boolean; rehearsal?: { ok: boolean; reason?: string }; outcome?: StudioRenewal | null } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "studio-renewal-"))), partition = () => join(home, "projects", "personal"), done: string[] = [];
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const drafts = new StudioDrafts(home, partition), qa = new StudioQa(home), service = new ActionService();
  const draft = await drafts.create("Expenses"), { build_uuid } = draft;
  let finished!: () => void, current = false, settled!: () => void;
  const over = new Promise<void>(resolve => { settled = resolve; });
  const ports = {
    // The Host says when the work a message is for is done (`StudioCall.finished`).
    agent: () => ({ speaker: () => undefined, lastSaid: () => null, async send(round: StudioRound) { finished = round.finished ?? (() => {}); return { session_id: "s", run_id: "r" }; }, whileStill: (_build: string, _session: string, work: () => Promise<unknown>) => work() }),
    catalog: () => ({ installed: () => ({ manifest: {}, trial: given.trial ?? true, content: "one", off: [] }) }),
    sandbox: () => ({ async start() { return { ok: true, problems: [], actions: [], views: [] }; }, async rehearse() { done.push("rehearsed"); const { ok, reason = "" } = given.rehearsal ?? { ok: true }; if (!ok) queueMicrotask(settled); return { ok, problems: ok ? [] : [{ code: "read-failed", text: reason }] }; } }),
    trials: () => ({ current: () => current, async renew(_version: unknown, call: { assertCurrent(): void }) { call.assertCurrent(); done.push("renewed"); if (given.outcome === undefined || given.outcome === null) current = true; queueMicrotask(settled); return given.outcome ?? null; } }),
  } as unknown as PluginStudioPorts;
  service.registerProvider(pluginStudioActionProvider(home, partition, ports));
  const caller = (audience: "user" | "agent" | "mcp"): ActionCallContext => ({ actor_id: audience === "user" ? LOCAL_PERSON_ACTOR_ID : "agent:prologue", project_id: null, audience, principal: audience === "user" ? simulatedPrincipal("user") : audience === "mcp" ? simulatedPrincipal("mcp", "mcp:x") : { kind: "system" }, permissions: [...PLUGIN_STUDIO_PERMISSIONS], locale: "en" });
  const call = <T>(name: string, input: object, audience: "user" | "agent" | "mcp" = "user") => service.invoke(caller(audience), { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: `plugin_builder.${name}` }, input) as Promise<T>;
  await writeExpenses(drafts.folders(build_uuid).draft, draft.plugin_uuid);
  assert.equal((await call<{ ok: boolean }>("build", { build_uuid })).ok, true);
  await call("session.send", { build_uuid, text: "Add a row" });
  const [one] = qa.save(build_uuid, [{ statement: "Adds a row", expected: "One row more" }]);
  return { build_uuid, done, call,
    record: (result: "passed" | "failed" | "unverifiable") => { qa.record(build_uuid, drafts.version(build_uuid)!, "s", [{ requirement_id: one!.requirement_id, result, evidence: "looked" }]); },
    change: async () => { await appendFile(join(drafts.folders(build_uuid).draft, "src/index.ts"), "\nglobalThis.console.debug(\"another version\");\n"); assert.equal((await call<{ ok: boolean }>("build", { build_uuid })).ok, true); return drafts.version(build_uuid)!; },
    version: () => drafts.version(build_uuid)!, finish: () => { finished(); }, over: () => over,
    installed: async () => (await call<{ installed: { current: boolean; renewal: StudioRenewal | null } }>("drafts.get", { build_uuid })).installed };
}
/** Lets what was started after the answer come to where it would have acted. */
const later = async () => { for (let turn = 0; turn < 20; turn += 1) await new Promise(resolve => setImmediate(resolve)); };

test("a better version goes in only once QA has seen it: what is unchecked or failed stays out", async t => {
  const h = await studio(t);
  h.finish();
  h.record("failed");
  h.finish();
  await later();
  assert.deepEqual(h.done, []);
  assert.partialDeepStrictEqual(await h.installed(), { current: false, renewal: null }, "the page can offer it all the same");
  h.record("passed");
  h.finish();
  await h.over();
  await later();
  assert.deepEqual(h.done, ["rehearsed", "renewed"], "tried on a copy first");
  assert.partialDeepStrictEqual(await h.installed(), { current: true, renewal: null });
});

test("what only the person can check does not hold it back", async t => {
  const h = await studio(t);
  h.record("unverifiable");
  h.finish();
  await h.over();
  assert.deepEqual(h.done, ["rehearsed", "renewed"]);
});

test("a version that loses the person's data on the copy never reaches what they use, and the page says why", async t => {
  const h = await studio(t, { rehearsal: { ok: false, reason: "expenses.list no longer reads" } });
  h.record("passed");
  h.finish();
  await h.over();
  await later();
  assert.deepEqual(h.done, ["rehearsed"]);
  assert.partialDeepStrictEqual(await h.installed(), { current: false, renewal: { state: "kept", reason: "expenses.list no longer reads" } });
});

test("whoever makes a version hears that it cannot take the other one's place as they test it, once for each version", async t => {
  const h = await studio(t, { rehearsal: { ok: false, reason: "expenses.list no longer reads" } }), tested = () => h.call<{ replaces?: { ok: boolean; problems: { text: string }[] } }>("sandbox.test", { build_uuid: h.build_uuid });
  assert.partialDeepStrictEqual((await tested()).replaces, { ok: false, problems: [{ text: "expenses.list no longer reads" }] });
  await tested();
  assert.deepEqual(h.done, ["rehearsed"]);
  await h.change();
  await tested();
  assert.deepEqual(h.done, ["rehearsed", "rehearsed"]);
});

test("one that asks for more waits for the person's sheet; another build leaves that behind", async t => {
  const h = await studio(t, { outcome: { state: "asks_more" } });
  h.record("passed");
  h.finish();
  await h.over();
  await later();
  assert.partialDeepStrictEqual(await h.installed(), { current: false, renewal: { state: "asks_more" } });
});

test("what the person keeps for good is replaced by nobody but them", async t => {
  const h = await studio(t, { trial: false });
  h.record("passed");
  h.finish();
  await later();
  assert.deepEqual(h.done, []);
});

test("what an outside tool asked for is made and checked, and waits for the person to put it in", async t => {
  const h = await studio(t);
  await h.call("session.send", { build_uuid: h.build_uuid, text: "Change the total" }, "mcp");
  h.record("passed");
  h.finish();
  await later();
  assert.deepEqual(h.done, []);
  assert.partialDeepStrictEqual(await h.installed(), { current: false, renewal: null }, "the page offers it");
});

test("going back to an earlier version puts that one in, tried on a copy like any other", async t => {
  const h = await studio(t), before = h.version();
  h.record("passed");
  assert.notEqual(await h.change(), before);
  assert.equal((await h.call<{ ok: boolean; version: string }>("builds.restore", { build_uuid: h.build_uuid, version: before })).version, before);
  await h.over();
  await later();
  assert.deepEqual(h.done, ["rehearsed", "renewed"]);
  assert.partialDeepStrictEqual(await h.installed(), { current: true, renewal: null });
});
