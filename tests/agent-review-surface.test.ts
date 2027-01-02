// PA-22: base SDK adoption behavior and retained review/budget boundaries.
import { reviewDocuments, reviewPrimitives as p, receipt, row } from "./fixtures/agent-review-row.js";
import assert from "node:assert/strict";
import { isReviewDocumentReadable } from "@molis-ai/molis-work-plugin-sdk";
import { say, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import nodeTest from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import type { BackgroundTaskCollection } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BackgroundTasksReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import { BACKGROUND_PLUGIN_ID, backgroundPlugin } from "./fixtures/home-background-plugin.js";
import { startProjectPlugins } from "./fixtures/plugin-callers.js";
import { openTestHome } from "./fixtures/test-home.js";
import { pageText } from "./fixtures/page-text.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { projectReviewForTask } from "../apps/local-host/dist/agent-review-http.js";
import { assistantReviewDisplay, projectAssistantReview } from "../horizontal/assistant/dist/assistant-present.js";
import { renderTaskDecision } from "../apps/workbench/dist/work-line-parts.js";

installHostUiText();
const test = (name: string, run: () => void | Promise<void>) => nodeTest(name, () => runWithLocale("zh", run));

import {
  assistantReviewHtml,
  isDecidable,
  leakedMarkup,
  renderAgentReviewSurface,
  reviewPhase,
  reviewSourceSummary,
  type AgentReviewRow,
} from "@molis-ai/molis-work-app-workbench";

/** A queue notice as the receipt carries it, here with literal words so the card shows them as they are. */
const notice = (words: string) => ({ code: "actions.execution_failed", text: { literal: words } });

/** C4 的验收：批准不等于已发生，已决定的不能再决定一次。 */

test("C6: the assistant review and its task card carry every page, including a long single line and its original ending", () => {
  const edit = row();
  const first = "quotation ".repeat(720) + "first-end";
  const last = "last quotation <final>";
  const additions = [first, ...Array.from({ length: 915 }, (_, i) => "quote " + i), last];
  edit.request.document = { kind: "text-edit", target_path: "quotes.txt", exists: false, before_text: null,
    after_text: additions.join("\r\n") };
  const pending = projectAssistantReview(edit.request, () => null, edit.decisions);
  const pages = pending.fields.filter(field => field.format === "diff");
  assert.ok(pages.length > 1);
  const lines = pages.flatMap(page => page.value.split("\n"));
  assert.deepEqual(lines.filter(line => line.startsWith("+ ")).map(line => line.slice(2)), additions);
  assert.ok(lines.includes("\\ CRLF"));
  assert.ok(lines.at(-1)?.includes(pageText("zh")("workbench.agent-review.no-newline")));
  const assistant = assistantReviewHtml(pending, pageText("zh"), assistantReviewDisplay(pending));
  const task = renderTaskDecision({ task: "quotes", id: pending.review_id, ask: pending.summary, changes: pending.fields,
    answers: ["approve", "reject"], lead: true, revising: false, busy: false });
  for (const card of [assistant, task]) {
    const full = card.slice(card.indexOf('data-review-detail="full-change"'));
    for (const page of pages) assert.ok(full.includes(p.escape(page.value)));
  }
});

test("a tool card stored in an older shape reads as unreadable on the card and in the Assistant, and the read does not fail", () => {
  const stored = row();
  stored.request.document = { kind: "tool-operation", tool: "act__note", summary: "旧摘要", fields: [{ key: "content", label: "内容", value: "x" }] } as never;
  assert.equal(isReviewDocumentReadable(stored.request.document), false);
  const pending = projectAssistantReview(stored.request, () => null, stored.decisions);
  assert.deepEqual(pending.fields, []);
  assert.equal(pending.summary, say.text({ owner: "workbench", key: "workbench.agent-review.unreadable" }));
  assert.deepEqual(assistantReviewDisplay(pending), { summary: [{ owner: "workbench", key: "workbench.agent-review.unreadable" }], fields: [] });
});

nodeTest("SUP-09 the task card shows the full target of a pending edit", { timeout: 60_000 }, async t => {
  const target = "project-files/".repeat(80) + "original.md";
  const taskId = "edit-task", sessionId = "edit-session", reviewId = "edit-file";
  const at = new Date().toISOString();
  const { definition } = backgroundPlugin((): BackgroundTaskCollection => ({
    source: { surface: BACKGROUND_PLUGIN_ID, title: "Edits", icon: "list" },
    tasks: [{
      subject: { kind: "homebg_task", id: taskId }, title: "Review the edit", state: "approval", waiting: true, updated_at: at,
      executor: { kind: "plugin", label: "Edits" }, scope: "project", details: [], serves: [], commands: [], decisions: [], open: null,
      held_reviews: { session_id: sessionId, ids: [reviewId] },
    }],
  }));
  const home = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [definition] } } });
  const project = await home.createProject("Edit review");
  await startProjectPlugins(home.host, project.reference);
  const agents = ensureSystemAgentService(home.host, home.home);
  await agents.ready;
  const queue = agents.agentHost.reviews;
  const owner = { kind: "agent-review" as const, project_id: project.project_id, plugin_id: definition.manifest.plugin_uuid, install_id: installIdentity(definition.manifest) };
  queue.request({ review_id: reviewId, reference: { owner, id: reviewId, version: "proposal-1" }, project_id: owner.project_id, plugin_id: owner.plugin_id,
    kind: "text-edit", run: { session_id: sessionId, run_id: "edit-run" }, requested_at: at,
    document: { kind: "text-edit", target_path: target, exists: true, before_text: "old", after_text: "new" } });
  queue.registerDecisionHandler(reviewId, (_input, commit) => commit());

  const { tasks } = await home.web.post<BackgroundTasksReadResult>(`/projects/${project.project_id}/api/mainline/tasks`, {});
  const task = tasks.find(item => item.subject.id === taskId);
  const decision = task?.decisions.find(item => item.id === reviewId);
  assert.equal(decision?.ask, target);
});

test("APR-12: persisted person and policy sources are distinct; historical actor text cannot invent a person source", () => {
  const personRow = row({ receipt: receipt({ source: { kind: "person", actor_id: "user" } }) });
  const person = renderAgentReviewSurface({ rows: [personRow], primitives: p });
  assert.match(person, /data-review-source="person"/); assert.match(person, /本人决定/);
  assert.equal(reviewSourceSummary(personRow).person, "user");
  assert.equal(reviewSourceSummary(row({ receipt: receipt() })).person, null);
  const policy = renderAgentReviewSurface({ rows: [row({ receipt: receipt({ source: { kind: "policy", owner: "agent.session-rule", id: "rule", revision: 1, set_by: "user", set_at: "2026-09-19T14:00:00Z" } }) })], primitives: p });
  assert.match(policy, /data-review-source="policy"/); assert.match(policy, /按规则自动处理/); assert.doesNotMatch(policy, /本人决定/);
  const history = renderAgentReviewSurface({ rows: [row({ receipt: receipt({ note: "approved by a human" }) })], primitives: p });
  assert.match(history, /data-review-source="unrecorded"/); assert.match(history, /来源未记录/);
  assert.match(person, /data-agent-review-version="shown-version"/);
});

test("APR-12: approval history shows the recorded automatic source in both languages", () => {
  const sources = [
    [{ kind: "policy", owner: "agent.session-rule", id: "rule", revision: 1, set_by: "original-grantor", set_at: "2026-09-19T14:00:00Z" },
      "按规则自动处理", "Automatic rule"],
  ] as const;
  for (const [source, zh, en] of sources) {
    const recorded = row({ receipt: receipt({ source, decided_by: "original-grantor" }) });
    for (const [locale, label] of [["zh", zh], ["en", en]] as const) runWithLocale(locale, () => {
      const summary = reviewSourceSummary(recorded);
      assert.equal(summary.person, null, source.kind);
      assert.equal(summary.source, label);
      const html = renderAgentReviewSurface({ rows: [recorded], primitives: p });
      assert.ok(html.includes(`data-review-source="${source.kind}">${label}</span>`));
    });
  }
});

