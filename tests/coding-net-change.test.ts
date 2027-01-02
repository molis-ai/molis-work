import assert from "node:assert/strict";
import test from "node:test";
import type { PluginRouteRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { codingNetChange, codingRoundTally, codingRouteActions } from "@molis-ai/molis-work-plugin-coding";
import type { CodingChangeSet } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";

type Write = { path: string; before: string | null; after: string; kind?: "added" | "modified" | "deleted"; decision?: string; execution?: string };
const change = (...writes: Write[]) => ({
  scope: "run-frozen", run_id: "r", applied: true, coverage: "text-reviews",
  files: writes.map((write, index) => ({ path: write.path, kind: write.kind ?? (write.before === null ? "added" : "modified"), added_lines: 0, removed_lines: 0,
    review: { review_id: `v${index}`, before_text: write.before, after_text: write.after, decision: write.decision ?? "approved", execution: write.execution ?? "applied" } })),
}) as unknown as CodingChangeSet;

test("同一文件连续写入且都已执行时，净变更是第一次写入前对最后一次写入后", () => {
  const net = codingNetChange(change(
    { path: "a.ts", before: null, after: "one\n" },
    { path: "b.ts", before: "x\n", after: "y\n" },
    { path: "a.ts", before: "one\n", after: "one\ntwo\n" },
  ), "a.ts");
  assert.deepEqual(net, { available: true, indices: [0, 2], before_text: null, after_text: "one\ntwo\n" });
});

test("写入未执行、结果不确定或中间被改过时，不拼出一个看似合理的净变更", () => {
  assert.equal(codingNetChange(change({ path: "a.ts", before: "a\n", after: "b\n" }), "a.ts").available, false, "只写一次没有净变更可言");
  const uncertain = codingNetChange(change({ path: "a.ts", before: "a\n", after: "b\n", execution: "unknown" }, { path: "a.ts", before: "b\n", after: "c\n" }), "a.ts");
  assert.equal(uncertain.available, false); assert.match(uncertain.available ? "" : uncertain.reason, /uncertain outcome/);
  const rejected = codingNetChange(change({ path: "a.ts", before: "a\n", after: "b\n" }, { path: "a.ts", before: "b\n", after: "c\n", decision: "rejected", execution: "not-applied" }), "a.ts");
  assert.equal(rejected.available, false);
  const edited = codingNetChange(change({ path: "a.ts", before: "a\n", after: "b\n" }, { path: "a.ts", before: "b2\n", after: "c\n" }), "a.ts");
  assert.equal(edited.available, false); assert.match(edited.available ? "" : edited.reason, /changed between writes/);
  assert.deepEqual(edited.indices, [0, 1], "不可用时仍说明涉及哪几次写入");
});

test("DEL-06: 含删除的多步变更区分文件已删除与空文件，且同轮新建后删除不拼矛盾净变更", () => {
  const modThenDel = codingNetChange(change(
    { path: "a.ts", before: "v0\n", after: "v1\n", kind: "modified" },
    { path: "a.ts", before: "v1\n", after: "", kind: "deleted" },
  ), "a.ts");
  assert.deepEqual(modThenDel, { available: true, indices: [0, 1], before_text: "v0\n", after_text: "" });

  const delThenAdd = codingNetChange(change(
    { path: "a.ts", before: "v0\n", after: "", kind: "deleted" },
    { path: "a.ts", before: null, after: "v2\n", kind: "added" },
  ), "a.ts");
  assert.deepEqual(delThenAdd, { available: true, indices: [0, 1], before_text: "v0\n", after_text: "v2\n" });

  // A deleted file is absent (null), not an existing empty file ("").
  const delThenModEmpty = codingNetChange(change(
    { path: "a.ts", before: "v0\n", after: "", kind: "deleted" },
    { path: "a.ts", before: "", after: "v2\n", kind: "modified" },
  ), "a.ts");
  assert.equal(delThenModEmpty.available, false);
  assert.match(delThenModEmpty.available ? "" : delThenModEmpty.reason, /changed between writes/);

  // Created and removed within the same round leaves no file change to merge without contradicting created/removed.
  const addThenDel = codingNetChange(change(
    { path: "a.ts", before: null, after: "temp\n", kind: "added" },
    { path: "a.ts", before: "temp\n", after: "", kind: "deleted" },
  ), "a.ts");
  assert.equal(addThenDel.available, false);
  assert.match(addThenDel.available ? "" : addThenDel.reason, /created and then deleted/);
});

test("POLISH-24 增减行只算真正落盘的：被拒的不算，同一文件多次写入用净增减，说不准就不写", () => {
  const write = (path: string, added: number, removed: number, execution = "applied") => ({ path, added_lines: added, removed_lines: removed, review: { execution } });
  assert.deepEqual(codingRoundTally([write("a.ts", 20, 6), write("b.ts", 4, 0)], []), { added: 24, removed: 6, files: [{ path: "a.ts", added: 20, removed: 6 }, { path: "b.ts", added: 4, removed: 0 }] });
  assert.deepEqual(codingRoundTally([write("a.ts", 20, 6), write("b.ts", 90, 90, "not-applied")], []), { added: 20, removed: 6, files: [{ path: "a.ts", added: 20, removed: 6 }] }, "被拒的写入没有落盘，不算进增减行");
  assert.deepEqual(codingRoundTally([write("a.ts", 9, 9, "not-applied"), write("a.ts", 3, 1)], []), { added: 3, removed: 1, files: [{ path: "a.ts", added: 3, removed: 1 }] }, "同一文件一次被拒、一次落盘，只算落盘的那一次");
  // Two applied writes to one file: 10 lines added, then 4 of them rewritten. The net change is what the file gained, not 14.
  const twice = [write("a.ts", 10, 0), write("a.ts", 4, 4)];
  assert.deepEqual(codingRoundTally(twice, [{ path: "a.ts", available: true, added_lines: 10, removed_lines: 0 }]), { added: 10, removed: 0, files: [{ path: "a.ts", added: 10, removed: 0 }] }, "多次写入用服务给的净增减，不把每次相加");
  assert.equal(codingRoundTally(twice, [{ path: "a.ts", available: false }]), null, "两次写入之间文件被改过，净增减说不准，整行不写增减");
  assert.equal(codingRoundTally(twice, []), null);
  assert.equal(codingRoundTally([write("a.ts", 20, 6), write("b.ts", 1, 1, "unknown")], []), null, "有一次写入结果不明，整行不写增减");
  assert.equal(codingRoundTally([write("a.ts", 20, 6), write("b.ts", 1, 1, "failed")], []), null);
  assert.equal(codingRoundTally([write("a.ts", 2, 2, "not-applied")], []), null, "什么都没落盘就没有增减行");
});

test("POLISH-24 方案乙：coding.changesets.read 可以只要行数（stats），页面路由和动作调用两头都带得过去；不认识的字段被丢掉", () => {
  const read = codingRouteActions["coding.read-changeset"]!, schema = read.definition.action.input_schema;
  const round = { session_id: "session-1", run_id: "run-1" };
  for (const input of [round, { ...round, fixed: true }, { ...round, stats: true }]) assertActionInput(schema, input);
  assert.throws(() => assertActionInput(schema, { ...round, stats: "1" }), { code: "actions.input_invalid" }, "stats 是布尔值");
  assert.deepEqual(assertActionInput(schema, { ...round, lines: true }), round, "不认识的字段在处理器之前被丢掉（W1-b）");
  const request = (query: Record<string, string>): PluginRouteRequest => ({ method: "GET", pathname: "/sessions/session-1/runs/run-1/changeset", params: { sessionId: "session-1", runId: "run-1" }, query, body: {}, actor_id: "web-user" });
  const asked = read.toInput(request({ stats: "1" }));
  assertActionInput(schema, asked);
  assert.equal((asked as { stats?: unknown }).stats, true, "页面路由带上 stats");
  assert.deepEqual(read.toRequest(asked).query, { stats: "1" }, "动作调用把它带回路由");
  assert.deepEqual(read.toRequest(read.toInput(request({}))).query, {}, "不传时和原来一样读全量");
});
