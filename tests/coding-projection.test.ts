import assert from "node:assert/strict";
import test from "node:test";
import { underWay, waitsOnPerson, type CodingSessionEntry } from "@molis-ai/molis-work-plugin-coding";
import { homeListHtml } from "../plugins/native/coding/dist/page/home-list.js";
import { withPageText } from "./fixtures/page-text.js";

/** Coding's front page: which conversation stands where, and what its line says. */

const SESSIONS: CodingSessionEntry[] = [
  { session_id: "s1", title: "修好 runtime 连接提示", state: "running", updated_at: "2026-09-19T14:00:00Z", goal_id: "g1", goal_title: "让首次使用不再卡在连接" },
  { session_id: "s2", title: "补充失败时的下一步文案", state: "waiting-approval", updated_at: "2026-09-18T09:00:00Z" },
  { session_id: "s3", title: "看看 shelf 的抽取为什么慢", state: "done", updated_at: "2026-09-16T09:00:00Z" },
  { session_id: "s4", title: "补一个失败用例", state: "failed", updated_at: "2026-09-15T09:00:00Z" },
  { session_id: "s5", title: "先停一停", state: "paused", updated_at: "2026-09-14T09:00:00Z" },
];
const draw = (sessions: Parameters<typeof homeListHtml>[0]) => withPageText("zh", ["coding"], () => homeListHtml(sessions));
/** Each group's name with the conversations under it, in the order they stand. */
const groups = (html: string) => html.split("<section").slice(1).map(group => [/<h3[^>]*>([^<]+)/.exec(group)![1], [...group.matchAll(/data-coding-session="([^"]+)"/g)].map(match => match[1])]);
const line = (html: string, id: string) => /class="mw-item__end">([\s\S]*?)<\/li>/.exec(html.slice(html.indexOf(`data-coding-session="${id}"`)))![1]!;

test("等你的在最前，在做的其次，其余按时间；没有的组不画", () => {
  assert.deepEqual(groups(draw(SESSIONS)), [["待你处理", ["s2"]], ["进行中", ["s1", "s5"]], ["最近", ["s3", "s4"]]]);
  assert.deepEqual(groups(draw([SESSIONS[2]!])), [["最近", ["s3"]]]);
  assert.deepEqual(groups(draw([{ ...SESSIONS[2]!, checkpoint_busy: true }])), [["待你处理", ["s3"]]], "一次等你看过才回退的，也是等你");
});

test("只有本人能了结的才算等你：失败和暂停都不算", () => {
  assert.deepEqual(["waiting-answer", "waiting-approval", "reconcile-required"].map(waitsOnPerson), [true, true, true]);
  assert.deepEqual(["running", "paused", "queued", "failed", "done", "idle", "stopped", "cancelled"].filter(waitsOnPerson), []);
  assert.deepEqual(["running", "paused", "queued"].map(underWay), [true, true, true]);
});

test("一行只说它所在的组没说的：在做和做完的不重复状态，失败、等什么、暂停写出来", () => {
  const html = draw(SESSIONS);
  assert.doesNotMatch(line(html, "s1"), /进行中/); assert.match(line(html, "s1"), /让首次使用不再卡在连接/, "关联了目标的写目标名");
  assert.match(line(html, "s2"), /data-tone="waiting"[^>]*>.*待你决定/s);
  assert.doesNotMatch(line(html, "s3"), /mw-rails__fact/);
  assert.match(line(html, "s4"), /data-tone="failed"[^>]*>.*失败/s);
  assert.match(line(html, "s5"), /已暂停/);
  const twice = draw([SESSIONS[0]!, { ...SESSIONS[4]!, goal_id: "g1" }]);
  assert.match(line(twice, "s1"), /可能与「先停一停」重复/, "两条在做同一个目标");
  assert.match(line(draw([{ ...SESSIONS[0]!, runtime_session_id: "sdk", execution_state: null }]), "s1"), /状态暂不可确认/, "读不到就说读不到");
});

test("归档的能在原处放回列表", () => {
  assert.match(draw([{ ...SESSIONS[2]!, archived: true }]), /data-coding-restore="s3"/);
  assert.doesNotMatch(draw(SESSIONS), /data-coding-restore/);
});
