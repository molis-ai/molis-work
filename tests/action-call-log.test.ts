import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionError, bindActionClient, type ActionAvailability, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { LocalHost, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { expectingRefusal, recordedCallId, refusalExpected, withCallId, type CallContext } from "@molis-ai/molis-work-kernel";
import { feedQueryActions as q, feedSourceActions as s } from "@molis-ai/molis-work-plugin-feed";
import { FEED_ACTION_PERMISSIONS } from "./fixtures/feed-permissions.js";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionCallLog } from "../apps/local-host/dist/action-call-log.js";

import { hostOwnCall } from "./fixtures/principals.js";
const PROJECT = "project-call-log";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A call as the host settles it: the caller, plus the number of its operation. */
const idOf = (n: number) => `${n.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`;
const callBy = (projectId: string | null = null, over: Partial<CallContext> = {}): CallContext =>
  ({ actor_id: "web-user", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], call_id: randomUUID(), ...over });
const action = (capability_id: string, operation = "command") => ({ capability_id, provider_id: "system.test", operation, title: capability_id, provider_title: "测试" });
const refusal = (code: string, message: string) => ({ ok: false as const, code, message, refused: true as const });
const lines = (home: string) => readFileSync(join(home, "logs/action-calls.jsonl"), "utf8").trim().split("\n");
const logOf = async (label: string, run: (home: string, log: ActionCallLog) => void | Promise<void>): Promise<void> => {
  const home = mkdtempSync(join(tmpdir(), `action-call-log-${label}-`));
  try { await run(home, new ActionCallLog(home)); } finally { rmSync(home, { recursive: true, force: true }); }
};

