import { compareHunks, renderDiff } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { renderRichText } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { escapeHtml as esc, icon, renderStateRing, type PluginIconName, type StateRingState } from "@molis-ai/molis-work-plugin-sdk/ui";
import { checkTarget } from "../changes.js";
import type { PullCheck, PullDetail, PullFile, PullMessage, PullsAnswer, PullSummary, PullTalk, PullThread } from "../schemas.js";
import { fileTools, readerFacts, readerHead, readerTitle } from "./pull-reader.js";
import { diffLabels } from "./diff.js";
import { fixNote, fixPart, notePart, shipPlace, type FixState } from "./pull-fix-view.js";
import { baseName, commentActs, commentPart, lineSends, mergePart, rerunPart, reviewOut, reviewPart, threadActs, type WritesState } from "./pull-writes-view.js";

const uiText = globalThis.t;
const format = globalThis.format;

/** What the page has read of pull requests, and what of it is open. The reader owns the page while a pull request is open. */
export interface PullsState extends WritesState, FixState {
  answer: PullsAnswer | null;
  /** The last read did not come back; what was read before it stays on show. */
  failed: boolean;
  reading: boolean;
  /** The platform's connection card stands under the line that says what is missing. */
  connecting: boolean;
  /** Those that are not the person's move, listed when asked for. */
  rest: boolean;
  open: number | null;
  detail: PullDetail | null;
  talk: PullTalk | null;
  /** Why the open pull request, or what people said on it, could not be read. */
  detailFailed: boolean;
  talkFailed: boolean;
  readonly items: Set<string>;
  readonly files: Set<string>;
  /** By path, at the commit on show; a new commit empties it. */
  readonly patches: Map<string, PullFile | "reading" | "failed" | "moved">;
  readonly checks: Map<string, PullCheck | "reading" | "failed">;
  /** Hidden text the person asked to see, by the message it came with. */
  readonly more: Set<string>;
}

const ring = (state: StateRingState, progress?: number) => renderStateRing({ state, size: 16, ...(progress === undefined ? {} : { progress }) });
const folderName = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const time = (at: string) => `<time datetime="${esc(at)}" title="${esc(format.date(at, "datetime-with-seconds"))}">${esc(format.date(at, "relative"))}</time>`;
const action = (name: string, label: string, { value = "", look = "ghost", glyph, disabled = false }: { value?: string; look?: "ghost" | "secondary"; glyph?: PluginIconName; disabled?: boolean } = {}) =>
  `<button type="button" class="mw-btn mw-btn--${look} mw-btn--sm" data-pull-do="${name}" data-value="${esc(value)}"${disabled ? " disabled" : ""}>${glyph ? icon(glyph) : ""}<span>${label}</span></button>`;
/** A link out. The address came from GitHub's own answer, and only https is drawn as one. */
const outside = (url: string | null, label: string, look = "mw-btn mw-btn--ghost mw-btn--sm", glyph?: PluginIconName) =>
  url && /^https:\/\//u.test(url) ? `<a class="${look}" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${glyph ? icon(glyph) : ""}<span>${label}</span></a>` : "";
const note = (words: string, act = "") => `<div class="git-note" role="status">${icon("alert")}<span>${words}</span>${act}</div>`;
const retry = (name: "list" | "again") => action(name, uiText("git.pulls.try-again"), { look: "secondary" });
const stale = (readAt: string, name: "list" | "again") => note(uiText("git.pulls.stale", { time: format.date(readAt, "time") }), retry(name));

// --- One line of the list ---

function standing(pull: PullSummary): { ring: StateRingState; progress?: number; words: string } {
  const { checks, open_threads: threads, base } = pull, finished = checks ? checks.total - checks.running : 0;
  const talk = threads ? uiText("git.pulls.state.threads", { count: threads }) : "";
  switch (pull.standing.state) {
    case "failed": return { ring: "failed", words: [uiText("git.pulls.state.failed", { count: checks?.failed ?? 0 }), talk].filter(Boolean).join(" · ") };
    case "threads": return { ring: "answer", words: talk };
    case "changes": return { ring: "answer", words: uiText("git.pulls.state.changes") };
    case "conflict": return { ring: "answer", words: uiText("git.pulls.state.conflict", { base }) };
    case "behind": return { ring: "answer", words: uiText("git.pulls.state.behind", { base }) };
    case "review": return { ring: "answer", words: uiText("git.pulls.state.review") };
    case "ready": return { ring: "done", words: uiText("git.pulls.state.ready") };
    case "running": return { ring: "running", progress: checks?.total ? finished / checks.total : undefined, words: uiText("git.pulls.state.running", { done: finished, total: checks?.total ?? 0 }) };
    case "draft": return { ring: "waiting", words: uiText("git.pulls.state.draft") };
    case "merged": return { ring: "done", words: uiText("git.pulls.state.merged") };
    case "closed": return { ring: "cancelled", words: uiText("git.pulls.state.closed") };
    default: return { ring: "waiting", words: uiText("git.pulls.state.waiting") };
  }
}