// Spec §5.9 item 38: a write the round's read-write folder answered says so on its record, in each language, with no person on it.
test("105-1: a write answered by its read-write folder names the folder as the reason", () => {
  const recorded = row({ receipt: receipt({ source: { kind: "policy", owner: "agent.folder-write", id: "dir:write:work", revision: 1, set_by: "local-person", set_at: "2026-12-15T00:00:00Z" }, decided_by: "local-person" }) });
  for (const [locale, line] of [["zh", "文件夹允许读写，本次写入已自动批准。"], ["en", "Write access to this folder allowed automatic approval of this change."], ["ja", "このフォルダーでは読み書きが許可されているため、書き込みは自動承認されました。"]] as const) runWithLocale(locale, () => {
    assert.equal(reviewSourceSummary(recorded).person, null);
    assert.ok(renderAgentReviewSurface({ rows: [recorded], primitives: p }).includes(`<p class="agent-review-rule">${line}</p>`), locale);
  });
});

test("批准之后、真实回执之前，是「已批准，执行结果待确认」，不是「已完成」", () => {
  const approved = row({ receipt: receipt() });
  assert.equal(reviewPhase(approved), "approved");
  const html = renderAgentReviewSurface({ rows: [approved], primitives: p });
  assert.match(html, /已批准，执行结果待确认/);
  assert.doesNotMatch(html, /已完成/);
});

test("拿到真实回执才是已完成", () => {
  const done = row({ receipt: receipt({ effect_settled: true }) });
  assert.equal(reviewPhase(done), "done");
  assert.match(renderAgentReviewSurface({ rows: [done], primitives: p }), /已完成/);
});

test("批准了但执行失败，如实显示失败而不是成功", () => {
  const failed = row({ receipt: receipt({ effect_error: notice("磁盘只读") }) });
  assert.equal(reviewPhase(failed), "failed");
  const html = renderAgentReviewSurface({ rows: [failed], primitives: p });
  assert.match(html, /已批准，但执行未完成/);
  assert.match(html, /磁盘只读/);
});

test("只有待决定的条目才给动作按钮：已决定的不能换个入口再批一次", () => {
  const pending = row();
  assert.equal(isDecidable(pending), true);
  assert.match(renderAgentReviewSurface({ rows: [pending], primitives: p }), /data-agent-review-approve="r1"/);

  for (const status of ["approved", "rejected", "cancelled"] as const) {
    const settled = row({ receipt: receipt({ status }) });
    assert.equal(isDecidable(settled), false, `${status} 不该还能决定`);
    const html = renderAgentReviewSurface({ rows: [settled], primitives: p });
    assert.doesNotMatch(html, /data-agent-review-approve/, `${status} 不该有批准按钮`);
    assert.doesNotMatch(html, /data-agent-review-reject/, `${status} 不该有拒绝按钮`);
  }
});

test("W5-01-CODING-48 a round's proposal from any plugin offers the feedback field, and a Host operation with no round does not", () => {
  const feedback = /data-agent-review-feedback/;
  const documents: AgentReviewRow["request"]["document"][] = [
    row().request.document,
    { kind: "command", command: "npm", args: ["test"], cwd: ".", timeout_ms: 30000, escalate: false },
    { kind: "tool-operation", tool: "dispatch-subagent", summary_text: ["派出一个子任务"], fields: [] },
    { kind: "mcp", server: "docs", tool: "search", arguments_json: "{}" },
  ];
  for (const plugin_id of ["4195638c-0ef3-4d89-9f95-e97baad5e8c8", "95ab007d-0860-4293-a1ae-8e8c24434b7d"]) {
    for (const document of documents) {
      const proposal = row();
      proposal.request = { ...proposal.request, plugin_id, kind: document.kind, document };
      const offered = renderAgentReviewSurface({ rows: [proposal], primitives: p });
      assert.match(offered, feedback, `${plugin_id} ${document.kind}`);
      // 决定 91: the person's comment is never cut short by the field; a long paste stays whole.
      assert.doesNotMatch(offered, /data-agent-review-feedback[^>]*maxlength/, "the feedback field has no length cap");
      const settled = row({ receipt: receipt({ status: "rejected" }) });
      settled.request = proposal.request;
      assert.doesNotMatch(renderAgentReviewSurface({ rows: [settled], primitives: p }), feedback, "a decided one offers nothing");
    }
    // A Git or worktree operation a plugin started has no round to return a comment to.
    const hostOperation = row();
    hostOperation.request = { ...hostOperation.request, plugin_id, run: null, kind: "operation",
      operation: { operation_id: "op-1", workspace_id: "main", kind: "git-worktree", writes_workspace: false, directory: "/main", plugin_text: { literal: "Coding" } },
      document: { kind: "operation", title_text: { literal: "Create a worktree" }, action_text: { literal: "创建独立工作树" }, fields: [] } };
    assert.doesNotMatch(renderAgentReviewSurface({ rows: [hostOperation], primitives: p }), feedback, plugin_id);
  }
});

test("待审内容里的标记被转义", () => {
  const nasty = row();
  nasty.request.document = {
    kind: "text-edit",
    target_path: "<script>x</script>.ts",
    exists: false,
    before_text: null,
    after_text: '<img src=x onerror="alert(1)">',
  };
  const html = renderAgentReviewSurface({ rows: [nasty], primitives: p });
  assert.equal(html.includes("<img src=x"), false);
  assert.equal(html.includes("<script>x</script>"), false);
  assert.match(html, /&lt;img src=x/);
});

test("展不开的操作类型照样列出来，不会被悄悄丢掉", () => {
  const unknown = row();
  unknown.request.document = { kind: "rewind" } as never;
  const html = renderAgentReviewSurface({ rows: [unknown], primitives: p });
  assert.match(html, /data-agent-review-kind="rewind"/);
  assert.match(html, /暂不能批准/);
  assert.doesNotMatch(html, /data-agent-review-approve/);
});

test("没有待决定的操作时给出干净的空状态", () => {
  assert.match(renderAgentReviewSurface({ rows: [], primitives: p }), /没有待决定的操作/);
});


test("review renders both file versions and exact command arguments, never only the executable", () => {
  const edit = row();
  const html = renderAgentReviewSurface({ rows: [edit], primitives: p });
  assert.match(html, /修改前/); assert.match(html, /old/); assert.match(html, /new/);
  const command = row();
  command.request.document = { kind: "command", command: "node", args: ["--test", "a b.test.js"], cwd: "src", timeout_ms: 15000 };
  const commandHtml = renderAgentReviewSurface({ rows: [command], primitives: p });
  assert.match(commandHtml, /--test/); assert.match(commandHtml, /a b.test.js/);
  assert.match(commandHtml, /src/); assert.match(commandHtml, /15000/);
  const unknownDelivery = row({ receipt: receipt({ delivery_error: notice("连接中断") }) });
  const deliveryHtml = renderAgentReviewSurface({ rows: [unknownDelivery], primitives: p });
  assert.match(deliveryHtml, /执行方还未确认收到/);
  assert.doesNotMatch(deliveryHtml, /尚未发生|执行未完成/);
});