test("commands that ran are recorded with caller, outcome and diagnostic id, successful queries are not, failed ones are, and inputs never reach the record", { timeout: 60_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "action-call-log-"));
  const dbPath = join(home, "project.db");
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  seedDemoBoard(dbPath, PROJECT);
  const reference = molisWorkHostProjectReference({ databasePath: dbPath, projectId: PROJECT });
  const caller: ActionCallContext = { actor_id: "web-user", project_id: PROJECT, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: FEED_ACTION_PERMISSIONS };
  const actions = bindActionClient(host.actionClient(reference), () => caller);
  try {
    const secret = "只在输入里出现的检索词";
    const { source } = await actions.invoke(s.register, { kind: "web_query", query: secret, name: "记录测试" });
    await assert.rejects(actions.invoke(s.disconnect, { source_id: source.source_id }), { code: "feed.source_invalid_state" });
    await host.actionClient(reference).discover(caller);
    // A page retrying the same refused command becomes one entry with a count, not a flood that pushes real entries out.
    for (let i = 0; i < 3; i++) await assert.rejects(actions.invoke(s.disconnect, { source_id: source.source_id }), { code: "feed.source_invalid_state" });
    // A read that works leaves nothing; a read that is turned away leaves a row, because someone is about to look for why.
    await actions.invoke(q.snapshot, {});
    await assert.rejects(actions.invoke(q.snapshot, { page_size: 0 }), { code: "actions.input_invalid" });

    const calls = host.callLog!.list(PROJECT);
    assert.deepEqual(calls.map(row => [row.capability_id, row.operation, row.ok, row.refused]),
      [[q.snapshot.capability_id, "query", false, true], [s.disconnect.capability_id, "command", false, undefined], [s.register.capability_id, "command", true, undefined]],
      "newest first: commands, and reads only when they failed");
    assert.equal(calls[1]!.count, 4);
    assert.ok(calls[1]!.last_at! >= calls[1]!.at);
    assert.equal(calls[1]!.code, "feed.source_invalid_state");
    assert.equal(calls[0]!.code, "actions.input_invalid");
    assert.equal(calls[2]!.actor_id, "web-user");
    assert.equal(calls[2]!.audience, "user");
    assert.equal(calls[2]!.provider_title, "Feed");
    for (const row of calls) assert.match(row.call_id, UUID, "every row carries the number of its operation");
    // The four identical failures were four operations: the folded row keeps the newest number and every distinct number, so any of them can be found.
    assert.equal(calls[1]!.call_ids!.length, 4);
    assert.equal(calls[1]!.call_ids!.at(-1), calls[1]!.call_id);
    assert.ok(calls[1]!.call_ids!.every(id => host.callLog!.find(id.slice(0, 8)).some(row => row.capability_id === s.disconnect.capability_id)));
    assert.deepEqual(host.callLog!.list(null), [], "another scope sees none of them");
    assert.ok(!readFileSync(join(home, "logs/action-calls.jsonl"), "utf8").includes(secret), "the input is never written");
  } finally {
    await host.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("two instances sharing a Home keep each other's records, and show consecutive repetitions as one entry", () => {
  const home = mkdtempSync(join(tmpdir(), "action-call-log-shared-"));
  const first = new ActionCallLog(home), second = new ActionCallLog(home);
  try {
    first.record(callBy(), action("a.run"), { ok: true });
    second.record(callBy(), action("b.run"), { ok: true });
    first.record(callBy(), action("b.run"), { ok: true });
    first.record(callBy(), action("b.run"), { ok: true });
    second.record(callBy(), action("c.run"), { ok: false, message: "拒绝" });
    first.record(callBy(), action("q.read", "query"), { ok: true });
    assert.deepEqual(first.list(null).map(row => [row.capability_id, row.count ?? 1]), [["c.run", 1], ["b.run", 3], ["a.run", 1]]);
    assert.equal(lines(home).map(line => JSON.parse(line)).length, 5, "every recorded call has an intact line");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("B-06 two processes append complete diagnostics after a shared start signal", { timeout: 30_000 }, () => logOf("processes", async home => {
  const moduleUrl = new URL("../apps/local-host/dist/action-call-log.js", import.meta.url).href;
  const writer = `
    import { ActionCallLog } from ${JSON.stringify(moduleUrl)};
    const log = new ActionCallLog(process.argv[1]);
    process.once("message", ({ caller, action, body, repeat, callIds }) => {
      const message = body.repeat(repeat);
      process.once("message", () => { for (const call_id of callIds) log.record({ ...caller, call_id }, action, { ok: false, message }); });
      process.send("ready");
    });
  `;
  // Many rows each, so that short rows are written while a long one is only partly visible (Linux shows a growing file before the write ends).
  const callIds = (count: number) => Array.from({ length: count }, () => randomUUID());
  const rows = [
    { caller: callBy(), action: action("a.run"), body: "short", repeat: 1, callIds: callIds(400) },
    { caller: callBy(), action: action("b.run"), body: "失败", repeat: 20_000, callIds: callIds(60) },
  ];
  const writers = rows.map(row => {
    const child = spawn(process.execPath, ["--input-type=module", "--eval", writer, home], {
      stdio: ["ignore", "ignore", "inherit", "ipc"], timeout: 20_000,
    });
    const ready = Promise.withResolvers<void>();
    child.once("message", message => { if (message === "ready") ready.resolve(); });
    const closed = new Promise<number | null>(resolve => {
      child.once("error", ready.reject);
      child.once("close", code => {
        ready.reject(new Error("writer exited before ready"));
        resolve(code);
      });
    });
    child.send(row);
    return { child, ready: ready.promise, closed };
  });
  try {
    await Promise.all(writers.map(writer => writer.ready));
    for (const { child } of writers) child.send("write");
    assert.deepEqual(await Promise.all(writers.map(writer => writer.closed)), [0, 0]);
  } finally {
    for (const { child } of writers) if (child.exitCode === null && child.signalCode === null) child.kill();
    await Promise.all(writers.map(writer => writer.closed));
  }
  const expected = rows.flatMap(row => row.callIds.map(id => [row.action.capability_id, id, row.body.repeat(row.repeat)])).sort();
  const file = lines(home).map(line => JSON.parse(line));
  assert.deepEqual(file.map(row => [row.capability_id, row.call_id, row.message]).sort(), expected);
  const reopened = new ActionCallLog(home).list(null);
  assert.deepEqual(reopened.flatMap(row => (row.call_ids ?? [row.call_id]).map(id => [row.capability_id, id, row.message])).sort(), expected);
}));

test("B-06 long diagnostic lines from different writers are complete and consecutive repetitions still fold", () => {
  const home = mkdtempSync(join(tmpdir(), "action-call-log-tail-"));
  const first = new ActionCallLog(home), second = new ActionCallLog(home);
  try {
    first.record(callBy(), action("a.run"), { ok: true });
    const long = "失败".repeat(20_000);
    second.record(callBy(), action("b.run"), { ok: false, message: long });
    first.record(callBy(), action("b.run"), { ok: false, message: long });
    assert.deepEqual(first.list(null).map(row => [row.capability_id, row.count ?? 1]), [["b.run", 2], ["a.run", 1]]);
    assert.equal(lines(home).map(line => JSON.parse(line)).length, 3);
    assert.equal(first.list(null)[0]!.message, long);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a command turned away before its handler ran leaves a 「未执行」 row, one whose handler ran and failed leaves a row without the mark, and neither hides the other", () => logOf("refused", (home, log) => {
  log.record(callBy(), action("a.disabled"), refusal("actions.plugin_disabled", "插件已停用"));
  log.record(callBy(), action("b.failed"), { ok: false, code: "b.failed", message: "处理器失败" });
  log.record(callBy(), action("c.cancelled"), refusal("actions.cancelled", "操作已取消"));
  log.record(callBy(), action("d.ok"), { ok: true });
  assert.deepEqual(log.list(null).map(row => [row.capability_id, row.ok, row.refused, row.code]),
    [["d.ok", true, undefined, undefined], ["c.cancelled", false, true, "actions.cancelled"], ["b.failed", false, undefined, "b.failed"], ["a.disabled", false, true, "actions.plugin_disabled"]],
    "every command is written, and only the ones that never began say so");
  assert.equal(lines(home).length, 4);
  assert.ok(lines(home).every(line => !/"input"|"result"/.test(line)), "a diagnostic row names who, what, how it ended and the error code, never content");
}));

test("PREP-108-01/03: a command cancelled, revoked or disabled before its handler started leaves a 「未执行」 row under the number of its operation, and a handler that ran and failed leaves one without the mark", { timeout: 60_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "action-call-log-before-handler-"));
  const dbPath = join(home, "project.db");
  let availability: ActionAvailability = { available: true };
  let opened = 0;
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null, actionAvailability: () => availability, onRuntimeOpen: () => { opened++; } });
  seedDemoBoard(dbPath, PROJECT);
  const reference = molisWorkHostProjectReference({ databasePath: dbPath, projectId: PROJECT });
  const caller: ActionCallContext = { actor_id: "web-user", project_id: PROJECT, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: FEED_ACTION_PERMISSIONS };
  const client = host.actionClient(reference);
  const register = { kind: "web_query" as const, query: "拒绝之前不会登记", name: "处理器之前被拒的记录测试" };
  // The operation the caller is in: after a refusal, its number is one a person can look up.
  const operation = async (id: string, run: () => Promise<unknown>, expected: Parameters<typeof assert.rejects>[1]) => withCallId(id, async () => {
    await assert.rejects(run(), expected);
    assert.equal(recordedCallId(), id, "the refusal left a row, so this number may be shown to a person");
  });
  try {
    const [aborted, revoked, disabled] = [idOf(9001), idOf(9002), idOf(9003)];
    const stopped = new Error("private preparation reason"), signal = AbortSignal.abort(stopped);
    await withCallId(aborted, async () => {
      await assert.rejects(client.invoke({ ...caller, signal }, s.register, register), error => error === stopped);
      assert.equal(recordedCallId(), aborted, "the actual original rejection has one findable diagnostic");
    });
    assert.equal(opened, 0, "a command already cancelled does not open its project or prepare its plugins");
    const homeId = idOf(9005);
    await operation(homeId, () => host.homeActionClient().invoke({ ...caller, actor_id: "home-person", project_id: null, signal }, s.register, register), error => error === stopped);
    const homeRefusal = host.callLog!.list(null).find(row => row.call_id === homeId)!;
    assert.deepEqual([homeRefusal.actor_id, homeRefusal.project_id, homeRefusal.capability_id, homeRefusal.code, homeRefusal.refused], ["home-person", null, s.register.capability_id, undefined, true]);
    assert.equal(opened, 0);
    assert.ok(!lines(home).some(line => line.includes("private preparation reason") || line.includes(register.query)), "a preparation refusal records no reason or input content");
    await operation(revoked, () => client.invoke({ ...caller, validate_authority: () => { throw new ActionError("actions.revoked", "授权已撤销", { text_key: "" }); } }, s.register, register), { code: "actions.revoked" });
    availability = { available: false, code: "actions.plugin_disabled", reason: "插件已停用" };
    await operation(disabled, () => client.invoke(caller, s.register, register), { code: "actions.plugin_disabled" });
    availability = { available: true };
    const refused = host.callLog!.list(PROJECT);
    assert.deepEqual(refused.map(row => [row.call_id, row.ok, row.refused === true]), [[disabled, false, true], [revoked, false, true], [aborted, false, true]],
      "no handler began, and each refusal is a row of its own under its own number");
    assert.deepEqual([refused[0]!.code, refused[1]!.code], ["actions.plugin_disabled", "actions.revoked"]);

    // A handler that ran is recorded, whichever way it ended, and does not carry the mark.
    const { source } = await client.invoke(caller, s.register, register) as { source: { source_id: string } };
    await assert.rejects(client.invoke(caller, s.disconnect, { source_id: source.source_id }), { code: "feed.source_invalid_state" });
    assert.deepEqual(host.callLog!.list(PROJECT).slice(0, 2).map(row => [row.capability_id, row.ok, row.code, row.refused]),
      [[s.disconnect.capability_id, false, "feed.source_invalid_state", undefined], [s.register.capability_id, true, undefined, undefined]]);
    assert.equal(host.callLog!.list(PROJECT).length, 5);
  } finally {
    await host.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("PREP-108-02/04: registered metadata does not start a Runtime or await Host policy, and an early scoped refusal is settled once", () => logOf("registered-metadata", async (_home, log) => {
  let opened = 0, policies = 0, providerPolicies = 0, snapshots = 0, effects = 0;
  const policy = Object.assign(() => { policies++; return { available: false, code: "actions.forbidden", reason: "Host policy" } as const; },
    { snapshotForDiscovery: () => { snapshots++; return () => ({ available: true } as const); } });
  const host = new LocalHost({ runtimeFactory: { open: () => { opened++; return {}; }, close: () => {} }, actionAvailability: policy,
    actionSettled: (caller, definition, outcome) => log.record(caller, definition, outcome) });
  const definition = areaAction("fixture.prepare.change");
  host.actionRegistry().registerProvider({ provider: { provider_id: "a18fb2f7-c6af-414c-85fa-9907303ff9b9", title: "Visible metadata", kind: "system" }, definitions: [definition],
    availability: () => { providerPolicies++; return { available: true }; },
    handlers: [{ ...definition, handle: () => { effects++; return "done"; } }] });
  const reference = { project_id: PROJECT, storage_key: "memory:prepare" }, caller = callBy(PROJECT, { actor_id: "prepare-person" });
  try {
    const rows = host.inspectActionMetadata(caller, reference);
    assert.equal(rows.find(row => row.capability_id === definition.capability_id)?.provider.title, "Visible metadata");
    assert.equal("availability" in rows[0]!, false, "registered declarations do not pretend to be an execution availability check");
    assert.deepEqual([opened, policies, providerPolicies, snapshots, effects], [0, 0, 0, 0, 0]);
    assert.throws(() => host.inspectActionMetadata({ ...caller, project_id: "another-project" }, reference), { code: "actions.scope_mismatch" });
    const client = host.actionClient(reference), other = { ...caller, actor_id: "another-person", project_id: "another-project", call_id: idOf(9006) };
    await withCallId(other.call_id, () => assert.rejects(client.invoke(other, definition, { privateInput: "never recorded" }), { code: "actions.scope_mismatch" }));
    const recorded = log.list("another-project");
    assert.equal(recorded.length, 1);
    assert.deepEqual([recorded[0]!.call_id, recorded[0]!.actor_id, recorded[0]!.project_id, recorded[0]!.title, recorded[0]!.refused],
      [other.call_id, "another-person", "another-project", definition.capability_id, true], "the unknown descriptor contains only the requested reference, not another project's definition");
    assert.deepEqual([opened, policies, providerPolicies, snapshots, effects], [0, 0, 0, 0, 0]);
  } finally { await host.close(); }
}));

test("PREP-108-01/02: cancellation, open failure or Host close during Runtime preparation retains one original refusal and starts no handler", { timeout: 60_000 }, () => logOf("preparation-wait", async (_home, log) => {
  for (const stage of ["cancel", "close", "failure"] as const) {
    let release!: (runtime: { opened: true }) => void, fail!: (error: unknown) => void, entered!: () => void, effects = 0;
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const opening = new Promise<{ opened: true }>((resolve, reject) => { release = resolve; fail = reject; });
    const host = new LocalHost({ runtimeFactory: { open: () => { entered(); return opening; }, close: () => {} },
      actionSettled: (caller, definition, outcome) => log.record(caller, definition, outcome) });
    const definition = areaAction("28d842eb-60e0-4d33-9e81-72252ae36d76." + stage);
    host.actionRegistry().registerProvider({ provider: { provider_id: "28d842eb-60e0-4d33-9e81-72252ae36d76", title: "Preparation", kind: "system" }, definitions: [definition],
      handlers: [{ ...definition, handle: () => { effects++; return "done"; } }] });
    const signal = new AbortController(), reason = stage === "cancel" ? new ActionError("actions.cancelled", "stopped while opening", { text_key: "" }) : new Error("private startup failure");
    const caller = callBy(PROJECT, { actor_id: stage + "-person", call_id: idOf(stage === "cancel" ? 9007 : stage === "close" ? 9008 : 9009), signal: signal.signal });
    let closing: Promise<void> | undefined;
    try {
      const pending = withCallId(caller.call_id, () => host.actionClient({ project_id: PROJECT, storage_key: "memory:" + stage }).invoke(caller, definition, {}));
      const refused = assert.rejects(pending, error => stage !== "close" ? error === reason : error instanceof ActionError && error.code === "host.closed");
      await ready;
      if (stage === "cancel") signal.abort(reason); else if (stage === "close") closing = host.close(); else fail(reason);
      if (stage !== "failure") release({ opened: true });
      await refused;
      const rows = log.list(PROJECT).filter(row => row.call_id === caller.call_id);
      assert.equal(rows.length, 1);
      assert.deepEqual([rows[0]!.actor_id, rows[0]!.project_id, rows[0]!.refused], [caller.actor_id, PROJECT, true]);
      assert.equal(effects, 0);
    } finally { release({ opened: true }); await (closing ?? host.close()); }
  }
}));

test("a 「未执行」 row keeps who, what, the outcome and the error code and no content: not the reason the provider gave, not what was asked with", { timeout: 60_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "action-call-log-reason-"));
  const dbPath = join(home, "project.db");
  const reason = "服务暂停：客户张三的备注";
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null, actionAvailability: () => ({ available: false, code: "test.paused", reason }) });
  seedDemoBoard(dbPath, PROJECT);
  const reference = molisWorkHostProjectReference({ databasePath: dbPath, projectId: PROJECT });
  const caller: ActionCallContext = { actor_id: "web-user", project_id: PROJECT, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: FEED_ACTION_PERMISSIONS };
  try {
    const secret = "只在输入里出现的口令";
    // The caller is told why; the record is not.
    await assert.rejects(host.actionClient(reference).invoke(caller, s.register, { kind: "web_query", query: secret, name: "口令测试" }), { code: "test.paused", message: reason });
    const [row] = host.callLog!.list(PROJECT);
    assert.deepEqual([row!.refused, row!.ok, row!.code, row!.actor_id, row!.capability_id], [true, false, "test.paused", "web-user", s.register.capability_id]);
    assert.equal(row!.message, undefined, "a refused row stores no message");
    const text = readFileSync(join(home, "logs/action-calls.jsonl"), "utf8");
    assert.ok(!("message" in JSON.parse(text.trim().split("\n").at(-1)!)), "…not even as an empty field");
    assert.ok(!text.includes("客户张三") && !text.includes(secret), "neither what the provider said nor what was asked with is written");
  } finally {
    await host.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("only a command that ran and failed keeps a message, as before; a refused row and a failed read keep the error code and nothing that was said", () => logOf("message", (_home, log) => {
  const said = "出错了：客户张三的备注";
  log.record(callBy(), action("m.refused"), refusal("m.refused", said));
  log.record(callBy(), action("m.read", "query"), { ok: false, code: "m.read", message: said });
  log.record(callBy(), action("m.unknown", "unknown"), refusal("actions.missing", said));
  log.record(callBy(), action("m.command"), { ok: false, code: "m.command", message: said });
  const byId = new Map(log.list(null).map(row => [row.capability_id, row]));
  assert.equal(byId.get("m.command")!.message, said, "a failed command keeps its message, as it did before");
  for (const id of ["m.refused", "m.read", "m.unknown"]) {
    const row = byId.get(id)!;
    assert.equal(row.message, undefined, `${id} stores no message`);
    assert.ok(row.code, `${id} keeps its error code`);
  }
}));

test("a refusal the caller was looking for leaves no row, and another code, a failed handler, or the same refusal outside the scope does", () => logOf("expected", async (_home, log) => {
  const notEnabled = refusal("actions.plugin_disabled", "此项目未启用该插件");
  await expectingRefusal(["actions.plugin_disabled"], async () => {
    log.record(callBy(), action("page.area", "query"), notEnabled);
    // The scope goes with the asynchronous work started inside it, a command is covered as a read is, and none of them is shown a number.
    await new Promise<void>(resolve => setImmediate(resolve));
    const timer = callBy();
    await withCallId(timer.call_id, async () => { log.record(timer, action("page.timer"), notEnabled); assert.equal(recordedCallId(), undefined, "no row, so no number to show"); });
    log.record(callBy(), action("page.other", "query"), refusal("actions.forbidden", "无权"));
    log.record(callBy(), action("page.handler"), { ok: false, code: "actions.plugin_disabled", message: "处理器自己报的，它已经开始" });
  });
  log.record(callBy(), action("person.named", "query"), notEnabled);
  assert.deepEqual(log.list(null).reverse().map(row => [row.capability_id, row.code, row.refused === true]),
    [["page.other", "actions.forbidden", true], ["page.handler", "actions.plugin_disabled", false], ["person.named", "actions.plugin_disabled", true]]);
}));

test("the exemption ends with the page's own call: a timer, a detached promise and a child process started inside the scope that finish after it are refused calls and are recorded", { timeout: 60_000 }, () => logOf("ends", async (_home, log) => {
  const notEnabled = refusal("actions.plugin_disabled", "此项目未启用该插件");
  const code = "actions.plugin_disabled";
  const late: Promise<void>[] = [], lookingFor: [string, boolean][] = [];
  const later = (name: string, start: (record: () => void) => void) => late.push(new Promise<void>(resolve => start(() => {
    lookingFor.push([name, refusalExpected(code)]);
    log.record(callBy(), action(`late.${name}`), notEnabled);
    resolve();
  })));
  await expectingRefusal([code], async () => {
    assert.equal(refusalExpected(code), true, "while the page's call is pending the refusal is its answer");
    log.record(callBy(), action("page.probe", "query"), notEnabled);
    later("timer", record => { setTimeout(record, 30); });
    later("detached", record => { void new Promise(resolve => setTimeout(resolve, 30)).then(record); });
    later("child", record => { spawn(process.execPath, ["-e", ""], { stdio: "ignore" }).on("close", record); });
  });
  assert.equal(refusalExpected(code), false);
  await Promise.all(late);
  assert.deepEqual(lookingFor.map(([, expected]) => expected), [false, false, false], "the page's call is over, so nothing it left running is looking for the refusal");
  assert.deepEqual(log.list(null).map(row => [row.capability_id, row.refused === true]).sort(([a], [b]) => String(a).localeCompare(String(b))),
    [["late.child", true], ["late.detached", true], ["late.timer", true]], "the probe left nothing; everything that finished after the scope is a row");
}));

test("the exemption also ends when the page's call returns without waiting or throws", async () => {
  const code = "actions.plugin_disabled";
  const seen: boolean[] = [];
  const after = () => new Promise<void>(resolve => setTimeout(() => { seen.push(refusalExpected(code)); resolve(); }, 5));
  expectingRefusal([code], () => { void after(); return 1; });
  assert.throws(() => expectingRefusal([code], () => { void after(); throw new Error("sync"); }), { message: "sync" });
  await assert.rejects(expectingRefusal([code], async () => { void after(); throw new Error("async"); }), { message: "async" });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(seen, [false, false, false]);
});

/** A command of a made-up plugin, and the Host's own policy: the plugins named in `closed` are "not enabled" in this project. */
const areaAction = (capability_id: string): ActionDefinition<Record<string, never>, string> => ({ capability_id, operation: "command",
  action: { title: capability_id, description: "fixture", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [],
    input_schema: { type: "object", properties: {} }, output_schema: { type: "string" } } });

test("a refusal the page looked for is exempt, but what the handler it started then calls is not: a nested refusal with the same code, in awaited work, work left running, and a Host action reached through the project client, is a row", { timeout: 60_000 }, () => logOf("nested", async (_home, log) => {
  const project = { project_id: "nested", storage_key: "memory:nested" };
  const caller: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
  const [probe, outer, awaited, detached, typedInner] = ["probe", "outer", "awaited", "detached", "typed_inner"].map(name => areaAction(`fixture.area.${name}`));
  const typedOuter = areaAction("fixture.area.typed_outer");
  const closed = new Set([probe, awaited, detached, typedInner].map(definition => definition!.capability_id));
  const notEnabled = { code: "actions.plugin_disabled" };
  const host = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} }, actionSettled: (call, described, outcome) => log.record(call, described, outcome),
    actionAvailability: (_context, view) => closed.has(view.capability_id) ? { available: false, code: "actions.plugin_disabled", reason: "此项目未启用该插件" } : { available: true } });
  const client = host.actionClient(project);
  let leftRunning: Promise<unknown> = Promise.resolve();
  host.actionRegistry(project).registerProvider({ provider: { provider_id: "fixture", title: "Fixture", kind: "system" }, definitions: [probe!, outer!, awaited!, detached!, typedInner!], handlers: [
    ...[probe!, awaited!, detached!, typedInner!].map(definition => ({ ...definition, handle: () => "never runs" })),
    { ...outer!, handle: async () => {
      await assert.rejects(client.invoke(caller, awaited!, {}), notEnabled);
      // Work the handler starts and leaves running belongs to the handler as well.
      leftRunning = (async () => { await new Promise<void>(resolve => setImmediate(resolve)); await assert.rejects(client.invoke(caller, detached!, {}), notEnabled); })();
      return "outer done";
    } },
  ] });
  host.registerAction(typedOuter, async () => { await assert.rejects(client.invoke(caller, typedInner!, {}), notEnabled); return "typed done"; });
  try {
    await expectingRefusal(["actions.plugin_disabled"], async () => {
      await assert.rejects(client.invoke(caller, probe!, {}), notEnabled);
      assert.equal(await client.invoke(caller, outer!, {}), "outer done");
      assert.equal(await host.actionClient(project).invoke(hostOwnCall(project), typedOuter, {}), "typed done");
    });
    await leftRunning;
    assert.deepEqual(log.list(project.project_id).map(row => [row.capability_id, row.ok, row.refused === true]).sort(([a], [b]) => String(a).localeCompare(String(b))), [
      [awaited!.capability_id, false, true], [detached!.capability_id, false, true], [outer!.capability_id, true, false], [typedInner!.capability_id, false, true], [typedOuter.capability_id, true, false],
    ], "the probe's own refusal is the answer it looked for and leaves nothing; everything its callee did is recorded as usual");
  } finally { await host.close(); }
}));

