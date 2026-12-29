import assert from "node:assert/strict";
import test from "node:test";
import { projectReviewDecisions } from "@molis-ai/molis-work-service-permissions";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { ACCEPTANCE_PROVIDER_ID, ACCEPTANCE_REPORT_PERMISSION, acceptanceActions, acceptanceRequestId,
  type AcceptanceReadResult } from "@molis-ai/molis-work-contracts/modules/acceptance";
import type { ReviewRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";
import { openTestHome } from "./fixtures/test-home.js";

const TODO = builtinPluginUuid("todo");

/** A real event on the line. All requirements, decisions and status reads go through the Host. */
test("at the choice limit and beyond, the person reaches every item and only answers the items they chose", { timeout: 150_000 }, async t => {
  const home = await openTestHome(t), project = await home.createProject("校对导览页", [TODO]);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const project_id = project.project_id, base = `/projects/${project_id}`, api = base + "/api/acceptance";
  const today = new Date(), pad = (n: number) => String(n).padStart(2, "0");
  const planned_date = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  const setup = async (count: number, words?: (i: number) => string) => {
    const store = openTodoStore(home.home, undefined, project_id);
    const item = store.create({ title: `校对 ${count} 处路标`, planned_date }, { actor: "user", actorId: "test" }).item;
    store.close();
    const subject = { provider_id: TODO, subject: { kind: "todo_item", id: item.id } };
    const requirements = Array.from({ length: count }, (_, i) => ({ id: "r" + i, statement: words?.(i) ?? `核对第 ${i + 1} 个站名`, expected: `沿用站名 <${i + 1}>`, requires_person: true }));
    // Long statements can accumulate over several edits without exceeding the individual HTTP body limit.
    const step = words ? 30 : count;
    for (let i = 0; i < count; i += step) {
      await home.web.post(api + "/requirements", { subject, merge: i !== 0, requirements: requirements.slice(i, i + step) });
    }
    await home.host.actionClient(project.reference).invoke({
      actor_id: "agent:fixture", audience: "agent", principal: { kind: "assistant" }, project_id, permissions: [ACCEPTANCE_REPORT_PERMISSION],
      acting_for: { provider_id: TODO, ...subject.subject },
    }, { capability_id: acceptanceActions.deliver.capability_id, provider_id: ACCEPTANCE_PROVIDER_ID }, { subject, version: "v1" });
    const read = async () => (await home.web.post<AcceptanceReadResult>(api + "/read", { subjects: [subject] })).views[0]!;
    return { subject, read };
  };
  await t.test("repeating one id cannot accept a second requirement", async () => {
    const { subject, read } = await setup(2);
    const first = { id: "r0", version: 1 };
    await assert.rejects(home.web.post(api + "/decide", { subject, version: "v1", accepts: [first, first], returns: [] }), { code: "acceptance.invalid" });
    assert.deepEqual((await read()).requirements.map(item => item.person), ["pending", "pending"]);
  });

  for (const count of [29, 30, 31, 100, 101]) await t.test(`${count} pending requirements`, async example => {
    const { subject, read } = await setup(count);
    const view = await read();
    const review = (draft?: unknown) => home.web.post<ReviewRequest>(base + "/api/project-approvals/request", {
      request_id: acceptanceRequestId(subject), action: { capability_id: acceptanceActions.decide.capability_id, provider_id: ACCEPTANCE_PROVIDER_ID },
      ...(draft ? { draft } : {}),
    });
    if (count <= 100) {
      const standing = await review();
      assert.deepEqual(standing.reference, view.review_reference);
      assert.equal(standing.requirements.length, count);
      const all = standing.choices.find(choice => choice.id === "accept_all")!;
      assert.deepEqual(all.accepts, view.requirements.map(item => item.id));
      assert.equal(standing.choices.length, 30);
      if (count >= 30) {
        assert.ok("key" in all.label && all.label.args?.some(arg => arg.name === "open" && arg.kind === "number" && arg.number === count));
        assert.ok(standing.summary.includes(String(count)));
      }
    } else {
      assert.equal(view.review_reference, undefined);
      await assert.rejects(review(), { code: "actions.input_invalid" }, "there must be no whole-delivery choice past the limit");
      const accepts = view.requirements.map(({ id, version }) => ({ id, version }));
      await assert.rejects(review({ version: "v1", accepts, returns: [] }), { code: "actions.input_invalid" });
      await assert.rejects(home.web.post(api + "/decide", { subject, version: "v1", accepts, returns: [] }), { code: "actions.input_invalid" });
    }
    // Close each live event page before the next case. The Host closes before the parent browser hook.
    const context = await browser.context();
    example.after(() => context.close());
    const page = await context.page();
    await page.viewport(1440, 900);
    await page.command("Page.navigate", { url: home.origin + base + "/" });
    const key = "todo-planned:" + subject.subject.id;
    await page.wait(`document.querySelector('[data-work-lists] [data-work-event*="${key}"]')`);
    if (await page.evaluate("document.querySelector('button[data-dialog-open]').ariaExpanded === 'true'")) await page.click("button[data-dialog-open]");
    await page.click("[data-work-state]");
    const card = `[data-work-pop] [data-work-stack-card*="${key}"]`;
    await page.wait(`document.querySelector('${card}')?.checkVisibility() || document.querySelector('[data-work-overview-open]')?.checkVisibility()`);
    if (await page.evaluate(`!!document.querySelector('${card}')`)) {
      if (!await page.evaluate(`document.querySelector('${card}').hasAttribute('data-open')`)) await page.click(card + " .work-stack-head");
      await page.click(card + " [data-work-stack-open]");
    } else {
      if (await page.evaluate("document.querySelector('[data-work-overview-open]').ariaExpanded === 'false'")) await page.click("[data-work-overview-open]");
      await page.click(`[data-work-pop] [data-work-event*="${key}"]`);
    }
    await page.click("[data-card-acceptance] [data-acceptance-open]");
    const column = "[data-acceptance-column]", last = column + ` [data-requirement=r${count - 1}]`, previous = column + ` [data-requirement=r${count - 2}]`;
    await page.wait(`document.querySelectorAll('${column} [data-acceptance-accept]').length === ${count}`);
    assert.equal(await page.evaluate(`document.querySelectorAll('${column} :is(:checked,[aria-checked=true],[aria-pressed=true])').length`), 0);
    assert.equal(await page.evaluate("document.activeElement?.matches('[data-acceptance-accept]')"), false);
    assert.ok((await read()).requirements.every(item => item.person === "pending"));
    assert.ok(await page.evaluate(`document.querySelector('${last}').textContent.includes(${JSON.stringify(view.requirements.at(-1)?.expected)})`));
    await page.click(previous + " [data-acceptance-return]");
    const note = "核对东门和西门的站名";
    await page.evaluate(`document.querySelector('${previous} [data-acceptance-note]').value = ${JSON.stringify(note)}`);
    if (count === 31) {
      await page.click(last + " [data-acceptance-edit]");
      await page.click(previous + " [data-acceptance-return]");
      assert.equal(await page.evaluate(`document.querySelector('${previous} [data-acceptance-note]').value`), note);
    }
    await page.click(last + " [data-acceptance-accept]");
    await page.wait(`document.querySelector('${last}') && !document.querySelector('${last} [data-acceptance-accept]')`);
    assert.equal(await page.evaluate(`document.querySelector('${previous} [data-acceptance-note]').value`), note);
    assert.equal((await read()).requirements.at(-2)?.person, "pending");
    await page.click(previous + " [data-acceptance-note-send]");
    await page.wait(`document.querySelector('${previous} .work-req-why')?.textContent.includes(${JSON.stringify(note)})`);
    const after = await read();
    assert.deepEqual(after.requirements.map(item => item.person), [...Array(count - 2).fill("pending"), "returned", "accepted"]);
    assert.equal(after.requirements.at(-2)?.decision?.note, note);
    for (const item of after.requirements.slice(-2)) {
      const stored = await home.host.withProject(project.reference, ({ store }) => projectReviewDecisions(store.db, project_id).findCommitted(item.decision!.decision_id));
      assert.deepEqual(stored?.review.requirements.map(row => [row.id, row.disposition]), [[item.id, item.person]]);
      assert.deepEqual(stored?.presentation?.requirements.map(row => [row.id, row.statement]), [[item.id, item.statement]]);
    }
    if (count === 29 || count === 30) {
      const first = column + " [data-requirement=r0]", mine = "核对入口处两张线路图";
      await page.click(first + " [data-acceptance-edit]");
      await page.evaluate(`document.querySelector('${first} [data-acceptance-text]').value = ${JSON.stringify(mine)}`);
      const elsewhere = { id: count === 29 ? "r0" : "r1", statement: "核对入口位置", expected: "入口前有一张地图", requires_person: true };
      await home.web.post(api + "/requirements", { subject, merge: count === 29, requirements: [elsewhere] });
      await page.click(first + " [data-acceptance-text-send]");
      if (count === 29) {
        await page.wait(`document.querySelector('${first}')?.dataset.requirementVersion === "3"`);
        const afterEdit = (await read()).requirements[0]!;
        assert.equal(afterEdit.statement, mine);
        assert.equal(afterEdit.expected, elsewhere.expected);
        await page.click(first + " .work-req-history summary");
        await page.click(first + " [data-acceptance-restore='2']");
        await page.wait(`document.querySelector('${first}')?.dataset.requirementVersion === "4"`);
        const restored = (await read()).requirements[0]!;
        assert.equal(restored.statement, elsewhere.statement);
        assert.equal(restored.expected, elsewhere.expected);
        assert.equal(restored.person, "pending");
        assert.ok(restored.history.some(row => row.type === "requirement" && row.statement === mine));
      } else {
        await page.wait(`document.querySelector('${column} [data-acceptance-unsubmitted]')?.checkVisibility()`);
        assert.equal(await page.evaluate(`document.querySelector('${column} [data-acceptance-unsubmitted]').value`), mine);
        assert.deepEqual((await read()).requirements.map(row => row.id), [elsewhere.id]);
      }
    }
    if (count === 31) {
      // A second window edits a requirement while a return note is being written.
      const first = column + " [data-requirement=r0]";
      await page.click(first + " [data-acceptance-return]");
      await page.evaluate(`document.querySelector('${first} [data-acceptance-note]').value = ${JSON.stringify(note)}`);
      await home.web.post(api + "/requirements", { subject, merge: true, requirements: [{ id: "r0", statement: "核对入口位置", requires_person: true }] });
      await page.evaluate(`document.dispatchEvent(new CustomEvent("molis:acceptance-review-requested", { detail: { subject: ${JSON.stringify(subject)} } }))`);
      await page.wait(`document.querySelector('${first}').dataset.requirementVersion === "2"`);
      await page.click(first + " [data-acceptance-note-send]");
      await page.wait(`document.querySelector('${column} [role=alert]')?.checkVisibility()`);
      assert.equal(await page.evaluate(`document.querySelector('${first} [data-acceptance-note]').value`), note);
      assert.equal((await read()).requirements[0]?.person, "pending");
    }
  });

  await t.test("a large full presentation does not block a single decision or truncate the text", async () => {
    const { subject, read } = await setup(60, i => String(i).padEnd(i === 1 ? 2001 : 2000, "字"));
    const decide = (id: string) => home.web.post(api + "/decide", { subject, version: "v1", accepts: [{ id, version: 1 }], returns: [] });
    await assert.rejects(decide("r1"), { code: "acceptance.invalid" });
    await decide("r0");
    const after = await read();
    assert.equal(after.requirements[0]?.person, "accepted");
    assert.ok(after.requirements.slice(1).every(item => item.person === "pending"));
    assert.equal(after.requirements[1]?.statement, "1".padEnd(2001, "字"));
  });
});
