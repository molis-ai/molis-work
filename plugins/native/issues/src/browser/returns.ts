import { renderResumePrompt } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { UiReturnOutcome } from "@molis-ai/molis-work-plugin-sdk";
import { retainDraft } from "./detail.js";
import { isAbort } from "./dom.js";
import { isPending } from "./page.js";
import type { Current, IssuesPage } from "./types.js";

const t = globalThis.t;

/** The step each kind of held thing was stopped at: a capture waits to be named, a record being edited to be sorted again. */
const STEP = { capture: "organize", issue: "review" } as const;

/**
 * The model settings, and back (specs/draft-and-return §4). A capture Issue could not name, or a record it could not sort again,
 * because there is no usable text model says so with the platform's 打开模型设置 (the failure's `open_model_settings`, on the row
 * and in the editor's note). Here that link goes through `host.returns.go`, with the capture or the record as the trip's object and
 * the step it was held at. Back with a model, the same capture or record is open in the editor and the platform's resume prompt offers
 * that step once: nothing is sent until the person presses it. Back without one, the page is as it was. A trip that ended after the
 * page was rebuilt (a reload) comes back through `arrived()` the same way.
 */
export function installReturns(page: IssuesPage): void {
  const { el, scope } = page;
  // Before the frame takes the link as a plain one (it does not take a click a page has already handled).
  scope.listen(el.root, "click", (event) => {
    const link = (event.target as Element).closest<HTMLElement>('a[data-molis-failure-step="open_model_settings"]');
    const target = link && heldBy(page, link);
    if (!target) return;
    event.preventDefault();
    page.run(() => goForModel(page, target));
  });
  page.run(async () => {
    const outcome = await page.host.returns.arrived();
    if (outcome) await back(page, outcome);
  });
}

/** The capture or record a model-settings link speaks for: the one in the editor, or the capture whose row it is under. */
function heldBy(page: IssuesPage, link: HTMLElement): Current | null {
  const { el, state } = page;
  if (link.closest("[data-issue-flag]")) return state.current;
  const id = link.closest("li")?.querySelector<HTMLElement>("[data-issue-id]")?.dataset.issueId;
  return el.list.contains(link) && id ? state.pending.find((item) => item.id === id) ?? null : null;
}

async function goForModel(page: IssuesPage, target: Current): Promise<void> {
  const kind = isPending(target) ? "capture" : "issue";
  // A capture's words stay with its row on this device (capture.ts); the trip carries only its name.
  if (isPending(target)) { if (page.state.current === target) retainDraft(page); else page.remember(); }
  let outcome: UiReturnOutcome;
  try {
    outcome = await page.host.returns.go({ kind: "model" }, { object: { kind, id: target.id }, step: STEP[kind] });
  } catch (error) {
    if (isAbort(error)) return;
    // The trip could not open (the settings are not reachable from here); the page's own words say so.
    throw new Error(t.text("issues.error.failed"));
  }
  await back(page, outcome);
}

async function back(page: IssuesPage, outcome: UiReturnOutcome): Promise<void> {
  const { state } = page;
  const object = outcome.carry.object;
  // Back without a model: the note and its way to the settings stay as they were.
  if (outcome.status !== "ready" || !object) return;
  const current = state.current, here = current?.id === object.id;
  // Something else being edited meanwhile keeps the editor; the capture's row still says what it waits for.
  if (!here && state.editing) return;
  if (object.kind === "capture" && outcome.carry.step === STEP.capture) {
    const item = state.pending.find((entry) => entry.id === object.id);
    if (!item || item.state !== "attention") return;
    if (current !== item) await page.open(item.id);
    if (state.current === item) offer(page, () => page.redo(item));
  } else if (object.kind === "issue" && outcome.carry.step === STEP.issue) {
    if (!current || isPending(current) || !here || !state.editing) {
      await page.open(object.id);
      const opened = state.current;
      if (!opened || isPending(opened) || opened.id !== object.id) return;
      state.editing = true;
      page.fill(opened);
      page.mode();
    }
    offer(page, () => page.reviewIssue());
  }
}

/** The platform's resume prompt over the editor, in place of the note that sent the person away; it goes after either answer. */
function offer(page: IssuesPage, step: () => Promise<void>): void {
  page.flag();
  const holder = document.createElement("div");
  holder.dataset.issueResume = "";
  holder.innerHTML = renderResumePrompt({ title: t.text("issues.resume.model-ready"), resume: t.text("issues.resume.organize"), dismiss: t.text("issues.resume.dismiss") });
  page.$("flag").before(holder);
  holder.querySelector<HTMLElement>("[data-resume-prompt=resume]")?.focus({ preventScroll: true });
  holder.addEventListener("click", (event) => {
    const choice = (event.target as Element | null)?.closest<HTMLElement>("[data-resume-prompt]")?.dataset.resumePrompt;
    if (!choice) return;
    holder.remove();
    if (choice === "resume") page.run(step);
    else page.el.detailInput.focus();
  });
}
