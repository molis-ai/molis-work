import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { KnowledgeCardsResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pageText } from "./fixtures/page-text.js";
import { seedBoard } from "./fixtures/goal-application.js";

const chrome = sharedGoalChrome();
const filter = "[data-knowledge-filter=query]";
const rows = "[data-knowledge-list] .knowledge-row";
const checked = "[data-knowledge-list] .knowledge-row > input";

async function openKnowledge(t: TestContext, exclude = false) {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { chrome });
  if (!b) return null;
  const prefix = "/projects/" + b.projectId;
  for (const name of ["Atlas", "Boreal"]) {
    await b.web.post(prefix + "/api/artifacts/import", { source: "file", filename: name + ".txt", content: name + " notes" });
  }
  const list = () => b.web.get<KnowledgeCardsResponse>(prefix + "/api/knowledge/overview");
  let result = await list();
  for (const until = Date.now() + 20_000; result.listing && Date.now() < until;) result = await list();
  const subjects = result.cards.filter(card => ["Atlas", "Boreal"].includes(card.title));
  assert.equal(subjects.length, 2);
  if (exclude) {
    for (const { subject } of subjects) await b.web.post(prefix + "/api/knowledge/exclude", { subject, excluded: true });
  }
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + prefix + "/settings/knowledge" }, b.sessionId));
  await b.waitFor(`["Atlas","Boreal"].every(name => [...document.querySelectorAll(".knowledge-title")].some(el => el.textContent === name))`, 15_000);
  return Object.assign(b, { list });
}

test("allowing AI access after filtering affects only checked files still shown", { timeout: 90_000 }, async t => {
  const b = await openKnowledge(t, true); if (!b) return;
  await b.evaluate(`(() => {
    for (const title of document.querySelectorAll(".knowledge-title")) {
      if (["Atlas","Boreal"].includes(title.textContent)) title.closest(".knowledge-row").querySelector("input").click();
    }
    const search = document.querySelector("${filter}");
    search.value = "Atlas";
    search.dispatchEvent(new Event("input", {bubbles:true}));
  })()`);
  assert.deepEqual(await b.evaluate(`[document.querySelectorAll("${rows}").length, document.querySelector("${checked}").checked]`), [1,true]);
  await b.click("[data-knowledge-batch-action=include]");
  await b.waitFor("document.querySelector('[data-knowledge-batch]').hidden");
  const cards = (await b.list()).cards;
  const permissions = ["Atlas","Boreal"].map(name => cards.find(card => card.title === name)?.excluded);
  t.diagnostic(JSON.stringify(permissions));
  assert.deepEqual(permissions, [false,true]);
});

test("undo on a saved card restores the server value and keeps a newer draft in the new editor", { timeout: 90_000 }, async t => {
  const b = await openKnowledge(t); if (!b) return;
  const next = "/projects/" + b.projectId + "/settings/knowledge";
  for (const language of ["zh", "en", "ja"] as const) {
    await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/locale?lang=" + language + "&next=" + encodeURIComponent(next) }, b.sessionId));
    await b.waitFor('[...document.querySelectorAll(".knowledge-title")].some(el => el.textContent === "Atlas")', 15_000);
    await b.evaluate(`(() => {
      window.molisToast = (message,opts) => { if (opts?.undo) window.undoCard = opts.undo; else window.result = message; };
      [...document.querySelectorAll('.knowledge-title')].find(el => el.textContent === "Atlas").click();
      window.typeTitle = value => {
        const el = document.querySelector("[data-knowledge-field=title]");
        el.value = value; el.dispatchEvent(new Event("input", {bubbles:true}));
      };
      typeTitle("Atlas saved");
      document.querySelector(".knowledge-fields").requestSubmit();
    })()`);
    await b.waitFor("!!window.undoCard && document.querySelector('[data-knowledge-field=title]')?.value === 'Atlas saved'");
    await b.evaluate(`(async () => { typeTitle("More recent writing"); await window.undoCard(); })()`);
    assert.ok((await b.list()).cards.some(card => card.title === "Atlas"));
    assert.equal(await b.evaluate("document.querySelector('[data-knowledge-field=title]').value"), "More recent writing");
    assert.equal(await b.evaluate("window.result"), pageText(language)("common.reading.undone"));
  }
});

