import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { PullSend } from "../plugins/native/git/dist/schemas.js";
import { mountGitClientHarness, waitUntil } from "./fixtures/git-client.js";

const workspace = { workspace_id: "repo", name: "Shop" }, at = "2026-12-23T00:00:00Z";
const pending: PullSend = {
  id: "a".repeat(40), kind: "create", number: null, state: "unknown", target: "topic", problem: null,
  place_url: "https://example.invalid/shop/pulls", attempted_at: at, result: null,
};
const sent: PullSend = { ...pending, state: "sent", result: { number: 18, url: "https://example.invalid/shop/pull/18" } };
const waiting: PullSend = { ...pending, state: "waiting", problem: "not-sent" };
const createPath = "POST /git/pulls/sends", checkPath = "POST /git/pulls/sends/check";
const titleText = "Pickup • 定时自取", bodyText = "Opening hours\n\nkeep  these words";

async function frame(t: TestContext, options: { prior?: boolean; hold?: string; decline?: boolean; check?: () => PullSend } = {}) {
  const cards: string[] = [];
  const p = mountGitClientHarness(t, (path, method) => {
    if (path === "/git/state") return { workspace, view: { phase: "ready", counts: { conflicts: 0, staged: 0, changes: 0 } }, items: [], next_cursor: null, handed: [] };
    if (path === "/git/summary") return { workspace, summary: { head_commit: "a".repeat(40), revision: "v", branch: "topic", branches: ["main", "topic"], main_branch: "main",
      merging: false, staged: [], conflicted: [], upstream: "origin/topic", ahead: 0, behind: 0, remotes: [{ name: "origin" }] } };
    if (path === "/git/operations") return { workspace, items: [], next_cursor: null };
    if (path === "/git/pulls") return { state: "ready", repository: { owner: "corner", name: "shop" }, viewer: "linwan", open: [], open_total: 0, merged: [], read_at: at };
    if (path === "/git/pulls/sends") return method === "GET" ? { sends: options.prior ? [pending] : [], now: at } : { send: { ...pending, state: "waiting", attempted_at: null } };
    if (path === "/git/pulls/sends/check") return { send: options.check?.() ?? sent };
    assert.fail(path);
  }, { sendCard: async (_place, target) => { cards.push(target.request_id); return { status: options.decline ? "declined" : "decided" }; } });
  p.setVisible(true);
  await waitUntil(() => !p.q("[data-git-refresh]").disabled && p.count("GET /git/pulls") === 1, "repository ready");
  await setImmediate();
  const open = p.q("[data-git-pr-open]"), create = p.q("[data-git-pr-create]"), check = p.q("[data-git-pr-next]");
  if (options.hold) p.blocked.add(options.hold);
  open.click();
  await setImmediate();
  const title = p.q("[data-git-pr-title]"), body = p.q("[data-git-pr-body]");
  const type = (field: typeof title, value: string) => {
    assert.ok(field.checkVisibility() && !field.disabled && !field.readOnly);
    field.value = value;
    field.dispatchEvent({ type: "input" });
  };
  const draft = () => { type(title, titleText); type(body, bodyText); };
  const expectWords = () => { assert.equal(title.value, titleText); assert.equal(body.value, bodyText); };
  const submit = () => {
    assert.ok(create.checkVisibility() && !create.disabled);
    create.click();
    create.click();
  };
  return { p, open, check, create, title, body, type, draft, expectWords, cards, submit };
}

for (const when of ["before", "while"]) test("Checking a previous creation preserves words typed " + when + " checking", async t => {
  const { p, open, check, draft, expectWords, cards } = await frame(t, { prior: true });
  assert.equal(check.checkVisibility(), true);
  p.blocked.add(checkPath);
  if (when === "before") draft();
  check.click();
  await waitUntil(() => p.pending.has(checkPath), "check pending");
  if (when === "while") draft();
  p.pending.get(checkPath)![0]!.resolve({ send: sent });
  await waitUntil(() => p.q("[data-git-good]").checkVisibility(), "confirmed");
  expectWords();
  open.click();
  await setImmediate();
  expectWords();
  assert.equal(p.count(createPath), 0);
  assert.deepEqual(cards, []);
  assert.deepEqual(p.bodies.get(checkPath), [{ id: pending.id }]);
});

for (const edit of ["none", "body", "title", "other-attempt"]) test("A confirmed creation can clear only its own draft, change = " + edit, async t => {
  let checked = 0;
  const { p, title, body, type, draft, submit, expectWords, check, create, cards } = await frame(t, { check: () =>
    ++checked === 1 ? pending : edit === "other-attempt" ? { ...sent, attempted_at: "2026-12-23T00:10:00Z" } : sent });
  draft();
  submit();
  await waitUntil(() => check.checkVisibility(), "unconfirmed");
  assert.deepEqual(p.bodies.get(createPath), [{ workspace_id: "repo", what: { kind: "create", title: titleText, body: bodyText, base: "main", draft: false } }]);
  if (edit === "body") { type(body, "next"); type(body, bodyText); }
  if (edit === "title") { type(title, "next"); type(title, titleText); }
  const held = create.disabled;
  check.click();
  await waitUntil(() => p.q("[data-git-good]").checkVisibility(), "confirmed");
  if (edit === "none") { assert.equal(title.value, ""); assert.equal(body.value, ""); } else expectWords();
  assert.equal(held, true);
  assert.deepEqual(cards, [pending.id]);
  assert.deepEqual(p.bodies.get(checkPath), [{ id: pending.id }, { id: pending.id }]);
});

