import { buildMolisWorkWebView } from "./fixtures/web-view.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { buildDecisionGroups, goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { GoalProjectApplication, boardSnapshot, goalsQueryOf, hostEventDecisionAuthority } from "./fixtures/goal-application.js";
import { chinesePagePacks, withPagePacks } from "./fixtures/page-text-packs.js";

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-02-tree-"));
  const store = new LocalProjectDatabase(join(directory, "project.db"));
  const app = new GoalProjectApplication(store);
  app.initializeBoard({ project_id: "board", actor_id: "user-1", idempotency_key: "init" });
  return { directory, store, app };
}

test("tree submit does not need a Run and approved goals can be recorded immediately", () => withPagePacks("zh", chinesePagePacks("goals"), () => {
  const data = fixture();
  try {
    const submitted = data.app.goalTreeSubmission.submitGoalTreeProposal({
      project_id: "board",
      actor_id: "runtime:test:session",
      submitted_session_id: "session",
      summary: "创建两个 Goal 并建立父子关系",
      items: [
        {
          item_id: "item-parent",
          kind: "goal",
          operation: "create",
          payload: { title: "父", outcome: "父结果", goal_id: "tree-parent" },
          source_refs: ["runtime"],
          reason: "新父目标",
          confidence: 0.9,
        },
        {
          item_id: "item-child",
          kind: "goal",
          operation: "create",
          payload: { title: "子", outcome: "子结果", goal_id: "tree-child" },
          source_refs: ["runtime"],
          reason: "新子目标",
          confidence: 0.9,
        },
        {
          item_id: "item-rel",
          kind: "relation",
          operation: "create",
          payload: { from_goal_id: "tree-child", to_goal_id: "tree-parent", type: "part_of", reason: "组成父结果" },
          source_refs: ["runtime"],
          reason: "父子",
          confidence: 0.9,
        },
      ],
      idempotency_key: "tree-1",
    });
    assert.equal(submitted.replayed, false);
    const checked = data.app.goalTreeCheck.checkGoalTreeProposal({
      project_id: "board",
      proposal_id: submitted.proposal.proposal_id,
      actor_id: "runtime:test:session",
      idempotency_key: "check-1",
    });
    assert.deepEqual(checked.conflict_item_ids, []);
    const pendingView = buildMolisWorkWebView(data.store, data.app, { projectId: "board" });
    assert.deepEqual(
      buildDecisionGroups(pendingView).flatMap((group) => group.goalTreeProposals.map((item) => item.proposal_id)),
      [submitted.proposal.proposal_id],
    );
    assert.throws(
      () => data.app.goalTreeDecision.decideGoalTreeProposal({
        project_id: "board",
        proposal_id: submitted.proposal.proposal_id,
        authority: {
          ...hostEventDecisionAuthority("runtime_dialogue" as unknown as Parameters<typeof hostEventDecisionAuthority>[0], "board", "forged-user", "forged-runtime"),
          whole_confirmation_prompted: true,
        },
        confirm_all_pending: true,
        reason: "伪造 Runtime 整组确认",
        idempotency_key: "forged-runtime",
      }),
      (error: unknown) => error instanceof ActionError && error.code === "goals.goal_tree_proposal.whole_confirmation_ambiguous"
        && error.text_key === "goals.error.proposal-confirmation-ambiguous",
    );
    const decided = data.app.goalTreeDecision.decideGoalTreeProposal({
      project_id: "board",
      proposal_id: submitted.proposal.proposal_id,
      authority: {
        ...hostEventDecisionAuthority("web", "board", "web-user", "tree-dec-1"),
        whole_confirmation_prompted: true,
      },
      confirm_all_pending: true,
      reason: "采用结构",
      idempotency_key: "dec-1",
    });
    assert.equal(decided.applied_item_ids.length, 3);
    const decidedView = buildMolisWorkWebView(data.store, data.app, { projectId: "board" });
    assert.deepEqual(buildDecisionGroups(decidedView).flatMap((group) => group.goalTreeProposals), []);
    const child = data.app.goalEvents.readState("board", "tree-child");
    assert.equal(child.can_record, true);
    assert.equal(child.intent.source_kind, "tree");
    assert.equal(data.app.goalEvents.readState("board", "tree-parent").intent.source_kind, "tree");
    const note = data.app.goalEvents.recordNote({
      project_id: "board", goal_id: "tree-child", actor_id: "runtime:test:session", actor_kind: "runtime",
      body: "无 Run 可直接记录", idempotency_key: "tree-note",
    });
    assert.equal(note.recorded, true);
    assert.throws(
      () => data.app.goalTreeSubmission.submitGoalTreeProposal({
        project_id: "board",
        actor_id: "runtime:test:session",
        summary: "旧 kind",
        items: [{
          kind: "risk", operation: "create", payload: { description: "x" },
          source_refs: ["runtime"], reason: "旧", confidence: 0.5,
        } as unknown as Parameters<typeof data.app.goalTreeSubmission.submitGoalTreeProposal>[0]["items"][number]],
        idempotency_key: "tree-risk",
      }),
      (error: unknown) => error instanceof ActionError && error.code === "goals.goal_tree_proposal.kind_invalid"
        && error.text_key === "goals.error.proposal-item-kind" && error.text_args?.number === 1,
    );
  } finally {
    data.store.close();
    rmSync(data.directory, { recursive: true, force: true });
  }
}));