test("editing back to the previous title during a save keeps that choice, even after reopening the card", { timeout: 90_000 }, async t => {
  const b = await openKnowledge(t); if (!b) return;
  await b.evaluate(`(() => {
    window.toggleCard = () => [...document.querySelectorAll(".knowledge-title")].find(node => node.textContent.startsWith("Atlas")).click();
    window.typeTitle = value => {
      const el = document.querySelector("[data-knowledge-field=title]");
      el.value = value; el.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const original = molisWorkRequest;
    window.edits = [];
    window.molisToast = message => { window.feedback = message; };
    window.molisWorkRequest = Object.assign(async (path, init) => {
      if (path.endsWith("/knowledge/edit")) { edits.push(init.body.title); await pendingTitle.promise; }
      return original(path, init);
    }, original);
    toggleCard();
  })()`);
  for (const reopen of [false, true]) {
    await b.evaluate('window.pendingTitle = Promise.withResolvers(); typeTitle("Atlas saved"); document.querySelector(".knowledge-fields").requestSubmit()');
    if (reopen) await b.evaluate("toggleCard(); toggleCard()");
    await b.evaluate('typeTitle("Atlas"); pendingTitle.resolve()');
    await b.waitFor('[...document.querySelectorAll(".knowledge-title")].some(n => n.textContent === "Atlas saved")');
    assert.equal(await b.evaluate("document.querySelector('[data-knowledge-field=title]').value"), "Atlas");
    assert.equal(await b.evaluate("document.querySelector('[data-knowledge-detail]').hasAttribute('data-knowledge-dirty')"), true);
    assert.equal(await b.evaluate("window.feedback"), pageText("zh")("workbench.knowledge-detail.saved-with-draft"));
    await b.evaluate("toggleCard(); toggleCard(); document.querySelector('.knowledge-fields').requestSubmit()");
    await b.waitFor('[...document.querySelectorAll(".knowledge-title")].some(n => n.textContent === "Atlas")');
    assert.equal(await b.evaluate("document.querySelector('[data-knowledge-detail]').hasAttribute('data-knowledge-dirty')"), false);
  }
  assert.deepEqual(await b.evaluate("edits"), ["Atlas saved", "Atlas", "Atlas saved", "Atlas"]);
  assert.ok((await b.list()).cards.some(card => card.title === "Atlas"));
});

test("editing the brief keeps the original multiline title and issues only one save", { timeout: 90_000 }, async t => {
  const b = await openKnowledge(t); if (!b) return;
  const subject = (await b.list()).cards.find(card => card.title === "Atlas")!.subject;
  const title = "Atlas\n  Field notes\r\nJune";
  await b.web.post("/projects/" + b.projectId + "/api/knowledge/edit", { subject, title });
  await b.click("[data-knowledge-refresh]");
  await b.waitFor(`[...document.querySelectorAll('.knowledge-title')].some(n => n.textContent === ${JSON.stringify(title)})`);
  await b.evaluate(`(() => {
    [...document.querySelectorAll('.knowledge-title')].find(n => n.textContent === ${JSON.stringify(title)}).click();
    const original = molisWorkRequest;
    const hold = Promise.withResolvers();
    window.releaseSave = hold.resolve;
    window.edited = [];
    window.molisWorkRequest = Object.assign(async (path, init) => {
      if (path.endsWith("/knowledge/edit")) { edited.push(init.body); await hold.promise; }
      return original(path, init);
    }, original);
    const el = document.querySelector("[data-knowledge-field=brief]");
    el.value = "New brief";
    el.dispatchEvent(new Event("input", {bubbles:true}));
    const form = document.querySelector(".knowledge-fields");
    form.requestSubmit(); form.requestSubmit();
  })()`);
  const edits = await b.evaluate("edited");
  await b.evaluate("releaseSave()");
  await b.waitFor("[...document.querySelectorAll('.knowledge-brief')].some(n => n.textContent === 'New brief')");
  assert.deepEqual(edits, [{ subject, brief: "New brief" }]);
  const saved = (await b.list()).cards.find(card => card.subject.id === subject.id);
  assert.equal(saved?.title, title);
});

