import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AssistantRound, AssistantRoundsPage, AssistantWork, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { icon, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { esc, readText, showFailure, when } from "./common.js";
import { openSide } from "./side.js";

const page = globalThis as typeof globalThis & { molisWorkRequest: UiRequest };
const WORKS_PAGE_SIZE = 20;
const PERSONAL = "personal";

export interface PickedConversationTurn {
  readonly project_id: string;
  readonly work_id: string;
  readonly run_id: string;
  readonly round: AssistantRound;
}

const isAbortError = (error: unknown) =>
  typeof error === "object" && error !== null && (error as { name?: unknown }).name === "AbortError";

/**
 * Right-hand picker for pulling a past assistant conversation turn into a draft evaluation question.
 * Reuses `GET /api/assistant/works`, `GET /api/assistant/works/:id`, and cursor pagination for earlier rounds.
 */
export function openImportPicker(root: HTMLElement, onPick: (picked: PickedConversationTurn) => void): void {
  const controller = new AbortController();
  const side = openSide(root, readText("workbench.settings-evaluation.import-conversation"), "");
  side.signal.addEventListener("abort", () => controller.abort(), { once: true });
  let ticket = 0;

  let works: AssistantWork[] = [];
  let worksCursor: string | null = null;
  let worksPhase: "loading" | "ready" | "error" = "loading";
  let worksLoadingMore = false;

  let selectedWork: AssistantWork | null = null;
  let rounds: AssistantRound[] = [];
  let roundsCursor: string | undefined;
  let roundsPhase: "loading" | "ready" | "error" = "loading";
  let roundsLoadingMore = false;

  const isAlive = (id: number) => !controller.signal.aborted && id === ticket && side.body.isConnected;
  const userRounds = (list: readonly AssistantRound[]) => list.filter(round => round.written_by !== "host" && round.text.trim());
  const restoreSideFocus = (selector: string) => {
    const sideEl = side.body.parentElement;
    if (!sideEl || sideEl.contains(document.activeElement)) return;
    (side.body.querySelector<HTMLElement>(selector) ?? sideEl.querySelector<HTMLElement>("[data-ev-side-close]"))?.focus();
  };

  const drawWorks = () => {
    if (worksPhase === "loading" && !works.length) {
      side.body.innerHTML = `<p class="ev-low mw-loading" role="status">${esc(readText("workbench.settings-evaluation.loading"))}</p>`;
      return;
    }
    if (worksPhase === "error" && !works.length) {
      side.body.innerHTML = `<p class="ev-problem" role="alert">${esc(readText("workbench.settings-evaluation.import-load-failed"))}</p>
        <div class="ev-import-more">${renderButton({ variant: "secondary", label: readText("common.control.retry"), attrs: { "data-ev-import-retry-works": "" } })}</div>`;
      return;
    }
    const rows = works.map(work => {
      const date = when(work.updated_at, "month-day");
      const meta = work.scope_title ? `${work.scope_title} · ${date}` : date;
      return `<button type="button" class="ev-q" data-ev-import-work="${esc(work.work_id)}"><span class="ev-q__title">${esc(work.title)}</span><span class="ev-q__note">${esc(meta)}</span></button>`;
    }).join("");
    const empty = !works.length ? `<p class="ev-low ev-small">${esc(readText("workbench.settings-evaluation.import-empty"))}</p>` : "";
    const more = worksCursor
      ? `<div class="ev-import-more">${renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.import-more"), attrs: { "data-ev-import-more-works": "" }, disabled: worksLoadingMore })}</div>`
      : "";
    side.body.innerHTML = `<div class="ev-import-list">${rows}${empty}</div>${more}`;
  };

  const drawRounds = () => {
    const work = selectedWork!;
    const back = `<button type="button" class="ev-link ev-small ev-import-back" data-ev-import-back>${icon("chevron-left")}<span>${esc(readText("workbench.settings-evaluation.import-back"))}</span></button>`;
    const heading = `<p class="ev-q-title">${esc(work.title)}</p>`;
    if (roundsPhase === "loading" && !rounds.length) {
      side.body.innerHTML = `${back}${heading}<p class="ev-low mw-loading" role="status">${esc(readText("workbench.settings-evaluation.loading"))}</p>`;
      return;
    }
    if (roundsPhase === "error" && !rounds.length) {
      side.body.innerHTML = `${back}${heading}<p class="ev-problem" role="alert">${esc(readText("workbench.settings-evaluation.import-turns-load-failed"))}</p>
        <div class="ev-import-more">${renderButton({ variant: "secondary", label: readText("common.control.retry"), attrs: { "data-ev-import-retry-rounds": "" } })}</div>`;
      return;
    }
    const rows = rounds.map(round =>
      `<button type="button" class="ev-q" data-ev-import-round="${esc(round.run_id)}"><span class="ev-q__title">${esc(round.text)}</span><span class="ev-q__note">${esc(when(round.started_at, "month-day"))}</span></button>`
    ).join("");
    const lead = rounds.length ? `<p class="ev-low ev-small ev-import-lead">${esc(readText("workbench.settings-evaluation.import-pick-turn"))}</p>` : "";
    const empty = !rounds.length ? `<p class="ev-low ev-small">${esc(readText("workbench.settings-evaluation.import-turns-empty"))}</p>` : "";
    const more = roundsCursor
      ? `<div class="ev-import-more">${renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.import-more"), attrs: { "data-ev-import-more-rounds": "" }, disabled: roundsLoadingMore })}</div>`
      : "";
    side.body.innerHTML = `${back}${heading}${lead}<div class="ev-import-list">${rows}${empty}</div>${more}`;
  };

  const loadWorks = async (cursor: string | null) => {
    const id = ++ticket;
    if (cursor) { worksLoadingMore = true; drawWorks(); }
    else { worksPhase = "loading"; drawWorks(); }
    const query = new URLSearchParams({ page_size: String(WORKS_PAGE_SIZE), ...(cursor ? { cursor } : {}) });
    try {
      const listed = await page.molisWorkRequest<Page<AssistantWork>>("/api/assistant/works?" + query.toString(), {
        control: true,
        signal: controller.signal,
        fallback: readText("workbench.settings-evaluation.import-load-failed"),
      });
      if (!isAlive(id) || selectedWork) return;
      const withRounds = listed.items.filter(work => work.session_id !== null);
      const seen = new Set(works.map(work => work.work_id));
      works = cursor ? [...works, ...withRounds.filter(work => !seen.has(work.work_id))] : withRounds;
      worksCursor = listed.next_cursor;
      worksPhase = "ready";
      worksLoadingMore = false;
      drawWorks();
      restoreSideFocus("[data-ev-import-work],[data-ev-import-more-works]");
    } catch (error) {
      if (!isAlive(id) || isAbortError(error) || selectedWork) return;
      worksLoadingMore = false;
      if (!cursor) worksPhase = "error";
      drawWorks();
      restoreSideFocus("[data-ev-import-retry-works],[data-ev-import-more-works]");
      showFailure(error);
    }
  };

  const loadRounds = async (work: AssistantWork, before?: string) => {
    const id = ++ticket;
    if (before) { roundsLoadingMore = true; drawRounds(); }
    else { roundsPhase = "loading"; drawRounds(); }
    const base = (work.scope.project_id === PERSONAL ? "/api" : "/projects/" + encodeURIComponent(work.scope.project_id) + "/api") + "/assistant/works/" + encodeURIComponent(work.work_id);
    const url = before ? base + "/rounds?before=" + encodeURIComponent(before) : base;
    try {
      const response = before
        ? await page.molisWorkRequest<AssistantRoundsPage>(url, { control: true, signal: controller.signal, fallback: readText("workbench.settings-evaluation.import-turns-load-failed") })
        : await page.molisWorkRequest<AssistantWorkView>(url, { control: true, signal: controller.signal, fallback: readText("workbench.settings-evaluation.import-turns-load-failed") });
      if (!isAlive(id) || selectedWork?.work_id !== work.work_id) return;
      const incoming = userRounds([...response.rounds].reverse());
      const seen = new Set(rounds.map(round => round.run_id));
      rounds = before ? [...rounds, ...incoming.filter(round => !seen.has(round.run_id))] : incoming;
      roundsCursor = response.earlier_rounds;
      roundsPhase = "ready";
      roundsLoadingMore = false;
      drawRounds();
      if (!before) side.body.querySelector<HTMLElement>("[data-ev-import-round],[data-ev-import-back]")?.focus();
      else restoreSideFocus("[data-ev-import-round],[data-ev-import-more-rounds],[data-ev-import-back]");
    } catch (error) {
      if (!isAlive(id) || isAbortError(error) || selectedWork?.work_id !== work.work_id) return;
      roundsLoadingMore = false;
      if (!before) roundsPhase = "error";
      drawRounds();
      restoreSideFocus("[data-ev-import-retry-rounds],[data-ev-import-more-rounds],[data-ev-import-back]");
      showFailure(error);
    }
  };

  side.body.addEventListener("click", event => {
    const target = (event.target as Element).closest<HTMLElement>(
      "[data-ev-import-work],[data-ev-import-more-works],[data-ev-import-retry-works],[data-ev-import-back],[data-ev-import-round],[data-ev-import-more-rounds],[data-ev-import-retry-rounds]",
    );
    if (!target) return;
    const data = target.dataset;
    if (data.evImportRetryWorks !== undefined) void loadWorks(null);
    else if (data.evImportMoreWorks !== undefined && worksCursor) void loadWorks(worksCursor);
    else if (data.evImportWork !== undefined) {
      const work = works.find(item => item.work_id === data.evImportWork);
      if (!work) return;
      selectedWork = work;
      rounds = [];
      roundsCursor = undefined;
      void loadRounds(work);
    } else if (data.evImportBack !== undefined) {
      ++ticket;
      selectedWork = null;
      rounds = [];
      roundsCursor = undefined;
      roundsLoadingMore = false;
      drawWorks();
      side.body.querySelector<HTMLElement>("[data-ev-import-work]")?.focus();
    } else if (data.evImportRetryRounds !== undefined && selectedWork) void loadRounds(selectedWork);
    else if (data.evImportMoreRounds !== undefined && selectedWork && roundsCursor) void loadRounds(selectedWork, roundsCursor);
    else if (data.evImportRound !== undefined && selectedWork) {
      const round = rounds.find(item => item.run_id === data.evImportRound);
      if (!round) return;
      const picked: PickedConversationTurn = { project_id: selectedWork.scope.project_id, work_id: selectedWork.work_id, run_id: round.run_id, round };
      side.close();
      onPick(picked);
    }
  });

  void loadWorks(null);
}
