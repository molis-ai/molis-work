import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionCardStatus, actionCardView, cardInputValues, actionErrorFromResponse, dismissActionCard, draftActionCard, runActionCard, sweepActionCard, type ActionCard, type ActionCardPorts, type CardAuthority } from "@molis-ai/molis-work-plugin-sdk";
import { createTextReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { offerCard, offerWords } from "../horizontal/agent-host/dist/adapters/prologue-gateway-review.js";
import { pagePack } from "./fixtures/page-text.js";

/** A stored outcome as the Chinese page reads it. */
const chinese = createTextReader({ locale: "zh", packs: [pagePack("workbench", "zh")] }).text;

// specs/ai-interaction-experience D26: the action card rules live once, in the plugin SDK, behind two ports; any keeper of
// cards (the Assistant now, Coding next) runs by them. These pin the rules with a keeper of nothing but memory.
const reference = { capability_id: "todo.items.update", provider_id: "e09bb1cc-e709-492a-a1f8-b27ed89514c8" };
const view = (extra: Partial<ActionView> = {}): ActionView => ({ ...reference, operation: "command", provider: { provider_id: reference.provider_id, title: "Todo" },
  action: { title: "改待办", description: "", effect: "local_write", subject_kinds: ["todo_item"], permissions: [], audiences: ["agent"],
    input_schema: { type: "object", properties: { todo_item_id: { type: "string" }, title: { type: "string" }, due: { type: "string", format: "date" }, priority: { type: "number" } } } },
  availability: { available: true }, ...extra }) as never;
const refused = (reason: string) => (error: unknown) => (error as { reason?: string }).reason === reason;

test("ASC-08 ASC-24 ASC-36: successful cards keep the complete declared result and trusted internal destination", async () => {
  const k = keeper();
  const resultView = { summary: "接入方案已准备", title_pointer: "/name", text_pointer: "/description", link: { label: "继续接入", href_template: "/projects/{project_id}/connections?setup={/id}" } };
  k.view = view({ action: { ...view().action, result_view: resultView } });
  k.reply = async () => ({ id: "request/one?next=//outside.example", project_id: "untrusted-project", name: "本次连接", description: "a".repeat(4100), unselected: "PRIVATE-FIXTURE" });
  const card = await k.draft({ title: "准备接入" });
  const done = await runActionCard(card, { revision: 1, values: {} }, { ...k.ports, projectId: "trusted-project" });
  assert.equal(done.status, "done");
  assert.deepEqual(done.outcome, { literal: "接入方案已准备" }, "the declared summary is the owner's words");
  assert.equal(done.presentation?.title, "本次连接");
  assert.equal(done.presentation?.text, "a".repeat(4100));
  assert.equal(done.presentation?.link?.href, "/projects/trusted-project/connections?setup=request%2Fone%3Fnext%3D%2F%2Foutside.example");
  assert.doesNotMatch(JSON.stringify(done), /PRIVATE-FIXTURE|untrusted-project/);
  k.view = view();
  assert.deepEqual(await runActionCard(done, { revision: done.revision, values: {} }, k.ports), done, "a later provider cannot change the original result snapshot");
  assert.equal(k.invoked.length, 1);

  const home = await k.draft({ title: "Home" });
  k.view = view({ action: { ...view().action, result_view: resultView } });
  assert.equal((await runActionCard(home, { revision: 1, values: {} }, k.ports)).presentation?.link, undefined, "output cannot invent a project when the trusted scope has none");
  for (const href_template of ["//outside.example/{/id}", "javascript:{/id}", "/\\outside.example/{/id}"]) {
    k.view = view({ action: { ...view().action, result_view: { summary: "Prepared", link: { label: "Open", href_template } } } });
    const unsafe = await k.draft({ title: "Unsafe destination" });
    assert.equal((await runActionCard(unsafe, { revision: 1, values: {} }, k.ports)).presentation?.link, undefined);
  }
  for (const error of [new Error("Refused"), new ActionError("actions.outcome_unknown", "Unknown", { text_key: "" })]) {
    const failed = await k.draft({ title: "Failed" });
    k.reply = async () => { throw error; };
    const result = await runActionCard(failed, { revision: 1, values: {} }, k.ports);
    assert.equal(result.presentation, undefined, "no successful link on a failed or unconfirmed call");
  }
});

function keeper(now = "2026-10-15T09:00:00Z", subjects: Record<string, string | "missing"> = { t1: "3" }) {
  const cards = new Map<string, ActionCard>();
  const invoked: unknown[] = [];
  let reply: () => Promise<unknown> = async () => ({ item: { title: "写周报" } });
  const authority: CardAuthority = { discover: async () => [current], check: (_view, input) => { if (typeof (input as { title?: unknown }).title !== "string") throw new Error("title 必填"); },
    invoke: async (_ref, input) => { invoked.push(input); return reply(); } };
  let current = view();
  const ports: ActionCardPorts = {
    store: { update: (card, expected, patch) => {
      const held = cards.get(card.card_id) ?? card;
      if (held.revision !== expected) throw new Error("conflict");
      const next = { ...held, ...patch, revision: held.revision + 1 };
      cards.set(card.card_id, next); return next;
    } },
    authority: async () => authority,
    readSubject: async subject => { const revision = subjects[subject.id]; return revision === "missing" ? "missing" : revision ? { subject, revision, title: "写周报" } as never : null; },
    now: () => new Date(now), timeZone: "UTC",
    refuse: (reason, message) => Object.assign(new Error(message), { reason }),
  };
  const draft = async (input: unknown, extra: object = {}) => {
    const card = await draftActionCard(`card-${cards.size + 1}`, { title: "改成明天", summary: "把「写周报」改到明天", reference, input, editable: ["due"], ...extra }, [current], { ...ports, check: authority.check });
    cards.set(card.card_id, card); return card;
  };
  return { cards, invoked, ports, draft, set view(next: ActionView) { current = next; }, set reply(next: () => Promise<unknown>) { reply = next; } };
}

test("a gateway suggestion asks the same questions and lets the person change the same fields as a direct offer", async () => {
  for (const count of [10, 11]) {
    const missing = Array.from({ length: count }, (_, i) => ({ field: `answer${i}`, question: "说明".repeat(151) + i }));
    const editable = Array.from({ length: count + 10 }, (_, i) => `choice${i}`);
    const words = { title: "填写", summary: "核对每个答案", missing, editable };
    const fields = [...editable, ...missing.map(item => item.field)];
    const schema = { type: "object", properties: Object.fromEntries(fields.map(key => [key, { type: "string" }])), required: fields, additionalProperties: false };
    const action = view({ action: { ...view().action, subject_kinds: [], input_schema: schema } });
    const check = (candidate: ActionView, input: unknown) => assertActionInput(candidate.action.input_schema, input);
    for (const offer of [words, offerWords(words, key => key)]) {
      const k = keeper(), input = Object.fromEntries(editable.map(key => [key, "before"]));
      k.view = action;
      const authority = await k.ports.authority();
      const ports = { ...k.ports, check, authority: async () => ({ ...authority, check }) };
      const card = await draftActionCard("answers", { ...offer, reference, input }, [action], ports);
      assert.deepEqual(card.missing, missing);
      const shown = actionCardView(card).fields.filter(field => field.editable).map(field => field.key);
      assert.deepEqual(shown, fields);
      const values = Object.fromEntries(shown.map(key => [key, "after"]));
      await assert.rejects(runActionCard(card, { revision: 1, values: { ...values, [fields.at(-1)!]: "" } }, ports), refused("invalid"));
      assert.deepEqual(k.invoked, []);
      const done = await runActionCard(card, { revision: 1, values }, ports);
      assert.equal(done.status, "done");
      await runActionCard(done, { revision: done.revision, values }, ports);
      assert.deepEqual(k.invoked, [values]);
    }
  }
});

test("SLIM-20-L1p an editable card keeps the provider's ninth choice field and thirteenth option", async () => {
  const k = keeper();
  const keys = Array.from({ length: 9 }, (_, i) => `field_${i}`);
  const values = Array.from({ length: 13 }, (_, i) => ({ value: `v${i}${"x".repeat(200)}`, label: `choice ${i}`, description: "详".repeat(301) }));
  k.view = view({ action: { ...view().action, input_schema: { type: "object", properties: { title: { type: "string" }, ...Object.fromEntries(keys.map(key => [key, { type: "string" }])) } } } });
  const choices = Object.fromEntries(keys.map(key => [key, values]));
  const card = await k.draft({ title: "choices", ...Object.fromEntries(keys.map(key => [key, values[12]!.value])) }, { editable: keys, choices });
  assert.deepEqual(card.choices, choices);
});

test("D26: a suggestion becomes a card only for an action offered now, with a valid input, and remembers the object as it read", async () => {
  const k = keeper();
  const card = await k.draft({ todo_item_id: "t1", title: "写周报", due: "2026-10-16" });
  assert.equal(card.status, "ready");
  assert.deepEqual(card.target, { kind: "todo_item", id: "t1", revision: "3", title: "写周报" });
  assert.equal(card.effect, "local_write");
  await assert.rejects(k.draft({ todo_item_id: "t1" }), /title 必填/, "an input the action does not take is no card");
  assert.equal((await k.draft({ todo_item_id: "t1" }, { missing: [{ field: "title", question: "叫什么？" }] })).status, "needs-input", "a card still asking is checked when it runs");
  k.view = view({ availability: { available: false, reason: "off" } } as Partial<ActionView>);
  await assert.rejects(k.draft({ todo_item_id: "t1", title: "x" }), refused("revoked"));
});

test("W1-b review 7: a card shows and runs the input as the action will get it, never a field the action does not declare", async () => {
  const k = keeper();
  // The keeper's check answers what dispatch hands on, the way the Host's does (assertActionInput): here without `colour`.
  const drop = ({ colour: _colour, ...kept }: Record<string, unknown>) => kept;
  const ports = { ...k.ports, check: (_view: ActionView, input: unknown) => drop(input as Record<string, unknown>) };
  const card = await draftActionCard("card-kept", { title: "改成明天", summary: "把「写周报」改到明天", reference, input: { todo_item_id: "t1", title: "写周报", colour: "red" }, editable: ["due"] },
    [view()], ports);
  assert.deepEqual(card.input, { todo_item_id: "t1", title: "写周报" }, "the card holds no field the action would not get");
  k.cards.set(card.card_id, card);
  const authority = await k.ports.authority();
  const run = await runActionCard({ ...card, input: { ...card.input as object, colour: "blue" } }, { revision: 1, values: {} },
    { ...k.ports, authority: async () => ({ ...authority, check: (_view, input) => drop(input as Record<string, unknown>) }) });
  assert.equal(run.status, "done");
  assert.deepEqual(k.invoked, [{ todo_item_id: "t1", title: "写周报" }], "it runs what was checked");
  assert.deepEqual(run.input, { todo_item_id: "t1", title: "写周报" });
});

test("D26 / D27: a card runs once, exactly as shown at its revision, with only the fields it lets the person change", async () => {
  const k = keeper();
  const card = await k.draft({ todo_item_id: "t1", title: "写周报", due: "2026-10-16" });
  await assert.rejects(runActionCard(card, { revision: 2, values: {} }, k.ports), refused("conflict"), "a revision the person did not see is refused");
  await assert.rejects(runActionCard(card, { revision: 1, values: { title: "别的" } }, k.ports), refused("invalid"), "a field it does not let change is refused");
  const ran = await runActionCard(card, { revision: 1, values: { due: "2026-10-17" } }, k.ports);
  assert.equal(ran.status, "done");
  assert.equal(chinese(ran.outcome!), "「写周报」");
  assert.deepEqual(k.invoked, [{ todo_item_id: "t1", title: "写周报", due: "2026-10-17" }]);
  assert.equal(await runActionCard(ran, { revision: ran.revision, values: {} }, k.ports), ran, "a card that ran does not run again");
  await assert.rejects(runActionCard(card, { revision: 1, values: {} }, k.ports), /conflict/, "nor does a second click on the card as it was: the claim is taken");
  assert.equal(k.invoked.length, 1);
});

test("D27: a card whose object moved on, whose moment passed, or whose action is no longer offered does not run", async () => {
  const moved = keeper(undefined, { t1: "3" });
  const card = await moved.draft({ todo_item_id: "t1", title: "写周报" });
  const changedSince = keeper(undefined, { t1: "4" });
  assert.equal((await runActionCard(card, { revision: 1, values: {} }, changedSince.ports)).status, "stale");
  assert.equal((await runActionCard(card, { revision: 1, values: {} }, keeper(undefined, { t1: "missing" }).ports)).status, "stale");
  const late = keeper("2026-10-20T09:00:00Z");
  const due = await late.draft({ todo_item_id: "t1", title: "写周报", due: "2026-10-18" });
  due.created_at = "2026-10-15T09:00:00Z";
  assert.match(chinese((await runActionCard(due, { revision: 1, values: {} }, late.ports)).outcome!), /已过/);
  const off = keeper();
  const offered = await off.draft({ todo_item_id: "t1", title: "写周报" });
  off.view = view({ availability: { available: false, code: "actions.plugin_disabled", reason: "Plugin disabled" } } as Partial<ActionView>);
  const stale = await runActionCard(offered, { revision: 1, values: {} }, off.ports);
  assert.deepEqual([stale.status, stale.failure_code, stale.outcome], ["stale", "actions.plugin_disabled", { owner: "workbench", key: "common.action-card.unavailable" }]);
  for (const k of [moved, changedSince, late, off]) assert.equal(k.invoked.length, 0, "nothing ran");
});

test("D26: how a run that threw reads — by its code and kind, never its wording: unknown is never a plain retry, data that moved on is stale, the rest failed", async () => {
  const cases = [
    [new ActionError("actions.outcome_unknown", "送达未确认", { text_key: "" }), "unknown"],
    [new ActionError("actions.delivery_unknown", "连接中断", { text_key: "" }), "unknown"],
    [new ActionError("actions.host_replaced", "系统服务已更换，不会重发原调用", { text_key: "", recovery: "check_result" }), "unknown", "a conflict that may have landed is still unknown"],
    [new ActionError("notes.halfway", "写到一半", { text_key: "", kind: "internal", recovery: "check_result" }), "unknown", "an owner says it with a code of its own"],
    [new ActionError("todo.conflict", "版本已变化", { text_key: "", kind: "conflict" }), "stale"],
    [new ActionError("actions.subject_changed", "对象已变化", { text_key: "" }), "stale", "a platform code of kind conflict"],
    [actionErrorFromResponse(409, { error: "已在其他窗口修改", code: "pages.conflict" }), "stale", "an owner's conflict that crossed HTTP keeps its kind"],
    [new Error("版本已变化"), "failed", "wording alone says nothing: no code, no kind"],
    [Object.assign(new Error("草稿已变化"), { code: "notes.conflict" }), "failed", "nor does a code's name"],
    [new ActionError("actions.input_invalid", "版本格式不对", { text_key: "" }), "failed", "an input mistake about a version is not data that moved on"],
    [new Error("磁盘满"), "failed"],
  ] as const;
  for (const [error, status, why] of cases) {
    const k = keeper();
    const card = await k.draft({ todo_item_id: "t1", title: "写周报" });
    k.reply = async () => { throw error; };
    assert.equal((await runActionCard(card, { revision: 1, values: {} }, k.ports)).status, status, `${error.message}${why ? ` — ${why}` : ""}`);
  }
});

test("D26: a dismissed card stays put; a sweep marks a suggestion whose object changed by hand, and leaves one already running", async () => {
  const k = keeper();
  const card = await k.draft({ todo_item_id: "t1", title: "写周报" });
  assert.equal(dismissActionCard(card, k.ports.store).status, "dismissed");
  const other = await k.draft({ todo_item_id: "t1", title: "写周报" });
  const changed = keeper(undefined, { t1: "9" });
  changed.cards.set(other.card_id, other);
  assert.equal((await sweepActionCard(other, changed.ports)).status, "stale");
  const running = { ...other, status: "running" as const };
  assert.equal(await sweepActionCard(running, changed.ports), running);
});

// C-09: a cancelled or revoked call writes nothing after its claim. The claim stays `running` in the store, and once this process runs
// nothing under it, the card reads as `unknown` (never a plain retry); the person, having checked at the owner's, can put it away.
test("C-09: a card claimed and then cancelled or revoked writes nothing more, reads running while it runs and unknown after, and can be put away", async () => {
  const stops = [new ActionError("actions.cancelled", "已取消", { text_key: "" }), new ActionError("actions.forbidden", "权限已撤销", { text_key: "" }), Object.assign(new Error("aborted"), { name: "AbortError" })];
  for (const stop of stops) {
    const k = keeper();
    const card = await k.draft({ todo_item_id: "t1", title: "写周报" });
    let during: string | undefined;
    k.reply = async () => { during = actionCardView(k.cards.get(card.card_id)!).status; throw stop; };
    await assert.rejects(runActionCard(card, { revision: 1, values: {} }, k.ports), error => error === stop);
    const kept = k.cards.get(card.card_id)!;
    assert.equal(during, "running", `${stop.message}: while the call runs the card is running`);
    assert.deepEqual([kept.status, kept.revision, kept.outcome], ["running", 2, undefined], `${stop.message}: only the claim was written`);
    assert.equal(actionCardStatus(kept), "unknown");
    assert.equal(actionCardView(kept).status, "unknown", "the card reads as unknown");
    assert.equal(k.cards.get(card.card_id), kept, "reading rewrote nothing");
    assert.equal(await runActionCard(kept, { revision: kept.revision, values: {} }, k.ports), kept, "an unconfirmed outcome is not run again as it stands");
    assert.equal(k.invoked.length, 1);
    assert.equal(dismissActionCard(kept, k.ports.store).status, "dismissed", "the person puts it away: a new act of theirs");
  }
});

test("a card left running by a process that stopped reads as unknown; one that handed on to work still going stays running", async () => {
  const k = keeper();
  const card = await k.draft({ todo_item_id: "t1", title: "写周报" });
  // As the store holds a claim after a restart: running, under a request this process never ran.
  const left = { ...card, status: "running" as const, request_id: "run-from-before", revision: 2 };
  assert.equal(actionCardView(left).status, "unknown");
  const started = await runActionCard(card, { revision: 1, values: {} }, { ...k.ports, started: async () => true });
  assert.deepEqual([started.status, started.started_work], ["running", true]);
  assert.equal(actionCardView(started).status, "running", "its keeper settles it when that work ends");
  assert.equal(dismissActionCard(started, k.ports.store), started, "a card running now cannot be put away");
});

test("a card's field keys name a field or one field inside it, never deeper and never a prototype's name", async () => {
  const k = keeper();
  const card = await k.draft({ todo_item_id: "t1", title: "写周报", meta: { note: { text: "a" } } }, { editable: ["due", "meta"] });
  for (const key of ["meta.note.text", "__proto__", "meta.__proto__", "meta.constructor", "meta.prototype", "due.", ".due"]) {
    await assert.rejects(runActionCard(card, { revision: 1, values: { [key]: "x" } }, k.ports), refused("invalid"), key);
  }
  assert.equal(k.invoked.length, 0, "nothing ran");
  const ran = await runActionCard(card, { revision: 1, values: { "meta.note": "\"b\"" } }, k.ports);
  assert.deepEqual(k.invoked, [{ todo_item_id: "t1", title: "写周报", meta: { note: "b" } }], "one field inside one field is the person's to change");
  assert.equal(ran.status, "done");
});

test("runActionCard prefers CardAuthority.discoverOne without listing the full directory and falls back to discover when omitted", async () => {
  const k = keeper();
  const card = await k.draft({ todo_item_id: "t1", title: "写周报", due: "2026-10-16" });
  let discoverCalls = 0, discoverOneCalls = 0;
  let pointView: ActionView | undefined = view();
  const baseAuthority = await k.ports.authority();
  const pointPorts: ActionCardPorts = {
    ...k.ports,
    authority: async () => ({
      ...baseAuthority,
      discover: async () => { discoverCalls++; return baseAuthority.discover(); },
      discoverOne: async ref => {
        discoverOneCalls++;
        assert.deepEqual(ref, reference);
        return pointView;
      },
    }),
  };
  const ran = await runActionCard(card, { revision: 1, values: {} }, pointPorts);
  assert.equal(ran.status, "done");
  assert.equal(discoverOneCalls, 1);
  assert.equal(discoverCalls, 0);

  pointView = undefined;
  const revokedCard = await k.draft({ todo_item_id: "t1", title: "写周报" });
  const stale = await runActionCard(revokedCard, { revision: 1, values: {} }, pointPorts);
  assert.equal(stale.status, "stale");
  assert.equal(discoverOneCalls, 2);
  assert.equal(discoverCalls, 0);
  assert.equal(k.invoked.length, 1);

  const fallbackCard = await k.draft({ todo_item_id: "t1", title: "写周报" });
  const fallbackPorts: ActionCardPorts = {
    ...k.ports,
    authority: async () => ({
      discover: async () => { discoverCalls++; return baseAuthority.discover(); },
      check: baseAuthority.check,
      invoke: baseAuthority.invoke,
    }),
  };
  const fallbackRan = await runActionCard(fallbackCard, { revision: 1, values: {} }, fallbackPorts);
  assert.equal(fallbackRan.status, "done");
  assert.equal(discoverCalls, 1);
});

test("D27: a click needs the actual revision number before anything can run", async () => {
  const k = keeper();
  const card = await k.draft({ title: "Draft" });
  for (const revision of [[1], true, "1", "1e0"]) {
    await assert.rejects(runActionCard(card, { revision: revision as never, values: {} }, k.ports), refused("conflict"));
  }
  assert.deepEqual(k.cards.get(card.card_id), card);
  assert.equal(k.invoked.length, 0);
});

test("D27: an unreadable target blocks execution until its version can be checked", async () => {
  const k = keeper();
  const card = await k.draft({ todo_item_id: "t1", title: "Report" }, { editable: ["todo_item_id", "title"] });
  const unavailable = { ...k.ports, readSubject: async () => null };
  assert.deepEqual(await sweepActionCard(card, unavailable), card, "a temporary read failure is not a deletion");
  await assert.rejects(runActionCard(card, { revision: 1, values: {} }, unavailable), refused("revoked"));
  assert.equal(k.invoked.length, 0);
  assert.equal(k.cards.get(card.card_id), card);
  const result = await runActionCard(card, { revision: 1, values: { title: "Updated" } }, k.ports);
  assert.equal(result.status, "done");
  assert.deepEqual(k.invoked, [{ todo_item_id: "t1", title: "Updated" }]);
});

test("D27: an edit cannot retarget the original suggestion", async () => {
  const k = keeper();
  const card = await k.draft({ todo_item_id: "t1", title: "Report" }, { editable: ["todo_item_id", "title"] });
  await assert.rejects(runActionCard(card, { revision: 1, values: { todo_item_id: "t2" } }, k.ports), refused("invalid"));
  assert.equal(k.invoked.length, 0);
  const fields = actionCardView(card).fields;
  assert.equal(fields.find(f => f.key === "todo_item_id")?.editable, false);
  assert.equal(fields.find(f => f.key === "title")?.editable, true);
});

test("D26: a failure following a background job cannot confirm the action or offer a plain retry", async () => {
  const k = keeper();
  const card = await k.draft({ title: "Report" });
  const result = await runActionCard(card, { revision: 1, values: {} }, {
    ...k.ports, started: async () => { throw new Error("Job status not available"); },
  });
  assert.equal(result.status, "unknown");
  assert.deepEqual(result.outcome, { owner: "workbench", key: "common.action-card.unknown" });
  assert.equal(result.presentation, undefined);
  assert.equal(await runActionCard(result, { revision: result.revision, values: {} }, k.ports), result);
  assert.equal(k.invoked.length, 1);
});

test("C-09: revocation while following a job leaves only the claim", async () => {
  const k = keeper();
  const card = await k.draft({ title: "Report" });
  const stopped = new ActionError("actions.forbidden", "Revoked", { text_key: "" });
  await assert.rejects(runActionCard(card, { revision: 1, values: {} }, {
    ...k.ports, started: async () => { throw stopped; },
  }), (e: unknown) => e === stopped);
  const kept = k.cards.get(card.card_id)!;
  assert.deepEqual([kept.revision, kept.status, actionCardStatus(kept)], [2, "running", "unknown"]);
  assert.equal(k.invoked.length, 1);
});

test("C-09: a retry cancelled after the claim is no longer linked to the previous attempt", async () => {
  const k = keeper();
  const offered = await k.draft({ title: "Export" });
  const first = await runActionCard(offered, { revision: 1, values: {} }, { ...k.ports, started: async () => true });
  const failed = k.ports.store.update(first, first.revision, { status: "failed" });
  const cancelled = new DOMException("Cancelled", "AbortError");
  k.reply = async () => { throw cancelled; };
  await assert.rejects(runActionCard(failed, { revision: failed.revision, values: {} }, k.ports), (error: unknown) => error === cancelled);
  const current = k.cards.get(failed.card_id)!;
  assert.equal(current.started_work, undefined);
  assert.equal(actionCardStatus(current), "unknown");
});

test("unchanged card fields keep the displayed occurrence of a repeated time and the exact stored seconds", async () => {
  const k = keeper(), datetime = { type: "string", format: "date-time" }, zone = "America/New_York";
  k.view = view({ action: { ...view().action, input_schema: { type: "object", properties: {
    title: { type: "string" }, at: datetime, details: { type: "object", properties: { at: datetime } },
  } } } });
  const input = { title: "Stand-up", at: "2026-11-01T01:30:17.452-05:00", details: { at: "2026-11-02T12:45:21.000Z" } };
  const controls = { at: { date: "2026-11-01", time: "01:30" }, "details.at": { date: "2026-11-02", time: "07:45" } };
  for (const edit of [false, true]) {
    const card = await k.draft(input, { editable: ["at", "details"] });
    const values = cardInputValues(edit ? { ...controls, at: { ...controls.at, time: "02:30" } } : controls, zone, card);
    await runActionCard(card, { revision: 1, values }, { ...k.ports, timeZone: zone });
    assert.deepEqual(k.invoked.at(-1), edit ? { ...input, at: "2026-11-01T07:30:00.000Z" } : input);
  }
});

test("one multiple-choice value that looks like a list never silently selects other choices", async () => {
  const k = keeper(), literal = '["first","second"]';
  k.view = view({ action: { ...view().action, input_schema: { type: "object", properties: {
    title: { type: "string" }, many: { type: "array", items: { type: "string" } }, one: { type: "string" },
  } } } });
  const options = [literal, "first", "second"].map(value => ({ label: value, value }));
  for (const many of [[literal], ["first", "second"], []]) {
    const card = await k.draft({ title: "Keep choices", many: [], one: "first" }, { editable: ["many", "one"], choices: { one: options, many: options } });
    const values = cardInputValues({ many, one: [literal] }, "UTC", card);
    await runActionCard(card, { revision: 1, values }, k.ports);
    assert.deepEqual(k.invoked.at(-1), { title: "Keep choices", many, one: literal });
  }
});

test("a missing child asks once, reads the declared control and runs with its siblings intact", async () => {
  const k = keeper();
  k.view = view({ action: { ...view().action, input_schema: { type: "object", properties: {
    title: { type: "string" }, meta: { type: "object", properties: { due: { type: "string", format: "date" }, note: { type: "string" } } },
  } } } });
  const card = await k.draft({ title: "Report", meta: { note: "keep" } }, { missing: [{ field: "meta.due", question: "When is it due?" }] });
  const shown = actionCardView(card).fields.filter(item => item.editable);
  assert.deepEqual(shown.map(item => [item.key, item.input]), [["meta.due", "date"]]);
  await assert.rejects(runActionCard(card, { revision: 1, values: {} }, k.ports), refused("invalid"));
  await runActionCard(card, { revision: 1, values: { "meta.due": "2026-10-18" } }, k.ports);
  assert.deepEqual(k.invoked, [{ title: "Report", meta: { note: "keep", due: "2026-10-18" } }]);
});

test("a single-choice control rejects multiple or non-text picks even if they resemble a listed value", async () => {
  const k = keeper();
  const card = await k.draft({ title: "first" }, { editable: ["title"], choices: {
    title: ["first", "second", '["first","second"]', "7"].map(value => ({ label: value, value })),
  } });
  for (const title of [["first", "second"], { picked: ["first", "second"] }, [7]]) {
    assert.throws(() => cardInputValues({ title }, "UTC", card), { code: "actions.input_invalid" });
  }
});

test("an elapsed nested date or moment makes the card stale on refresh and at confirmation", async () => {
  const k = keeper();
  const dates = { due: { type: "string", format: "date" }, at: { type: "string", format: "date-time" } };
  k.view = view({ action: { ...view().action, input_schema: { type: "object", properties: {
    title: { type: "string" }, meta: { type: "object", properties: dates },
  } } } });
  const later = { ...k.ports, now: () => new Date("2026-10-16T00:00:00Z") };
  for (const meta of [{ due: "2026-10-15" }, { at: "2026-10-15T14:30:00Z" }]) {
    const draft = () => k.draft({ title: "Meeting", meta });
    assert.equal((await sweepActionCard(await draft(), later)).status, "stale");
    assert.equal((await runActionCard(await draft(), { revision: 1, values: {} }, later)).status, "stale");
  }
  assert.deepEqual(k.invoked, []);
});

test("D27: a subject identifier stays fixed without a snapshot, across validation too", async () => {
  const k = keeper(undefined, {});
  const card = await k.draft({ todo_item_id: "t1", title: "Report" }, { editable: ["todo_item_id", "title"] });
  assert.equal(card.target, undefined);
  const authority = await k.ports.authority();
  const checked = { ...k.ports, authority: async () => ({ ...authority, check: () => ({ todo_item_id: "t2", title: "updated" }) }) };
  await assert.rejects(runActionCard(card, { revision: 1, values: { title: "updated" } }, checked), refused("invalid"));
  assert.equal(k.invoked.length, 0);
  assert.equal(actionCardView(card).fields.find(field => field.key === "todo_item_id")?.editable, false);
  const fresh = await k.draft({ title: "Report" }, { missing: [{ field: "todo_item_id", question: "Which item?" }] });
  assert.equal(actionCardView(fresh).fields.find(field => field.key === "todo_item_id")?.editable, true);
  await runActionCard(fresh, { revision: 1, values: { todo_item_id: "t2" } }, k.ports);
  assert.deepEqual(k.invoked, [{ title: "Report", todo_item_id: "t2" }]);
});

test("D27: validation while drafting cannot substitute another object, including when the given identifier was marked missing", async () => {
  const k = keeper();
  for (const missing of [[], [{ field: "todo_item_id", question: "Which item?" }]]) {
    await assert.rejects(draftActionCard("card", { reference, title: "Update", summary: "Report", input: { todo_item_id: "t1", title: "Report" }, missing },
      [view()], { ...k.ports, check: () => ({ todo_item_id: "t2", title: "Report" }) }), refused("invalid"));
  }
});

test("a card of several things takes objects, actions and figures by what each names, and refuses a shape that is none of them whole", () => {
  const card = { title: "周六还差什么", summary: "人还差两位。" }, object = { subject_kind: "todo_item", subject_id: "t1" }, action = { capability_id: "todo.items.create", provider_id: "p", title: "记下", summary: "加一条" };
  assert.deepEqual(offerCard({ ...card, items: [object, { ...action, input: { title: "x" } }, { plugin_id: "d", block_id: "tally", ...object }, action] }, key => key), { ...card, items: [
    { kind: "object", subject: { kind: "todo_item", id: "t1" } },
    { kind: "action", offer: { title: "记下", summary: "加一条", reference: { capability_id: "todo.items.create", provider_id: "p" }, input: { title: "x" } } },
    { kind: "figure", plugin_id: "d", block_id: "tally", subject: { kind: "todo_item", id: "t1" } },
    { kind: "action", offer: { title: "记下", summary: "加一条", reference: { capability_id: "todo.items.create", provider_id: "p" }, input: {} } }] });
  for (const items of [[object], [object, {}], [object, "t1"], [object, { block_id: "tally" }], [object, { capability_id: "todo.items.create" }], "t1"])
    assert.throws(() => offerCard({ ...card, items }, key => key), { code: "actions.input_invalid" }, JSON.stringify(items));
  assert.equal(offerCard({ ...card, items: Array(9).fill(object) }, key => key).items.length, 9, "how many it holds is the person's to say");
  assert.throws(() => offerCard({ ...card, ...action, items: [object, object] }, key => key), { code: "actions.input_invalid" }, "one suggestion and a card at once says neither");
});

test("a card says what an action would empty, by name, and what may be edited stays as it is", () => {
  const schema = { type: "object", properties: { id: { type: "string" }, tags: { type: "array", items: { type: "string" } }, patch: { type: "object", properties: { title: { type: "string" }, notes: { type: "string" }, reminder_minutes: { type: ["number", "null"] } } } } };
  const card = (input: unknown, editable: string[] = []) => ({ card_id: "c", revision: 1, title: "改日程", summary: "", provider: "日程", capability_title: "改日程", effect: "local_write", reference, input, input_schema: schema, editable, missing: [], status: "ready", created_at: "", updated_at: "" }) as unknown as ActionCard;
  const rows = (...args: Parameters<typeof card>) => actionCardView(card(...args), key => key === "common.action-field.left-empty" ? "留空" : key).fields.map(field => [field.key, field.value, field.editable]);
  assert.deepEqual(rows({ id: "j1", tags: [], patch: { title: "复诊", notes: "", reminder_minutes: null, gone: undefined } }),
    [["id", "j1", false], ["tags", "留空", false], ["patch.title", "复诊", false], ["patch.notes", "留空", false], ["patch.reminder_minutes", "留空", false]]);
  assert.deepEqual(rows({ patch: { notes: "", reminder_minutes: null } }, ["patch"]), [["patch.notes", "", true], ["patch.reminder_minutes", "留空", false]], "words are never put into a field that runs");
});