test("a failed batch stays selected for retry, a filter with no hits never claims the project is empty", { timeout: 90_000 }, async t => {
  const b = await openKnowledge(t); if (!b) return;
  await b.evaluate(`(() => {
    const original = molisWorkRequest;
    window.organizing = [];
    window.molisWorkRequest = Object.assign(async (path, init) => {
      if (path.endsWith("/knowledge/organize")) {
        organizing.push(init.body);
        if (organizing.length === 1) throw new Error("Fixture: organize failed");
      }
      return original(path, init);
    },original);
    [...document.querySelectorAll('.knowledge-title')].find(el => el.textContent === "Atlas").closest(".knowledge-row").querySelector("input").click();
  })()`);
  const organize = "[data-knowledge-batch-action=organize]";
  await b.click(organize);
  await b.waitFor("!document.querySelector('[data-knowledge-error]').hidden");
  assert.equal(await b.evaluate("document.querySelector('[data-knowledge-batch]').hidden"), false);
  await b.click(organize);
  await b.waitFor("organizing.length === 2 && document.querySelector('[data-knowledge-batch]').hidden");
  assert.equal(await b.evaluate("JSON.stringify(organizing[0]) === JSON.stringify(organizing[1])"), true);
  await b.evaluate(`(() => {const state = document.querySelector("[data-knowledge-filter=state]"); state.value = "failed"; state.dispatchEvent(new Event("change"));})()`);
  await b.waitFor("!!document.querySelector('[data-knowledge-list] .knowledge-empty') && document.querySelector('[data-knowledge-summary]').textContent !== globalThis.t.text('workbench.settings-page.listing-project-s-pieces')");
  assert.equal(await b.evaluate("document.querySelector('[data-knowledge-summary]').textContent === globalThis.t.text('workbench.settings-page.no-pieces-match-filter')"), true);
});

