// A link the model writes is compared with the ones the conversation was given: a slip in copying is handed back once, before anyone is
// asked and before anything is saved.
import assert from "node:assert/strict";
import test from "node:test";
import { SourceLinks } from "@molis-ai/molis-work-service-agent-host/testing";
import { NOTES_READ, NOTES_WRITE, refOf, reply, suggestRound, suggestTools } from "./fixtures/agent-suggest-round.js";

const PAGE = "https://news.example.com/2026/12/20/chips-supply";
const given = (...texts: string[]) => { const links = new SourceLinks(); for (const text of texts) links.give(text); return links; };

test("an address one slip away from a given one is named with it, once", () => {
  const links = given(JSON.stringify({ items: [{ url: PAGE }, { url: "https://news.example.com/2026/11/02/other" }] }));
  const draft = { markdown: `# Chips\n\nPrices rose ([source](${PAGE.replace("/20/", "/21/")})).\n\n[kept](${PAGE}).` };
  assert.deepEqual(links.slips(draft), [{ written: PAGE.replace("/20/", "/21/"), read: PAGE }]);
  assert.deepEqual(links.slips(draft), [], "sent again, it is meant");
  assert.deepEqual(links.slips({ body: { content: [{ marks: [{ attrs: { href: PAGE.replace("chips", "chip") } }] }] } }), [{ written: PAGE.replace("chips", "chip"), read: PAGE }], "in a body's own structure too");
});

test("a month's end written as the next day is still a slip, and the nearest given address is the one named", () => {
  const links = given("https://a.example/2026/11/30/post https://a.example/2026/12/03/post");
  assert.deepEqual(links.slips("https://a.example/2026/12/01/post"), [{ written: "https://a.example/2026/12/01/post", read: "https://a.example/2026/12/03/post" }]);
  assert.deepEqual(given("https://a.example/2026/11/30/post").slips("https://a.example/2026/12/01/post"), [{ written: "https://a.example/2026/12/01/post", read: "https://a.example/2026/11/30/post" }]);
});

test("one address spelled another way, a page it leads to, and an address of the model's own are left alone", () => {
  const links = given(`Read <${PAGE}>, "https://a.example/en" and https://shop.example/list?a=1&amp;b=2.`);
  for (const own of [`${PAGE}/`, `${PAGE}#prices`, PAGE.replace("https", "http"), PAGE.replace("news.example", "NEWS.example"), `**${PAGE}**`, `见 ${PAGE}，后文`,
    "https://a.example", "https://a.example/en/p1", "https://a.example/en?p", "https://shop.example/list?a=1&b=2",
    "https://news.example.com/2026/12/20/an-entirely-different-story", "https://docs.example.org/guide", "no address here"]) assert.deepEqual(links.slips({ text: own }), [], own);
  assert.deepEqual(new SourceLinks().slips({ text: PAGE }), [], "a conversation given none compares with none");
});

test("an address cut off by the edge of a page is not taken for a whole one", () => {
  const links = new SourceLinks();
  links.give(`see ${PAGE.slice(0, -2)}`, { end: true });
  links.give(`${PAGE.slice(-2)} and more`, { start: true });
  assert.deepEqual(links.slips(PAGE), []);
});

test("a write whose link slipped is handed back before the person is asked, and the corrected one is saved", { timeout: 60_000 }, async t => {
  const round = await suggestRound(t);
  try {
    round.setAvailable([NOTES_WRITE, NOTES_READ]);
    round.setAnswer({ items: [{ title: "Chips", url: PAGE }] });
    const write = (text: string) => reply("change-capability", { ...refOf(NOTES_WRITE), input: { text } });
    const slipped = PAGE.replace("/20/", "/21/");
    let told = "", asked = -1;
    round.turns.push(() => reply("read-capability", { ...refOf(NOTES_READ), input: { text: "sources" } }),
      () => write(`Prices rose ([source](${slipped})).`),
      body => { told = JSON.stringify(body.messages.at(-1)); asked = round.queue.list("project", "pending").length; return write(`Prices rose ([source](${PAGE})).`); });
    const handle = await round.startGateway("Write it up", "operate", []);
    const review = await round.pending();
    assert.ok(told.includes(slipped) && told.includes(PAGE), told);
    assert.equal(asked, 0, "nobody was asked about the slipped one");
    assert.deepEqual(round.written, []);
    await round.approve(review);
    const run = await round.finished(handle.ref);
    assert.equal(run.phase, "completed", run.stop_reason);
    assert.deepEqual(round.written, [{ text: `Prices rose ([source](${PAGE})).` }]);
  } finally { await round.close(); }
});

test("a link meant as written goes ahead when sent again, also by a round's own action tool and against what the person sent", { timeout: 60_000 }, async t => {
  const round = await suggestRound(t);
  try {
    const other = "https://tracker.example/issues/4213", text = `Follow ${other}`;
    const turn = (body: Parameters<typeof suggestTools>[0]) => reply(suggestTools(body).write!.name, { text });
    let told = "";
    round.turns.push(turn, body => { told = JSON.stringify(body.messages.at(-1)); return turn(body); });
    const handle = await round.start("Note the issue after https://tracker.example/issues/4210", "operate", []);
    await round.approve(await round.pending());
    const run = await round.finished(handle.ref);
    assert.equal(run.phase, "completed", run.stop_reason);
    assert.ok(told.includes("https://tracker.example/issues/4210"), told);
    assert.deepEqual(round.written, [{ text }], "saved exactly as sent");
  } finally { await round.close(); }
});
