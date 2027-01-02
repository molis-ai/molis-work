import { escapeHtml, renderButton, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { checkWords, ownCheckLines, ownCheckName, uncheckedLines } from "../../round-checks.js";
import { checkOutput } from "../../page/round-reading.js";
import type { FileReview } from "../../rounds.js";
import type { ChangeData } from "../change-view.js";
import { showFailure } from "../dom.js";
import { api, sessionPath, status } from "./helpers.js";
import type { Page } from "./page.js";
import { keepDecision, readPage } from "./read.js";
import { checksOf } from "./round-view.js";
import { uncoverConversation } from "./report.js";
import type { RunView } from "./shapes.js";

/** The same receipts as the conversation. Missing checks stay missing, including after personal acceptance. */
function evidence(page: Page, run: RunView): string {
  const checks = checksOf(page, run);
  const lines = [...checks.failed, ...(checks.passed ? [checks.passed] : [])].map(check => {
    const label = `<code translate="no">${escapeHtml(check.command)}</code> ${escapeHtml(checkWords(check))}`;
    const output = check.run_id === undefined ? checkOutput(run.activity[check.activityIndex]) : "";
    return output ? `<li><details class="mw-disclosure"><summary>${label}</summary>${output}</details></li>` : `<li>${label}</li>`;
  }).concat(checks.helped.map(one => `<li><code translate="no">${escapeHtml(one.command)}</code> ${escapeHtml([checkWords(one), t.text("coding.outcome.helper-ran")].join(" · "))}</li>`));
  return (lines.length ? `<ul>${lines.join("")}</ul>` : "") + `<ul data-review-checks>${automaticChecks(run, checks)}</ul>`;
}

function automaticChecks(run: RunView, checks: ReturnType<typeof checksOf>): string {
  const lines = checks.own.filter(check => check.state === "running").map(check => `<li>${escapeHtml(ownCheckName(check))}</li>`);
  for (const { name, meta } of [...ownCheckLines(checks), ...uncheckedLines(run.checks)]) {
    lines.push(`<li>${escapeHtml([name, meta].filter(Boolean).join(" · "))}</li>`);
  }
  if (!lines.length && !checks.failed.length && !checks.passed && !checks.helped.length) lines.push(`<li>${checks.running === undefined ? escapeHtml(t.text(checks.none ? "coding.round.no-check" : "coding.review.missing"))
    : `<code translate="no">${escapeHtml(checks.running)}</code> ${escapeHtml(t.text("coding.outcome.in-background"))}`}</li>`);
  return lines.join("");
}

interface Reading {
  readonly data: ChangeData;
  readonly index: number;
  readonly fileIndex: number;
  run: RunView;
}

function sourceOf({ data, fileIndex }: Reading) {
  const file = data.change.files[fileIndex];
  return file && file.kind !== "deleted" && file.review.execution === "applied" && typeof file.review.after_text === "string"
    ? { path: file.path, text: file.review.after_text } : undefined;
}

/** The reader stays on the exact run opened, including when the conversation goes on beside it. */
export function mountFileReview(page: Page) {
  const { lifetime, q, s } = page, footer = q("[data-coding-verdict]"), heading = q("#coding-change-title");
  let current: Reading | undefined;
  let reading: AbortController | undefined;
  lifetime.own(() => reading?.abort());
  const pending = new Set<string>();

  // Repository checks can run after the round ended. Keep the person's revision, controls and open command output.
  page.refs.refreshFileChecks = runs => {
    if (!current || current.data.change.origin.session_id !== s.current) return;
    const id = current.data.change.run_id, run = runs.find(one => one.ref.run_id === id);
    if (!run || run.light || run.checks === current.run.checks) return;
    current.run = { ...current.run, checks: run.checks };
    const list = footer.querySelector("[data-review-checks]");
    if (list) list.innerHTML = automaticChecks(current.run, checksOf(page, current.run));
  };

  function show(view: Reading, revisit = false) {
    const { data, index, run } = view;
    const canReview = data.change.applied && run.phase === "completed";
    const saved = !revisit && run.file_review?.status;
    const note = !canReview ? t.text("coding.review.unavailable")
      : saved ? t.text(saved === "accepted" ? "coding.review.accepted" : "coding.review.returned")
      : t.text("coding.review.scope", { number: index + 1 });
    const controls = !canReview ? "" : saved ? renderButton({ variant: "secondary", label: t.text("coding.review.revisit"), attrs: { "data-review-do": "revisit" } })
      : renderButton({ variant: "ghost", label: t.text("coding.review.return"), attrs: { "data-review-do": "needs-work" } })
        + renderButton({ variant: "primary", label: t.text("coding.review.accept"), attrs: { "data-review-do": "accepted" } });
    const file = sourceOf(view);
    const source = file ? renderButton({ variant: "link", icon: "code", label: t.text("coding.review.source"), attrs: { "data-review-do": "source", title: file.path } }) : "";
    footer.innerHTML = `<div class="coding-verdict-evidence">${evidence(page, run)}</div>
      <p role="status">${escapeHtml(note)}</p><div class="coding-verdict-actions">${source}${renderButton({ variant: "link", icon: "globe", label: t.text("coding.review.browser"), attrs: { "data-coding-env-action": "open-browser" } })}
      ${controls}</div>`;
    if (pending.has(data.change.run_id)) busy();
  }

  function busy() {
    for (const button of footer.querySelectorAll<HTMLButtonElement>("[data-review-do]")) button.disabled = true;
    footer.querySelector("p")!.textContent = t.text("coding.review.pending");
  }

  function retry(error: unknown) {
    footer.innerHTML = `<p role="status"></p><div class="coding-verdict-actions">${renderButton({ label: t.text("coding.review.verify"), attrs: { "data-review-do": "verify" } })}</div>`;
    showFailure(footer.querySelector("p")!, error);
  }

  /** Keep loaded rows in sync. An index entry must stay light until its whole page is loaded. */
  function remember(id: string, review: FileReview) {
    const index = s.allRuns.findIndex(item => item.ref.run_id === id), run = s.allRuns[index];
    if (!run) return;
    if ((run.file_review?.revision ?? 0) < review.revision) {
      const updated = { ...run, file_review: review };
      s.allRuns[index] = updated;
      if (run.light) {
        s.earlierRuns[index] = updated;
        return;
      }
      if (s.olderViews.has(id)) s.olderViews.set(id, updated);
      s.windowRuns = s.windowRuns.map(item => item.ref.run_id === id ? updated : item);
      page.refs.hooks.drawRounds(page, [updated]);
    }
  }

  /** Read one turn for a direct history link or a lost save response. Never reload the draft. */
  async function read(view: Reading) {
    const { run_id: id, origin } = view.data.change, checks = view.run.checks;
    footer.textContent = t.text("coding.change.reading");
    try {
      const { runs } = await readPage(page, origin.session_id, view.index + 1, 1);
      if (!lifetime.alive || current !== view || s.current !== origin.session_id) return;
      const run = runs[0], held = s.allRuns[view.index];
      if (run?.ref.run_id !== id || held?.ref.run_id !== id || run.light) {
        footer.textContent = t.text("coding.review.changed");
        return;
      }
      if (run.file_review) remember(id, run.file_review);
      // A repository check can finish while the answer to this read is still on its way.
      const next = keepDecision(run, held);
      view.run = view.run.checks === checks ? next : { ...next, checks: view.run.checks };
      show(view);
    } catch (error) {
      if (lifetime.alive && current === view && s.current === origin.session_id) retry(error);
    }
  }

  async function decide(view: Reading, action: FileReview["status"]) {
    const { run_id: id, files, origin } = view.data.change, session = origin.session_id;
    if (pending.has(id) || session !== s.current) return;
    pending.add(id);
    busy();
    try {
      const { review } = await api<{ review: FileReview }>(page, sessionPath(session, id) + "/file-review", "POST",
        { action, revision: view.run.file_review?.revision ?? 0, reviews: files.map(file => file.review.review_id) });
      if (!lifetime.alive || s.current !== session) return;
      remember(id, review);
      if (current?.data.change.run_id !== id || s.allRuns[current.index]?.ref.run_id !== id) return;
      const latest = s.allRuns[current.index]!;
      const active = current === view && latest.file_review?.revision === review.revision;
      if (active && review.status === "needs-work") {
        page.refs.changeReview.close();
        uncoverConversation(page);
        status(page, t.text("coding.review.rework", { number: view.index + 1 }));
        page.refs.composer.focus();
      } else if (!current.run.light) {
        pending.delete(id);
        current.run = keepDecision(current.run, latest);
        show(current);
        if (active) footer.querySelector<HTMLButtonElement>("[data-review-do]")?.focus({ preventScroll: true });
      }
    } catch (error) {
      if (!lifetime.alive || s.current !== session || current?.data.change.run_id !== id) return;
      if (current === view) retry(error);
      else if (!current.run.light) {
        pending.delete(id);
        show(current);
      }
    } finally { pending.delete(id); }
  }

  lifetime.listen(footer, "click", async event => {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-review-do]") : null;
    if (!button || button.disabled || !current || s.current !== current.data.change.origin.session_id) return;
    const action = button.dataset.reviewDo;
    if (action === "source") {
      const file = sourceOf(current);
      if (!file) return;
      reading?.abort();
      reading = new AbortController();
      const origin = { signal: reading.signal, back: () => button.focus({ preventScroll: true }) };
      const preview = { title: file.path, meta: heading.textContent, media_type: "text/plain", text: file.text, origin };
      document.dispatchEvent(new CustomEvent("molis:side-open", { cancelable: true, detail: { tab: "files", focus: true, target: { preview } } }));
    }
    if (action === "revisit") show(current, true);
    if (action === "accepted" || action === "needs-work") await decide(current, action);
    if (action === "verify") await read(current);
  });
  return (data: ChangeData | null, fileIndex = 0) => {
    reading?.abort();
    current = undefined;
    footer.replaceChildren();
    footer.hidden = true;
    heading.textContent = t.text("coding.change.title");
    if (!data?.change.files.length || data.change.origin.session_id !== s.current) return;
    const index = s.allRuns.findIndex(run => run.ref.run_id === data.change.run_id), run = s.allRuns[index];
    if (!run) return;
    heading.textContent = t.text("coding.review.title", { number: index + 1 });
    footer.hidden = false;
    current = { data, index, fileIndex, run };
    // Older loaded rounds keep their transcript, but a second reader may have revised the verdict.
    if (run.light || s.olderViews.has(run.ref.run_id)) void read(current);
    else show(current);
  };
}