test("a contract failure keeps the fact and not the fields: a record keyed by what a person typed does not reach the call log through the field path", { timeout: 60_000 }, () => logOf("fields", async (home, log) => {
  const project = { project_id: "fields", storage_key: "memory:fields" };
  const caller: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
  const label = "客户张三的备注";
  const tags = areaAction("fixture.area.tags");
  const keyed = { ...tags, action: { ...tags.action, input_schema: { type: "object", additionalProperties: { type: "integer" } } } };
  const returned = areaAction("fixture.area.returned");
  const keyedResult = { ...returned, action: { ...returned.action, output_schema: { type: "object", additionalProperties: { type: "integer" } } } };
  const host = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} }, actionSettled: (call, described, outcome) => log.record(call, described, outcome) });
  host.actionRegistry(project).registerProvider({ provider: { provider_id: "fixture", title: "Fixture", kind: "system" }, definitions: [keyed, keyedResult],
    handlers: [{ ...keyed, handle: () => "never runs" }, { ...keyedResult, handle: () => ({ [label]: "不是整数" }) as never }] });
  try {
    // The caller made the call and is told which field did not fit; the record is read by someone else later.
    await assert.rejects(host.actionClient(project).invoke(caller, keyed, { [label]: "不是整数" } as never), error => {
      assert.equal((error as ActionError).code, "actions.input_invalid");
      assert.ok((error as ActionError).message.includes(label), "the caller keeps the whole message");
      return true;
    });
    // A command that ran and returned something the contract does not allow still hands its result over (decision 70, D-34): the row is a
    // success that notes where the result did not fit, by the schema's own paths, so the key the person typed is not among them.
    assert.deepEqual(await host.actionClient(project).invoke(caller, keyedResult, {}), { [label]: "不是整数" });
    const rows = new Map(log.list(project.project_id).map(row => [row.capability_id, row]));
    const refused = rows.get(keyed.capability_id)!, ran = rows.get(keyedResult.capability_id)!;
    assert.deepEqual([refused.refused, refused.code, refused.message], [true, "actions.input_invalid", undefined], "a refused row has no message at all");
    assert.deepEqual([ran.ok, ran.code, ran.message, ran.output_mismatch], [true, undefined, undefined, ["#/additionalProperties/type type"]]);
    assert.ok(!readFileSync(join(home, "logs/action-calls.jsonl"), "utf8").includes(label), "the field name is the input's, and the input is never written");
  } finally { await host.close(); }
}));

