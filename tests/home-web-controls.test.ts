import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { HomePiece } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { renderComposerNotice, type HomeDrawAsk, type HomeDrawing } from "@molis-ai/molis-work-design-system";
import { homeController } from "./fixtures/home-controller.js";

const page = (id: string): HomePiece => ({
  piece_id: id, created_at: "2026-12-27T08:00:00.000Z",
  content: { kind: "page", asked: "original", html: "<p>" + id + "</p>", css: "", js: "" },
});
const layout = (piece_id: string) => ({ blocks: [{ id: "web", kind: "piece" as const, piece_id }] });

for (const locale of ["zh", "en", "ja"]) test("the cost notice follows the web block and the layout input before sending in " + locale, async t => {
  const view = await homeController(t, locale, layout("before"), [page("before")]);
  const shown = () => {
    const line = view.receiver()?.notice?.();
    assert.ok(line);
    assert.equal(line.tone, "info");
    assert.ok(renderComposerNotice("notice", line).includes(view.word("workbench.home.ask.cost")));
  };
  shown();
  view.click("cell:open:web");
  shown();
  view.click("layout:done");
  assert.equal(view.receiver(), undefined);
  assert.deepEqual(view.calls, []);
});

const request = "Keep  these words\n元の文";
const answer = { name: "Result", html: "<p>Result</p>", css: "", js: "" };

async function drawing(t: TestContext, locale = "en") {
  const view = await homeController(t, locale, layout("before"), [page("before"), page("updated")]);
  const reply = Promise.withResolvers<HomeDrawing>(), sent: string[] = [];
  const field = view.receiver()!, draft = field.draft.adapter;
  view.source.draw = async (body, signal) => {
    sent.push(body.request);
    assert.ok(!signal.aborted);
    assert.equal(body.current?.html, "<p>before</p>");
    return reply.promise;
  };
  await field.submit({ text: request });
  await setImmediate();
  assert.deepEqual(sent, [request]);
  return { ...view, reply, sent, draft, field };
}

for (const action of ["stop", "remove"]) for (const success of [true, false]) {
  test(action + " retires the request and restores its text even with a late " + (success ? "success" : "failure"), async t => {
    const view = await drawing(t);
    if (action === "stop") view.click("ask:stop:web");
    else { view.click("cell:remove:web"); await setImmediate(); view.click("layout:undo"); }
    await setImmediate();
    assert.equal(await view.draft.read(), request);
    if (success) view.reply.resolve(answer);
    else view.reply.reject(new Error("Offline"));
    await setImmediate();
    assert.equal(await view.draft.read(), request);
    assert.deepEqual(view.piece("web"), page("before").content);
    assert.deepEqual(view.calls, action === "stop" ? [] : ["save", "undo"]);
    assert.deepEqual(view.sent, [request]);
    assert.ok(!view.html().includes(view.word("workbench.home.ask.failed")));
  });
}

test("stopping a queued answer cannot replace a newer draft", async t => {
  const view = await drawing(t), waiting = Promise.withResolvers<void>();
  view.source.save = () => waiting.promise;
  view.write("web", "Edited by me", { title: true });
  await view.draft.write("Later  words");
  view.reply.resolve(answer); await setImmediate();
  view.click("ask:stop:web");
  waiting.resolve(); await setImmediate();
  assert.deepEqual(view.calls, ["save"]);
  assert.deepEqual(view.piece("web"), page("before").content);
  assert.equal(await view.draft.read(), "Later  words");
});

test("a title edit while the reply is waiting does not prevent an otherwise unchanged block from receiving it", async t => {
  const view = await drawing(t), waiting = Promise.withResolvers<void>();
  view.source.save = () => waiting.promise;
  view.write("web", "My title", { title: true });
  view.reply.resolve(answer); await setImmediate();
  waiting.resolve(); await setImmediate();
  assert.deepEqual(view.calls, ["save", "save"]);
  assert.equal(view.saves.at(-1)?.blocks.find(b => b.id === "web")?.name, "My title");
  const kept = view.piece("web");
  assert.ok(kept?.kind === "page");
  assert.equal(kept.html, answer.html);
  assert.equal(kept.asked, request);
});