test("BP goals proposal decision reason optional: a whole confirmation and an item decision without a reason both apply; a relation item without its own reason is accepted", () => {
  const data = fixture();
  try {
    const submit = (key: string, goalId: string) => data.app.goalTreeSubmission.submitGoalTreeProposal({
      project_id: "board", actor_id: "runtime:test:session", submitted_session_id: "session", summary: `无理由决定 ${key}`,
      items: [
        { item_id: `${key}-goal`, kind: "goal", operation: "create", payload: { title: key, outcome: "结果", goal_id: goalId },
          source_refs: ["runtime"], reason: "新目标", confidence: 0.9 },
      ],
      idempotency_key: `submit-${key}`,
    }).proposal;
    const whole = submit("whole", "bp-whole");
    const confirmed = data.app.goalTreeDecision.decideGoalTreeProposal({
      project_id: "board", proposal_id: whole.proposal_id,
      authority: { ...hostEventDecisionAuthority("web", "board", "web-user", "bp-whole"), whole_confirmation_prompted: true },
      confirm_all_pending: true, idempotency_key: "bp-whole-decide",
    });
    assert.equal(confirmed.applied_item_ids.length, 1);
    const item = submit("item", "bp-item");
    const rejected = data.app.goalTreeDecision.decideGoalTreeProposal({
      project_id: "board", proposal_id: item.proposal_id,
      authority: hostEventDecisionAuthority("web", "board", "web-user", "bp-item"),
      decisions: [{ item_id: "item-goal", decision: "reject" }], idempotency_key: "bp-item-decide",
    });
    assert.equal(rejected.applied_item_ids.length, 0);
    // BP goals relation reason optional: the relation payload needs no reason of its own.
    const related = data.app.goalTreeSubmission.submitGoalTreeProposal({
      project_id: "board", actor_id: "runtime:test:session", submitted_session_id: "session", summary: "无理由关系",
      items: [
        { item_id: "rel-child", kind: "goal", operation: "create", payload: { title: "子", outcome: "子结果", goal_id: "bp-rel-child" },
          source_refs: ["runtime"], reason: "新子目标", confidence: 0.9 },
        { item_id: "rel-no-reason", kind: "relation", operation: "create", payload: { from_goal_id: "bp-rel-child", to_goal_id: "bp-whole", type: "part_of" },
          source_refs: ["runtime"], reason: "父子", confidence: 0.9 } as unknown as Parameters<typeof data.app.goalTreeSubmission.submitGoalTreeProposal>[0]["items"][number],
      ],
      idempotency_key: "submit-rel",
    });
    assert.equal(related.proposal.items.find((row) => row.item_id === "rel-no-reason")?.payload.reason, "");
  } finally {
    data.store.close();
    rmSync(data.directory, { recursive: true, force: true });
  }
});