test("a command failure keeps a safe reason even when its nested contract message has no separator", () => logOf("nested-fields", (home, log) => {
  log.record(callBy(), action("fixture.returns-fields"), { ok: false, code: "actions.output_invalid", message: "personal-field-name failed validation" });
  const [row] = log.list(null);
  assert.equal(row?.code, "actions.output_invalid");
  assert.ok(row.message);
  assert.doesNotMatch(row.message, /personal-field-name/);
  assert.doesNotMatch(lines(home)[0]!, /personal-field-name/);
}));

test("a read is recorded only when it failed, and a row says which kind of call it was", () => logOf("operations", (_home, log) => {
  log.record(callBy(), action("r.ok", "query"), { ok: true });
  log.record(callBy(), action("r.failed", "query"), { ok: false, code: "r.failed", message: "读取失败" });
  log.record(callBy(), action("r.refused", "query"), refusal("actions.forbidden", "无权"));
  log.record(callBy(), action("missing.id", "unknown"), refusal("actions.missing", "没有这项能力"));
  log.record(callBy(), action("c.ok"), { ok: true });
  assert.deepEqual(log.list(null).map(row => [row.capability_id, row.operation]), [["c.ok", "command"], ["missing.id", "unknown"], ["r.refused", "query"], ["r.failed", "query"]]);
}));

