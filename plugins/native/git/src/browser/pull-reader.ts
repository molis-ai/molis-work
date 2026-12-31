import { escapeHtml as esc, icon, renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PullDetail, PullSummary } from "../schemas.js";
import type { PullsState } from "./pulls-view.js";

const t = globalThis.t;
const format = globalThis.format;

const totals = (pull: PullDetail) => `<span class="mw-diff mw-diff-counts"><span data-sign="insert">+${pull.additions}</span><span data-sign="delete">−${pull.deletions}</span></span>`;

/** Keep the branch and the title in the document. The narrow bar stays put when either view scrolls. */
export function readerHead(state: PullsState, pull: PullSummary, status: string, external: string): string {
  const files = state.items.has("files"), detail = state.detail, answer = state.answer;
  const choices = answer?.state === "ready" ? [...answer.open, ...answer.merged].filter(one => one.number !== pull.number) : [];
  const switcher = choices.length ? `<strong>${t("git.pulls.switch")}</strong>${choices.map(one =>
    `<button class="mw-btn mw-btn--ghost" type="button" data-pull-do="open" data-value="${one.number}" title="${esc(one.title)}"><small>#${one.number}</small><span>${esc(one.title)}</span></button>`).join("")}` : "";
  const comments = state.talk && !state.talkFailed ? state.talk.comments.length + state.talk.reviews.filter(review => review.body.trim()).length + state.talk.threads.reduce((n, thread) => n + thread.comments.length, 0) : null;
  const discussion = comments === null ? t("git.pulls.talk") : `${t("git.pulls.talk")} · ${t("git.pulls.said", { count: comments })}`;
  const stats = detail ? totals(detail) : "";
  const label = pull.standing.state === "failed" ? t("git.pulls.check-failure") : pull.standing.state === "threads" ? t("git.pulls.pending") : status;
  return `<header class="pr-toolbar">
    <button type="button" class="pr-back" data-pull-do="open" data-value="${pull.number}" data-pull-anchor="row:${pull.number}" aria-label="${t("git.pulls.back")}" title="${t("git.pulls.back")}">${icon("chevron-left")}<span>${t("git.directory.name")}</span></button>
    <div class="mw-toggle-group pr-views" data-view-switch role="group" aria-label="${t("git.pulls.title")}">
      <button class="mw-toggle" type="button" data-pull-do="overview" aria-pressed="${!files}">${t("git.pulls.overview")}</button>
      <button class="mw-toggle" type="button" data-pull-do="changes" title="${t("git.pulls.changes")}" ${detail ? 'data-pull-anchor="item:files"' : ""} aria-pressed="${files}"${detail ? "" : " disabled"}>${t("git.pulls.delta")}${stats}</button>
    </div>
    <button class="mw-btn mw-btn--ghost mw-btn--sm pr-comments" type="button" data-pull-do="activity" ${detail ? 'data-pull-anchor="item:talk"' : ""} title="${discussion}" aria-label="${discussion}"${detail ? "" : " disabled"}>${icon("message")}${comments === null ? "" : `<span>${comments}${state.talk?.more ? "+" : ""}</span>`}</button>
    <span class="pr-refresh"></span>
    <details class="plugin-stage-more pr-menu"><summary class="mw-btn mw-btn--ghost mw-btn--icon-only" aria-label="${t("git.more")}" title="${t("git.more")}">${icon("more")}</summary><div class="plugin-stage-more-actions">
      <button class="mw-btn mw-btn--ghost" type="button" data-pull-do="refresh">${icon("refresh")}<span>${t("git.pulls.read-again")}</span></button>${external}${switcher}
    </div></details>
    <button class="mw-btn mw-btn--ghost mw-btn--sm pr-status" type="button" data-state="${pull.standing.state}" data-pull-do="status" aria-expanded="${state.items.has("status")}" title="${status}" aria-label="${t("git.pulls.status")} · ${status}"${detail ? "" : " disabled"}>
      ${renderStateRing({ state: pull.standing.state === "failed" ? "failed" : pull.standing.turn === "done" ? "done" : "waiting", size: 14 })}<span>${label}</span>${icon("chevron-down")}
    </button>
  </header>`;
}

export function readerTitle(state: PullsState, pull: PullDetail): string {
  const repo = state.answer?.state === "ready" ? state.answer.repository.name : "";
  const author = pull.author ?? t.text("git.pulls.author-gone");
  return `<div class="pr-intro"><h1><span translate="no">${esc(pull.title)}</span> <small>#${pull.number}</small></h1>
    <div class="pr-by"><span class="pr-face" aria-hidden="true">${esc([...author][0]?.toUpperCase() ?? "")}</span><b translate="no">${esc(author)}</b><span translate="no">${esc(pull.head)} → ${esc(pull.base)}</span>
      <span>${esc(repo)} · <time datetime="${esc(pull.updated_at)}" title="${esc(format.date(pull.updated_at, "datetime-with-seconds"))}">${esc(format.date(pull.updated_at, "relative"))}</time></span>
    </div></div>`;
}

export function readerFacts(pull: PullDetail): string {
  const reviewers = pull.reviewers.filter(one => one.state !== "requested" && one.state !== "changes_requested");
  return `${reviewers.length ? `<section><h3>${t("git.pulls.reviewer")}</h3>${reviewers.map(one =>
    `<div class="pr-reviewer">${one.state === "approved" && one.current ? renderStateRing({ state: "done", size: 14 }) : icon("message")}<span translate="no">${esc(one.name)}</span></div>`).join("")}</section>` : ""}
    ${pull.labels.length ? `<section><h3>${t("git.pulls.labels")}</h3><div class="pr-labels" translate="no">${pull.labels.map(label => `<span>${esc(label)}</span>`).join("")}</div></section>` : ""}`;
}

export function fileTools(state: PullsState, pull: PullDetail): string {
  const view = (name: string, label: string) => `<button class="mw-toggle" type="button" data-pull-do="layout" data-value="${name}" aria-pressed="${state.items.has("split") === (name === "split")}">${label}</button>`;
  const text = t("git.pulls.files", { count: pull.files_total });
  return `<div class="pr-file-tools"${state.items.has("compact") ? " data-compact" : ""}>
    <details class="plugin-stage-more pr-menu"><summary class="mw-btn mw-btn--ghost mw-btn--sm">${icon("git-compare")}${text}${icon("chevron-down")}</summary>
      <div class="plugin-stage-more-actions">${pull.files.map(file => `<button class="mw-btn mw-btn--ghost" type="button" data-pull-do="locate" data-value="${esc(file.path)}" title="${esc(file.path)}"><span translate="no">${esc(file.path)}</span></button>`).join("")}</div>
    </details>
    ${state.items.has("compact") ? totals(pull) : ""}
    <span class="mw-toggle-group" data-view-switch role="group" aria-label="${t("git.diff.layout")}">${view("unified", t("git.diff.unified"))}${view("split", t("git.diff.split"))}</span>
  </div>`;
}