function row(pull: PullSummary): string {
  const { ring: mark, progress, words } = standing(pull);
  return `<button type="button" class="pr-row" data-pull-do="open" data-value="${pull.number}" data-pull-anchor="row:${pull.number}" data-state="${pull.standing.state}"${pull.standing.turn === "done" ? " data-dimmed" : ""}>${ring(mark, progress)}<small>#${pull.number}</small><span class="pr-name"><strong>${esc(pull.title)}</strong>${pull.mine ? "" : `<small>${esc(pull.author ?? uiText.text("git.pulls.author-gone"))}</small>`}</span><span class="pr-say">${words}</span>${icon("chevron-right")}</button>`;
}

// --- The open pull request ---

/** Summaries stay narrow. Logs and forms have the full width of the reading column. */
const item = (state: PullsState, id: string, mark: string, title: string, sub: string) =>
  `<button type="button" class="pr-line" data-pull-do="item" data-value="${id}" data-pull-anchor="status:${id}" ${id === "talk" ? "" : `aria-expanded="${state.items.has(id)}"`}>${mark}<strong>${title}</strong>${sub ? `<small>${sub}</small>` : ""}${icon("chevron-down")}</button>`;
const fact = (mark: string, title: string, sub = "") => `<section class="pr-item"><div class="pr-line">${mark}<strong>${title}</strong><small>${sub}</small></div></section>`;

/** The pull request may be on another branch, or even a same-named branch in a different repository. */
function conflictHelp(state: PullsState, pull: PullDetail): string {
  const target = state.answer?.state === "ready" ? state.answer.repository : null;
  if (!pull.head || !pull.base || !pull.head_repository || (pull.from_fork && (!target?.owner || !target.name))) return uiText("git.pulls.conflict-source-unknown");
  return uiText("git.pulls.conflict-help", {
    base: pull.from_fork && target ? `${target.owner}/${target.name}:${pull.base}` : pull.base,
    head: pull.from_fork ? `${pull.head_repository}:${pull.head}` : pull.head,
  });
}

export const failing = (pull: PullDetail) => pull.check_rows.filter(check => check.state === "failed");
const openThreads = (state: PullsState) => state.talk?.threads.filter(thread => !thread.resolved) ?? [];

/** Threads nobody closed: as many as the discussion shows, or as GitHub counted with the pull request while the discussion is not read. */
const threadsLeft = (state: PullsState, pull: PullDetail) => state.talk && !state.talkFailed ? openThreads(state).length : pull.open_threads;
/** Where reading the discussion stands, in words. */
const talkSay = (state: PullsState, read: () => string) => state.talkFailed ? uiText("git.pulls.talk-failed") : state.talk ? read() : uiText("git.pulls.reading-talk");
/** Who has not agreed. GitHub merges without an answer it does not require: such a one is told, and is not one of what is left. */
const unsettled = (pull: PullDetail, stands: boolean) => pull.reviewers.flatMap(({ name, state }) => {
  if ((state !== "requested" && state !== "changes_requested") || stands === (pull.can_merge && !(state === "changes_requested" && pull.review === "changes_requested"))) return [];
  return fact(ring(state === "requested" ? "waiting" : "answer"), uiText(state === "requested" ? "git.pulls.not-approved" : "git.pulls.asked-changes", { name }), uiText("git.pulls.reviewer"));
});

/** Fixes with something still to be committed whose own place is not on show: the check runs again after another push, or the thread was closed. */
const strayFixes = (state: PullsState, pull: PullDetail) => !pull.mine || pull.state !== "open" ? [] : state.fixes?.fixes.filter(({ id, kind, target, left, state: at }) => at === "succeeded" && left.length > 0 && !(state.card?.stage === "sent" && state.card.place === shipPlace({ id }))
  && !(kind === "check" ? failing(pull).some(check => checkTarget(pull.check_rows, check) === target)
    : !state.talk || openThreads(state).some(thread => kind === "thread" ? thread.id === target : kind === "note" && thread.comments.some(comment => comment.id === target)) || kind !== "thread" && state.talk.comments.some(comment => comment.id === target && !comment.handled))) ?? [];