test("a check's card shows the person's own command, which check it is and when it runs; one whose note is malformed cannot be approved", () => {
  const check = row();
  check.request.kind = "command";
  check.request.document = { kind: "command", command: "bash", args: ["-c", "export CLAUDE_PROJECT_DIR=\"$PWD\"\npnpm typecheck"], cwd: ".", timeout_ms: 15000, check: { display_name: "<b>Types</b>", command: "pnpm typecheck", when: "after-changes" } };
  const html = renderAgentReviewSurface({ rows: [check], primitives: p });
  assert.match(html, /<p class="agent-review-meta" data-agent-review-check>已启用的检查「&lt;b&gt;Types&lt;\/b&gt;」将运行此命令 · 修改文件后<\/p>/);
  assert.match(html, /<pre class="agent-review-command" translate="no"><span[^>]*>\$<\/span> pnpm typecheck<\/pre>/);
  assert.equal(isDecidable(check), true);
  assert.doesNotMatch(renderAgentReviewSurface({ rows: [row()], primitives: p }), /data-agent-review-check/);
  for (const note of [null, { display_name: "Types", command: "pnpm typecheck", when: "sometimes" }, { display_name: "Types", when: "after-changes" }]) {
    const malformed = row();
    malformed.request.kind = "command";
    malformed.request.document = { kind: "command", command: "node", args: ["--check", "a.js"], cwd: ".", timeout_ms: 15000, check: note } as never;
    assert.equal(isDecidable(malformed), true, "it can still be rejected: " + JSON.stringify(note));
    const shown = renderAgentReviewSurface({ rows: [malformed], primitives: p });
    assert.match(shown, /审查内容不完整，暂不能批准/);
    assert.doesNotMatch(shown, /data-agent-review-approve|data-agent-review-check/);
    // The approval owner refuses it for the same reason: the card says so once.
    malformed.decisions = { approve: { available: false, code: "agent.review_not_permitted", reason: { owner: "workbench", key: "workbench.agent-review.unreadable" } }, reject: { available: true } };
    assert.equal(renderAgentReviewSurface({ rows: [malformed], primitives: p }).split("审查内容不完整，暂不能批准").length, 2);
  }
});

test("a card that cannot be read, of any kind, offers only a rejection and says why once, wherever it is shown", () => {
  const reason = { owner: "workbench", key: "workbench.agent-review.unreadable" }, sentence = say.text(reason);
  const times = (html: string) => html.split(sentence).length - 1;
  for (const [kind, { unreadable }] of Object.entries(reviewDocuments)) for (const [index, document] of unreadable.entries()) {
    const label = `${kind} ${index}`;
    const broken = row({ decisions: { approve: { available: false, code: "agent.review_not_permitted", reason }, reject: { available: true } } });
    broken.request = { ...broken.request, kind: document.kind, document };
    const alone = { ...broken, request: { ...broken.request, run: null } };
    for (const html of [renderAgentReviewSurface({ rows: [broken], primitives: p }), renderAgentReviewSurface({ rows: [alone], primitives: p })]) {
      assert.match(html, /data-agent-review-reject="r1"/, label);
      assert.doesNotMatch(html, /data-agent-review-approve/, label);
      assert.equal(times(html), 1, label);
      assert.doesNotMatch(html, /data-deck-more=/, `${label}: nothing to open`);
    }
    const task = projectReviewForTask(broken);
    assert.deepEqual(task?.answers, [{ role: "reject" }], label);
    assert.equal(task?.why, undefined, label);
    assert.equal(times(task?.review_html ?? ""), 1, label);
    const pending = projectAssistantReview(broken.request, () => null, broken.decisions);
    const card = assistantReviewHtml(pending, pageText("zh"), assistantReviewDisplay(pending));
    assert.match(card, /data-assistant-decision="reject"/, label);
    assert.doesNotMatch(card, /data-assistant-decision="approve"/, label);
    assert.equal(times(card), 1, label);
  }
});

test("an edit whose list of other conversations is damaged says it cannot be shown and can still be rejected", () => {
  const reason = { owner: "workbench", key: "workbench.agent-review.change-unavailable" }, sentence = say.text(reason);
  for (const damaged of ["not a list", [null], {}]) {
    const edit = row({ decisions: { approve: { available: false, code: "agent.review_not_permitted", reason }, reject: { available: true } } });
    edit.request.document = { ...edit.request.document, concurrent_text: damaged } as never;
    const alone = { ...edit, request: { ...edit.request, run: null } };
    for (const html of [...[edit, alone].map(one => renderAgentReviewSurface({ rows: [one], primitives: p })), projectReviewForTask(edit)?.review_html ?? ""]) assert.ok(html.includes(sentence));
    assert.deepEqual(projectReviewForTask(edit)?.answers, [{ role: "reject" }]);
    const pending = projectAssistantReview(edit.request, () => null, edit.decisions);
    assert.ok(assistantReviewHtml(pending, pageText("zh"), assistantReviewDisplay(pending)).includes(sentence));
  }
});

test("manual rewind shows both full versions, distinguishes empty/deleted files and refuses incomplete previews", () => {
  const item=row();item.request.run=null;item.request.operation={operation_id:'op',session_id:'s',kind:'checkpoint-rewind'};
  item.request.kind='rewind';item.request.document={kind:'rewind',checkpoint_id:'cp',files:[
    {path:'a.ts',change:'restore',before_text:'<old>',after_text:'<new>'},
    {path:'empty',change:'delete',before_text:'',after_text:null},
  ]};
  const html=renderAgentReviewSurface({rows:[item],primitives:p});
  assert.match(html,/&lt;old&gt;/);assert.match(html,/&lt;new&gt;/);assert.match(html,/（空文件）/);assert.match(html,/回退将删除此文件/);assert.match(html,/不撤销命令/);assert.equal(isDecidable(item),true);
  item.receipt=receipt({effect_uncertain: notice('执行回执暂不可读')});assert.equal(reviewPhase(item),'reconcile');assert.equal(isDecidable(item),false);
  assert.match(renderAgentReviewSurface({rows:[item],primitives:p}),/执行回执暂不可读/);
  item.receipt=undefined;delete (item.request.document.files[0] as any).before_text;
  const incomplete=renderAgentReviewSurface({rows:[item],primitives:p});
  assert.doesNotMatch(incomplete,/data-agent-review-approve/);assert.match(incomplete,/data-agent-review-reject="r1"/);
});