test("W5-01-DELEGATE-07 S-43 a call made through a plugin's action directory records which plugin made it, and never folds into the same call made another way", () => logOf("delegated", (_home, log) => {
  const by = (delegated_by?: string) => callBy(null, { actor_id: "runtime:logged", audience: "workflow", principal: { kind: "workflow", workflow_id: "runtime:logged" }, ...(delegated_by ? { delegated_by } : {}) });
  const delegator = "333d0ef5-5ec4-4bdb-a0bf-1b87a6b04afb", other = "ec816a07-64a6-4a90-a5d1-0df59fc85458";
  log.record(by(delegator), action("w.command"), { ok: true });
  log.record(by(delegator), action("w.command"), { ok: true });
  log.record(by(), action("w.command"), { ok: true });
  log.record(by(other), action("w.command"), { ok: true });
  assert.deepEqual(log.list(null).map(row => [row.actor_id, row.delegated_by, row.count ?? 1]),
    [["runtime:logged", other, 1], ["runtime:logged", undefined, 1], ["runtime:logged", delegator, 2]]);
}));

test("a client trying many ids that do not exist leaves one row, with every distinct ID and operation available for lookup", () => logOf("missing", (home, log) => {
  const calls = Array.from({ length: 500 }, () => callBy(null, { actor_id: "mcp-client", audience: "mcp", principal: { kind: "mcp_client", client_id: "mcp-client" } }));
  calls.forEach((call, i) => log.record(call, action(`guess.nothing_${i}`, "unknown"), refusal("actions.missing", `没有能力 guess.nothing_${i}`)));
  log.record(callBy(null, { actor_id: "someone-else", audience: "mcp", principal: { kind: "mcp_client", client_id: "someone-else" } }), action("guess.nothing_0", "unknown"), refusal("actions.missing", "没有能力 guess.nothing_0"));
  const rows = log.list(null);
  assert.equal(rows.length, 2, "one row for the client, one for the other caller");
  const folded = rows[1]!;
  assert.equal(folded.count, calls.length);
  assert.equal(folded.refused, true);
  assert.deepEqual(folded.capability_ids, calls.map((_call, i) => `guess.nothing_${i}`));
  assert.deepEqual(folded.call_ids, calls.map(call => call.call_id));
  assert.equal(folded.call_id, calls.at(-1)!.call_id);
  assert.equal(folded.capability_id, "guess.nothing_499");
  assert.equal(log.find(calls[0]!.call_id).length, 1, "the earliest operation remains addressable");
  assert.equal(log.find(calls[499]!.call_id.slice(0, 8)).length, 1);
  assert.equal(lines(home).length, calls.length + 1);
}));

