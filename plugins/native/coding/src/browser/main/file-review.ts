import { escapeHtml, renderButton, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { checkWords, roundChecks, writeCheckWords } from "../../round-checks.js";
import { checkOutput } from "../../page/round-reading.js";
import type { FileReview } from "../../rounds.js";
import type { ChangeData } from "../change-view.js";
import { showFailure } from "../dom.js";
import { api, sessionPath, status } from "./helpers.js";
import type { Page } from "./page.js";
import { readPage } from "./read.js";
import type { RunView } from "./shapes.js";

/** The same receipts as the conversation. Missing checks stay missing, including after personal acceptance. */
function evidence(run: RunView): string {
  const checks = roundChecks(run);
  const lines = [...checks.failed, ...(checks.passed ? [checks.passed] : [])].map(check => {
    const label = `<code translate="no">${escapeHtml(check.command)}</code> ${escapeHtml(checkWords(check))}`;
    const output = checkOutput(run.activity, check.call_id);
    return output ? `<li><details class="mw-disclosure"><summary>${label}</summary>${output}</details></li>` : `<li>${label}</li>`;
  });
  for (const item of writeCheckWords(checks.writes)) lines.push(`<li>${escapeHtml(item.text)}</li>`);
  return lines.length ? `<ul>${lines.join("")}</ul>` : escapeHtml(t.text(checks.none ? "coding.round.no-check" : "coding.review.missing"));
}

/** The reader stays on the exact run opened, including when the conversation goes on beside it. */
export function mountFileReview(page: Page) {
  const { lifetime, q, s } = page, footer = q("[data-coding-verdict]");
  let current: ChangeData | null = null;
  let revision = 0, fileIndex = 0;
  let reading: AbortController | undefined;
  lifetime.own(() => reading?.abort());
  const pending = new Set<string>();

  function show(data: ChangeData | null, revisit = false) {
    current = data;
    footer.replaceChildren();
    footer.hidden = true;
    const heading = q("#coding-change-title");
    heading.textContent = t.text("coding.change.title");
    if (!data?.change.files.length || data.change.origin.session_id !== s.current) return;
    const id = data.change.run_id, index = s.allRuns.findIndex(run => run.ref.run_id === id), run = s.allRuns[index];
    if (!run || run.light) return;
    heading.textContent = t.text("coding.review.title", { number: index + 1 });
    footer.hidden = false;
    if (!data.change.applied || run.phase !== "completed") {
      footer.textContent = t.text("coding.review.unavailable");
      return;
    }
    revision = run.file_review?.revision ?? 0;
    const saved = !revisit && run.file_review?.status;
    const note = saved ? t.text(saved === "accepted" ? "coding.review.accepted" : "coding.review.returned")
      : t.text("coding.review.scope", { number: index + 1 });
    const controls = saved ? renderButton({ variant: "secondary", label: t.text("coding.review.revisit"), attrs: { "data-review-do": "revisit" } })
      : renderButton({ variant: "ghost", label: t.text("coding.review.return"), attrs: { "data-review-do": "needs-work" } })
        + renderButton({ variant: "primary", label: t.text("coding.review.accept"), attrs: { "data-review-do": "accepted" } });
    const file = data.change.files[fileIndex];
    const source = file && file.kind !== "deleted" && typeof file.review.after_text === "string"
      ? renderButton({ variant: "link", icon: "code", label: t.text("coding.review.source"), attrs: { "data-review-do": "source", title: file.path } }) : "";
    footer.innerHTML = `<div class="coding-verdict-evidence">${evidence(run)}</div>
      <p role="status">${escapeHtml(note)}</p><div class="coding-verdict-actions">${source}${renderButton({ variant: "link", icon: "globe", label: t.text("coding.review.browser"), attrs: { "data-coding-env-action": "open-browser" } })}
      ${controls}</div>`;
    if (pending.has(id)) busy();
  }

  function busy() {
    for (const button of footer.querySelectorAll<HTMLButtonElement>("[data-review-do]")) button.disabled = true;
    footer.querySelector("p")!.textContent = t.text("coding.review.pending");
  }

  /** Keep the loaded page and the visible row in sync, even when the round has left the latest window. */
  function remember(id: string, review: FileReview) {
    const index = s.allRuns.findIndex(item => item.ref.run_id === id), run = s.allRuns[index];
    if (run && (run.file_review?.revision ?? 0) < review.revision) {
      const updated = { ...run, file_review: review };
      s.allRuns[index] = updated;
      if (s.olderViews.has(id)) s.olderViews.set(id, updated);
      s.windowRuns = s.windowRuns.map(item => item.ref.run_id === id ? updated : item);
      page.refs.hooks.drawRounds(page, [updated]);
    }
    return index;
  }

  async function decide(data: ChangeData, action: FileReview["status"]) {
    const { run_id: id, files, origin } = data.change, session = origin.session_id;
    if (pending.has(id) || session !== s.current) return;
    pending.add(id);
    busy();
    const here = () => lifetime.alive && s.current === session && current?.change.run_id === id;
    try {
      const { review } = await api<{ review: FileReview }>(page, sessionPath(session, id) + "/file-review", "POST",
        { action, revision, reviews: files.map(file => file.review.review_id) });
      if (!lifetime.alive || s.current !== session) return;
      const index = remember(id, review);
      if (!here() || index < 0) return;
      if (review.status === "needs-work") {
        page.refs.changeReview.close();
        status(page, t.text("coding.review.rework", { number: index + 1 }));
        page.refs.composer.focus();
      } else {
        pending.delete(id);
        show(current);
        footer.querySelector<HTMLButtonElement>("[data-review-do]")?.focus({ preventScroll: true });
      }
    } catch (error) {
      if (!here()) return;
      // A lost response might be a saved decision. Read the session before offering another write.
      const note = footer.querySelector("p");
      if (note) showFailure(note, error);
      const actions = footer.querySelector(".coding-verdict-actions");
      if (actions) actions.innerHTML = renderButton({ label: t.text("coding.review.verify"), attrs: { "data-review-do": "verify" } });
    } finally { pending.delete(id); }
  }

  lifetime.listen(footer, "click", async event => {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-review-do]") : null;
    if (!button || button.disabled || !current) return;
    const action = button.dataset.reviewDo, data = current;
    if (action === "source") {
      const file = data.change.files[fileIndex];
      if (!file || typeof file.review.after_text !== "string" || s.current !== data.change.origin.session_id) return;
      reading?.abort();
      reading = new AbortController();
      const origin = { signal: reading.signal, back: () => button.focus({ preventScroll: true }) };
      // Hand over the exact recorded text, even when a later turn has changed the same path.
      const preview = { title: file.path, meta: q("#coding-change-title").textContent, media_type: "text/plain", text: file.review.after_text, origin };
      document.dispatchEvent(new CustomEvent("molis:side-open", { cancelable: true, detail: { tab: "files", focus: true, target: { preview } } }));
    }
    if (action === "revisit") show(data, true);
    if (action === "accepted" || action === "needs-work") await decide(data, action);
    if (action === "verify") {
      button.disabled = true;
      // Read exactly this round. Reopening the session here could replace an unsent draft.
      const { run_id: id, origin } = data.change;
      const index = s.allRuns.findIndex(run => run.ref.run_id === id);
      try {
        const { runs } = await readPage(page, origin.session_id, index + 1, 1);
        if (!lifetime.alive || data !== current || s.current !== origin.session_id) return;
        const run = runs[0];
        if (run?.ref.run_id !== id) {
          footer.textContent = t.text("coding.review.changed");
          return;
        }
        if (run.file_review) remember(id, run.file_review);
        show(data);
      } catch (error) {
        const note = footer.querySelector("p");
        if (note && current === data) showFailure(note, error);
      } finally { button.disabled = false; }
    }
  });
  return (data: ChangeData | null, index = 0) => {
    reading?.abort();
    fileIndex = index;
    show(data);
  };
}
