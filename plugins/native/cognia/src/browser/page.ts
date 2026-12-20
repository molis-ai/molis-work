import type { UiFailureSteps } from "@molis-ai/molis-work-contracts/platform/ui";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { DraftStore } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { createPageWork } from "@molis-ai/molis-work-plugin-sdk/page-work";
import { dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cogniaApi } from "./request.js";
import type { CogniaClientHost, CogniaPage } from "./types.js";

export type { CogniaPage } from "./types.js";
const uiText = globalThis.t;

export function cogniaPage(host: CogniaClientHost, root: HTMLElement): CogniaPage {
  const page: CogniaPage = {
    host, root, api: cogniaApi(host), work: createPageWork(root), drafts: new DraftStore(host.drafts, { changed: () => page.editing?.follow() }), dialog: part<HTMLDialogElement>(root, "[data-cognia-dialog]"),
    state: { materials: [], domains: [], sources: [], drafts: [], ai_available: false, ai_unavailable_reason: null },
    picks: new Set(), paintPicks: () => {}, cur: null, drawn: "", draft: null, editing: null, trail: [], asks: [], modelReady: false, loaded: false, listFailed: false, seq: 0, nextCursor: null, filterKey: "",
    timer: undefined, listScroll: 0, listFocus: null,
  };
  return page;
}

/** A required element inside another. */
export function part<T extends HTMLElement = HTMLElement>(root: ParentNode, selector: string): T {
  const node = root.querySelector<T>(selector);
  if (!node) throw new Error(`Cognia page is missing ${selector}`);
  return node;
}
/** A required element of the mounted page. */
export const q = <T extends HTMLElement = HTMLElement>(page: Pick<CogniaPage, "root">, selector: string): T => part<T>(page.root, selector);

/** One line at the foot of the page. An empty one clears it: the person's next step does, not what the page reads by itself. */
export function notice(page: CogniaPage, message: string): void {
  const el = q(page, "[data-cognia-notice]");
  page.listFailed = false;
  el.hidden = !message;
  el.textContent = message;
}
/** A failure there, as the platform shows one: its words, its diagnostic ID and the next step it names that `steps` can take. */
export function noticeFailure(page: CogniaPage, error: unknown, steps?: UiFailureSteps): void {
  if (!page.host.scope.alive || isAbort(error)) return;
  const el = q(page, "[data-cognia-notice]");
  page.listFailed = false;
  el.hidden = false;
  molisWorkRequest.show(el, error, undefined, steps);
}

export const filterValue = (page: CogniaPage, name: "search" | "domain" | "source"): string => q<HTMLInputElement>(page, `[data-cognia-${name}]`).value;
export const domainName = (page: CogniaPage, id: string | null): string => page.state.domains.find(domain => domain.id === id)?.name ?? "";

/** The time of day for today, the day otherwise. */
export function whenOf(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return uiText.text("common.generated.formatted", { value: dateArg(iso, date.toDateString() === new Date().toDateString() ? "time" : "month-day") });
}