test("a row folded from different operations can be found by the number of any of the operations, in any project, from six characters on", () => logOf("find", (_home, log) => {
  const one = callBy("project-one"), two = callBy("project-one"), other = callBy("project-two"), unscoped = callBy(null);
  log.record(one, action("a.run"), { ok: false, code: "a.failed", message: "失败" });
  log.record(two, action("a.run"), { ok: false, code: "a.failed", message: "失败" });
  log.record(other, action("b.run"), { ok: true });
  log.record(unscoped, action("c.run"), { ok: true });
  assert.deepEqual(log.find(one.call_id.slice(0, 8)).map(row => row.capability_id), ["a.run"], "the folded row answers to the first of its operations");
  assert.deepEqual(log.find(two.call_id.slice(0, 8)).map(row => row.capability_id), ["a.run"], "…and to the latest");
  assert.deepEqual(log.find(other.call_id).map(row => [row.capability_id, row.project_id]), [["b.run", "project-two"]], "whole numbers are found, whatever the project");
  assert.deepEqual(log.find(unscoped.call_id.slice(0, 6).toUpperCase()).map(row => row.capability_id), ["c.run"], "six characters are enough, and case is not what a person copies");
  assert.deepEqual(log.find(unscoped.call_id.slice(0, 5)), [], "five are not: a short prefix would match everything");
  assert.deepEqual(log.find(""), []);
  assert.deepEqual(log.find("ffffffff"), []);
  assert.equal(log.find(one.call_id.slice(0, 6), 0).length, 0, "the limit applies");
}));