for (const locale of ["zh", "en", "ja"]) test("a newer web page keeps its content and explains why the request came back in " + locale, async t => {
  const view = await drawing(t, locale);
  await view.field.submit({ text: "Then  this", delivery: "after-run" });
  view.away(layout("updated"));
  await view.refresh();
  view.reply.resolve(answer); await setImmediate();
  assert.deepEqual(view.piece("web"), page("updated").content);
  assert.deepEqual(view.sent, [request]);
  assert.deepEqual(view.calls, []);
  assert.equal(await view.draft.read(), request + "\nThen  this");
  assert.ok(view.html().includes(view.word("workbench.home.draw.changed")));
});

test("a queued drawing waits for a confirmed save and sees each preceding result in order", async t => {
  const view = await drawing(t), pending = Promise.withResolvers<void>();
  const seen: HomeDrawAsk[] = [];
  view.source.save = () => pending.promise;
  view.source.draw = async next => { seen.push(next); return { ...answer, html: "<p>" + next.request + "</p>" }; };
  await view.field.submit({ text: "Blue", delivery: "after-run" });
  await view.field.submit({ text: "Bigger", delivery: "after-run" });
  assert.equal(seen.length, 0);
  view.reply.resolve(answer); await setImmediate();
  assert.deepEqual([view.calls, seen.length], [["save"], 0]);
  pending.resolve(); await setImmediate();
  assert.deepEqual(seen.map(ask => [ask.request, ask.current?.html, ask.previous_requests]), [["Blue", answer.html, undefined], ["Bigger", "<p>Blue</p>", undefined]]);
  assert.deepEqual(view.calls, ["save", "save", "save"]);
  const originalPages = ["before", ...view.saves.slice(0, 2).map(layout => {
    const block = layout.blocks[0]!;
    assert.ok(block.kind === "piece");
    return block.piece_id;
  })];
  assert.deepEqual(structuredClone(view.replacements), originalPages.map((piece_id, index) => ({ block_id: "web", piece_id, ...(index ? {} : { suggest_name: true }) })));
  assert.equal(await view.draft.read(), "");
});

test("interrupt carries unfinished instructions, leaves the queue intact and ignores a superseded result", async t => {
  const view = await drawing(t), pending = Promise.withResolvers<HomeDrawing>();
  const seen: HomeDrawAsk[] = [];
  view.source.draw = async next => { seen.push(next); return seen.length === 1 ? pending.promise : { ...answer, html: "<p>Later</p>" }; };
  assert.equal(view.field.delivery?.().interrupt.available, true);
  assert.equal(view.field.delivery?.()["after-run"].available, true);
  await view.field.submit({ text: "Last", delivery: "after-run" });
  await view.field.submit({ text: "Now  please\n蓝色", delivery: "interrupt" });
  assert.equal(seen.length, 1);
  assert.deepEqual([seen[0]!.request, ...(seen[0]!.previous_requests ?? []), seen[0]!.current?.html], ["Now  please\n蓝色", request, "<p>before</p>"]);
  view.reply.resolve(answer); await setImmediate();
  assert.deepEqual(view.calls, []);
  pending.resolve({ ...answer, html: "<p>Blue</p>" }); await setImmediate();
  assert.deepEqual(seen.map(ask => [ask.request, ask.current?.html]), [["Now  please\n蓝色", "<p>before</p>"], ["Last", "<p>Blue</p>"]]);
  assert.deepEqual(view.calls, ["save", "save"]);
  const kept = view.piece("web");
  assert.ok(kept?.kind === "page" && kept.html === "<p>Later</p>");
});

test("a failed save leaves the drawing to retry and returns unsent words without another model call", async t => {
  const view = await drawing(t);
  view.source.save = async () => { throw new Error("offline"); };
  await view.field.submit({ text: "One  more", delivery: "next-boundary" });
  view.reply.resolve(answer); await setImmediate();
  assert.deepEqual([view.calls, view.sent, await view.draft.read()], [["save"], [request], "One  more"]);
  view.source.save = async () => {};
  view.click("layout:retry"); await setImmediate();
  assert.deepEqual(view.sent, [request]);
  assert.ok(view.replacements[0]);
  assert.deepEqual(view.replacements[1], view.replacements[0]);
  const kept = view.piece("web");
  assert.ok(kept?.kind === "page" && kept.html === answer.html);
});

