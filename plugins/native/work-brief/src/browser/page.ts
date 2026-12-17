import type { UiFailureSteps, UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import { renderToast } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { BriefPage, BriefPageState, WorkBriefHost } from "./types.js";

const uiText = globalThis.t;

/** The style sheet, minified: the package's build script defines it (`--define:WORK_BRIEF_CSS`, from src/styles.ts). */
declare const WORK_BRIEF_CSS: string;

/** The actions the page calls, by their versions, as Work Brief's Manifest declares them. */
const VERSIONS: Readonly<Record<string, number>> = {
  "work-brief.briefs.get": 1,
  "work-brief.versions.list": 1,
  "work-brief.briefs.refresh": 1,
  "work-brief.briefs.edit": 1,
  "work-brief.proposals.resolve": 1,
  "work-brief.versions.fix": 1,
  "work-brief.next.run": 1,
  "work-brief.next.set": 1,
};

export const failureOf = (error: unknown) => error as Partial<UiRequestFailure> & { details?: Record<string, unknown> };
export const isAbort = (error: unknown) => error instanceof Error && error.name === "AbortError";

function initialState(): BriefPageState {
  return { loading: true, briefId: null, error: "", head: null, headRead: 0, history: null, historyRead: 0, historyLoading: false,
    old: null, thenNow: "then", pop: "", editing: "", picks: {}, delta: null, busy: "" };
}

/** Keep the host's frame root and build the reading area before the first saved brief arrives. */
export function briefPage(host: WorkBriefHost, render: (page: BriefPage) => void): BriefPage | null {
  const { root } = host;
  const scope = host.mountPluginClient(root);
  if (!scope) return null;
  root.dataset.workBrief = "workbench";
  root.dataset.workBriefStageShell = "";
  root.dataset.expanded = "false";
  root.dataset.workSurfaceLabel = uiText.text("work-brief.view.brief");
  root.innerHTML = `<div class="wb mw-layout-primitives" data-work-brief-body aria-live="polite"><p class="wb-muted" aria-busy="true">${uiText("work-brief.page.loading")}</p></div>`;
  const body = root.querySelector<HTMLElement>("[data-work-brief-body]")!;
  const style = document.createElement("style");
  style.textContent = WORK_BRIEF_CSS;
  root.appendChild(style);
  const toasts = document.createElement("div");
  toasts.className = "wb-toasts";
  toasts.setAttribute("aria-live", "polite");
  root.appendChild(toasts);
  scope.own(() => { style.remove(); toasts.remove(); });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let resumeRefresh: (() => void) | undefined;
  const page: BriefPage = {
    host, scope, root, body, state: initialState(),
    render() {
      render(page);
      if (!page.state.editing && !page.state.busy) resumeRefresh?.();
    },
    whenIdle(signal) {
      if (signal.aborted || (!page.state.editing && !page.state.busy)) return Promise.resolve();
      // The host delivers one refresh at a time, including while this handler waits for the editor.
      return new Promise(resolve => {
        const resume = () => { signal.removeEventListener("abort", resume); resumeRefresh = undefined; resolve(); };
        resumeRefresh = resume;
        signal.addEventListener("abort", resume, { once: true });
      });
    },
    async call<O>(capability: string, input: unknown): Promise<O> {
      const version = VERSIONS[capability];
      if (version === undefined) throw new Error(`unknown action ${capability}`);
      try { return await host.invokeAction<O>({ capability_id: capability }, input); }
      catch (error) {
        const failure = failureOf(error);
        const answer = failure.body as { details?: Record<string, unknown> } | undefined;
        if (answer?.details) Object.assign(failure, { details: answer.details });
        // A refusal for who-may-read reasons is said as the platform says it; a missing answer is said plainly.
        const refusal = host.readRefusal(failure.status ?? 0, failure.code);
        if (refusal) failure.message = refusal;
        else if (failure.status === 0) failure.message = uiText.text("work-brief.error.no-answer");
        throw error;
      }
    },
    toast(message: string, failed = false) {
      toasts.innerHTML = renderToast({ message, tone: failed ? "danger" : "success" });
      clearTimeout(timer);
      timer = setTimeout(() => { toasts.innerHTML = ""; }, failed ? 6000 : 2600);
    },
    failure(error: unknown, steps?: UiFailureSteps) {
      toasts.innerHTML = renderToast({ message: "", tone: "danger" });
      const words = toasts.querySelector<HTMLElement>("[data-slot=toast] > span");
      if (words) molisWorkRequest.show(words, error, uiText.text("work-brief.error.failed"), steps);
      // Held while pointed at or focused, as the platform's toast is, so its step never leaves from under the pointer.
      const toast = toasts.firstElementChild;
      const later = () => { timer = setTimeout(() => { if (toast?.matches(":hover, :focus-within")) later(); else toasts.innerHTML = ""; }, 8000); };
      clearTimeout(timer);
      later();
    },
    run(work: () => Promise<unknown>) {
      void Promise.resolve().then(work).catch((error: unknown) => {
        if (scope.signal.aborted || isAbort(error)) return;
        page.state.busy = "";
        // A write whose outcome is not known is checked by reading the brief again, never by doing it again.
        const recheck = page.recheck;
        page.failure(error, recheck ? { check_result: () => page.run(recheck) } : undefined);
        page.render();
      });
    },
  };
  scope.own(() => clearTimeout(timer));
  return page;
}
