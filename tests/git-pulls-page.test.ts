import assert from "node:assert/strict";
import test from "node:test";
import { format, installTextForTest, say, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { checkOf } from "../plugins/native/git/src/changes.js";
import type { PullDetail, PullMessage, PullSummary, PullTalk } from "../plugins/native/git/src/schemas.js";
import { pagePack, pageText, withPageText } from "./fixtures/page-text.js";

// The page's modules read the page's own words once, as they load.
Object.assign(globalThis, { t: uiText, say, format });
const { sectionHtml } = await import("../plugins/native/git/src/browser/pulls-view.js"), { NO_REVIEW } = await import("../plugins/native/git/src/browser/pull-writes-view.js");
type State = Parameters<typeof sectionHtml>[0];

const HEAD = "c".repeat(40);
const summary = (more: Partial<PullSummary> = {}): PullSummary => ({ id: "PR_18", number: 18, title: "Pickup <b>window</b>", url: "https://github.com/corner/shop/pull/18", state: "open", draft: false, updated_at: "2026-12-23T01:00:00Z", merged_at: null, author: "linwan", mine: true,
  head: "pickup", head_sha: HEAD, base: "main", from_fork: false, mergeable: "mergeable", merge_state: "blocked", review: "none", review_requested: false, reviewed_sha: null, open_threads: 1, checks: { total: 3, passed: 1, failed: 1, running: 0, skipped: 1 }, checks_unreadable: false, here: true, can_merge: false, standing: { turn: "you", state: "failed" }, ...more });
const row = (id: string, name: string, state: "passed" | "failed" | "running" | "skipped") => ({ id, kind: "run" as const, name, state, required: true, seconds: 72, url: "https://github.com/corner/shop/actions/runs/1", note: null, job_id: 9001 });
const detail = (more: Partial<PullDetail> = {}): PullDetail => ({ ...summary(), viewer: "linwan", body: "", hidden: [], head_repository: "corner/shop", labels: ["pickup"], additions: 3, deletions: 2, files_total: 1, files: [{ path: "src/order.ts", change: "modified", additions: 3, deletions: 2 }], rules: [],
  reviewers: [{ name: "lixiang", state: "requested", current: true }], commits_total: 1, commits: [{ sha: HEAD, title: "one", at: "2026-12-23T00:00:00Z", signature: "none" }], check_rows: [row("k1", "phone", "failed"), row("k2", "types", "passed"), row("k3", "nightly", "skipped")], checks_total: 3, deployments: [], merge_methods: ["squash", "merge"], read_at: "2026-12-23T01:00:00Z", ...more });
const message = (more: Partial<PullMessage> = {}): PullMessage => ({ id: "c1", body: "Closed by then.", hidden: [], url: null, at: "2026-12-23T00:00:00Z", author: "lixiang", bot: false, mine: false, edited_at: null, edited_by: null, outside: false, note: null, ...more });
const thread = (more: Partial<PullTalk["threads"][number]> = {}): PullTalk["threads"][number] => ({ id: "t1", comment_id: 77, can_reply: true, can_resolve: true, path: "src/order.ts", line: 8, original_line: 8, start_line: null, side: "after", resolved: false, outdated: false, hunk: "@@ -1,40 +1,41 @@\n a\n-b\n+c\n d", comments: [message()], comments_total: 1, ...more });
const talk = (more: Partial<PullTalk> = {}): PullTalk => ({ head_sha: HEAD, read_at: null, threads: [thread()], comments: [], reviews: [], more: false, cut: false, ...more });
const state = (more: Partial<State> = {}): State => ({ answer: { state: "ready", repository: { owner: "corner", name: "shop" }, viewer: "linwan", open: [summary()], open_total: 1, merged: [], read_at: "2026-12-23T01:00:00Z" }, failed: false, reading: false, connecting: false, rest: false, open: 18, detail: detail(), talk: talk(), detailFailed: false, talkFailed: false,
  items: new Set(), files: new Set(), patches: new Map(), checks: new Map(), more: new Set(), card: null, sends: [], checking: null, handling: new Map(), trouble: null, posted: null, clock: 0, behind: false, review: NO_REVIEW, method: null, fixes: null, starting: null, startingWith: null, fixTrouble: null, messages: new Map(), waits: null, switchable: true, ...more });
const drawn = (more: Partial<State> = {}) => withPageText("zh", ["git"], () => sectionHtml(state(more)));
const words = (html: string) => html.replace(/<[^>]+>/gu, " ").replace(/\s+/gu, " ");

test("the title of an open pull request counts exactly what is listed before its merge", () => {
  const html = drawn();
  assert.match(words(html), /合并前还剩 3 项待处理.*1 项检查未通过 phone.*1 条未处理讨论 lixiang.*lixiang 还没有批准.*1 项检查已通过.*提交.*pickup/u);
  assert.ok(words(html).includes(pageText("zh", "git")("git.pulls.unsigned", { count: 1 })));
  // GitHub holds it back and nothing listed says why.
  const held = drawn({ detail: detail({ check_rows: [row("k2", "types", "passed")], checks: { total: 1, passed: 1, failed: 0, running: 0, skipped: 0 }, reviewers: [], standing: { turn: "wait", state: "waiting" } }), talk: talk({ threads: [] }) });
  assert.match(words(held), /合并前还剩 1 项待处理.*GitHub 暂不允许合并/u);
  // Counted before the discussion is read as well, from what GitHub said with the pull request.
  assert.match(words(drawn({ talk: null })), /合并前还剩 3 项待处理.*1 条未处理讨论 正在加载讨论/u);
  const unreadable = drawn({ detail: detail({ check_rows: [], checks: null, checks_unreadable: true, reviewers: [] }), talk: talk({ threads: [] }) });
  const text = pageText("zh", "git");
  assert.ok(words(unreadable).includes(`${text("git.pulls.checks-unreadable")} ${text("git.pulls.checks-unreadable-help")}`), "unreadable checks are distinct from a run without checks");
});

test("a signature summary covers exactly the commits received, even for a partial or empty page", () => {
  const signed = { ...detail().commits[0]!, signature: "verified" as const };
  for (const locale of ["zh", "en", "ja"] as const) withPageText(locale, ["git"], () => {
    const render = (commits: PullDetail["commits"]) => sectionHtml(state({ detail: detail({ commits, commits_total: 125 }) }));
    for (const count of [0, 1, 2]) {
      const html = render(Array.from({ length: count }, () => signed));
      assert.equal(html.includes(uiText.text("git.pulls.signed", { count })), count > 0);
      assert.ok(!html.includes(uiText.text("git.pulls.signed", { count: 125 })));
    }
    const mixed = render([signed, ...detail().commits]);
    assert.ok(mixed.includes(uiText.text("git.pulls.unsigned", { count: 1 })));
    assert.ok(!mixed.includes(uiText.text("git.pulls.signed", { count: 2 })));
  });
});

test("a pull request that can be merged is said to be ready only by what was read", () => {
  const clean: Partial<PullDetail> = { reviewers: [], merge_state: "clean", can_merge: true, open_threads: 0, standing: { turn: "you", state: "ready" } }, passed: Partial<PullDetail> = { check_rows: [row("k2", "types", "passed")], checks: { total: 1, passed: 1, failed: 0, running: 0, skipped: 0 } };
  const said = (more: Partial<PullDetail>, rest: Partial<State> = {}) => words(drawn({ detail: detail({ ...clean, ...passed, ...more }), talk: talk({ threads: [] }), ...rest }));
  const text = pageText("zh", "git"), ready = text("git.pulls.ready", { base: "main" }), unchecked = text("git.pulls.ready-unchecked", { base: "main" });
  assert.ok(said({}).includes(ready));
  for (const unknown of [{ check_rows: [], checks: null }, { check_rows: [], checks: null, checks_unreadable: true }]) {
    assert.ok(said(unknown).includes(unchecked));
    assert.ok(!said(unknown).includes(ready));
  }
  for (const unread of [{ talk: null }, { talk: null, talkFailed: true }, { talkFailed: true }, { failed: true }, { detailFailed: true },
    { talk: talk({ threads: [], cut: true, more: true }) }, { talk: talk({ threads: [], head_sha: "a".repeat(40) }) }]) {
    const html = said({}, unread);
    for (const claim of [ready, unchecked, text("git.pulls.nothing-left")]) assert.ok(!html.includes(claim));
    if (unread.talkFailed) {
      assert.ok(html.includes(text("git.pulls.talk-failed")) && html.includes(text("git.pulls.try-again")));
      assert.ok(!html.includes(text("git.pulls.nobody-said")));
    }
  }
  // A review nobody requires is told, and does not stand before the merge.
  const optional = said({ reviewers: [{ name: "lixiang", state: "requested", current: true }] });
  assert.ok(optional.includes(ready));
  assert.match(optional, /lixiang 还没有批准/u);
  assert.doesNotMatch(optional, /合并前还剩/u);
  const objected = { reviewers: [{ name: "lixiang", state: "changes_requested", current: true }] };
  assert.ok(said(objected).includes(ready));
  assert.match(said(objected), /lixiang 要求修改/u);
  assert.match(said({ ...objected, review: "changes_requested" }), /合并前还剩 1 项待处理.*lixiang 要求修改/u);
  // GitHub counts all the checks and lists a hundred.
  const partial = said({ checks: { total: 130, passed: 128, failed: 2, running: 0, skipped: 0 } }, { items: new Set(["checks"]) });
  assert.match(partial, /2 项检查未通过/u);
  assert.ok(partial.includes(text("git.pulls.more-checks", { count: 2 })));
});

test("under a comment that begins with /molis stands what became of it, while the person lets their own be gone by", () => {
  const taker = { plugin_id: "coder", title: "Coder", problem: null, here: true }, local = { head: HEAD, upstream: HEAD, behind: false, merging: false, remote: "origin" }, on = { on: true, since: "2026-12-23T00:00:00Z", taken: [] as { id: string; refused: string | null }[] };
  const own = (more: Partial<PullMessage> = {}) => ({ ...message({ id: "n1", mine: true, author: "linwan", body: "/molis Shorter title", note: "own", at: "2026-12-23T02:00:00Z", ...more }), handled: false });
  const page = (comment: ReturnType<typeof own>, notes: Partial<typeof on> = {}, more: Partial<State> = {}, fixes: object[] = []) => {
    const html = drawn({ items: new Set(["talk"]), detail: detail({ here: true }), talk: talk({ threads: [], comments: [comment] }), fixes: { takers: [taker], local, fixes, notes: { ...on, ...notes } } as never, ...more });
    return [/data-pull-note="n1">([^<]*)</u.exec(html)?.[1] ?? null, html.includes('data-value="note:n1"')] as const;
  };
  assert.deepEqual(page(own()), ["检测到后将自动开始处理。", false]);
  assert.deepEqual(page(own({ at: "2026-12-22T00:00:00Z" })), ["发表于启用自动执行之前，不会自动运行。", true]);
  assert.deepEqual(page(own(), { taken: [{ id: "n1", refused: "要修的文件在 pickup 分支上，先切过去才能修。" }] }), ["未执行：要修的文件在 pickup 分支上，先切过去才能修。", true]);
  assert.deepEqual(page(own(), { taken: [{ id: "n1", refused: null }] }), ["未自动开始。需要处理时，可选择「去修复」。", true], "this computer stopped right as it was to begin");
  assert.deepEqual(page(own(), { on: false }), [null, true], "off, the person can still have it done by a press");
  for (const [note, said] of [["stranger", /非你本人发表/u], ["edited", /发表后被编辑过/u], ["folded", /已被折叠隐藏/u], ["unseen", /不可见的隐藏内容/u], ["empty", /未填写具体要求/u]] as const) {
    const [words, button] = page(own({ note, mine: note !== "stranger" }));
    assert.match(words!, said);
    assert.equal(button, false, note);
    assert.deepEqual(page(own({ note }), { on: false }), [null, false], "nothing is said of anybody's while it is off");
  }
  assert.deepEqual(page(own(), {}, { detail: detail({ here: true, mine: false }) }), [null, false], "somebody else's pull request");
  // Begun, it is told as any other fix, with the way to commit it.
  const fix = { id: "f1", kind: "note", target: "n1", head_sha: HEAD, executor: "Coder", state: "succeeded", doing: null, files: ["src/a.ts"], mixed: [], beside: [], left: ["src/a.ts"], commit: null, open: null };
  const html = drawn({ items: new Set(["talk"]), detail: detail({ here: true }), talk: talk({ threads: [thread({ comments: [message(), own()] })] }), fixes: { takers: [taker], local, fixes: [fix], notes: { ...on, taken: [{ id: "n1", refused: null }] } } as never });
  assert.match(words(html), /Shorter title.*Coder 修改了 1 个文件/u);
  assert.match(html, /data-fix-message="f1"[^>]*>按 PR 评论修改 a\.ts</u);
  assert.equal(html.split('data-fix-message="f1"').length, 2, "in one place only");
});

test("what others wrote and named reaches the page as text", () => {
  const evil = "<script>run()</script><img src=x onerror=run()>";
  const content: Partial<State> = { more: new Set(["c1"]), detail: detail({ labels: [evil], title: evil, head: evil, body: `${evil} [x](javascript:run())`, files: [{ path: evil, change: "modified", additions: 0, deletions: 0 }], commits: [{ sha: HEAD, title: evil, at: "2026-12-23T00:00:00Z", signature: "none" }], check_rows: [{ ...row("k1", evil, "failed"), url: "javascript:run()" }] }),
    answer: { state: "ready", repository: { owner: "corner", name: "shop" }, viewer: "linwan", open: [summary({ title: evil, head: evil })], open_total: 1, merged: [], read_at: "2026-12-23T01:00:00Z" },
    talk: talk({ threads: [thread({ comments: [message({ author: evil, body: evil, outside: true, hidden: [{ kind: "comment", text: evil }] })] })] }) };
  const html = drawn({ ...content, items: new Set(["about", "checks"]) }) + drawn({ ...content, items: new Set(["files"]) });
  assert.doesNotMatch(html, /<script|<img|onerror=run\(\)>(?!&)|href="javascript/iu);
  assert.match(html, /<pre translate="no">&lt;script&gt;/u, "asked for, the hidden text is shown as written");
});

test("a failed check says why it failed, and a warning only when there is nothing else", () => {
  const check = { id: "k1", name: "phone", state: "failed" as const, title: null, summary: null, text: null, url: null, failed_steps: ["Run tests"], places: [{ path: ".github", line: 1, level: "warning", title: null, message: "Node is deprecated" }, { path: "a.spec.ts", line: 31, level: "failure", title: null, message: "too tall" }], places_total: 2 };
  const said = (value: State["checks"] extends Map<string, infer V> ? V : never) => words(drawn({ items: new Set(["checks"]), checks: new Map([["k1", value]]) }));
  assert.match(said(check), /失败步骤：Run tests\s+a\.spec\.ts:31 too tall/u);
  assert.doesNotMatch(said(check), /deprecated/u);
  assert.match(said({ ...check, failed_steps: [], places: [check.places[0]!] }), /Node is deprecated/u);
  assert.match(said("failed"), /无法加载失败详情。 重试/u);
  assert.match(said({ ...check, failed_steps: [], places: [] }), /未提供失败摘要/u);
});

test("a thread shows its last lines although GitHub cuts the hunk short of what its header counts", () => {
  const html = drawn({ items: new Set(["talk"]) });
  assert.deepEqual([...html.matchAll(/<div data-kind="(\w+)"><span>(\d+)<\/span><code>(.*?)<\/code>/gu)].map(match => match.slice(1)), [["delete", "2", "b"], ["insert", "2", "c"], ["equal", "3", "d"]]);
  // Under its line in the file it does not say the place again.
  assert.match(drawn({ items: new Set(["talk"]), talk: talk({ threads: [thread({ hunk: "" })] }) }), /order\.ts:8/u);
});

test("why nothing is listed is one line, and an empty repository is not a failure", () => {
  const repository = { owner: "corner", name: "shop" };
  const line = (answer: State["answer"], more: Partial<State> = {}) => words(drawn({ answer, open: null, detail: null, talk: null, ...more })).trim();
  assert.equal(line({ state: "none" }), "");
  assert.match(line({ state: "connect", repository }), /连接 GitHub 后，即可在此查看 PR、检查状态和评论。 连接 GitHub/u);
  assert.match(line({ state: "reconnect", repository, account: "linwan" }), /重新登录/u);
  const text = pageText("zh", "git");
  assert.ok(line({ state: "denied", repository, account: "linwan" }).includes(text("git.pulls.denied", { account: "linwan", repository: "corner/shop" })));
  assert.match(line({ state: "elsewhere", host: "gitlab.example.com", alias: false }), /gitlab\.example\.com/u);
  assert.match(line({ state: "elsewhere", host: "github-work", alias: true }), /SSH 别名 github-work/u);
  const empty = line({ state: "ready", repository, viewer: "linwan", open: [], open_total: 0, merged: [], read_at: "2026-12-23T01:00:00Z" });
  assert.ok(empty.includes(text("git.pulls.empty")));
  const failed = line(null, { failed: true });
  assert.ok(!failed.includes(text("git.pulls.empty")));
  assert.ok(failed.includes(text("git.pulls.failed")) && failed.includes(text("git.pulls.try-again")));
  const time = withPageText("zh", ["git"], () => format.date("2026-12-23T01:00:00Z", "time"));
  const stale = text("git.pulls.stale", { time }), cached = words(drawn({ failed: true }));
  assert.ok(cached.includes(stale) && cached.indexOf(stale) < cached.indexOf("Pickup") && cached.includes(text("git.pulls.try-again")));
});

const offers = (html: string) => [...html.matchAll(/data-pull-do="([\w-]+)" data-value="([^"]*)"[^>]*?( disabled)?>/gu)].map(([, name, value, off]) => [name, value, !off] as const);
const offered = (more: Partial<State>, ...names: string[]) => offers(drawn(more)).filter(([name]) => names.includes(name!));

test("refresh failures and partial results stay distinct from an empty list in every language", () => {
  for (const locale of ["zh", "en", "ja"] as const) withPageText(locale, ["git"], () => {
    const answer = state().answer;
    assert.ok(answer?.state === "ready");
    const render = (more: Partial<State>) => sectionHtml(state(more));
    for (const last of [null, { state: "none" } as const, { ...answer, open: [], open_total: 0 }]) {
      const html = render({ answer: last, failed: true, open: null, detail: null, talk: null });
      assert.ok(html.includes(uiText("git.pulls.failed")) && !html.includes(uiText("git.pulls.empty")));
      assert.ok(offers(html).some(([name, , enabled]) => name === "list" && enabled));
    }
    assert.ok(render({ answer: { ...answer, open_total: 12 } }).includes(uiText("git.pulls.unlisted", { count: 11 })));
    const partial = render({ items: new Set(["talk"]), talk: talk({ threads: [], cut: true, more: true }) });
    assert.ok(partial.includes(uiText("git.pulls.talk-more")) && !partial.includes(uiText("git.pulls.nobody-said")));
    const cached = render({ detailFailed: true });
    assert.ok(cached.includes("Pickup") && offers(cached).some(([name, , enabled]) => name === "again" && enabled));
    const discussion = render({ talkFailed: true, items: new Set(["talk"]) });
    assert.ok(discussion.includes("Closed by then.") && offers(discussion).some(([name, , enabled]) => name === "again" && enabled));
  });
});

test("what can be written stands where it goes, one at a time, and not where the last one is unknown", () => {
  const talking: Partial<State> = { items: new Set(["talk", "checks"]) };
  assert.deepEqual(offered(talking, "reply", "settle", "comment", "rerun"), [["rerun", "9001", true], ["comment", "", true], ["reply", "t1", true], ["settle", "t1", true]]);
  // While one is on its card, the others wait, and its own button is the card.
  const card = { ...talking, card: { place: "reply:t1", stage: "shown" as const } };
  assert.deepEqual(offered(card, "reply", "settle", "comment"), [["comment", "", false], ["settle", "t1", false]]);
  assert.match(drawn(card), /class="pr-card" data-pull-card/u);
  const send = { id: "s1", number: 18, kind: "reply" as const, target: "t1", problem: null, result: null, place_url: "https://github.com/corner/shop/pull/18", attempted_at: null };
  const lost = { ...talking, sends: [{ ...send, state: "unknown" as const }] };
  assert.deepEqual(offered(lost, "reply", "check-send"), [["check-send", "s1", true]], "nothing is sent again before it is known");
  const text = pageText("zh", "git");
  assert.ok(words(drawn(lost)).includes(text("git.sends.unknown")));
  // Looked for and not clear: where to look, and the person's own word for it.
  const unsure = { ...talking, sends: [{ ...send, state: "unknown" as const, problem: "unsure" as const }] };
  assert.deepEqual(offered(unsure, "reply", "check-send", "absent-send"), [["check-send", "s1", true], ["absent-send", "s1", true]]);
  assert.match(drawn(unsure), /href="https:\/\/github\.com\/corner\/shop\/pull\/18"[^>]*><span>前往 GitHub 查看/u);
  assert.match(words(drawn({ ...talking, sends: [{ ...send, state: "sending" as const }] })), /正在发送，等待 GitHub 响应… 核对状态/u);
  const soon = words(drawn({ ...talking, sends: [{ ...send, state: "unknown" as const, problem: "soon" as const }] }));
  assert.ok(soon.includes(text("git.sends.soon")) && soon.includes(text("git.sends.check")));
  const refused = { ...talking, sends: [{ ...send, state: "waiting" as const, problem: "not-sent" as const }] };
  assert.deepEqual(offered(refused, "reply", "check-send"), [["reply", "t1", true]]);
  assert.match(words(drawn(refused)), /未能发送，你的输入内容已保留/u);
  // Nothing was written to settle a thread, and a comment on a line is told of though its file is closed.
  assert.match(words(drawn({ ...talking, sends: [{ ...send, kind: "settle" as const, state: "waiting" as const, problem: "refused" as const }] })), /GitHub 拒绝了此请求，未做任何更改/u);
  const uncertain = words(drawn({ ...talking, sends: [{ ...send, kind: "line" as const, target: "src/order.ts:after:8", state: "unknown" as const }] }));
  assert.ok(uncertain.includes("order.ts:8") && uncertain.includes(text("git.sends.unknown")));
  // While its card is open under the line, the discussion makes no second place for it.
  assert.doesNotMatch(drawn({ ...talking, card: { place: "line:src/order.ts:after:8", stage: "shown" }, sends: [{ ...send, kind: "line" as const, target: "src/order.ts:after:8", state: "sending" as const }] }), /data-pull-card/u);
  // A plain comment has no such state on GitHub: it is noted here, said so, and can be taken back. One's own needs no settling.
  const said = (handled: boolean) => drawn({ ...talking, talk: talk({ comments: [{ ...message({ id: "c1" }), handled }, { ...message({ id: "c2", mine: true }), handled: false }] }) });
  assert.deepEqual([false, true].map(handled => offers(said(handled)).filter(([name]) => name === "handle")), [[["handle", "c1", true]], [["handle", "c1", true]]]);
  assert.match(words(said(true)), /仅记录在本机/u);
  assert.doesNotMatch(words(said(false)), /仅记录在本机/u);
  // A thread the account may not answer, and a pull request that is over, offer nothing.
  assert.deepEqual(offered({ ...talking, talk: talk({ threads: [thread({ can_reply: false, can_resolve: false })] }) }, "reply", "settle"), []);
  assert.deepEqual(offered({ ...talking, detail: detail({ state: "merged", standing: { turn: "done", state: "merged" } }) }, "comment", "merge"), []);
});

test("a merge is offered only when GitHub would take it, by the ways the repository allows", () => {
  const ready: Partial<PullDetail> = { check_rows: [], checks: null, reviewers: [], can_merge: true, open_threads: 0, standing: { turn: "you", state: "ready" } }, none = { talk: talk({ threads: [] }) };
  assert.deepEqual(offered({ ...none, detail: detail(ready) }, "merge"), [["merge", "squash", true]]);
  assert.deepEqual(offered({ ...none, detail: detail(ready), method: "merge" }, "merge"), [["merge", "merge", true]]);
  for (const more of [{ can_merge: false }, { draft: true }, { merge_methods: [] }, { mine: false }]) assert.deepEqual(offered({ ...none, detail: detail({ ...ready, ...more }) }, "merge"), [], JSON.stringify(more));
});

test("a review asked of the person goes out only with something in it", () => {
  const asked: Partial<State> = { items: new Set(["files"]), detail: detail({ mine: false, review_requested: true, standing: { turn: "you", state: "review" } }) }, note = { path: "src/order.ts", line: 4, side: "after" as const, text: "x", commit: HEAD }, can = (review: Partial<State["review"]>) => offered({ ...asked, review: { ...NO_REVIEW, ...review } }, "review").map(([, , on]) => on);
  assert.deepEqual([can({}), can({ verdict: "changes" }), can({ verdict: "approve" }), can({ summary: "Fine" }), can({ notes: [note] }), can({ jot: { ...note, text: "being written" } }), can({ jot: { ...note, text: " " } })], [[false], [false], [true], [true], [true], [true], [false]]);
  // A note about an earlier commit is told where the review ends, and holds it back until the person has looked.
  const old = { ...note, commit: "b".repeat(40), text: "Too tall" }, html = drawn({ ...asked, review: { ...NO_REVIEW, verdict: "approve", notes: [note, old] } });
  assert.match(words(html), /保存这些评论后有新的提交.*order\.ts:4 Too tall 定位到此行 移至总评 删除/u);
  assert.deepEqual(offers(html).filter(([name]) => name === "review").map(([, , on]) => on), [false]);
  // A line note can be started on another person's open pull request without a review request.
  const voluntary = { detail: detail({ mine: false, review_requested: false }), review: { ...NO_REVIEW, notes: [note] } };
  assert.deepEqual(offered(voluntary, "review"), [["review", "", true]]);
  assert.deepEqual(offered({ ...voluntary, detail: detail({ mine: false, state: "merged", standing: { turn: "done", state: "merged" } }) }, "review"), []);
});

test("what can be fixed is offered on one's own pull request where it can be done, and how it goes stands under it", () => {
  const taker = { plugin_id: "coder", title: "Coder", problem: null, here: true }, local = { head: HEAD, upstream: HEAD, behind: false, merging: false, remote: "origin" }, fixes = (more: Partial<NonNullable<State["fixes"]>> = {}) => ({ takers: [taker], local, fixes: [], notes: { on: false, since: null, taken: [] }, ...more });
  const open: Partial<State> = { items: new Set(["checks", "talk"]), detail: detail({ here: true }) }, starts = (more: Partial<State>) => offered({ ...open, ...more }, "fix").map(([, value, on]) => [value, on]);
  assert.deepEqual(starts({ fixes: fixes() }), [["check:phone", true], ["thread:t1", true]]);
  // Nobody who changes files is on, GitHub was not asked yet, or it is somebody else's: nothing of it is shown.
  for (const none of [{ fixes: null }, { fixes: fixes({ takers: [] }) }, { fixes: fixes(), detail: detail({ here: true, mine: false }) }]) assert.deepEqual(starts(none), []);
  assert.deepEqual(starts({ fixes: fixes(), starting: "check:phone" }), [["thread:t1", false]], "one at a time");
  for (const [more, said] of [[{ detail: detail({ here: false }) }, /请先切换到这个分支。 切换到此分支/u], [{ detail: detail({ here: true, rules: ["AGENTS.md"] }) }, /修改了项目规则文件/u], [{ detail: detail({ here: true, files_total: 140 }) }, /共改动 140 个文件，无法完整检查/u], [{ fixes: fixes({ local: { ...local, head: "x", behind: true } }) }, /请先拉取更新后再修复/u], [{ fixes: fixes({ takers: [{ ...taker, here: false }] }) }, /其他文件夹/u]] as [Partial<State>, RegExp][]) {
    assert.deepEqual(starts({ fixes: fixes(), ...more }), []);
    assert.match(words(drawn({ ...open, fixes: fixes(), ...more })), said);
  }
  const fix = { id: "f1", kind: "check" as const, target: "phone", head_sha: HEAD, executor: "Coder", state: "running" as const, doing: { kind: "change" as const, file: "src/<b>.ts" }, files: [], mixed: [], beside: [], left: [], commit: null, open: { surface: "coder", id: "s1" } };
  const going = drawn({ ...open, fixes: fixes({ fixes: [fix] }) });
  assert.match(going, /Coder 正在修复 · 修改 &lt;b&gt;\.ts/u);
  assert.deepEqual([starts({ fixes: fixes({ fixes: [fix] }) }), offers(going).filter(([name]) => name!.startsWith("fix-")).map(([name]) => name)], [[["thread:t1", true]], ["fix-stop", "fix-open"]]);
  const done = { ...fix, state: "succeeded" as const, doing: null, files: ["src/a.ts"], left: ["src/a.ts"] };
  const mixed = drawn({ ...open, fixes: fixes({ fixes: [{ ...done, mixed: ["src/a.ts"] }] }) });
  assert.match(words(mixed), /Coder 修改了 1 个文件.*a\.ts.*a\.ts 原先已有其他未提交的修改/u);
  assert.doesNotMatch(mixed, /fix-ship/u, "what is the person's own is not committed as the fix");
  // Done: one press more commits and pushes it, with a message that is the person's to change; then the platform's card takes that place.
  const ships = (more: Partial<State>, one: object = {}) => { const html = drawn({ ...open, fixes: fixes({ fixes: [{ ...done, ...one }] }), ...more }); return [offers(html).filter(([name]) => name === "fix-ship" || name === "fix-card").map(([name, , on]) => [name, on]), /data-fix-message="f1"[^>]*>([^<]*)</u.exec(html)?.[1] ?? null, html.includes("data-pull-card")]; };
  assert.deepEqual(ships({}), [[["fix-ship", true]], "修复检查「phone」", false]);
  assert.deepEqual(ships({ messages: new Map([["f1", "Wider <button>"]]) }), [[["fix-ship", true]], "Wider &lt;button&gt;", false]);
  assert.match(words(drawn({ ...open, fixes: fixes({ fixes: [{ ...done, beside: ["pnpm-lock.yaml"] }] }) })), /pnpm-lock\.yaml 也发生了变化，无法确认是否属于本次修复，不会一并提交/u);
  const away = { detail: detail({ here: false, head: "pickup" }) };
  assert.deepEqual(ships(away), [[], null, false], "what is not committed goes along to another branch, and is not pushed there");
  assert.match(words(drawn({ ...open, ...away, fixes: fixes({ fixes: [done] }) })), /这些改动属于 pickup 分支.*请先切换到这个分支再提交并推送/u);
  assert.deepEqual(ships({ waits: "other" }), [[["fix-ship", false]], "修复检查「phone」", false], "one review at a time");
  assert.deepEqual(ships({ waits: "f1" }), [[["fix-card", true]], null, false], "its own card was put away and still waits");
  assert.deepEqual(ships({ waits: "f1", card: { place: "ship:f1", stage: "shown" } }), [[], null, true]);
  assert.deepEqual(ships({}, { left: [], commit: { id: "c".repeat(40), pushed: true } }), [[], null, false]);
  const later: [{ left: string[]; commit?: { id: string; pushed: boolean } }, RegExp][] = [[{ left: [], commit: { id: "c".repeat(40), pushed: false } }, /已提交（cccccccc），还没有推送/u], [{ left: [], commit: { id: "c".repeat(40), pushed: true } }, /已提交并推送（cccccccc）/u]];
  const undone = words(drawn({ ...open, fixes: fixes({ fixes: [{ ...done, left: [] }] }) }));
  assert.ok(undone.includes(pageText("zh", "git")("git.fix.undone", { executor: "Coder" })));
  for (const [one, said] of later) {
    assert.match(words(drawn({ ...open, fixes: fixes({ fixes: [{ ...done, ...one }] }) })), said);
  }
  // A check is one of a commit: after a push, what was done about the last one is not told of this one, unless it is still to be committed.
  const before = { ...done, head_sha: "b".repeat(40) };
  assert.doesNotMatch(drawn({ ...open, fixes: fixes({ fixes: [{ ...before, left: [], commit: { id: "c".repeat(40), pushed: true } }] }) }), /已提交/u);
  assert.deepEqual(ships({}, before)[0], [["fix-ship", true]]);
  // Where its own place is not on show, the check running again or the thread closed, it stands in a line of its own.
  const again = { ...open, items: new Set(["fixes"]), detail: detail({ here: true, check_rows: [row("k1", "phone", "running")], checks: { total: 1, passed: 0, failed: 0, running: 1, skipped: 0 } }) };
  assert.match(words(drawn({ ...again, fixes: fixes({ fixes: [before] }) })), /1 项修复未提交 a\.ts .*Coder 修改了 1 个文件.*提交并推送/u);
  assert.doesNotMatch(drawn({ ...again, fixes: fixes({ fixes: [{ ...before, left: [] }] }) }), /修复未提交/u);
  assert.match(words(drawn({ ...again, talk: talk({ threads: [thread({ resolved: true })] }), fixes: fixes({ fixes: [{ ...done, kind: "thread" as const, target: "t1" }] }) })), /1 项修复未提交/u);
  // Jobs of two workflows can share a name: each is asked about, and told of, on its own.
  const twice = { ...open, detail: detail({ here: true, check_rows: [row("k1", "phone", "failed"), row("k4", "phone", "failed")], checks: { total: 2, passed: 0, failed: 2, running: 0, skipped: 0 } }) };
  assert.deepEqual(offered({ ...twice, fixes: fixes() }, "fix").map(([, value]) => value).slice(0, 2), ["check:phone", "check:phone\n#2"]);
  assert.equal(words(drawn({ ...twice, fixes: fixes({ fixes: [{ ...fix, target: "phone\n#2" }] }) })).match(/Coder 正在修复/gu)?.length, 1);
  // A check can be named exactly like another workflow's second occurrence.
  const check_rows = [...twice.detail.check_rows, row("k5", "phone\n#2", "failed")];
  const collision = { ...open, detail: detail({ here: true, check_rows, checks: { total: 3, passed: 0, failed: 3, running: 0, skipped: 0 } }) };
  const targets = offered({ ...collision, fixes: fixes() }, "fix").flatMap(([, value]) => value?.startsWith("check:") ? [value.slice(6)] : []);
  assert.deepEqual(targets.map(target => checkOf(check_rows, target)?.id), ["k1", "k4", "k5"]);
  const message = ships(collision, { target: targets[2] })[1];
  assert.equal(message, pageText("zh", "git")("git.fix.message-check", { name: check_rows[2]!.name }));
});

test("a local handled mark explains a failed save, and a second press waits for its answer", async () => {
  const { writing } = await import("../plugins/native/git/src/browser/pull-writes.js");
  const held = state({ items: new Set(["talk"]), talk: talk({ comments: [{ ...message(), handled: false }] }) });
  const requests: unknown[] = [], signal = new AbortController().signal;
  const page = { viewSignal: signal, lifetime: { signal, visible: true, assertCurrent() {} }, host: { request: async (_path: string, _method: string, body: unknown) => {
    requests.push(body);
    if (requests.length === 1) throw new Error("full");
  } } };
  const press = () => writing({ page, state: held, current: () => true, draw() {} } as unknown as Parameters<typeof writing>[0], "handle", "c1", false);
  press();
  assert.deepEqual(offered(held, "handle"), [["handle", "c1", false]]);
  press();
  await new Promise(resolve => setImmediate(resolve));
  const failed = pageText("zh", "git")("git.pulls.handle-failed");
  assert.ok(drawn(held).includes(failed));
  assert.equal(held.talk!.comments[0]!.handled, false);
  assert.deepEqual(requests, [{ comment_id: "c1", handled: true }]);
  press();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(held.talk!.comments[0]!.handled, true);
  assert.ok(!drawn(held).includes(failed));
  assert.deepEqual(offered(held, "handle"), [["handle", "c1", true]]);
});

test("what is answered about one pull request leaves the next one opened as it is", async () => {
  const { writing } = await import("../plugins/native/git/src/browser/pull-writes.js"), { fixing } = await import("../plugins/native/git/src/browser/pull-fixes.js");
  const draft = { ...NO_REVIEW, summary: "Two things", at: 1 }, sent = { id: "s1", kind: "review" as const, target: "", state: "unknown" as const, number: 18, problem: null, place_url: "", attempted_at: null, result: null };
  let answer = (_given: unknown) => {}, refuse = (_error: Error) => {};
  const edits: unknown[] = [], held = { workspace: "w", open: 18, detail: detail(), talk: null, card: null, sends: [sent] as unknown[], checking: null as string | null, trouble: null, review: { ...NO_REVIEW }, clock: 0, fixes: null, starting: null as string | null, fixTrouble: null };
  const signal = new AbortController().signal;
  const on = { page: { drafts: { edit: (...given: unknown[]) => edits.push(given) }, heard: {}, viewSignal: signal, lifetime: { visible: true, signal, assertCurrent() {} }, host: { request: () => new Promise((resolve, reject) => { answer = resolve; refuse = reject; }) } }, state: held, current: () => true, draw() {}, reveal() {}, again: async () => {} };
  const settled = () => new Promise(resolve => setTimeout(resolve));
  const goOn = () => Object.assign(held, { open: 21, detail: detail({ number: 21, mine: false }), sends: [], checking: null, review: draft, starting: "check:types" });
  writing(on as unknown as Parameters<typeof writing>[0], "check-send", "s1", false);
  goOn(); answer({ send: { ...sent, state: "sent" } }); await settled();
  assert.deepEqual([held.review, held.sends, edits], [draft, [], []], "the review being written there stays");
  Object.assign(held, { open: 18, detail: detail(), starting: null });
  fixing(on as unknown as Parameters<typeof fixing>[0], "fix", "check:phone", false);
  goOn(); refuse(new Error("busy")); await settled();
  assert.deepEqual([held.fixTrouble, held.starting], [null, "check:types"]);
});

test("a fix is committed and pushed on its own branch only, also where the page had not seen the folder go to another", async t => {
  t.after(installTextForTest({ locale: "zh", packs: [pagePack("workbench", "zh"), pagePack("git", "zh")] }));
  const { fixing } = await import("../plugins/native/git/src/browser/pull-fixes.js");
  const fix = { id: "f1", kind: "check", target: "phone", files: ["a.ts"], left: ["a.ts"], mixed: [] }, press = async (branch: string | null) => {
    const asked: unknown[] = [], state = { workspace: "w", open: 21, detail: detail({ here: true, head: "pickup" }), card: null, waits: null, fixTrouble: null, messages: new Map(), fixes: { local: { remote: "origin" }, fixes: [fix] }, asking: { now: null }, cardElement: { now: null } };
    const page = { busy: false, inPlace: null, generation: 1, summary: { branch: "pickup" as string | null }, hooks: { loadSource: async () => { page.summary = { branch }; return true; }, prepare: async (what: unknown) => { asked.push(what); } } };
    assert.equal(fixing({ page, state, current: () => true, draw() {}, reveal() {}, again: async () => {} } as unknown as Parameters<typeof fixing>[0], "fix-ship", "f1", false), true);
    await new Promise(resolve => setImmediate(resolve));
    return [asked.length, state.card, page.inPlace, state.detail.here];
  };
  assert.deepEqual(await press("pickup"), [1, null, null, true]);
  for (const elsewhere of ["main", null]) assert.deepEqual(await press(elsewhere), [0, null, null, false], `on ${elsewhere}`);
});

test("the way to the conversation that fixes it opens it beside the page, whichever plugin has it", async () => {
  const { fixing } = await import("../plugins/native/git/src/browser/pull-fixes.js"), opened: unknown[] = [];
  const on = (open: object | null) => ({ page: { host: { openBeside: (...where: unknown[]) => { opened.push(where); } } }, state: { fixes: { fixes: [{ id: "f1", open }] } } }) as unknown as Parameters<typeof fixing>[0];
  assert.equal(fixing(on({ surface: "coder", id: "s1" }), "fix-open", "f1", false), true);
  assert.deepEqual(opened, [["coder", "s1"]]);
  fixing(on(null), "fix-open", "f1", false);
  assert.equal(opened.length, 1, "one whose conversation is gone opens nothing");
});

test("a note for a review is never dropped by writing another, by leaving it as it was, or by posting", async () => {
  Object.assign(globalThis, { ResizeObserver: class { observe() {} disconnect() {} } });
  const { clearPosted, pressLine, writing } = await import("../plugins/native/git/src/browser/pull-writes.js");
  const page = (review: Partial<State["review"]> = {}, sends: State["sends"] = []) => {
    const asked: { what?: { notes: unknown } }[] = [], held = { workspace: "w", open: 21, detail: detail({ number: 21, mine: false }), talk: null, card: null, sends, checking: null, trouble: null, posted: null, clock: 0, behind: false, method: null, review: { ...NO_REVIEW, ...review }, cardElement: { now: {} }, asking: { now: null } };
    const signal = new AbortController().signal, shown = { drafts: null, heard: {}, viewSignal: signal, lifetime: { signal, alive: true, visible: true, assertCurrent() {} }, q: () => ({ querySelector: () => null }),
      host: { sendCard: async () => ({ status: "decided" }), request: async (_path: string, method: string, body: { what?: { notes: unknown } }) => method === "POST" ? (asked.push(body), { send: { id: "s", kind: "review", target: "", state: "waiting", problem: null } }) : { sends: [] } } };
    return { held, asked, on: { page: shown, state: held, current: () => true, draw() {}, reveal() {}, again: async () => {} } as unknown as Parameters<typeof pressLine>[0] };
  };
  const at = (line: number) => ({ path: "a.ts", line, side: "after" as const }), kept = { ...at(4), text: "Kept", commit: HEAD };
  const other = page({ jot: { ...at(4), text: "Three sentences", commit: HEAD } });
  pressLine(other.on, at(9));
  assert.deepEqual([other.held.review.notes, other.held.review.jot], [[{ ...at(4), text: "Three sentences", commit: HEAD }], { ...at(9), text: "", commit: HEAD }]);
  pressLine(other.on, at(9));
  assert.equal(other.held.review.notes.length, 1, "the line being written on is only gone to");

  const edited = page({ notes: [kept] });
  writing(edited.on, "note-edit", "a.ts:after:4", false);
  edited.held.review = { ...edited.held.review, jot: { ...edited.held.review.jot!, text: "Changed" } };
  writing(edited.on, "jot-close", "", false);
  assert.deepEqual([edited.held.review.notes, edited.held.review.jot], [[kept], null]);

  const posted = page({ verdict: "approve", notes: [kept], jot: { ...at(9), text: " Leaks a handle ", commit: HEAD } });
  writing(posted.on, "review", "", false);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(posted.asked[0]?.what?.notes, [{ ...at(4), text: "Kept" }, { ...at(9), text: "Leaks a handle" }]);

  // Its card shows the notes as they were given: until it is sent or put off, none of them changes on the page.
  const open = page({ verdict: "approve", notes: [kept] });
  open.held.card = { place: "review", stage: "shown" } as never;
  for (const act of ["note-edit", "note-drop"]) writing(open.on, act, "a.ts:after:4", false);
  assert.deepEqual([open.held.review.notes, open.held.review.jot], [[kept], null]);

  // Another window posted: what went out leaves this one's draft, and what only this one has stays. What was written since stays whole.
  const sent = { id: "s", kind: "review", target: "", state: "sent", problem: null, attempted_at: "2026-12-23T08:00:00.000Z", wrote: { summary: "Two things", notes: [{ ...at(4), text: "Kept" }] } } as unknown as State["posted"];
  const elsewhere = (when: string, more: Partial<State["review"]> = {}) => { const one = page({ verdict: "changes", summary: "Two things ", notes: [kept, { ...kept, line: 6, text: "Only here" }], at: Date.parse(when), ...more }); one.held.posted = sent as never; clearPosted(one.on); return one.held.review; };
  const { at: _at, ...left } = elsewhere("2026-12-23T07:00:00Z");
  assert.deepEqual(left, { verdict: "changes", summary: "", notes: [{ ...kept, line: 6, text: "Only here" }], jot: null });
  assert.deepEqual(elsewhere("2026-12-23T07:00:00Z", { notes: [], jot: { ...kept, text: "Kept " } }).verdict, "comment", "all of it went out");
  assert.equal(elsewhere("2026-12-23T07:00:00Z", { notes: [], jot: { ...kept, text: "Half a" } }).jot?.text, "Half a");
  assert.equal(elsewhere("2026-12-23T09:00:00Z").notes.length, 2);

  const moved = page({ notes: [{ ...kept, commit: "b".repeat(40) }] });
  writing(moved.on, "review", "", false);
  assert.equal(moved.asked.length, 0, "not at a commit it was not written on");
  writing(moved.on, "moved-still", "a.ts:after:4", false);
  assert.deepEqual(moved.held.review.notes, [kept]);
  // Its line has left the change: it can still go out, with the place it was about, or be dropped.
  const gone = page({ summary: "Two things", notes: [{ ...kept, commit: "b".repeat(40) }] });
  writing(gone.on, "moved-sum", "a.ts:after:4", false);
  assert.deepEqual([gone.held.review.summary, gone.held.review.notes], ["Two things\n\n`a.ts:4` Kept", []]);
});