test("a delivery while reloading after a plugin change stays in the field and does not redirect the old request", async t => {
  const view = await drawing(t), held = Promise.withResolvers<void>();
  view.source.reload = () => held.promise;
  view.pluginsChanged(); await setImmediate();
  await view.draft.write("New direction");
  const result = await view.field.submit({ text: "New direction", delivery: "interrupt" });
  assert.equal(result.state, "failed");
  assert.ok(result.message);
  held.resolve(); await setImmediate();
  view.reply.resolve(answer); await setImmediate();
  assert.deepEqual([view.sent, view.calls, await view.draft.read()], [[request], ["save"], "New direction"]);
});

test("removal while saving never starts the next model call even if the block is brought back", async t => {
  const view = await drawing(t), save = Promise.withResolvers<void>();
  view.source.save = () => save.promise;
  await view.field.submit({ text: "Wait for the save", delivery: "after-run" });
  view.reply.resolve(answer); await setImmediate();
  view.click("cell:remove:web");
  save.resolve(); await setImmediate();
  view.click("layout:undo"); await setImmediate();
  assert.deepEqual(view.calls, ["save", "save", "undo"]);
  assert.deepEqual(view.sent, [request]);
  assert.equal(await view.draft.read(), "Wait for the save");
});

test("the completed generation cannot be interrupted while saving, only the queue can be cancelled", async t => {
  const view = await drawing(t), save = Promise.withResolvers<void>();
  view.source.save = () => save.promise;
  view.reply.resolve(answer); await setImmediate();
  assert.equal(view.field.delivery?.().interrupt.available, false);
  assert.ok(view.html().includes(view.word("workbench.home.draw.saving")));
  assert.ok(!view.html().includes("ask:stop:web"));
  await view.field.submit({ text: "Wait for the save", delivery: "after-run" });
  assert.ok(view.html().includes(view.word("workbench.home.ask.queued")));
  assert.equal(view.field.labels.stop, view.word("workbench.home.ask.cancel-queue"));
  assert.equal(view.field.labels.stopTitle, view.field.labels.stop);
  assert.equal((await view.field.submit({ text: "Redirect", delivery: "interrupt" })).state, "failed");
  view.click("ask:stop:web");
  save.resolve(); await setImmediate();
  assert.deepEqual([view.sent, view.calls, await view.draft.read()], [[request], ["save"], "Wait for the save"]);
  const kept = view.piece("web");
  assert.ok(kept?.kind === "page" && kept.html === answer.html);
});

for (const end of ["stop", "elsewhere", "error"]) test(end + " keeps unfinished messages readable separately from a new draft", async t => {
  const view = await drawing(t);
  await view.field.submit({ text: "<Later>  please", delivery: "after-run" });
  await view.draft.write("My next draft");
  if (end === "stop") view.click("ask:stop:web");
  if (end === "elsewhere") { view.away(layout("updated")); await view.refresh(); }
  if (end === "error") view.reply.reject(new Error("Offline")); else view.reply.resolve(answer);
  await setImmediate();
  assert.equal(await view.draft.read(), "My next draft");
  assert.ok(view.html().includes(request));
  assert.ok(view.html().includes("&lt;Later&gt;  please"));
  assert.deepEqual(view.sent, [request]);
  assert.deepEqual(view.calls, []);
});

test("a newer page first reported by save restores the request and leaves no old drawing to retry", async t => {
  const view = await drawing(t);
  view.source.save = async () => {
    view.away(layout("updated"));
    throw Object.assign(new Error("Changed"), { code: "actions.subject_changed", status: 409 });
  };
  await view.field.submit({ text: "Then blue", delivery: "after-run" });
  view.reply.resolve(answer); await setImmediate();
  assert.equal(await view.draft.read(), request + "\nThen blue");
  assert.ok(view.html().includes(view.word("workbench.home.draw.changed")));
  assert.ok(!view.html().includes("layout:save-again"));
  assert.deepEqual(view.piece("web"), page("updated").content);
  assert.deepEqual([view.sent, view.calls], [[request], ["save"]]);
});