/** What stands before the merge, in the order it is dealt with. What is left is counted from this, so the title and the list never disagree. */
function left(state: PullsState, pull: PullDetail): string[] {
  const failed = failing(pull), checks = pull.checks, threads = threadsLeft(state, pull), rows: string[] = [];
  // GitHub counts every check and lists the first hundred.
  const failures = Math.max(failed.length, checks?.failed ?? 0);
  if (failures) rows.push(item(state, "checks", ring("failed"), uiText("git.pulls.state.failed", { count: failures }), format.list(failed.map(check => check.name))));
  if (checks?.running) rows.push(item(state, "running", ring("running", (checks.total - checks.running) / checks.total), uiText("git.pulls.checks-running"), `${checks.total - checks.running}/${checks.total} · <span translate="no">${esc(pull.head_sha.slice(0, 7))}</span>`));
  if (threads) rows.push(item(state, "talk", ring("answer"), uiText("git.pulls.state.threads", { count: threads }), talkSay(state, () => format.list([...new Set(openThreads(state).map(thread => thread.comments[0]?.author).filter(name => name !== undefined && name !== null))]))));
  const stray = strayFixes(state, pull);
  if (stray.length) rows.push(item(state, "fixes", ring("answer"), uiText("git.fix.stray", { count: stray.length }), format.list([...new Set(stray.flatMap(fix => fix.left.map(baseName)))])));
  if (pull.mergeable === "conflicting") rows.push(fact(ring("answer"), pull.base ? uiText("git.pulls.state.conflict", { base: pull.base }) : uiText("git.change.conflict"), conflictHelp(state, pull)));
  if (pull.mergeable === "conflicting") rows.push(fact(ring("answer"), uiText("git.pulls.state.conflict", { base: pull.base }), uiText("git.pulls.conflict-help", { base: pull.base })));
  else if (pull.merge_state === "behind") rows.push(fact(ring("answer"), uiText("git.pulls.state.behind", { base: pull.base }), uiText("git.pulls.behind-help", { base: pull.base })));
  rows.push(...unsettled(pull, true));
  // GitHub holds it back and nothing above says why: a rule of the repository, such as a merge queue or a number of approvals.
  if (!rows.length && pull.state === "open" && pull.merge_state === "blocked") rows.push(fact(ring("waiting"), uiText("git.pulls.held"), uiText("git.pulls.held-help")));
  return rows;
}

function details(state: PullsState, pull: PullDetail, settled: PullDetail["check_rows"]): string {
  const failed = failing(pull), unlisted = (pull.checks?.failed ?? 0) - failed.length;
  const panel = (key: string, title: string, draw: () => string) => state.items.has(key)
    ? `<section class="pr-expanded" data-pull-anchor="panel:${key}"><h3>${title}${action("item", uiText("common.control.close"), { value: key })}</h3>${draw()}</section>` : "";
  return [
    failed.length || unlisted > 0 ? panel("checks", uiText("git.pulls.checks"), () => fixNote(state, pull) + failed.map(check => failedCheck(state, pull, check)).join("") + (unlisted > 0 ? `<p class="pr-hint">${uiText("git.pulls.more-checks", { count: unlisted })} ${outside(`${pull.url}/checks`, uiText("git.pulls.on-github"), "")}</p>` : "")) : "",
    pull.checks?.running ? panel("running", uiText("git.pulls.checks-running"), () => checkList(pull.check_rows.filter(check => check.state === "running"))) : "",
    settled.length ? panel("passed", uiText("git.pulls.checks"), () => checkList(settled) + deployments(pull)) : "",
    panel("about", uiText("git.pulls.commits"), () => commits(pull)),
    strayFixes(state, pull).length ? panel("fixes", uiText("git.pulls.pending"), () => strayFixes(state, pull).map(fix => fixPart(state, pull, fix.kind, fix.target).below).join("")) : "",
  ].join("");
}