// 124-6: what a proposer writes about a proposal is advice for whoever decides. A missing part never refuses it; a broken structure still does.
test("a large proposal is taken with whatever explanation it has, and still needs a sound structure", () => withPagePacks("zh", chinesePagePacks("goals"), () => {
  const data = fixture();
  const goal = (n: number, extra: object = {}) => ({ item_id: `step-${n}`, kind: "goal", operation: "create", payload: { goal_id: `step-${n}`, title: `第 ${n} 步` }, confidence: 1, ...extra });
  // As a call arrives: the declared input is checked first, so it must not refuse what the proposal itself would take.
  const submit = (key: string, items: object[], narrative?: object) => data.app.goalTreeSubmission.submitGoalTreeProposal({
    ...assertActionInput(goalsActions.treeSubmit.action.input_schema, { summary: "办一场露天电影", idempotency_key: key, items, ...(narrative ? { narrative } : {}) }) as Parameters<typeof data.app.goalTreeSubmission.submitGoalTreeProposal>[0],
    project_id: "board", actor_id: "runtime:test:session", submitted_session_id: "session" }).proposal;
  try {
    const items = [goal(1, { reason: "先定场地", source_refs: ["conversation://plan"] }), goal(2, { reason: "再借设备", explanation: { problem: " 没人负责 ", non_goals: [" "] } }), goal(3), goal(4), goal(5), goal(6)];
    const partial = submit("partial", items, { problem: "还没有计划", why_now: " ", main_path: [] });
    assert.deepEqual(partial.narrative, { problem: "还没有计划" });
    assert.deepEqual(partial.items.map(item => item.explanation), [null, { problem: "没人负责" }, null, null, null, null]);
    assert.equal(partial.state, "pending");
    assert.equal(data.app.goalsStore.db.prepare("SELECT 1 FROM goals WHERE goal_id = ?").get("step-1"), undefined, "nothing is made before the person approves");
    const bare = submit("bare", items.map(item => ({ ...item, item_id: "bare-" + item.item_id, payload: { ...item.payload, goal_id: "bare-" + item.payload.goal_id } })));
    assert.equal(bare.narrative, null);
    assert.throws(() => submit("no-title", [goal(7, { payload: { title: " " } })]), { code: "goals.goal_tree_proposal.goal_title_required" });
    assert.throws(() => submit("no-such-item", [goal(8, { explanation: { depends_on_item_ids: ["nowhere"] } })]), { code: "goals.goal_tree_proposal.item_dependency_unknown" });
  } finally { data.store.close(); rmSync(data.directory, { recursive: true, force: true }); }
}));

type GoalTreeProposalItemInput = Parameters<GoalProjectApplication["goalTreeSubmission"]["submitGoalTreeProposal"]>[0]["items"][number];

function currentTreeItem(input: {
  item_id: string;
  kind: "goal" | "relation";
  operation?: "create" | "update" | "deactivate";
  payload: Record<string, unknown>;
  reason?: string;
}): GoalTreeProposalItemInput {
  return {
    item_id: input.item_id,
    kind: input.kind,
    operation: input.operation ?? "create",
    payload: input.payload,
    source_refs: ["runtime"],
    reason: input.reason ?? "当前树约束验收",
    confidence: 0.9,
  } as GoalTreeProposalItemInput;
}