test('current decisions precede collapsed history without hiding execution failures', () => {
  const done=row({receipt:receipt({effect_settled:true})});done.request.review_id='older';
  const pending=row();pending.request.review_id='action';
  const failed=row({receipt:receipt({effect_error: notice('changed after preview')})});failed.request.review_id='conflict';
  const html=renderAgentReviewSurface({rows:[done,failed,pending],primitives:p});
  assert.deepEqual([...html.matchAll(/data-agent-review-item="([^"]+)"/g)].map(match => match[1]), ["action", "conflict", "older"]);
  assert.match(html,/<details data-review-detail="history"><summary>/);assert.doesNotMatch(html,/<details data-review-detail="history" open/);
  assert.match(html,/changed after preview/);
});

test("pending external-session asks stay in arrival order within a session while unrelated runs stay newest-first", () => {
  const externalAsk = (id: string, session_id: string, requested_at: string, settled = false): AgentReviewRow => {
    const item = row(settled ? { receipt: receipt({ effect_settled: true }) } : {});
    item.request = {
      ...item.request, review_id: id, run: null, kind: "command", requested_at,
      reference: { ...item.request.reference, id },
      operation: { operation_id: id, kind: "external-session", session_id },
      document: { kind: "command", command: "echo", args: [id], cwd: ".", timeout_ms: 30_000, escalate: false },
    };
    return item;
  };
  const runAsk = (id: string, run_id: string, requested_at: string): AgentReviewRow => {
    const item = row();
    item.request = {
      ...item.request, review_id: id, run: { run_id, session_id: "built-in" }, requested_at,
      reference: { ...item.request.reference, id },
    };
    return item;
  };
  // Same-session asks with distinct timestamps: oldest first (ask-1 before ask-2), even when mixed with a newer/intermediate run and settled history.
  const mixed = [
    externalAsk("settled-old", "sess-a", "2026-12-30T01:00:00.000Z", true),
    externalAsk("settled-new", "sess-a", "2026-12-30T01:00:09.000Z", true),
    externalAsk("ask-2", "sess-a", "2026-12-30T01:00:05.000Z"),
    runAsk("run-mid", "run-mid", "2026-12-30T01:00:03.000Z"),
    externalAsk("ask-1", "sess-a", "2026-12-30T01:00:01.000Z"),
    runAsk("run-newest", "run-newest", "2026-12-30T01:00:08.000Z"),
    externalAsk("other-sess", "sess-b", "2026-12-30T01:00:02.000Z"),
  ];
  const ids = (rows: AgentReviewRow[]) => [...renderAgentReviewSurface({ rows, primitives: p }).matchAll(/data-agent-review-item="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(ids(mixed), ["run-newest", "ask-1", "ask-2", "run-mid", "other-sess", "settled-new", "settled-old"]);
  // Equal timestamps preserve input arrival order rather than flipping on random review_id UUIDs.
  const sameMs = [
    externalAsk("session:ffff", "sess-a", "2026-12-30T01:00:05.000Z"),
    externalAsk("session:0000", "sess-a", "2026-12-30T01:00:05.000Z"),
  ];
  assert.deepEqual(ids(sameMs), ["session:ffff", "session:0000"]);
});

test('a plugin operation with an unknown result shows a separate recovery entry, and content equality never reads as successful execution', async () => {
  const { renderAgentReviewRecovery } = await import('@molis-ai/molis-work-app-workbench');
  const item = row({ receipt: receipt({ effect_uncertain: notice('回执不可读') }) });
  item.request.kind = 'file-changes'; item.request.run = null;
  const operation = { kind: 'git-index', operation_id: 'op', workspace_id: 'w', writes_workspace: true, directory: '/w', plugin_text: { literal: '<Git>' } };
  item.request.operation = operation;
  item.request.document = { kind: 'file-changes', title_text: { literal: 'Staged changes' }, action_text: { literal: 'Stage these' }, files: [{ path: 'note', before_text: 'before', after_text: 'after', before_mode: '100644', after_mode: '100644' }] };
  // Without a declared reconcile action there is nothing to check against: no entry is offered.
  assert.doesNotMatch(renderAgentReviewSurface({ rows: [item], primitives: p }), /data-agent-review-inspect/);
  item.request.operation = { ...operation, reconcile_action: { capability_id: 'git.reconcile' } };
  const html = renderAgentReviewSurface({ rows: [item], primitives: p });
  assert.match(html, /data-agent-review-inspect/); assert.doesNotMatch(html, /data-agent-review-approve/);
  // S-review-decision-provenance: the card names the plugin it is from, by the name the platform recorded, escaped as data.
  assert.match(html, /data-agent-review-origin="[^"]*">[^<]*&lt;Git&gt;/); assert.doesNotMatch(html, /<Git>/);
  const recovery = renderAgentReviewRecovery({ review_id: 'r1', receipt: item.receipt!, observation: { revision: 'v1', observed_at: '2026-09-21T23:55:00Z', matches_before: false, matches_after: true, fields: [{ label_text: { literal: 'Branch' }, value: '<main>' }] }, can_confirm_happened: false, can_confirm_not_happened: false, can_acknowledge: true, message: '<img src=x>' }, p.escape);
  assert.match(recovery, /<button(?![^>]* disabled)[^>]* data-review-acknowledge=/);
  assert.match(recovery, /<button[^>]* disabled[^>]* data-review-confirm-not=/); assert.doesNotMatch(recovery, /data-review-recovery-confirm/); assert.match(recovery, /&lt;img src=x&gt;/); assert.doesNotMatch(recovery, /<img src=x>/);
  assert.doesNotMatch(recovery, /maxlength/i, "决定 91: the person's reason is never cut short by the field");
  assert.match(recovery, /<dt>Branch<\/dt><dd translate="no">&lt;main&gt;<\/dd>/, 'what the plugin read is data');
  item.receipt = receipt({ effect_uncertain: notice('回执不可读'), acknowledged: { actor_id: 'user', at: '2026-09-22T00:00:00Z' } });
  const wentOn = renderAgentReviewSurface({ rows: [item], primitives: p });
  assert.match(wentOn, /结果仍未确认/); assert.doesNotMatch(wentOn, /已完成|已按核对结果记为未执行/); assert.match(wentOn, /data-agent-review-inspect/);
  item.receipt = receipt({ effect_error: notice('原操作未发生'), reconciliation: { actor_id: 'user', at: '2026-09-22', reason: '<evidence>' } });
  const settled = renderAgentReviewSurface({ rows: [item], primitives: p });
  assert.match(settled, /已按核对结果记为未执行/); assert.match(settled, /&lt;evidence&gt;/); assert.match(settled, /data-review-undo-not/); assert.doesNotMatch(settled, /data-agent-review-inspect|已完成/);
});

test("91B-3 a plugin's card shows what changes in each file, with the whole text on both sides within reach", () => {
  const before = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join("\n") + "\n", after = before.replace("line 10\n", "line <ten>\n");
  const card = (files: object[]) => { const item = row(); item.request.run = null; item.request.kind = "file-changes";
    item.request.document = { kind: "file-changes", title_text: { literal: "Staged" }, action_text: { literal: "Stage these" }, before_label_text: { literal: "Index now" }, after_label_text: { literal: "Index after" }, files } as never;
    return renderAgentReviewSurface({ rows: [item], primitives: p }); };
  const edited = { path: "src/<a>.ts", before_text: before, after_text: after, before_mode: "100644", after_mode: "100644" };
  const one = card([edited]);
  assert.match(one, /src\/&lt;a&gt;\.ts<\/span><span class="agent-review-count" data-added>\+1<\/span><span class="agent-review-count" data-removed>−1<\/span>/);
  assert.match(one, /<tr data-diff="insert">.*line &lt;ten&gt;/);
  assert.match(one, /⋯ 6 行未变/, "lines far from the change fold");
  // C-08: everything that will be written stays one click away, under the plugin's own labels.
  assert.ok(one.includes("<summary>Index now</summary><pre translate=\"no\">" + before + "</pre>"));
  assert.ok(one.includes("<summary>Index after</summary><pre translate=\"no\">" + after.replace("<ten>", "&lt;ten&gt;") + "</pre>"));
  assert.doesNotMatch(one, /文件模式|agent-review-changed/, "an unchanged mode says nothing, and one file does not fold");

  const many = card([edited, { path: "new.sh", before_text: null, after_text: "run\n", before_mode: null, after_mode: "100755" },
    { path: "gone.txt", before_text: "bye\n", after_text: null, before_mode: "100644", after_mode: null }, { path: "empty", before_text: null, after_text: "", before_mode: null, after_mode: "100644" }]);
  assert.deepEqual([...many.matchAll(/<details class="agent-review-changed" data-review-detail="file:([^"]+)"( open)?>/g)].map(match => [match[1], Boolean(match[2])]),
    [["src/&lt;a&gt;.ts", true], ["new.sh", false], ["gone.txt", false], ["empty", false]]);
  assert.match(many, /new\.sh<\/span><span class="agent-review-tag">新建文件<\/span>/);
  assert.match(many, /文件模式：不存在 → 100755/, "a file that will run says so");
  assert.match(many, /Index after：删除这个文件/);
  assert.match(many, /（空文件）/);

  // A file name is content: a quote in it never ends the attribute it is written into.
  const quoted = card([{ ...edited, path: 'a" onclick="x.ts' }, edited]);
  assert.match(quoted, /data-review-detail="file:a&quot; onclick=&quot;x\.ts"/);
  assert.doesNotMatch(quoted, /" onclick="/);
});

test("a text edit reads as a unified diff with context and counts; a command reads as one shell line", () => {
  const edit = row();
  const before = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join("\n") + "\n";
  const after = before.replace("line 10\n", "line ten\n").replace("line 18\n", "");
  edit.request.document = { kind: "text-edit", target_path: "src/app.ts", exists: true, before_text: before, after_text: after };
  const html = renderAgentReviewSurface({ rows: [edit], primitives: p });
  assert.match(html, /<span class="agent-review-count" data-added>\+1<\/span><span class="agent-review-count" data-removed>−2<\/span>/);
  assert.match(html, /<tr data-diff="delete"><td class="agent-review-ln">10<\/td><td class="agent-review-ln"><\/td>/);
  assert.match(html, /<tr data-diff="insert"><td class="agent-review-ln"><\/td><td class="agent-review-ln">10<\/td>/);
  assert.match(html, /⋯ 6 行未变/, "unchanged lines far from a change collapse into one gap row");
  assert.doesNotMatch(html, />line 1<\/td>/, "context is limited to three lines around each change");
  const command = row();
  command.request.document = { kind: "command", command: "node", args: ["--test", "a b.test.js", "it's"], cwd: ".", timeout_ms: 15000 };
  const commandHtml = renderAgentReviewSurface({ rows: [command], primitives: p });
  assert.match(commandHtml, /\$<\/span> node --test (&#39;|')a b\.test\.js(&#39;|') (&#39;|')it(&#39;|')\\(&#39;|')(&#39;|')s(&#39;|')</);
  assert.match(commandHtml, /在 项目根文件夹 运行/);
});

test("only an in-boundary command offers 'allow for this session', and a rule's approval says so", () => {
  const inside = row();
  inside.request.kind = "command";
  inside.request.document = { kind: "command", command: "npm", args: ["test"], cwd: ".", timeout_ms: 30000, escalate: false, same_files: { argument: 0, directory: "tests", suffix: ".ts" } };
  assert.doesNotMatch(renderAgentReviewSurface({ rows: [inside], primitives: p }), /data-agent-review-remember/, "what the queue does not offer is not drawn");
  inside.decisions = { ...inside.decisions, keep: ["permanent", "files"] };
  assert.match(renderAgentReviewSurface({ rows: [inside], primitives: p }), /data-agent-review-remember/);
  // The same command handed on by the Assistant: its card gives the same choices, and says which files the second one covers.
  const pending = projectAssistantReview(inside.request, () => null, inside.decisions), assistant = assistantReviewHtml(pending, pageText("zh"), assistantReviewDisplay(pending));
  assert.deepEqual([...assistant.matchAll(/data-assistant-remember="([^"]+)"/gu)].map(([, how]) => how), ["permanent", "files"]);
  assert.match(assistant, /批准并始终允许完全相同的命令/u);
  assert.match(assistant, /仅允许替换为 tests\/（含子文件夹）中的其他 \.ts 文件/u);
  const outside = row();
  outside.request.kind = "command";
  outside.request.document = { kind: "command", command: "npm", args: ["publish"], cwd: ".", timeout_ms: 30000, escalate: true };
  assert.doesNotMatch(renderAgentReviewSurface({ rows: [outside], primitives: p }), /data-agent-review-remember/);
  assert.doesNotMatch(renderAgentReviewSurface({ rows: [row()], primitives: p }), /data-agent-review-remember/, "a file edit is always read");
  const ruled = row({ receipt: receipt({ status: "approved", effect_settled: true, decided_by: "alice", standing_rule: { set_by: "alice", set_at: "2026-09-24T00:00:00.000Z" } }) });
  ruled.request.kind = "command";
  ruled.request.document = inside.request.document;
  assert.match(renderAgentReviewSurface({ rows: [ruled], primitives: p }), /按长期允许规则批准 · alice 设定于/);
});

test("a command that names extra paths or the network shows exactly what it asks for and offers no session rule", () => {
  const widened = row();
  widened.request.kind = "command";
  widened.request.document = { kind: "command", command: "npm", args: ["install"], cwd: ".", timeout_ms: 30000, escalate: false,
    grants: { paths: [{ path: "/Users/me/.npmrc", access: "read" }, { path: "/tmp/cache", access: "write" }], network: true } };
  const html = renderAgentReviewSurface({ rows: [widened], primitives: p });
  assert.match(html, /data-agent-review-grants/);
  assert.match(html, /读取<\/span> <code>\/Users\/me\/\.npmrc<\/code>/);
  assert.match(html, /读写<\/span> <code>\/tmp\/cache<\/code>/);
  assert.match(html, /联网/);
  assert.match(html, /超出本轮允许范围/);
  assert.doesNotMatch(html, /在允许范围内/, "it does not say it stays inside the boundary");
  assert.doesNotMatch(html, /data-agent-review-remember/, "the extra access is never remembered");
});

test("命令里混有像工具调用标记的文本时，审查卡提醒一句；正常命令不提醒", () => {
  assert.equal(leakedMarkup(`node -e 'console.log(1);</argml:arbgt></item>'`), true, "the MiniMax leak seen in a real round");
  assert.equal(leakedMarkup("run </invoke> now"), true);
  for (const clean of ["npm test", "node --version", "git log --oneline -3", "echo 'a < b > c'", "grep -n '<div' src/a.html"]) assert.equal(leakedMarkup(clean), false, clean);
});

// RING-07: decisions and effects have separate, explicit states.
test("RING-07 review rings distinguish approval, pending effect, success, failure and uncertain result", () => {
  const cases: Array<[AgentReviewRow, string]> = [
    [row(), "approval"], [row({ receipt: receipt() }), "waiting"],
    [row({ receipt: receipt({ effect_settled: true }) }), "done"],
    [row({ receipt: receipt({ effect_error: notice("磁盘只读") }) }), "failed"],
    [row({ receipt: receipt({ effect_uncertain: notice("回执不可读") }) }), "verify"],
    [row({ receipt: receipt({ status: "rejected" }) }), "cancelled"],
    [row({ receipt: receipt({ status: "cancelled" }) }), "cancelled"],
  ];
  for (const [item, state] of cases) {
    const html = renderAgentReviewSurface({ rows: [item], primitives: p });
    assert.match(html, new RegExp(`data-mw-state="${state}"`));
    assert.match(html, /data-ring-segments/);
    // The state is the ring itself, in the row's status or the round's mark, never an icon standing in for it.
    const marks = html.match(/<span class="(?:mw-status|agent-review-deck__mark)"[^>]*>[\s\S]*?<\/svg>/g) ?? [];
    assert.ok(marks.some(mark => mark.includes(`data-mw-state="${state}"`)), state);
    for (const mark of marks) assert.doesNotMatch(mark, /data-icon=/);
  }
});

test("QEA-21 BL-360: current decisions hide approval after revocation and both choices without an owner", () => {
  const denied = { available: false as const, code: "agent.review_not_permitted", reason: { owner: "workbench", key: "workbench.agent-review.authority-ended" } };
  const onlyReject = row({ decisions: { approve: denied, reject: { available: true } } });
  const html = renderAgentReviewSurface({ rows: [onlyReject], primitives: p });
  assert.doesNotMatch(html, /data-agent-review-approve|data-agent-review-remember/);
  assert.match(html, /data-agent-review-reject="r1"/); assert.match(html, /原授权已经失效/);
  const neither = row({ decisions: { approve: denied, reject: denied } });
  assert.equal(isDecidable(neither), false);
  assert.doesNotMatch(renderAgentReviewSurface({ rows: [neither], primitives: p }), /data-agent-review-approve|data-agent-review-reject/);
});

// A4-2 (docs/design/coding-daily-basics scheme A): the file card shows the check before review under its title; new errors make
// handing them back the first choice, with the errors as the reason; formatting can be compared with the text as written; a check
// that did not run says so with its cause, never as no errors.
test("A4-2: the file card's check line, the fix-first refusal and the text as written", () => {
  const withChecks = (checks: object) => row({ request: { ...row().request, document: { ...row().request.document, after_text: "new\n", checks } as never } });
  const errors = renderAgentReviewSurface({ rows: [withChecks({
    diagnostics: { state: "errors", source: "tsc", errors: [{ code: "TS2322", line: 18, text: "string 不能赋给 number" }], more: 1 },
    formatting: { state: "formatted", source: "tsc", lines: 2, as_written: "new  \n" },
  })], primitives: p });
  assert.match(errors, /data-agent-review-checks/);
  assert.match(errors, /2 个新错误/, "the count includes the ones not listed");
  assert.match(errors, /TS2322<\/b><span>第 18 行 · string 不能赋给 number/);
  assert.match(errors, /已格式化 · 2 行/);
  // 105-1b scheme D: handing the errors back is the card's first answer and its default; writing as it is stays an answer, not the default.
  assert.match(errors, /<button type="button" class="agent-review-op" data-deck-choice="fix" [^>]*data-agent-review-reject="r1" data-agent-review-fix data-agent-review-note="写入前检查发现 2 个新错误，请先修复后再写入此文件：\napps\/local-host\/src\/connect.ts:18 TS2322 string 不能赋给 number"[^>]*aria-keyshortcuts="1">[\s\S]*?先让 AI 修复/);
  assert.match(errors, /data-deck-default="fix"/);
  assert.match(errors, /data-deck-choice="approve" [^>]*data-agent-review-approve="r1"[^>]*aria-keyshortcuts="2"/, "writing as it is stays possible, no longer the default");
  assert.ok(errors.indexOf("data-agent-review-checks") < errors.indexOf("data-deck-more-body"), "the check line stays under the file's name, outside the folded change");
  assert.equal(errors.match(/data-agent-review-checks/g)?.length, 1, "and is drawn once");
  assert.match(errors, /data-review-detail="as-written"><summary>查看格式化前内容/);
  const unchecked = renderAgentReviewSurface({ rows: [withChecks({ diagnostics: { state: "unchecked", cause: "missing", reason: "gopls is not on this machine" }, formatting: { state: "unavailable", cause: "missing", reason: "x" } })], primitives: p });
  assert.match(unchecked, /未检查错误：本机未安装对应检查工具/);
  assert.doesNotMatch(unchecked, /没有新错误|data-agent-review-fix|as-written/);
  assert.match(unchecked, /data-deck-default="approve"/, "nothing to fix: approving stays the default");
  const none = renderAgentReviewSurface({ rows: [row()], primitives: p });
  assert.doesNotMatch(none, /data-agent-review-checks/, "a card the check did not see has no line");
});

test("a card whose heading is what the operation says does not say it again below, and one a plugin titled itself keeps both", () => {
  const review = row(), summary = [{ owner: "workbench", key: "workbench.assistant-review.hand-over", args: textArgs({ title: "按钮", plugin: "Coding" }) }];
  const deck = (more: object) => { review.request.document = { kind: "tool-operation", tool: "publish", summary_text: summary, fields: [], ...more } as never; return renderAgentReviewSurface({ rows: [review], primitives: p }); };
  const times = (card: string, text: string) => card.split(text).length - 1;
  const bare = deck({}), listed = deck({ fields: [{ key: "address", label_text: ["地址"], value: "example.com" }] }), titled = deck({ plugin_review: { kind: "send", title_text: ["发布这一版"], fields: [] } });
  assert.deepEqual([times(bare, "将「按钮」交给 Coding 处理"), /data-deck-more=/u.test(bare)], [1, false], "there is nothing more to open");
  assert.deepEqual([times(listed, "将「按钮」交给 Coding 处理"), times(listed, "example.com"), /data-deck-more=/u.test(listed)], [1, 1, true]);
  assert.ok(times(titled, "将「按钮」交给 Coding 处理") === 1 && titled.includes("发布这一版"));
});

test("a part that may go to another plugin is asked in the words for it on both cards: once, for good, or no, with the folder to pick where several could be meant", () => {
  const review = row(), words = (key: string, literal: string) => ({ key, label_text: [{ owner: "workbench", key: `workbench.assistant-review.field.${key}` }], value: literal });
  review.decisions = { ...review.decisions, keep: ["permanent"] };
  review.request.document = { kind: "tool-operation", tool: "delegate-work", summary_text: [{ owner: "workbench", key: "workbench.assistant-review.hand-over", args: textArgs({ title: "按钮", plugin: "Coding" }) }],
    fields: [words("hand-way", "执行"), words("hand-task", "把按钮改成蓝色"), words("hand-done", "按钮是蓝色的\n- 字号不变\n- 只改这一个"), { ...words("hand-material", "先看这句\n<b>再看这句</b>"), opens: "备注" }, { ...words("hand-material", "就一句"), opens: "补充" }], folders: { chosen: "main", items: [{ workspace_id: "main", name: "官网" }, { workspace_id: "docs", name: "<文档>" }] } } as never;
  const pending = projectAssistantReview(review.request, () => null, review.decisions);
  assert.equal(pending.fields.at(-1)!.value, "官网", "where nothing can be picked, the card says which folder a yes means");
  const deck = renderAgentReviewSurface({ rows: [review], primitives: p }), assistant = assistantReviewHtml(pending, pageText("zh"), assistantReviewDisplay(pending));
  for (const card of [deck, assistant]) {
    assert.match(card, /将「按钮」交给 Coding 处理/u);
    const at = ["把按钮改成蓝色", 'value="main" selected>官网', 'value="docs">&lt;文档&gt;', "仅本次允许", "始终允许", "不允许"].map(part => card.indexOf(part));
    assert.ok(at.every((place, index) => place > (at[index - 1] ?? -1)), JSON.stringify(at));
    assert.doesNotMatch(card, /跳过这次|允许执行|这个工具以后/u);
    assert.match(card, /<details[^>]*><summary[^>]*>备注 · 先看这句<\/summary><div[^>]*>先看这句\n&lt;b&gt;再看这句&lt;\/b&gt;<\/div><\/details>/u, "a long text says its title and how it begins, and opens in full where it stands");
    assert.match(card, /<span[^>]*>补充 · 就一句<\/span>/u);
    assert.deepEqual([card.split("将「按钮」交给 Coding 处理").length - 1, card.split("完成条件").length - 1], [1, 1], "what it is stands once, and what counts as done has one label, each requirement a line under it");
    assert.match(card, />按钮是蓝色的\n- 字号不变\n- 只改这一个</u);
  }
  assert.doesNotMatch(deck, /data-deck-more-body/u, "what goes there stands on the card, not behind it");
  // A plugin's own call hands it over, outside a round: the same answers, on a card of its own, and no word of a round or its AI.
  const own = renderAgentReviewSurface({ rows: [{ ...review, request: { ...review.request, run: null, operation: { operation_id: "check", kind: "hand-work" } } } as never], primitives: p });
  const choices = (html: string) => [...html.matchAll(/data-deck-choice="([^"]+)"/gu)].map(([, choice]) => choice);
  assert.deepEqual(choices(own), ["approve", "always", "skip", "later"]);
  assert.match(own, /<select[^>]*data-deck-folder/u);
  assert.doesNotMatch(own, /这一轮|AI 会知道|接着改|只问在哪个/u);
  review.decisions = { approve: { available: true }, reject: { available: true } };
  assert.doesNotMatch(renderAgentReviewSurface({ rows: [review], primitives: p }), /始终允许/u, "it is let for good already: only the folder is asked");
});

test("R-2B: step-continuation cards explain batch continuation in zh/en/ja in every Agent's page and in the Assistant's", () => {
  const stepDoc = {
    kind: "step-continuation" as const,
    finished: { cell_id: "step-1", title: "写提醒" },
    next: { cell_id: "step-2", title: "发出去" },
  };
  const pendingStep = row({ request: { ...row().request, kind: "step-continuation", document: stepDoc } });
  const settledStep = row({ request: pendingStep.request, receipt: receipt({ effect_settled: true }) });
  const assistantStep = projectAssistantReview(pendingStep.request, () => null, pendingStep.decisions);
  for (const locale of ["zh", "en", "ja"] as const) {
    runWithLocale(locale, () => {
      const sayLocale = pageText(locale);
      const continueHint = sayLocale("workbench.agent-review.step-continue-hint");
      const approveOnce = sayLocale("workbench.agent-review.deck-approve-once");
      assert.ok(continueHint.length > 0 && continueHint !== "workbench.agent-review.step-continue-hint", locale);

      const pendingHtml = renderAgentReviewSurface({ rows: [pendingStep], primitives: p });
      assert.ok(pendingHtml.includes(`<small>${p.escape(continueHint)}</small>`), `${locale}: deck approve option uses batch-continuation hint`);
      assert.ok(!pendingHtml.includes(`<small>${p.escape(approveOnce)}</small>`), `${locale}: deck approve option must not say single-step/this-time-only`);
      assert.ok(pendingHtml.includes(`<p class="agent-review-meta">${p.escape(continueHint)}</p>`), `${locale}: step-continuation document renders batch-continuation hint`);

      const settledHtml = renderAgentReviewSurface({ rows: [settledStep], primitives: p });
      assert.ok(settledHtml.includes(`<p class="agent-review-meta">${p.escape(continueHint)}</p>`), `${locale}: settled step-continuation row keeps hint`);

      const assistantStepHtml = assistantReviewHtml(assistantStep, sayLocale, assistantReviewDisplay(assistantStep));
      assert.ok(assistantStepHtml.includes("workbench.agent-review.step-continue-hint"), `${locale}: assistant step-continuation card references step-continue-hint key`);
      assert.ok(assistantStepHtml.includes(p.escape(continueHint)), `${locale}: assistant step-continuation card shows localized batch-continuation hint`);
    });
  }
});

// P1-6: embedded review slot recover() gates mutating recovery actions with host.confirm while keeping read-only inspect/recheck unprompted.
nodeTest("P1-6: agentReviews recover() gates mutating recovery actions with host.confirm and leaves read-only inspect/recheck unprompted", async () => {
  class MiniNode {
    tagName: string;
    className = "";
    hidden = false;
    disabled = false;
    tabIndex = 0;
    value = "";
    textContent = "";
    dataset: Record<string, string> = {};
    attrs = new Map<string, string>();
    children: MiniNode[] = [];
    parentElement: MiniNode | null = null;
    listeners = new Map<string, Array<(event: unknown) => void>>();
    constructor(tag = "div") { this.tagName = tag.toUpperCase(); }
    get isConnected() { return this.parentElement !== null || this.tagName === "ROOT"; }
    get firstElementChild() { return this.children[0] ?? null; }
    get lastElementChild(): MiniNode | null { return this.children.at(-1) ?? null; }
    setAttribute(name: string, value: string) {
      this.attrs.set(name, String(value));
      if (name.startsWith("data-")) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
        this.dataset[key] = String(value);
      }
    }
    getAttribute(name: string) {
      if (name.startsWith("data-")) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
        if (key in this.dataset) return this.dataset[key]!;
      }
      return this.attrs.get(name) ?? null;
    }
    hasAttribute(name: string) { return this.getAttribute(name) !== null; }
    removeAttribute(name: string) {
      this.attrs.delete(name);
      if (name.startsWith("data-")) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
        delete this.dataset[key];
      }
    }
    append(...nodes: MiniNode[]) { for (const n of nodes) { n.parentElement = this; this.children.push(n); } }
    prepend(...nodes: MiniNode[]) { for (const n of [...nodes].reverse()) { n.parentElement = this; this.children.unshift(n); } }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    replaceChildren(...nodes: MiniNode[]) {
      for (const c of this.children) c.parentElement = null;
      this.children = [];
      this.append(...nodes);
    }
    contains(other: unknown): boolean {
      for (let cur = other as MiniNode | null; cur; cur = cur.parentElement) if (cur === this) return true;
      return false;
    }
    matches(selector: string): boolean {
      return selector.split(",").some(raw => {
        const part = raw.trim().replace(/^:scope\s*>\s*/, "");
        if (part.startsWith("[") && part.endsWith("]")) {
          const inner = part.slice(1, -1);
          const eq = inner.indexOf("=");
          if (eq < 0) return this.hasAttribute(inner);
          return this.getAttribute(inner.slice(0, eq)) === inner.slice(eq + 1).replace(/^"|"$/g, "");
        }
        return this.tagName.toLowerCase() === part.toLowerCase();
      });
    }
    closest(selector: string): MiniNode | null {
      for (let cur: MiniNode | null = this; cur; cur = cur.parentElement) if (cur.matches(selector)) return cur;
      return null;
    }
    querySelector(selector: string): MiniNode | null { return this.querySelectorAll(selector)[0] ?? null; }
    querySelectorAll(selector: string): MiniNode[] {
      const out: MiniNode[] = [];
      const walk = (node: MiniNode) => {
        for (const child of node.children) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    addEventListener(type: string, fn: (event: unknown) => void) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    dispatch(type: string, event: Record<string, unknown>) {
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
    }
    getClientRects() { return []; }
    getBoundingClientRect() { return { top: 0, bottom: 0, left: 0, right: 0 }; }
    focus() {}
  }

  const root = new MiniNode("root");
  const rowEl = new MiniNode("article");
  rowEl.setAttribute("data-agent-review-item", "rev-1");
  rowEl.textContent = "Push main to origin";
  const holder = new MiniNode("div");
  holder.setAttribute("data-review-recovery", "");
  const view = new MiniNode("div");
  view.setAttribute("data-review-recovery-view", "");
  view.setAttribute("data-review-revision", "v42");
  holder.append(view);

  const mkBtn = (attr: string, value: string, label: string) => {
    const btn = new MiniNode("button");
    btn.setAttribute(attr, value);
    btn.textContent = label;
    return btn;
  };
  const inspectBtn = mkBtn("data-agent-review-inspect", "rev-1", "Check");
  const recheckBtn = mkBtn("data-review-recheck", "rev-1", "Refresh");
  const saidHappenedBtn = mkBtn("data-review-said", "happened", "It happened");
  const saidNotBtn = mkBtn("data-review-said", "not-happened", "Did not happen");
  const confirmNotBtn = mkBtn("data-review-confirm-not", "rev-1", "Confirm not happened");
  const acknowledgeBtn = mkBtn("data-review-acknowledge", "rev-1", "Continue anyway");
  const undoNotBtn = mkBtn("data-review-undo-not", "rev-1", "Undo");
  holder.append(recheckBtn, confirmNotBtn, acknowledgeBtn);
  rowEl.append(inspectBtn, saidHappenedBtn, saidNotBtn, undoNotBtn, holder);

  const requests: Array<{ path: string; body?: Record<string, unknown> }> = [];
  const confirms: string[] = [];
  const decisions: unknown[] = [];
  let confirmResult = false;
  let visible = true;
  let confirmHook: (() => void) | undefined;

  const doc = {
    activeElement: null,
    createElement: (tag: string) => new MiniNode(tag),
  };
  const molisWorkRequest = Object.assign(
    async (path: string, init?: { body?: Record<string, unknown> }) => {
      requests.push({ path, ...(init?.body ? { body: init.body } : {}) });
      if (path.startsWith("/api/agent/reviews?")) {
        return { reviews: [{}], html: "sentinel-html", omitted: 0 };
      }
      const action = init?.body?.action;
      const settled = action === "happened" || action === "not-happened" || action === "acknowledge" || action === "undo";
      return {
        view: { receipt: { review_id: "rev-1", status: "approved", effect_uncertain: settled ? undefined : { code: "unknown" } } },
        html: "<div>updated</div>",
      };
    },
    { show: (node: MiniNode, error: Error) => { node.textContent = error.message; } },
  );

  const { agentReviews } = browserModule("agent-review/entry", {
    document: doc,
    t: { text: pageText("en") },
    molisWorkRequest,
    URLSearchParams,
    encodeURIComponent,
    CSS: { escape: (s: string) => s },
    AbortController,
    AbortSignal,
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  }) as {
    agentReviews(host: Record<string, unknown>): (
      root: unknown, refs: readonly { run_id: string }[], session: string | null, workspace: string | null,
      query: Record<string, unknown>, control: { lifetime: unknown; signal: AbortSignal },
    ) => Promise<void>;
  };

  const controller = new AbortController();
  const lifetime = {
    alive: true,
    get visible() { return visible; },
    signal: controller.signal,
    listen: (node: MiniNode, type: string, fn: (event: unknown) => void) => node.addEventListener(type, fn),
    own() {},
    assertCurrent() { if (!visible) throw new Error("not visible"); },
  };
  // Pre-seed innerHTML sentinel so redrawList does not overwrite our test DOM tree.
  root.dataset.reviewHtml = "sentinel-html";
  root.append(rowEl);

  const show = agentReviews({
    mountPluginClient: () => lifetime,
    route: (path: string) => path,
    headers: () => ({}),
    confirm: async (message: string) => {
      confirms.push(message);
      confirmHook?.();
      return confirmResult;
    },
    onDecision: (result: unknown) => decisions.push(result),
  });
  await show(root, [{ run_id: "run-1" }], "s-1", null, {}, { lifetime, signal: controller.signal });
  // Ensure our test DOM stayed mounted.
  if (!root.contains(rowEl)) root.append(rowEl);
  requests.length = 0;

  const clickAndDrain = async (btn: MiniNode) => {
    root.dispatch("click", { isTrusted: true, target: btn });
    await new Promise<void>(resolve => setImmediate(resolve));
    await new Promise<void>(resolve => setImmediate(resolve));
  };

  // 1. Read-only inspect and recheck (refresh) must NOT prompt host.confirm.
  await clickAndDrain(inspectBtn);
  assert.equal(confirms.length, 0, "read-only inspect skips host.confirm");
  assert.equal(requests.at(-1)?.path, "/api/agent/reviews/recovery?review_id=rev-1");
  await clickAndDrain(recheckBtn);
  assert.equal(confirms.length, 0, "read-only recheck/refresh skips host.confirm");
  assert.deepEqual(structuredClone(requests.at(-1)), { path: "/api/agent/reviews/recovery", body: { review_id: "rev-1", action: "refresh", revision: "v42" } });

  // 2. Every mutating recovery action MUST be blocked when host.confirm returns false (unsteady/hijacked click).
  const mutatingCases: Array<[MiniNode, string]> = [
    [saidHappenedBtn, "happened"],
    [saidNotBtn, "not-happened"],
    [confirmNotBtn, "not-happened"],
    [acknowledgeBtn, "acknowledge"],
    [undoNotBtn, "undo"],
  ];
  confirmResult = false;
  for (const [btn] of mutatingCases) {
    requests.length = 0;
    confirms.length = 0;
    await clickAndDrain(btn);
    assert.deepEqual(confirms, [btn.textContent + "\n" + rowEl.textContent], `host.confirm called for ${btn.textContent}`);
    assert.deepEqual(requests, [], `no recovery POST sent when host.confirm refuses ${btn.textContent}`);
    assert.equal(btn.disabled, false, `button re-enabled after confirm refusal for ${btn.textContent}`);
  }

  // 3. When host.confirm resolves true (steady click via watched.take() or confirmed dialog), mutating recovery proceeds.
  confirmResult = true;
  for (const [btn, expectedAction] of mutatingCases) {
    requests.length = 0;
    confirms.length = 0;
    decisions.length = 0;
    await clickAndDrain(btn);
    assert.equal(confirms.length, 1, `host.confirm called once for ${btn.textContent}`);
    const post = requests.find(req => req.path === "/api/agent/reviews/recovery");
    assert.equal(post?.body?.action, expectedAction, `recovery POST sent with action ${expectedAction}`);
    assert.equal(decisions.length, 1, `onDecision called after ${btn.textContent}`);
  }

  // 4. If view becomes invisible while host.confirm is open, no recovery POST is sent even if confirm resolves true.
  requests.length = 0;
  confirmHook = () => { visible = false; };
  await clickAndDrain(saidHappenedBtn);
  assert.deepEqual(requests, [], "stale confirm after view hides sends no recovery POST");
});

const { agentReviewDeckDecisions } = browserModule("agent-review/decisions") as {
  agentReviewDeckDecisions(
    picks: readonly { review_id: string; version: string; choice: "approve" | "always" | "skip" | "note" | "fix" | "later" | null; note?: string; folder?: string }[],
    batch: boolean,
  ): {
    items: { review_id: string; version: string; decision: "approve" | "reject"; remember?: "permanent"; note?: string; folder?: string }[];
    singles: { review_id: string; version: string; decision: "approve" | "reject"; remember?: "permanent"; note?: string; folder?: string }[];
  };
};

test("105-1b: one submission sends only the answered cards, a lasting allow alone with remember, the person's note whole", () => {
  const picks = [
    { review_id: "a", version: "1", choice: "approve" }, { review_id: "b", version: "2", choice: "always" },
    { review_id: "c", version: "1", choice: "skip" }, { review_id: "d", version: "1", choice: "note", note: "  先别装 zod，\n用项目里现成的校验  " },
    { review_id: "e", version: "1", choice: "fix", note: "写入前的检查发现 1 个新错误" }, { review_id: "f", version: "1", choice: "later" },
    { review_id: "g", version: "1", choice: null },
  ] as const;
  const together = structuredClone(agentReviewDeckDecisions(picks, true));
  assert.deepEqual(together.items, [
    { review_id: "a", version: "1", decision: "approve" },
    { review_id: "b", version: "2", decision: "approve", remember: "permanent" },
    { review_id: "c", version: "1", decision: "reject" },
    { review_id: "d", version: "1", decision: "reject", note: "先别装 zod，\n用项目里现成的校验" },
    { review_id: "e", version: "1", decision: "reject", note: "写入前的检查发现 1 个新错误" },
  ], "one submission, the lasting allow included, saved together");
  assert.deepEqual(together.singles, []);
  const sent = [...together.items, ...together.singles].map(item => item.review_id);
  assert.ok(!sent.includes("f") && !sent.includes("g"), "「稍后」 and an unanswered card stay pending");
  const apart = structuredClone(agentReviewDeckDecisions(picks, false));
  assert.deepEqual(apart.items, []);
  assert.deepEqual(apart.singles.map(item => [item.review_id, item.decision]), [["a", "approve"], ["b", "approve"], ["c", "reject"], ["d", "reject"], ["e", "reject"]]);
});

test("the folder picked on a card goes with a yes, and never with a no", () => {
  assert.deepEqual(structuredClone(agentReviewDeckDecisions([{ review_id: "a", version: "1", choice: "always", folder: "docs" }, { review_id: "b", version: "1", choice: "skip", folder: "docs" }], true).items),
    [{ review_id: "a", version: "1", decision: "approve", remember: "permanent", folder: "docs" }, { review_id: "b", version: "1", decision: "reject" }]);
});