test("the newest failed or refused calls are listed across all projects", () => logOf("recent", (_home, log) => {
  log.record(callBy("project-one"), action("a.ok"), { ok: true });
  log.record(callBy("project-one"), action("b.failed"), { ok: false, code: "b.failed", message: "失败" });
  log.record(callBy("project-two"), action("c.ok"), { ok: true });
  log.record(callBy(null), action("d.refused"), refusal("actions.forbidden", "无权"));
  log.record(callBy("project-two"), action("e.ok"), { ok: true });
  assert.deepEqual(log.recent(10).map(row => row.capability_id), ["e.ok", "d.refused", "c.ok", "b.failed", "a.ok"]);
  assert.deepEqual(log.recent(10, { failedOnly: true }).map(row => row.capability_id), ["d.refused", "b.failed"]);
  assert.deepEqual(log.recent(1, { failedOnly: true }).map(row => row.capability_id), ["d.refused"]);
}));

test("a busy diagnostic history retains the earliest command and failed reads across reopen", () => logOf("retention", (home, log) => {
  const first = callBy(), failed = callBy();
  log.record(first, action("project.start"), { ok: true });
  appendFileSync(join(home, "logs/action-calls.jsonl"), '{"incomplete"');
  log.record(failed, action("project.read", "query"), refusal("actions.forbidden", "denied"));
  const ids = Array.from({ length: 2048 }, (_, i) => `project.update_${i}`);
  for (const id of ids) log.record(callBy(), action(id), { ok: true });
  const reopened = new ActionCallLog(home);
  assert.deepEqual(reopened.find(first.call_id).map(row => row.capability_id), ["project.start"]);
  assert.deepEqual(reopened.find(failed.call_id).map(row => row.code), ["actions.forbidden"]);
  assert.deepEqual(reopened.list(null, ids.length + 2).map(row => row.capability_id), [...ids.reverse(), "project.read", "project.start"]);
}));