function body(state: PullsState): string {
  const pull = state.detail;
  if (!pull) return state.detailFailed ? note(uiText("git.pulls.detail-failed"), retry("again")) : `<p class="pr-ok" role="status">${uiText("git.pulls.reading-one")}</p>`;
  const over = pull.standing.turn === "done", asked = !over && !pull.mine && pull.review_requested, rows = left(state, pull);
  const rules = pull.rules.length ? note(uiText("git.pulls.rules", { files: format.list.text(pull.rules), base: pull.base })) : "";
  const cached = state.detailFailed && !state.failed ? stale(pull.read_at, "again")
    : state.talkFailed ? note(uiText("git.pulls.talk-failed"), retry("again")) : "";
  const writing = state.review.notes.length || state.review.jot || state.review.summary || state.review.verdict !== "comment" || reviewOut(state);
  const review = asked || (!over && !pull.mine && writing) ? reviewPart(state, pull.head_sha) : "";
  if (state.items.has("files")) return `${cached}<p class="pr-diff-id" translate="no">#${pull.number} · ${esc(pull.title)}</p>${rules}${fileTools(state, pull)}<div class="pr-files">${fileList(state, pull)}</div>${review}`;
  const settled = pull.check_rows.filter(check => check.state === "passed" || check.state === "skipped"), passed = settled.filter(check => check.state === "passed").length;
  const unsigned = pull.commits.filter(commit => commit.signature !== "verified").length;
  const signatures = !pull.commits.length ? "" : unsigned ? uiText("git.pulls.unsigned", { count: unsigned })
    : uiText("git.pulls.signed", { count: pull.commits.length });
  const count = pull.mine && !over ? rows.length : 0;
  const rail = [
    `<h3>${count ? uiText("git.pulls.left", { count }) : uiText("git.pulls.status")}</h3>`, ...rows,
    pull.checks_unreadable ? fact(ring("waiting"), uiText("git.pulls.checks-unreadable"), uiText("git.pulls.checks-unreadable-help")) : "",
    settled.length && !pull.checks?.running ? item(state, "passed", ring("done"), passed ? uiText("git.pulls.passed", { count: passed }) : uiText("git.pulls.all-skipped", { count: settled.length }), pull.deployments[0] ? esc(uiText.text(pull.deployments[0].state === "success" && pull.deployments[0].sha === pull.head_sha ? "git.pulls.live" : "git.pulls.deploying", { environment: pull.deployments[0].environment })) : "") : "",
    ...unsettled(pull, false),
    `<section><h3>${uiText("git.pulls.commits")}</h3>${item(state, "about", icon("history"), uiText("git.pulls.count-commits", { count: pull.commits_total }), signatures)}</section>`,
    readerFacts(pull),
  ].join("");
  const passedAll = !pull.checks_unreadable && !!pull.checks?.passed && !pull.checks.failed && !pull.checks.running;
  const complete = !state.failed && !state.detailFailed && !state.talkFailed && state.talk?.head_sha === pull.head_sha && !state.talk.cut;
  const ready = !over && !rows.length && complete ? uiText(pull.standing.state !== "ready" ? "git.pulls.nothing-left" : passedAll ? "git.pulls.ready" : "git.pulls.ready-unchecked", { base: pull.base }) : "";
  const fold = (key: string, label: string) => `<button type="button" class="pr-fold" data-pull-do="fold" data-value="${key}" aria-expanded="${!state.items.has(key)}">${icon("chevron-down")}${label}</button>`;
  return `${cached}<div class="pr-grid">
    <aside class="pr-side" data-pull-anchor="side"${state.items.has("status") ? " data-shown" : ""}>${rail}</aside>
    <div class="pr-read">${readerTitle(state, pull)}${rules}
      ${fold("hide-description", uiText("git.pulls.description"))}${state.items.has("hide-description") ? "" : description(state, pull)}
      ${details(state, pull, settled)}
      ${over || !pull.mine ? "" : mergePart(state, pull, ready)}${asked ? "" : review}
      <div class="pr-activity" data-pull-anchor="activity">${fold("hide-activity", uiText("git.pulls.activity"))}
        <button type="button" class="mw-toggle" data-pull-do="comments" aria-pressed="${state.items.has("comments")}">${uiText("git.pulls.only-talk")}</button>
      </div>${state.items.has("hide-activity") ? "" : talk(state)}
    </div>
  </div>`;
}

// --- Checks ---

const spent = (seconds: number | null) => seconds === null ? "" : `<time>${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}</time>`;
const MARKS: Readonly<Record<PullCheck["state"], StateRingState>> = { passed: "done", failed: "failed", running: "running", skipped: "cancelled" };
const checkList = (checks: PullDetail["check_rows"]) => `<ul class="pr-quiet">${checks.map(check => `<li>${renderStateRing({ state: MARKS[check.state], size: 14 })}<span>${esc(check.name)}</span>${check.state === "skipped" ? `<small>${uiText("git.pulls.skipped")}</small>` : spent(check.seconds)}</li>`).join("")}</ul>`;

