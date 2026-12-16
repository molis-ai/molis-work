import type { UiFailureSteps, UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import { DraftStore } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { renderToast } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { RiskHost, RiskPage, RiskPageState } from "./types.js";

const uiText = globalThis.t;

/** The style sheet, minified: the package's build script defines it (`--define:RISK_CSS`, from src/styles.ts). */
declare const RISK_CSS: string;

/** The risk actions the page calls, by the versions the Manifest declares. */
const VERSIONS: Readonly<Record<string, number>> = {
  "risk.list": 1,
  "risk.get": 1,
  "risk.create": 1,
  "risk.update": 1,
  "risk.status.set": 1,
  "risk.links.add": 1,
  "risk.links.remove": 1,
  "risk.notes.add": 1,
  "risk.review.get": 1,
  "risk.review.schedule": 1,
  "risk.review.enabled": 1,
  "risk.review.cancel": 1,
  "risk.links.find": 1,
};

export const failureOf = (error: unknown) => error as Partial<UiRequestFailure> & { details?: Record<string, unknown> };
export const isAbort = (error: unknown) => error instanceof Error && error.name === "AbortError";
/** Refused for who may do it: an action's forbidden kind (packages/contracts/src/platform/action-errors.ts) answers 403 with an
 * `actions.` code. A 403 of the Host's own (its control token, the page's origin) or a session that is not signed in or not this
 * Home's is not about this person and this risk, so it is not said as one. */
const SESSION_REFUSALS = new Set(["actions.unauthenticated", "actions.home_mismatch"]);
export const isPermission = (error: unknown) => {
  const { status, code } = failureOf(error);
  return status === 403 && typeof code === "string" && code.startsWith("actions.") && !SESSION_REFUSALS.has(code);
};

function initialState(): RiskPageState {
  return { view: "overview", filter: { status: "open", impact: "", owner_name: "", linked: "", linkedSubject: null, linkedLabel: "" }, rows: [], anyClosed: false, owners: [], next: null, overviewError: "",
    loading: true, record: null, recordError: "", review: null, reviewError: "", recordId: "", editing: false, pop: "", busy: false,
    overviewEpoch: 0, recordEpoch: 0, noteDraft: "" };
}

/** The page the parts share, on the root the server drew; null when this view is not on the page. */
export function riskPage(host: RiskHost, render: (page: RiskPage) => void): RiskPage | null {
  const root = host.root || document.querySelector<HTMLElement>('[data-risk="workbench"]');
  const body = root?.querySelector<HTMLElement>("[data-risk-body]");
  if (!root || !body) return null;
  const scope = host.mountPluginClient(root);
  if (!scope) return null;
  const style = document.createElement("style");
  style.textContent = RISK_CSS;
  root.appendChild(style);
  const toasts = document.createElement("div");
  toasts.className = "rk-toasts";
  toasts.setAttribute("aria-live", "polite");
  root.appendChild(toasts);
  scope.own(() => { style.remove(); toasts.remove(); });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const page: RiskPage = {
    host, scope, root, body, side: root.hasAttribute("data-risk-side"), state: initialState(), drafts: new DraftStore(host.drafts), note: null,
    render: () => { if (scope.alive) render(page); },
    async call<O>(capability: string, input: unknown): Promise<O> {
      const version = VERSIONS[capability];
      if (version === undefined) throw new Error(`unknown action ${capability}`);
      try { return await host.invokeAction<O>({ capability_id: capability }, input); }
      catch (error) {
        const failure = failureOf(error);
        const body = failure.body as { details?: Record<string, unknown> } | undefined;
        if (body?.details) Object.assign(failure, { details: body.details });
        // A refusal for who-may-read reasons is said as the platform says it; a missing answer is said plainly.
        const refusal = host.readRefusal(failure.status ?? 0, failure.code);
        if (refusal) failure.message = refusal;
        else if (failure.status === 0) failure.message = uiText.text("risk.error.no-answer");
        throw error;
      }
    },
    toast(message: string, failed = false) {
      if (!scope.alive) return;
      toasts.innerHTML = renderToast({ message, tone: failed ? "danger" : "success" });
      clearTimeout(timer);
      timer = setTimeout(() => { if (scope.alive) toasts.innerHTML = ""; }, failed ? 6000 : 2600);
    },
    failure(error: unknown, steps?: UiFailureSteps) {
      if (!scope.alive) return;
      toasts.innerHTML = renderToast({ message: "", tone: "danger" });
      const words = toasts.querySelector<HTMLElement>("[data-slot=toast] > span");
      if (words) molisWorkRequest.show(words, error, uiText.text("risk.error.failed"), steps);
      // Held while pointed at or focused, as the platform's toast is, so its step never leaves from under the pointer.
      const toast = toasts.firstElementChild;
      const later = () => { timer = setTimeout(() => { if (!scope.alive) return; if (toast?.matches(":hover, :focus-within")) later(); else toasts.innerHTML = ""; }, 8000); };
      clearTimeout(timer);
      later();
    },
    run(work: () => Promise<unknown>) {
      void Promise.resolve().then(work).catch((error: unknown) => {
        if (!scope.alive || isAbort(error)) return;
        page.state.busy = false;
        // A write whose outcome is not known is checked by reading the page again, never by doing it again.
        const recheck = page.recheck;
        page.failure(error, recheck ? { check_result: () => page.run(recheck) } : undefined);
        page.render();
      });
    },
  };
  scope.own(() => clearTimeout(timer));
  return page;
}