test("the number of the operation a row was written in is marked as recorded, and only then", () => logOf("marked", async (_home, log) => {
  const written = callBy(), skipped = callBy(), failedRead = callBy(), elsewhere = callBy();
  await withCallId(written.call_id, async () => { log.record(written, action("c.ok"), { ok: true }); assert.equal(recordedCallId(), written.call_id); });
  await withCallId(skipped.call_id, async () => { log.record(skipped, action("r.ok", "query"), { ok: true }); assert.equal(recordedCallId(), undefined, "a read that worked leaves nothing to look up"); });
  await withCallId(failedRead.call_id, async () => { log.record(failedRead, action("r.failed", "query"), { ok: false, message: "失败" }); assert.equal(recordedCallId(), failedRead.call_id); });
  await withCallId(elsewhere.call_id, async () => { log.record(callBy(), action("c.ok"), { ok: true }); assert.equal(recordedCallId(), undefined, "a row of some other operation does not make this one findable"); });
  // A repeat is folded into the row before it, and is just as findable.
  const first = callBy(), again = callBy();
  log.record(first, action("c.same"), { ok: false, message: "同一个失败" });
  await withCallId(again.call_id, async () => { log.record(again, action("c.same"), { ok: false, message: "同一个失败" }); assert.equal(recordedCallId(), again.call_id); });
  assert.equal(log.find(again.call_id).length, 1);
  assert.equal(log.list(null).find(row => row.capability_id === "c.same")!.count, 2);
}));

// A-04 (code audit 2026-10-15): a call whose provider preparation fails is turned away before dispatch, and is settled like any other refusal.
test("A-04: a call refused while its providers are prepared leaves its call record, marked as not run", async t => {
  const home = mkdtempSync(join(tmpdir(), "prepare-refusal-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  t.after(() => rmSync(home, { recursive: true, force: true }));
  await host.close();
  const reference = { capability_id: "fixture.prepare_refused" };
  await assert.rejects(host.homeActionClient().invoke({ actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }, reference, {}), { code: "host.closed" });
  const rows = host.callLog?.list(null).filter(row => row.capability_id === reference.capability_id) ?? [];
  assert.equal(rows.length, 1, "the refusal reaches the shared settlement, once");
  assert.deepEqual({ ok: rows[0]!.ok, code: rows[0]!.code, refused: rows[0]!.refused, actor: rows[0]!.actor_id }, { ok: false, code: "host.closed", refused: true, actor: "web-user" });
});

test("W1-b: a row notes the names of fields the action does not declare, never their values", () => logOf("undeclared", (_home, log) => {
  log.record(callBy(PROJECT), action("judgments.echo"), { ok: true, undeclared_fields: ["actor_id", "item.owner"] });
  log.record(callBy(PROJECT), action("judgments.plain"), { ok: true });
  const [plain, noted] = log.list(PROJECT);
  assert.deepEqual(noted!.undeclared_fields, ["actor_id", "item.owner"]);
  assert.equal(plain!.undeclared_fields, undefined);
}));

test("P1-25 (C-02): ActionCallLog redacts secrets before writing action-calls.jsonl and when serving diagnostics", () => logOf("redact-secrets", (home, log) => {
  const ghToken = ["ghp", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4"].join("_");
  const bearerToken = ["eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9", "eyJzdWIiOiJ1c2VyLTEyMzQ1Njc4OTAifQ", "signaturePart1234567890"].join(".");
  const dbPass = "SuperSecretDbPass99";
  const longMessage = `${"padding ".repeat(35)}Authorization: Bearer ${bearerToken} token=${ghToken} postgres://admin:${dbPass}@db.internal:5432/app`;

  log.record(callBy(PROJECT), action("connector.sync"), { ok: false, code: "connector.failed", message: longMessage });
  const rawOnDisk = readFileSync(join(home, "logs/action-calls.jsonl"), "utf8");
  for (const secret of [ghToken, bearerToken, dbPass]) {
    assert.equal(rawOnDisk.includes(secret), false, `action-calls.jsonl must never persist secret ${secret.slice(0, 8)}`);
  }
  const [recorded] = log.list(PROJECT);
  assert.ok(recorded?.message);
  assert.match(recorded.message, /\[REDACTED/u);
  for (const secret of [ghToken, bearerToken, dbPass]) {
    assert.equal(recorded.message.includes(secret), false, "listed diagnostic message stays redacted");
  }

  // Legacy/unredacted line on disk is also redacted when serving diagnostics via list()/find()/recent().
  const legacySecret = ["sk", "proj", "legacySecretValue1234567890"].join("-");
  const legacyId = randomUUID();
  appendFileSync(join(home, "logs/action-calls.jsonl"), JSON.stringify({
    at: new Date().toISOString(), call_id: legacyId, operation: "command", capability_id: "legacy.run",
    provider_id: "system.test", provider_title: "Test", title: "legacy.run", actor_id: "web-user",
    audience: "user", project_id: PROJECT, ok: false, code: "legacy.failed",
    message: `upstream failed with key ${legacySecret}`,
  }) + "\n", "utf8");
  const found = log.find(legacyId.slice(0, 8));
  assert.equal(found.length, 1);
  assert.equal(found[0]!.message?.includes(legacySecret), false, "find() redacts unredacted legacy rows");
  assert.match(found[0]!.message ?? "", /\[REDACTED/u);
  const recent = log.recent(10, { failedOnly: true }).find(row => row.call_id === legacyId);
  assert.equal(recent?.message?.includes(legacySecret), false, "recent() redacts unredacted legacy rows");
}));