function failedCheck(state: PullsState, pull: PullDetail, check: PullDetail["check_rows"][number]): string {
  const read = state.checks.get(check.id), more = typeof read === "object" ? read : null;
  // A warning beside a failure is not why it failed; it is shown only when nothing else is.
  const places = more ? (more.places.some(place => place.level === "failure") ? more.places.filter(place => place.level === "failure") : more.places) : [];
  const lines = more ? [
    ...more.failed_steps.map(step => `<span data-bad>${uiText("git.pulls.failed-step", { step })}</span>`),
    ...(more.title && !more.failed_steps.length ? [`<span data-bad>${esc(more.title)}</span>`] : []),
    ...places.map(place => `<span>${place.path && place.path !== ".github" ? `<b>${esc(place.path)}${place.line ? ":" + place.line : ""}</b> ` : ""}${esc([place.title, place.message].filter(Boolean).join("\n"))}</span>`),
  ] : check.note ? [`<span>${esc(check.note)}</span>`] : [];
  const said = read === "reading" ? `<p class="pr-hint" role="status">${uiText("git.pulls.reading-check")}</p>` : read === "failed" ? `<p class="pr-hint" role="status">${uiText("git.pulls.check-failed")}</p>`
    : lines.length ? `<pre class="pr-log" translate="no">${lines.join("\n")}</pre>` : `<p class="pr-hint">${uiText("git.pulls.check-silent")}</p>`;
  const rerun = rerunPart(state, check.job_id), fix = fixPart(state, pull, "check", checkTarget(pull.check_rows, check));
  return `<article class="pr-check"><header><strong>${esc(check.name)}</strong>${spent(check.seconds)}</header>${said}${more?.summary ? `<div class="pr-rich">${renderRichText(more.summary)}</div>` : ""}<div class="pr-acts">${fix.act}${
    read === "failed" ? action("check", uiText("git.pulls.try-again"), { value: check.id }) : ""}${rerun.act}${outside(more?.url ?? check.url, uiText("git.pulls.full-log"), undefined, "external")}</div>${fix.below}${rerun.below}</article>`;
}

const deployments = (pull: PullDetail) => pull.deployments.map(one => {
  const sha = one.sha.slice(0, 7), current = one.sha === pull.head_sha;
  const words = one.state === "success" ? uiText(current ? "git.pulls.deploy-live" : "git.pulls.deploy-older", { sha }) : uiText(["failure", "error"].includes(one.state) ? "git.pulls.deploy-failed" : "git.pulls.deploy-going", { sha });
  return `<p class="pr-deploy">${icon("globe")}<span>${esc(one.environment)}</span><small>${words}</small>${outside(one.url, uiText("git.pulls.open-site"))}</p>`;
}).join("");

// --- What people wrote ---

const face = (message: Pick<PullMessage, "author" | "mine">) => `<span class="pr-face" aria-hidden="true"${message.mine ? " data-me" : ""}>${esc([...(message.author ?? "?")][0]!.toUpperCase())}</span>`;
const nameOf = (message: PullMessage) => message.mine ? uiText("git.pulls.you") : esc(message.author ?? uiText.text("git.pulls.author-gone"));

/** Text the page does not show is said to be there, and shown on asking, as written. */
function hiddenPart(state: PullsState, id: string, hidden: PullMessage["hidden"]): string {
  if (!hidden.length) return "";
  const open = state.more.has(id);
  return `<div class="pr-hid">${icon("eye-off")}<span>${uiText("git.pulls.hidden")}</span><button type="button" data-pull-do="more" data-value="${esc(id)}" data-pull-anchor="more:${esc(id)}" aria-expanded="${open}">${uiText(open ? "git.pulls.hidden-close" : "git.pulls.hidden-open")}</button>${
    open ? `<pre translate="no">${esc(hidden.map(part => part.text).join("\n\n"))}</pre>` : ""}</div>`;
}
/** The section is drawn again at every press, and a message says the same each time. */
const rendered = new WeakMap<object, string>();
function rich(message: { readonly body: string }): string {
  let html = rendered.get(message);
  if (html === undefined) rendered.set(message, html = renderRichText(message.body));
  return html;
}
const words = (state: PullsState, message: PullMessage) => `<div class="pr-words pr-rich" translate="no">${rich(message)}</div>${hiddenPart(state, message.id, message.hidden)}`;
const heading = (message: PullMessage, extra = "") => `<header>${face(message)}<strong>${nameOf(message)}</strong>${message.bot ? `<span class="mw-badge">${uiText("git.pulls.bot")}</span>` : message.outside ? `<span class="mw-badge">${uiText("git.pulls.outside")}</span>` : ""}${extra}${message.edited_at ? `<small>${uiText("git.pulls.edited")}</small>` : ""}${time(message.at)}</header>`;

/**
 * The last lines of the change a thread is on, enough to know the place. GitHub cuts the hunk off at the thread's line and leaves its header as it
 * was, so the header's counts do not fit what follows and only its starting lines are used.
 */