test("the local filter spans pages after refresh and the controls fit the view in all three languages", { timeout: 120_000 }, async t => {
  const b = await openKnowledge(t); if (!b) return;
  const next = "/projects/" + b.projectId + "/settings/knowledge";
  for (const [language, width] of [["zh", 1440], ["en", 1024], ["ja", 390]] as const) {
    await b.command("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: false }, b.sessionId);
    await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/locale?lang=" + language + "&next=" + encodeURIComponent(next) }, b.sessionId));
    await b.waitFor("[...document.querySelectorAll('.knowledge-title')].some(e => e.textContent === 'Boreal')");
    assert.ok(await b.evaluate("document.documentElement.lang.startsWith(" + JSON.stringify(language) + ")"));
    await b.evaluate(`(() => {
      const original = molisWorkRequest;
      window.pages = [];
      window.molisWorkRequest = Object.assign(async (path, init) => {
        if (path.includes("/knowledge/receipts?")) return {
          total: 7, receipts: Array.from({ length: 7 }, (_, i) => ({ actor_id: "reader-" + i, agent: null, audience: "user",
            at: "2026-12-01T08:30:00Z", via: "read", chars: i + 1 })) };
        if (!path.includes("/knowledge/overview")) return original(path, init);
        const url = new URL(path, location.href);
        const offset = Number(url.searchParams.get("offset"));
        url.searchParams.set("offset", "0");
        const page = await original(url.pathname + url.search, init);
        const card = page.cards.find(c => c.title === (offset ? "Boreal" : "Atlas"));
        pages.push(offset);
        return { ...page, cards: [{...card, state: "failed", suggestion: { title: "B".repeat(120) }}],
          total: 2, listing: false, recent: { total: 1, receipts: [{subject: card.subject, at: "2026-12-01T08:30:00Z",
            actor_id: "agent-name-".repeat(20), agent: null, audience: "agent", via: "read", chars: 25 }] } };
      }, original);
      const search = document.querySelector("[data-knowledge-filter=query]");
      search.value = "boreal";
      search.dispatchEvent(new Event("input", {bubbles:true}));
      document.querySelector("[data-knowledge-refresh]").click();
    })()`);
    await b.waitFor("pages.length >= 2 && document.querySelector('.knowledge-title')?.textContent === 'Boreal'");
    assert.deepEqual(await b.evaluate("pages.slice(-2)"), [0, 1]);
    assert.equal(await b.evaluate("getComputedStyle(document.querySelector('[data-knowledge-batch]')).display"), "none");
    await b.click(checked);
    await b.click(".knowledge-title");
    await b.waitFor("!!document.querySelector('[data-knowledge-adopt=title]')");
    await b.waitFor("document.querySelector('.knowledge-detail-receipts')?.textContent.includes('reader-4')");
    assert.deepEqual(await b.evaluate(`(() => {
      const text = document.querySelector(".knowledge-detail-receipts").textContent;
      return [
        text.includes(globalThis.t.text("workbench.knowledge-detail.read-count-count-lately", { count: 7 })),
        text.includes(globalThis.t.text("workbench.settings-parts.only-latest-count-listed", { count: 5 })),
        text.includes("reader-5"), document.querySelector("[data-knowledge-organize-all]").getClientRects().length > 0,
      ];
    })()`), [true, true, false, true]);
    const details = await b.evaluate(`(() => {
      const root = document.querySelector(".knowledge-settings");
      const elements = [root, ...root.querySelectorAll(".knowledge-detail,.knowledge-receipt,.knowledge-batch,.knowledge-suggestion,.knowledge-suggestion button,.knowledge-toolbar,[data-knowledge-organize-all]")];
      return { lang: document.documentElement.lang, width: innerWidth, summary: root.querySelector(".knowledge-summary").textContent,
        adopt: root.querySelector(".knowledge-suggestion button").textContent, overflow: elements.filter(el=>el.scrollWidth > el.clientWidth + 1).map(el=>[el.className, el.scrollWidth, el.clientWidth]) };
    })()`) as { width: number; overflow: unknown[] };
    t.diagnostic(JSON.stringify(details));
    assert.equal(details.width, width);
    assert.deepEqual(details.overflow, []);
  }
});

test("a failed state change leaves no old controls or loading message and refresh retries the filter", { timeout: 90_000 }, async t => {
  const b = await openKnowledge(t); if (!b) return;
  await b.evaluate(`(() => {
    const original = molisWorkRequest;
    window.states = [];
    window.molisWorkRequest = Object.assign(async (path, init) => {
      if (path.includes("/knowledge/overview")) {
        states.push(new URL(path,location.href).searchParams.get("state"));
        if (states.length === 1) throw new Error("Fixture: no listing");
      }
      return original(path,init);
    }, original);
    document.querySelector("[data-knowledge-select-all]").click();
    const state = document.querySelector("[data-knowledge-filter=state]");
    state.value = "failed"; state.dispatchEvent(new Event("change"));
  })()`);
  await b.waitFor("!document.querySelector('[data-knowledge-error]').hidden");
  assert.deepEqual(await b.evaluate(`[
    document.querySelector("[data-knowledge-batch]").hidden, document.querySelectorAll(".knowledge-title").length,
    document.querySelector("[data-knowledge-summary]").textContent, document.querySelector("[data-knowledge-list]").textContent,
  ]`), [true, 0, "", ""]);
  await b.click("[data-knowledge-refresh]");
  await b.waitFor("states.length >= 2 && document.querySelector('[data-knowledge-error]').hidden");
  assert.deepEqual(await b.evaluate("states.slice(0, 2)"), ["failed", "failed"]);
});
