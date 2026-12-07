import assert from "node:assert/strict";
import test from "node:test";
import { DEMO_PROJECT_ID } from "@molis-ai/molis-work-app-local-host";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { GoalProjectApplication, boardSnapshot } from "./fixtures/goal-application.js";

test("W4-2-13 Proposal UI preserves other drafts during forced refresh, retries atomically, and rejects without creating Goals", { timeout: 60_000 }, async (t) => {
  const browser = await openGoalBrowser(t, true);
  if (!browser) return;
  const { store, origin, sessionId, command, evaluate, waitFor, navigate, reloadPage, projectId, goals } = browser;
  // The catalog's project owns the Goal tree: its pages and Runtime plugin routes are served under the project prefix.
  const prefix = `/projects/${projectId}`;
  const coordinator = new GoalProjectApplication(store);
  function propose(id: string, rootId = id + "-root") {
    if (!boardSnapshot(store, DEMO_PROJECT_ID).goals.some(goal => goal.goal_id === rootId)) coordinator.goalEvents.createIntent({
      project_id: DEMO_PROJECT_ID, actor_id: "browser-planner", actor_kind: "runtime",
      goal_id: rootId, title: "用户决定以后才创建子目标 " + id,
      outcome: "保留用户明确选择的子目标", idempotency_key: id + "-start",
    });
    return coordinator.goalTreeSubmission.submitGoalTreeProposal({
      project_id: DEMO_PROJECT_ID, actor_id: "browser-planner",
      root_goal_id: rootId, summary: "保留用户明确选择的子目标", idempotency_key: id + "-proposal",
      items: [{
        item_id: id + "-child", kind: "goal", operation: "create",
        payload: { goal_id: id + "-child", title: '待确认的子目标 <安全> "' + id, outcome: "用户确认后再创建" },
        source_refs: ["conversation://browser-proposal"], reason: "先让用户决定", confidence: 1,
        affected_objects: [{ object_type: "goal", object_id: id + "-child" }],
      }, {
        item_id: id + "-relation", kind: "relation", operation: "create",
        payload: { from_goal_id: id + "-child", to_goal_id: rootId, type: "part_of", reason: "同一结果的子工作" },
        source_refs: ["conversation://browser-proposal"], reason: "确认后再建立归属", confidence: 1,
        affected_objects: [{ object_type: "goal", object_id: rootId }],
      }],
    }).proposal;
  }
  const adopted = propose("browser-adopt"), rejected = propose("browser-reject"), draft = propose("browser-draft", "browser-adopt-root");
  const before = boardSnapshot(store, DEMO_PROJECT_ID);
  const form = (id: string) => '[data-document-pane] [data-goal-tree-proposal-id="' + id + '"]';
  const dom = (selector: string) => "document.querySelector(" + JSON.stringify(selector) + ")";
  const adoptForm = form(adopted.proposal_id), rejectForm = form(rejected.proposal_id);
  await command("Network.enable", {}, sessionId);
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  const openGoal = async (goalId: string, formSelector: string) => {
    await navigate(() => command("Page.navigate", { url: origin + prefix + "/goals/" + encodeURIComponent(goalId) }, sessionId));
    await command("Page.bringToFront", {}, sessionId);
    await goals.clientReady();
    await goals.waitFor("document.querySelector('[data-goal-view=" + JSON.stringify(goalId) + "]')");
    await browser.openGoalWork();
    await goals.waitFor(dom(formSelector) + "?.getBoundingClientRect().width > 0");
  };
  await openGoal("browser-adopt-root", adoptForm);
  // RAC-2090: the decision card's narrow-screen rules come after Goals' base rules (they live in Goals' own 760px block), so
  // below 760px the guidance sections stack without a right border and each scenario row is one column.
  const decisionLayout = () => goals.evaluate(`(() => {
    const section = ${dom(adoptForm + " .decision-guidance > section")}, row = ${dom(adoptForm + " .decision-scenario dl > div")};
    const columns = getComputedStyle(row).gridTemplateColumns.trim().split(/\\s+(?![^(]*\\))/).length;
    return { sectionRight: getComputedStyle(section).borderRightWidth, sectionBottom: getComputedStyle(section).borderBottomWidth, columns, gap: getComputedStyle(row).columnGap };
  })()`);
  assert.deepEqual(await decisionLayout(), { sectionRight: "1px", sectionBottom: "0px", columns: 2, gap: "8px" });
  await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false }, sessionId);
  await waitFor("innerWidth === 390");
  await goals.waitFor("innerWidth <= 390");
  assert.deepEqual(await decisionLayout(), { sectionRight: "0px", sectionBottom: "1px", columns: 1, gap: "4px" });
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false }, sessionId);
  await waitFor("innerWidth === 1440");
  await goals.waitFor("innerWidth > 760");
  const draftForm = form(draft.proposal_id);
  await goals.click(draftForm + ' textarea[name="reason"]');
  await goals.frameCommand("Input.insertText", { text: "这份还没决定，先写下需要补充的依据。" });
  assert.equal(await goals.evaluate("document.querySelectorAll('[data-feed-entry-id^=\"decision:\"]').length"), 0);
  assert.equal(await goals.evaluate("document.querySelectorAll('[data-feed-detail^=\"decision:\"]').length"), 0);
  // BP goals proposal decision reason optional: the reason box is not required and nothing marks it invalid.
  assert.equal(await goals.evaluate(dom(adoptForm + ' textarea[name="reason"]') + ".required"), false);
  await goals.click(adoptForm + ' textarea[name="reason"]');
  await goals.frameCommand("Input.insertText", { text: "确认这两个变化，断网后也保留这段意见。" });
  await command("Network.setBlockedURLs", { urls: [origin + prefix + "/api/project-approvals/decide"] }, sessionId);
  await goals.click(adoptForm + ' button[value="confirm"]');
  await goals.waitFor("!" + dom(adoptForm + " [data-decision-error]") + ".hidden && !" + dom(adoptForm + ' button[value="confirm"]') + ".disabled");
  assert.equal(await goals.evaluate(dom(adoptForm + ' textarea[name="reason"]') + ".value"), "确认这两个变化，断网后也保留这段意见。");
  assert.deepEqual(boardSnapshot(store, DEMO_PROJECT_ID).goals, before.goals);
  assert.deepEqual(boardSnapshot(store, DEMO_PROJECT_ID).relations, before.relations);
  assert.equal(boardSnapshot(store, DEMO_PROJECT_ID).goal_tree_proposals.find((p) => p.proposal_id === adopted.proposal_id)!.state, "pending");
  await command("Network.setBlockedURLs", { urls: [] }, sessionId);
  await goals.click(adoptForm + ' button[value="confirm"]');
  await goals.waitFor("!" + dom(adoptForm) + " && " + dom("[data-decision-receipt]"));
  assert.equal(await goals.evaluate(dom(draftForm + ' textarea[name="reason"]') + ".value"), "这份还没决定，先写下需要补充的依据。", "a Goal detail's other draft survives a forced refresh");
  assert.equal(await goals.evaluate(dom(`#${draft.proposal_id} textarea[name="reason"]`) + ".value"), "", "the detail draft does not overwrite the same proposal's list form");
  const afterAdopt = boardSnapshot(store, DEMO_PROJECT_ID);
  assert.equal(afterAdopt.goal_tree_proposals.find(proposal => proposal.proposal_id === draft.proposal_id)?.state, "pending");
  assert.equal(afterAdopt.goals.filter((g) => g.goal_id === "browser-adopt-child").length, 1);
  assert.equal(coordinator.goalEvents.isEventStateOwner(DEMO_PROJECT_ID, "browser-adopt-child"), true);
  assert.equal(coordinator.goalEvents.readState(DEMO_PROJECT_ID, "browser-adopt-child").work_status, "open");
  assert.equal(afterAdopt.relations.filter((r) => r.from_goal_id === "browser-adopt-child" && r.to_goal_id === "browser-adopt-root" && r.state === "active").length, 1);
  assert.equal(afterAdopt.goal_tree_proposals.find((p) => p.proposal_id === adopted.proposal_id)!.state, "approved");
  assert.ok(afterAdopt.goal_tree_proposals.find((p) => p.proposal_id === adopted.proposal_id)!.items.every((item) => item.state === "applied"));
  assert.equal(await goals.evaluate("document.activeElement.matches('[data-decision-receipt]')"), true);
  await reloadPage();
  await waitFor("document.readyState === 'complete'");
  await goals.clientReady();
  await goals.waitFor("!" + dom(adoptForm));
  assert.equal(await goals.evaluate("Boolean(" + dom(adoptForm) + ")"), false);
  assert.deepEqual(boardSnapshot(store, DEMO_PROJECT_ID).goals, afterAdopt.goals);
  assert.deepEqual(boardSnapshot(store, DEMO_PROJECT_ID).relations, afterAdopt.relations);
  await openGoal("browser-reject-root", rejectForm);
  // BP goals proposal decision reason optional: rejecting without typing a reason succeeds directly without blocking on the reason box.
  await goals.click(rejectForm + ' button[value="reject"]');
  await goals.waitFor("!" + dom(rejectForm));
  {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const receipt = await goals.evaluate<boolean>(`Boolean(${dom("[data-decision-receipt]")})`);
      const toast = await evaluate<boolean>("/已退回/.test(document.querySelector('[data-toast]')?.textContent || '')");
      if (receipt || toast) break;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    const receipt = await goals.evaluate<boolean>(`Boolean(${dom("[data-decision-receipt]")})`);
    const toast = await evaluate<boolean>("/已退回/.test(document.querySelector('[data-toast]')?.textContent || '')");
    assert.ok(receipt || toast, "expected decision receipt or toast after reject");
  }
  const afterReject = boardSnapshot(store, DEMO_PROJECT_ID);
  assert.equal(afterReject.goal_tree_proposals.find((p) => p.proposal_id === rejected.proposal_id)!.state, "rejected");
  assert.deepEqual(afterReject.goals, afterAdopt.goals);
  assert.deepEqual(afterReject.relations, afterAdopt.relations);
  await reloadPage();
  await goals.clientReady();
  assert.equal(await goals.evaluate("Boolean(" + dom(rejectForm) + ")"), false);
  assert.deepEqual(boardSnapshot(store, DEMO_PROJECT_ID).goals, afterReject.goals);
});