function excerpt(thread: PullThread): string {
  const [header = "", ...lines] = thread.hunk.split("\n"), starts = /^@@ -(\d+)(?:,\d+)? \+(\d+)/u.exec(header);
  if (!starts) return "";
  let before = Number(starts[1]), after = Number(starts[2]);
  const rows = lines.filter(line => /^[ +-]/u.test(line)).map(line => {
    const kind = line[0] === "+" ? "insert" : line[0] === "-" ? "delete" : "equal", number = kind === "delete" ? before : after;
    if (kind !== "insert") before += 1;
    if (kind !== "delete") after += 1;
    return `<div data-kind="${kind}"><span>${number}</span><code>${esc(line.slice(1))}</code></div>`;
  });
  return `<div class="mw-diff pr-code" translate="no">${rows.slice(-3).join("")}</div>`;
}

export function threadHtml(state: PullsState, thread: PullThread, inFile = false): string {
  const [first, ...replies] = thread.comments;
  if (!first) return "";
  const fix = state.detail && !thread.resolved ? fixPart(state, state.detail, "thread", thread.id, inFile) : { act: "", below: "" };
  const told = (message: PullMessage) => state.detail && !thread.resolved ? notePart(state, state.detail, message, inFile) : "";
  const place = inFile ? action("thread", uiText("git.pulls.return"), { value: thread.id, glyph: "chevron-left" }) : `<button type="button" class="pr-at" data-pull-do="line" data-value="${esc(thread.id)}" title="${esc(thread.path)}" translate="no">${esc(baseName(thread.path))}${thread.line ? ":" + thread.line : ""}</button>${thread.outdated ? `<small>${uiText("git.pulls.outdated")}</small>` : ""}`;
  return `<article class="pr-talk" data-pull-anchor="discussion:${esc(thread.id)}"${thread.resolved ? " data-done" : ""}>${heading(first, place)}${inFile ? "" : excerpt(thread)}${words(state, first)}${told(first)}${replies.map(reply => `<div class="pr-re">${face(reply)}<div><strong>${nameOf(reply)}</strong>${words(state, reply)}${told(reply)}</div></div>`).join("")}${
    thread.comments_total > thread.comments.length ? `<p class="pr-hint">${uiText("git.pulls.more-replies", { count: thread.comments_total - thread.comments.length })}</p>` : ""}${thread.resolved ? `<p class="pr-hint">${uiText("git.pulls.resolved")}</p>` : ""}${threadActs(state, thread, inFile, fix.act)}${fix.below}</article>`;
}

function verdict(review: PullTalk["reviews"][number]): string {
  return review.verdict === "approved" ? uiText("git.pulls.verdict.approved") : review.verdict === "changes_requested" ? uiText("git.pulls.verdict.changes") : review.verdict === "dismissed" ? uiText("git.pulls.verdict.dismissed") : "";
}

const shownReview = (review: PullTalk["reviews"][number]) => Boolean(review.body.trim() || verdict(review));

function talk(state: PullsState): string {
  const said = state.talk;
  if (state.talkFailed && !said) return "";
  if (!said) return `<p class="pr-hint" role="status">${uiText("git.pulls.reading-talk")}</p>`;
  const open = said.threads.filter(thread => !thread.resolved), done = said.threads.filter(thread => thread.resolved);
  const rest = [...said.comments.filter(comment => !comment.handled).map(message => { const fix = state.detail && !message.mine ? fixPart(state, state.detail, "comment", message.id) : { act: "", below: "" }; return { message, extra: "", acts: (state.detail ? notePart(state, state.detail, message) : "") + commentActs(state, message, fix.act) + fix.below }; }), ...said.reviews.filter(shownReview).map(review => ({ message: review, extra: verdict(review) ? `<span class="mw-badge">${verdict(review)}</span>` : "", acts: "" }))]
    .sort((a, b) => Date.parse(a.message.at) - Date.parse(b.message.at));
  const comment = `${lineSends(state)}${state.detail?.state === "open" ? commentPart(state, state.detail.viewer) : ""}`;
  const events = state.items.has("comments") || !state.detail ? "" : `<div class="pr-events">${state.detail.merged_at ? `<p>${icon("git-branch")}${uiText("git.pulls.state.merged")} ${time(state.detail.merged_at)}</p>` : ""}${commits(state.detail)}</div>`;
  const handled = said.comments.filter(comment => comment.handled);
  if (!open.length && !done.length && !rest.length && !handled.length) return state.talkFailed ? comment + events : `${comment}<p class="pr-hint">${uiText(said.more ? "git.pulls.talk-more" : "git.pulls.nobody-said")}</p>${events}`;
  return `${comment}<p class="pr-hint">${uiText("git.pulls.talk-hint")}</p>${state.detail && (open.length || rest.length) ? fixNote(state, state.detail) : ""}${open.map(thread => threadHtml(state, thread)).join("")}${rest.map(({ message, extra, acts }) => `<article class="pr-talk">${heading(message, extra)}${message.body.trim() ? words(state, message) : ""}${acts}</article>`).join("")}${
    done.map(thread => threadHtml(state, thread)).join("")}${handled.map(comment => `<article class="pr-talk" data-done>${heading(comment)}${words(state, comment)}<p class="pr-hint">${uiText("git.pulls.handled-here")}</p>${commentActs(state, comment)}</article>`).join("")}${said.more ? `<p class="pr-hint">${uiText("git.pulls.talk-more")}</p>` : ""}${events}`;
}