for (const reload of ["ordinary", "plugins"]) for (const late of [false, true]) test(reload + " refresh cannot retire a " + (late ? "saved" : "saving") + " drawing", async t => {
  const view = await drawing(t), save = Promise.withResolvers<void>(), read = Promise.withResolvers<void>();
  const next: HomeDrawAsk[] = [];
  view.source.draw = async ask => { next.push(ask); return { ...answer, html: "<p>Final</p>" }; };
  view.source.save = () => save.promise;
  await view.field.submit({ text: "Next", delivery: "after-run" });
  view.reply.resolve(answer); await setImmediate();
  view.source.reload = () => read.promise;
  const reading = reload === "ordinary" ? view.refresh() : (view.pluginsChanged(), setImmediate());
  await setImmediate();
  if (!late) { read.resolve(); await reading; await setImmediate(); }
  save.resolve(); await setImmediate();
  read.resolve(); await reading; await setImmediate();
  assert.deepEqual(next.map(a => [a.request, a.current?.html]), [["Next", answer.html]]);
  assert.equal(await view.draft.read(), "");
  assert.ok(!view.html().includes(view.word("workbench.home.draw.changed")));
  assert.ok(view.html().includes("data-home-custom-block"));
  view.click("cell:open:web"); view.click("cell:open:web");
  view.source.draw = async ask => { next.push(ask); return answer; };
  await view.receiver()!.submit({ text: "One last change" }); await setImmediate();
  assert.equal(next[1]?.current?.html, "<p>Final</p>");
});

for (const when of ["before retry", "during retry"]) test("a drawing superseded " + when + " keeps the new page and returns the request", async t => {
  const view = await drawing(t);
  view.source.save = async () => { throw new Error("Offline"); };
  view.reply.resolve(answer); await setImmediate();
  if (when === "before retry") view.away(layout("updated"));
  view.source.save = async () => {
    view.away(layout("updated"));
    throw Object.assign(new Error("Changed"), { code: "actions.subject_changed", status: 409 });
  };
  view.click("layout:retry"); await setImmediate();
  assert.deepEqual(view.calls, when === "before retry" ? ["save", "read"] : ["save", "read", "save"]);
  assert.deepEqual(view.piece("web"), page("updated").content);
  assert.equal(await view.draft.read(), request);
  assert.ok((view.html() + view.status()).includes(view.word("workbench.home.draw.changed")));
  assert.ok(!view.html().includes("layout:save-again"));
  assert.deepEqual(view.sent, [request]);
});

for (const [when, locale] of [["generating", "zh"], ["saving", "en"], ["retrying", "ja"]] as const) {
  test("requests remain readable after the block is removed elsewhere while " + when, async t => {
    const view = await drawing(t, locale);
    const remove = () => view.away({ blocks: [] });
    await view.field.submit({ text: "Then <blue>", delivery: "after-run" });
    await view.draft.write("Separate  draft");
    if (when === "generating") { remove(); await view.refresh(); }
    view.source.save = async () => {
      if (when === "retrying") throw new Error("Offline");
      remove();
      throw Object.assign(new Error("Changed"), { code: "actions.subject_changed", status: 409 });
    };
    view.reply.resolve(answer); await setImmediate();
    if (when === "retrying") { remove(); view.click("layout:retry"); await setImmediate(); }
    const html = view.html();
    for (const words of [request, "Then &lt;blue&gt;", "Separate  draft"]) {
      assert.equal(html.split(words).length - 1, 1, words);
    }
    assert.ok(html.includes(view.word("workbench.home.ask.removed")));
    assert.equal(await view.receiver()!.draft.adapter.read(), "");
    assert.equal(view.piece("web"), undefined);
    assert.deepEqual(view.sent, [request]);
    assert.deepEqual(view.calls, when === "generating" ? [] : when === "saving" ? ["save"] : ["save", "read"]);
  });
}

test("undo puts a removed block's request back in its own input, leaving the layout draft alone", async t => {
  const view = await drawing(t);
  view.click("cell:remove:web"); await setImmediate();
  assert.ok(view.html().includes(view.word("workbench.home.ask.removed")));
  assert.ok(view.html().includes(request));
  const layoutDraft = view.receiver()!.draft.adapter;
  assert.equal(await layoutDraft.read(), "");
  await layoutDraft.write("Keep layout draft");
  view.click("layout:undo"); await setImmediate();
  assert.ok(!view.html().includes(view.word("workbench.home.ask.removed")));
  assert.equal(await layoutDraft.read(), "Keep layout draft");
  assert.equal(await view.draft.read(), request);
  view.reply.resolve(answer); await setImmediate();
  assert.deepEqual(view.calls, ["save", "undo"]);
  assert.deepEqual(view.sent, [request]);
  assert.deepEqual(view.piece("web"), page("before").content);
});