test("plugins-14 Goal Tree create payload strips retired acceptance_criteria fields instead of rejecting the proposal", () => {
  const data = fixture();
  try {
    data.app.goals.commands.createGoal(
      "board",
      {
        goal_id: "criterion-owner",
        title: "完成 criterion-owner",
        outcome: "criterion-owner 有可检查的完成结果",
        why: "让下一步可以安全继续",
        business_logic: "先完成这一小段工作并证明结果，再允许依赖它的工作开始。",
        promised_outputs: ["criterion-owner 有可检查的完成结果"],
        definition_state: "accepted",
        decomposition_state: "closed_leaf",
        priority: 0,
        acceptance_criteria: [{
          criterion_id: "criterion-owner-criterion",
          statement: "目标结果存在",
          decision_method: "automated_check",
          pass_condition: "检查命令退出码为 0",
          required_evidence: ["test"],
        }],
      },
      { actor_id: "user-1", idempotency_key: "create-criterion-owner" },
    );
    const submitted = data.app.goalTreeSubmission.submitGoalTreeProposal({
      project_id: "board",
      actor_id: "runtime-criterion-conflict",
      submitted_session_id: "session",
      summary: "提案包含未知扩展字段时忽略未声明字段。",
      items: [currentTreeItem({
        item_id: "criterion-conflict-item",
        kind: "goal",
        payload: {
          goal_id: "criterion-conflicting-goal",
          title: "带扩展字段的 Goal",
          outcome: "正常入库",
          acceptance_criteria: [{
            criterion_id: "criterion-owner-criterion",
            statement: "不能复用",
            decision_method: "inspection",
            pass_condition: "唯一",
          }],
        },
      })],
      idempotency_key: "criterion-conflict-proposal",
    });
    assert.equal(submitted.proposal.items.length, 1);
    assert.equal("acceptance_criteria" in submitted.proposal.items[0]!.payload, false);
    assert.equal(goalsQueryOf(data.store).getGoal("board", "criterion-conflicting-goal"), null);
  } finally {
    data.store.close();
    rmSync(data.directory, { recursive: true, force: true });
  }
});

test("Goal Tree proposal rejects cross-proposal item ID reuse with a structured recovery", () => {
  const data = fixture();
  try {
    const first = data.app.goalTreeSubmission.submitGoalTreeProposal({
      project_id: "board",
      actor_id: "runtime-item-id-conflict",
      submitted_session_id: "session",
      summary: "第一份提案占用全局 item ID。",
      items: [currentTreeItem({
        item_id: "globally-reused-item-id",
        kind: "goal",
        payload: { goal_id: "item-id-first", title: "第一份", outcome: "第一份" },
      })],
      idempotency_key: "item-id-first",
    }).proposal;
    assert.throws(
      () => data.app.goalTreeSubmission.submitGoalTreeProposal({
        project_id: "board",
        actor_id: "runtime-item-id-conflict",
        submitted_session_id: "session",
        summary: "第二份提案不能复用同一个全局 item ID。",
        items: [currentTreeItem({
          item_id: "globally-reused-item-id",
          kind: "goal",
          payload: { goal_id: "item-id-second", title: "第二份", outcome: "第二份" },
        })],
        idempotency_key: "item-id-second",
      }),
      (error: unknown) => error instanceof ActionError && /item.?id|item_id/i.test(String((error as { code?: string }).code ?? error)),
    );
    assert.equal(first.items[0]!.item_id, "globally-reused-item-id");
  } finally {
    data.store.close();
    rmSync(data.directory, { recursive: true, force: true });
  }
});

test("a failed unified Goal Tree submission leaves neither proposal rows nor canonical writes", () => {
  const data = fixture();
  try {
    const beforeGoals = boardSnapshot(data.store, "board").goals;
    data.store.db.exec(`
      CREATE TRIGGER reject_goal_tree_item
      BEFORE INSERT ON goal_tree_proposal_items
      BEGIN
        SELECT RAISE(ABORT, 'forced goal tree item failure');
      END;
    `);
    assert.throws(
      () =>
        data.app.goalTreeSubmission.submitGoalTreeProposal({
          project_id: "board",
          actor_id: "runtime-clarifier",
          submitted_session_id: "session",
          summary: "这份提案应整体回滚。",
          items: [currentTreeItem({
            item_id: "atomic-child",
            kind: "goal",
            payload: { goal_id: "would-be-child", title: "不应落地", outcome: "不应落地" },
          })],
          idempotency_key: "atomic-tree-submit",
        }),
      /forced goal tree item failure/,
    );
    assert.equal(boardSnapshot(data.store, "board").goal_tree_proposals.length, 0);
    assert.deepEqual(boardSnapshot(data.store, "board").goals, beforeGoals);
  } finally {
    data.store.close();
    rmSync(data.directory, { recursive: true, force: true });
  }
});