// --- The change ---

const CHANGES: Readonly<Record<string, readonly [letter: string, sign: string]>> = { added: ["A", "+"], copied: ["A", "+"], deleted: ["D", "−"], removed: ["D", "−"], renamed: ["R", "→"] };

function fileList(state: PullsState, pull: PullDetail): string {
  const rows = pull.files.map((file, index) => {
    const open = state.files.has(file.path), [letter, sign] = CHANGES[file.change] ?? ["M", "•"], threads = state.talk?.threads.filter(thread => thread.path === file.path && !thread.resolved).length ?? 0;
    const counts = `<span class="mw-diff mw-diff-counts">${file.additions ? `<span data-sign="insert">+${file.additions}</span>` : ""}${file.deletions ? `<span data-sign="delete">−${file.deletions}</span>` : ""}</span>`;
    return `<div class="pr-file"><button type="button" data-pull-do="file" data-value="${esc(file.path)}" data-position="${index + 1}" data-pull-anchor="file:${esc(file.path)}" aria-expanded="${open}" title="${esc(file.path)}"><b data-change="${letter}" aria-hidden="true">${sign}</b><strong translate="no">${esc(baseName(file.path))}</strong><small translate="no">${esc(folderName(file.path))}</small>${
      threads ? `<span class="pr-c">${icon("message")}${threads}</span>` : ""}${counts}${icon("chevron-down")}</button>${open ? `<div data-pull-diff="${esc(file.path)}">${change(state, pull, file.path)}</div>` : ""}</div>`;
  });
  return rows.join("") + (state.files.size && pull.state === "open" ? `<p class="pr-hint">${uiText("git.pulls.press-line")}</p>` : "") + (pull.files_total > pull.files.length ? `<p class="pr-hint">${uiText("git.pulls.more-files", { count: pull.files_total - pull.files.length })}</p>` : "");
}

function change(state: PullsState, pull: PullDetail, path: string): string {
  const read = state.patches.get(path), again = action("file-again", uiText("git.pulls.try-again"), { value: path, look: "secondary" });
  if (read === undefined || read === "reading") return `<p class="pr-hint" role="status">${uiText("git.diff.reading")}</p>`;
  if (read === "failed") return note(uiText("git.pulls.file-failed"), again);
  if (read === "moved") return note(uiText("git.error.pulls.moved"), action("again", uiText("git.pulls.read-again"), { look: "secondary" }));
  if (read.patch === null) return `<p class="pr-hint">${uiText(read.previous_path !== null && !read.additions && !read.deletions ? "git.pulls.only-renamed" : "git.pulls.no-patch", { from: read.previous_path ?? "" })} ${outside(`${pull.url}/files`, uiText("git.pulls.on-github"), "")}</p>`;
  try {
    const side = (name: string) => ({ workspace_id: "", workspace_name: "", path: name, source_plugin_id: "", content_version: 1 });
    const view = compareHunks("pull", { before: side(read.previous_path ?? path), after: side(path) }, read.patch, { created: read.change === "added", removed: read.change === "removed" });
    // Every file of a pull request is shown as its changed parts, so it is not said again over each one.
    return renderDiff({ view: { ...view, mode: state.items.has("split") && !state.items.has("compact") ? "split" : "unified", partial: false, metadata_changes: read.previous_path !== null ? [uiText.text("git.diff.reader.msg.renamed", { from: read.previous_path, to: path })] : [] }, labels: diffLabels, sides: false, line_feedback: pull.state === "open",
      primitives: { escape: esc, text: uiText.text, icon: name => icon(name as PluginIconName) } });
  } catch { return note(uiText("git.pulls.file-failed"), again); }
}