test("Checking failed after a decision. The next press checks only that request until a definite refusal", async t => {
  let checked = 0;
  const { p, create, check, submit, draft, expectWords, cards } = await frame(t, { check: () => {
    checked++;
    if (checked === 1) throw new Error("simulated receipt loss");
    return checked === 2 ? waiting : sent;
  } });
  draft();
  submit();
  await waitUntil(() => check.checkVisibility(), "can check");
  assert.equal(create.disabled, true);
  create.click();
  check.click();
  await waitUntil(() => !create.disabled, "confirmed that it did not go out");
  expectWords();
  assert.deepEqual(cards, [pending.id]);
  assert.equal(p.count(createPath), 1);
  assert.deepEqual(p.bodies.get(checkPath), [{ id: pending.id }, { id: pending.id }]);
  submit();
  await waitUntil(() => p.q("[data-git-good]").checkVisibility(), "new request confirmed");
  assert.equal(p.count(createPath), 2);
  assert.deepEqual(cards, [pending.id, pending.id]);
  assert.equal(p.q("[data-git-pr-body]").value, "");
});

test("After declining the card the same draft can still be submitted", async t => {
  const { p, create, submit, draft, expectWords, cards } = await frame(t, { decline: true });
  draft();
  submit();
  await setImmediate();
  assert.equal(create.disabled, false);
  expectWords();
  assert.deepEqual(cards, [pending.id]);
  assert.equal(p.count(checkPath), 0);
});

for (const hold of ["GET /git/pulls", "GET /git/pulls/sends"]) test("Returning resumes the interrupted form check at " + hold, async t => {
  const { p, create, draft, expectWords, cards } = await frame(t, { hold });
  assert.ok(p.pending.has(hold));
  draft();
  const reads = p.count(hold);
  p.setVisible(false);
  p.blocked.delete(hold);
  p.setVisible(true);
  await waitUntil(() => !p.q("[data-git-refresh]").disabled && p.count("GET /git/summary") === 2, "returned");
  await setImmediate();
  assert.ok(p.aborted.includes(hold));
  assert.equal(p.count(hold), reads + 1);
  assert.equal(create.disabled, false);
  expectWords();
  assert.deepEqual(cards, []);
  assert.ok(p.requests.every(key => key.startsWith("GET ")));
});

test("Closing the form during a check and starting over with the same words keeps the new draft", async t => {
  const { p, open, check, draft, expectWords, cards } = await frame(t, { prior: true });
  p.blocked.add(checkPath);
  draft();
  check.click();
  await waitUntil(() => p.pending.has(checkPath), "checking the previous request");
  p.q("[data-git-close]").click();
  open.click();
  await setImmediate();
  draft();
  p.pending.get(checkPath)![0]!.resolve({ send: sent });
  await setImmediate();
  expectWords();
  assert.ok(check.checkVisibility());
  assert.deepEqual(cards, []);
  assert.equal(p.count(createPath), 0);
});

test("Returning to an unknown result does not create, send or check it again", async t => {
  const { p, create, check, draft, submit, expectWords, cards } = await frame(t, { check: () => pending });
  draft();
  submit();
  await waitUntil(() => check.checkVisibility(), "unconfirmed");
  p.setVisible(false);
  p.setVisible(true);
  await waitUntil(() => !p.q("[data-git-refresh]").disabled && p.count("GET /git/summary") === 2, "returned to an unresolved creation");
  await setImmediate();
  assert.ok(check.checkVisibility());
  assert.ok(create.disabled);
  expectWords();
  assert.deepEqual(cards, [pending.id]);
  assert.equal(p.count(createPath), 1);
  assert.equal(p.count(checkPath), 1);
});

test("A decision with a missing receipt cannot erase the form on a later successful check", async t => {
  let checked = false;
  const { p, check, draft, submit, expectWords, cards } = await frame(t, { check: () => {
    if (checked) return sent;
    checked = true;
    throw new Error("no attempt timestamp was read");
  } });
  draft();
  submit();
  await waitUntil(() => check.checkVisibility(), "can check again");
  check.click();
  await waitUntil(() => p.q("[data-git-good]").checkVisibility(), "confirmed on a later check");
  expectWords();
  assert.deepEqual(cards, [pending.id]);
  assert.deepEqual(p.bodies.get(checkPath), [{ id: pending.id }, { id: pending.id }]);
});
