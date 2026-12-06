import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { statusOf } from "./dom.js";
import { drawFlow } from "./flow.js";
import { adoptList, adoptRuns, leaveUnreadable, readList, readRuns, remember } from "./nav.js";
import type { WorkflowsPage } from "./page.js";
import { drawRun } from "./run.js";
import { adoptFlow } from "./save.js";
import type { FlowAnswer, RunAnswer } from "./types.js";

const uiText = globalThis.t;

/** What the notices since the last read asked for: everything, or only what concerns the named workflows (and their runs). */
export interface RefreshWant { readonly signal: AbortSignal; readonly whole: boolean; readonly workflows: ReadonlySet<string> }

/**
 * How the page learns of changes made elsewhere (another tab, the Assistant, MCP, a run that failed after it wrote): the host's refresh
 * notice. The list is read again; the open workflow or run only when the notice names its workflow or names nothing.
 */
export function wireRefresh(page: WorkflowsPage) {
  const off = page.host.onRefresh?.(({ target, signal }: RefreshEvent) => {
    const subjects = target?.subjects;
    const named = subjects?.filter((subject) => subject.kind === "workflow").map((subject) => subject.id);
    // Only other kinds: a station's own page embedded in a run changed, and that page reads its change itself.
    if (subjects?.length && !named?.length) return;
    page.refreshWant = merged(page.refreshWant, { signal, whole: !named, workflows: new Set(named) });
    return settle(page);
  });
  if (off) page.host.scope.own(off);
  page.pop.addEventListener("toggle", () => { void settle(page); });
  page.dlg.addEventListener("close", () => { void settle(page); });
}

const merged = (previous: RefreshWant | null, next: RefreshWant): RefreshWant => !previous ? next
  : { signal: next.signal, whole: previous.whole || next.whole, workflows: new Set([...previous.workflows, ...next.workflows]) };

/** Something a reread would disturb: an edit not saved yet, a handoff on its way or being written, an open dialog, popover or drag. */
function busy(page: WorkflowsPage): boolean {
  const { ui } = page;
  return page.pendingEdits.size > 0 || [...page.edits.values()].some((edit) => edit.pending > 0) || ui.busy !== null || ui.handoff !== null
    || page.dlg.open || page.pop.matches(":popover-open") || page.dragging !== null;
}

/** Reads what a notice asked for, unless the person is in the middle of something: then once that settles (each of those calls this). */
export async function settle(page: WorkflowsPage): Promise<void> {
  const want = page.refreshWant;
  if (!want) return;
  // Before the first read the page has nothing to refresh; that read is current.
  if (!page.started || want.signal.aborted) { page.refreshWant = null; return; }
  if (busy(page)) return;
  page.refreshWant = null;
  try { await reread(page, want); }
  catch { /* What is shown stays; the next notice reads again. */ }
}

async function reread(page: WorkflowsPage, want: RefreshWant) {
  const { ui, root } = page;
  const { signal } = want, navigation = page.navId, mode = root.dataset.wfMode;
  const flow = mode === "workflow" ? ui.workflow : null, run = mode === "instance" ? ui.instance : null;
  const named = (id: string) => want.whole || want.workflows.has(id);
  const readFlow = flow && named(flow.workflow_id)
    ? Promise.all([page.api<FlowAnswer>("/" + flow.workflow_id), readRuns(page, flow.workflow_id)]).catch((error: unknown) => ({ error }))
    : null;
  const [list, opened, ran] = await Promise.all([readList(page), readFlow,
    run && named(run.workflow_id) ? page.api<RunAnswer>("/instances/" + run.instance_id) : null]);
  if (signal.aborted || page.navId !== navigation) return;
  // Something started while reading: it is read again once that settles, over what the person did meanwhile.
  if (busy(page)) { page.refreshWant = merged(want, page.refreshWant ?? want); return; }
  adoptList(page, list);
  if (opened && ui.workflow === flow && flow) {
    if ("error" in opened) {
      const status = statusOf(opened.error);
      if (status === 404 || status === 403) leaveUnreadable(page, flow.workflow_id, status === 403 ? messageOf(opened.error) : uiText.text("workflows.flow.gone"));
      return;
    }
    const [answer, runs] = opened;
    ui.workflow = adoptFlow(page, answer.workflow); adoptRuns(ui, runs); ui.ai = answer.ai_available;
    drawFlow(page);
  }
  const shown = ui.instance;
  // Never back to an older run than the one shown (a write of this page that answered while the read was on its way).
  if (ran && shown && run && shown.instance_id === run.instance_id && ran.instance.updated_at >= shown.updated_at) {
    const following = ui.step === shown.current;
    ui.instance = ran.instance; ui.instanceWorkflowTitle = ran.workflow_title; ui.ai = ran.ai_available;
    ui.step = following ? ran.instance.current : Math.min(ui.step, ran.instance.steps.length - 1);
    remember(page); drawRun(page);
  }
}