const description = (state: PullsState, pull: PullDetail) => (pull.body.trim() ? `<div class="pr-body pr-rich" translate="no">${rich(pull)}</div>` : `<p class="pr-hint">${uiText("git.pulls.no-body")}</p>`) + hiddenPart(state, pull.id, pull.hidden);
const commits = (pull: PullDetail) => `<ul class="pr-quiet pr-commits">${[...pull.commits].reverse().map(commit => {
  const said = commit.signature === "verified" ? uiText("git.pulls.commit-signed") : commit.signature === "unverified" ? uiText("git.pulls.commit-unverified") : uiText("git.pulls.commit-unsigned");
  return `<li><code>${esc(commit.sha.slice(0, 7))}</code><span title="${esc(commit.title)}">${esc(commit.title)}</span><small${commit.signature === "verified" ? "" : " data-no"} title="${said}">${icon(commit.signature === "verified" ? "check" : "alert")}<span>${said}</span></small>${time(commit.at)}</li>`;
}).join("")}</ul>${pull.commits_total > pull.commits.length ? `<p class="pr-hint">${uiText("git.pulls.more-commits", { count: pull.commits_total - pull.commits.length })}</p>` : ""}`;

// --- The section ---

/** Why nothing is listed, in one line with what to do about it. The changes below it work as before. */
function blocked(answer: Exclude<PullsAnswer, { state: "ready" }>): string {
  const line = (glyph: PluginIconName, said: string, act = "") => `<div class="pr-none">${icon(glyph)}<span>${said}</span>${act}</div><div data-pull-connection></div>`;
  switch (answer.state) {
    case "connect": return line("link", uiText("git.pulls.connect"), action("connect", uiText("git.pulls.connect-do"), { look: "secondary" }));
    case "reconnect": return line("alert", uiText("git.pulls.reconnect"), action("connect", uiText("git.pulls.reconnect-do"), { look: "secondary" }));
    case "denied": return line("alert", answer.account ? uiText("git.pulls.denied", { account: answer.account, repository: `${answer.repository.owner}/${answer.repository.name}` }) : uiText("git.pulls.denied-anyone", { repository: `${answer.repository.owner}/${answer.repository.name}` }));
    case "elsewhere": return line("alert", uiText(answer.alias ? "git.pulls.alias" : "git.pulls.elsewhere", { host: answer.host }));
    case "none": return "";
  }
}

export function sectionHtml(state: PullsState): string {
  const { answer } = state;
  if (state.failed && (answer?.state !== "ready" || !answer.open.length && !answer.merged.length)) return `<h2>${uiText("git.pulls.title")}</h2>${note(uiText("git.pulls.failed"), retry("list"))}`;
  if (!answer) return "";
  if (answer.state === "none") return "";
  if (answer.state !== "ready") return `<h2>${uiText("git.pulls.title")}</h2>${blocked(answer)}`;
  const all = [...answer.open, ...answer.merged], opened = all.find(pull => pull.number === state.open);
  const cached = state.failed ? stale(answer.read_at, "list") : "";
  if (opened) {
    const pull = state.detail ?? opened, link = outside(pull.url, uiText("git.pulls.on-github"), "mw-btn mw-btn--ghost", "external");
    return `${cached}<article class="pr-open" data-pull-anchor="open">${readerHead(state, pull, standing(pull).words, link)}${body(state)}</article>`;
  }
  const yours = all.filter(pull => pull.standing.turn === "you"), others = all.filter(pull => pull.standing.turn !== "you");
  if (!all.length) return `<h2>${uiText("git.pulls.title")}</h2><p class="pr-hint">${uiText("git.pulls.empty")}</p>`;
  const waiting = others.filter(pull => pull.standing.turn === "wait").length, merged = others.length - waiting, unlisted = answer.open_total - answer.open.length;
  const rest = [waiting ? uiText("git.pulls.waiting", { count: waiting }) : "", merged ? uiText("git.pulls.merged", { count: merged }) : ""].filter(Boolean).join(" · ");
  return `<h2>${uiText("git.pulls.title")}<span>${all.length}</span></h2>${
    cached}${yours.map(row).join("")}${others.length <= 2 && !unlisted ? others.map(row).join("") :
    others.length ? `<button type="button" class="pr-rest" data-pull-do="rest" data-pull-anchor="rest" aria-expanded="${state.rest}"><span>${rest}</span>${icon("chevron-down")}</button>${state.rest ? others.map(row).join("") : ""}` : ""}${
    unlisted > 0 ? `<p class="pr-hint">${uiText("git.pulls.unlisted", { count: unlisted })}</p>` : ""}`;
}
