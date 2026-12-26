import assert from "node:assert/strict";
import { renderCodingContent as drawCodingWorkbench, renderCodingHome, type CodingUiModel, type CodingUiPrimitives } from "../plugins/native/coding/dist/page/page-content.js";
import test from "node:test";
import {
  CODING_STYLES,
  codingRoundTally,
  sessionTitleFor,
  sessionTitleText,
  type CodingSessionEntry,
  codingRouteActions,
} from "@molis-ai/molis-work-plugin-coding";
import type { PluginRouteRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { pageText, withPageText } from "./fixtures/page-text.js";

// Screen polish, first round, P4 (specs/screen-polish/p4-coding.md; both halves): the page content. What an ended round says is in
// coding-round-results.test.ts.

const renderCodingWorkbench: typeof drawCodingWorkbench = (...args) => withPageText("zh", ["coding"], () => drawCodingWorkbench(...args));

const primitives: CodingUiPrimitives = {
  escape: (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
  icon: (name) => `<i data-icon="${name}"></i>`,
};

function model(overrides: Partial<CodingUiModel> = {}): CodingUiModel {
  return {
    project_id: "p-1", workspace_settings_href: "/projects/p-1/settings/workspaces", sessions: [],
    workspace_path: "/Users/someone/code/goalboard", primitives, ...overrides,
  };
}

const plain = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

test("6.4、POLISH-27 头部：路径只写目录名，「标为优先」在 ⋯ 里（平台的菜单，带勾）", () => {
  const html = renderCodingWorkbench(model());
  const chip = /<p class="coding-workspace-chip"[^>]*>([\s\S]*?)<\/p>/.exec(html)?.[1] ?? "";
  assert.equal(plain(chip), "goalboard", "头部只写目录名");
  assert.match(chip, /title="\/Users\/someone\/code\/goalboard"/, "完整路径在提示里");
  const more = /<div class="mw-menu[^>]*id="coding-head-more"[\s\S]*?<\/div>/.exec(html)?.[0] ?? "";
  assert.match(html, /aria-label="更多"[^>]*popovertarget="coding-head-more"/);
  assert.match(more, /role="menuitemcheckbox"[^>]*data-coding-priority/, "「标为优先」是 ⋯ 菜单里的一项");
  assert.doesNotMatch(html.replace(more, ""), /data-coding-priority[ =>]/, "头部不再单独摆一个「标为优先」");
});

test("POLISH-27 结果与审查：先是改了什么，再是命令、成果、检查点，运行详情在最后", () => {
  const html = renderCodingWorkbench(model());
  const aside = html.slice(html.indexOf("data-coding-tools>"));
  const order = ["data-coding-changed ", "data-coding-commands", "data-coding-outcomes", "data-coding-checkpoints ", "data-coding-result "].map(mark => aside.indexOf(mark));
  assert.ok(order.every(at => at > 0), "五个分区都在");
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "顺序：改了什么 → 检查 → 成果 → 检查点 → 运行详情");
  assert.match(aside, /<h3 id="coding-changed-title">改了什么<\/h3>/);
  assert.match(aside, /data-coding-result aria-label="运行详情"/);
  assert.match(aside, /class="coding-results-index mw-toggle-group"/, "分区页签是设计系统的分段控件");
});

test("POLISH-26 样式里琥珀只跟着「等你处理」：准备信息的那一行只有带待处理标记时才上色", () => {
  const prep = CODING_STYLES.split("\n").filter(line => line.includes(".coding-prep"));
  assert.ok(prep.length > 0);
  assert.deepEqual(prep.filter(line => line.includes("--amber")).map(line => line.slice(0, line.indexOf("{")).trim()), [".coding-prep[data-attention=true] > .coding-prep-line"]);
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

test("M26: untitled sessions render localized titles from Coding's trilingual dictionary across zh, en, and ja", () => {
  const untitled: CodingSessionEntry = {
    session_id: "s-untitled", title: "", untitled: true, state: "idle",
    updated_at: "2026-12-14T10:00:00.000Z",
  };
  for (const locale of ["zh", "en", "ja"] as const) {
    const words = pageText(locale, "coding");
    const expected = words("coding.session.new-title");
    withPageText(locale, ["coding"], () => {
      assert.equal(sessionTitleFor(untitled), expected, locale);
      assert.equal(sessionTitleText(untitled, ""), expected, `${locale} browser helper`);
      assert.equal(sessionTitleFor({ title: "新编码会话", untitled: false }), "新编码会话", `${locale} explicit user title kept verbatim`);
      const html = renderCodingHome(model({ sessions: [untitled] }));
      assert.ok(html.includes(expected), `${locale} front page renders localized untitled label`);
    });
  }
});
