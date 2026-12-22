import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { adoptList, adoptRuns, openRun, readList, readRuns, remember, settle } from "./flow.js";
import { label, toast, type InstanceAnswer, type PreviewAnswer, type WorkflowsPage } from "./page.js";
import { drawRun } from "./run.js";
export { dataHtml, safeHttpUrl } from "./run.js";

const uiText = globalThis.t;

/**
 * Hands the content over: a manual link first shows what will be handed, the others go on at once. `station` retries the station a
 * judgment stopped at (the run goes on again only through that action).
 */
export async function resumeRun(page: WorkflowsPage, index: number, manual?: { title: string; body: string }, options: { retry?: boolean; station?: boolean } = {}) {
  const { ui, view } = page;
  if (ui.busy) return;
  const run = ui.instance!, link = run.chain.links[index]!, revision = page.navId;
  const current = () => page.navId === revision && ui.instance?.instance_id === run.instance_id;
  const pending = run.steps[index]!.pending;
  const previewing = !pending && link.kind === "manual" && !manual;
  const busy = ui.busy = { index, kind: previewing ? "preview" as const : "handoff" as const }; drawRun(page);
  let finished = false;
  try {
    if (previewing) {
      const preview = await page.api<PreviewAnswer>("/instances/" + run.instance_id + "/preview", { from: index });
      if (!current()) return;
      ui.handoff = { index, mode: "manual", input: preview.input, draft: { title: preview.input.title, body: preview.input.body } };
    } else {
      const answer = options.station ? await page.api<InstanceAnswer>("/instances/" + run.instance_id + "/retry", { updated_at: run.updated_at })
        : await page.api<InstanceAnswer>("/instances/" + run.instance_id + "/continue", { from: index, updated_at: run.updated_at,
          ...(!pending ? manual : {}), ...(options.retry ? { retry_action: true } : {}) });
      if (!current()) return;
      ui.instance = answer.instance; ui.handoff = null; ui.step = answer.instance.current;
      // Only when this call's own handoff took the run to its end: an answer kept aside because another call handed on first is not.
      finished = run.status !== "done" && answer.instance.status === "done"
        && (answer.instance.steps[index]?.kept_handoffs?.length ?? 0) === (run.steps[index]?.kept_handoffs?.length ?? 0);
      if (answer.instance.steps[index]?.handoff) {
        const target = run.chain.stations[index + 1]!;
        toast(page, target.action ? uiText.text("workflows.toast.action-ran", { action: target.action.title }) : uiText.text("workflows.toast.handed-to", { next: label(page, target) }));
      }
      refreshFlow(page);
    }
  } catch (error) {
    if (!current() || isAbort(error)) return;
    const check = async () => {
      const draft = ui.handoff;
      await openRun(page, run.instance_id, undefined, revision);
      if (current() && ui.instance?.status === "active" && ui.instance.current === index && !ui.instance.steps[index]?.pending && draft) {
        ui.handoff = draft;
        drawRun(page);
      }
    };
    page.failure(error, uiText.text("workflows.error.request"), {
      // The run moved on since (a check read it again): show it as it is now rather than hand it over a second time.
      retry: manual ? undefined : () => {
        if (!current() || ui.busy) return;
        if (ui.instance?.updated_at === run.updated_at) void resumeRun(page, index, manual, options);
        else void check().catch(page.failure);
      },
      check_result: () => {
        if (current() && !ui.busy) void check().catch(page.failure);
      },
    });
    if (!previewing) await check().catch(() => undefined);
  } finally {
    const ownedBusy = ui.busy === busy;
    if (ownedBusy) ui.busy = null;
    if (current()) {
      remember(page); drawRun(page);
      // The person's own handoff took the run to its end: the moment is marked once, on the run's status.
      const status = finished ? view.querySelector(".wf-run__status") : null;
      if (status) window.molisCraft?.celebrate(status);
      if (previewing) view.querySelector<HTMLElement>("[data-wf-manual] input[name=title]")?.focus();
    } else if (ownedBusy && page.root.dataset.wfMode === "instance") drawRun(page);
    void settle(page);
  }
}

/** The workflow's runs and the list's counts, read again after a run moved. */
export function refreshFlow(page: WorkflowsPage) {
  const { ui } = page;
  if (!ui.workflow) return;
  const id = ui.workflow.workflow_id, revision = page.navId;
  readRuns(page, id).then((answer) => { if (page.navId === revision && ui.workflow?.workflow_id === id) adoptRuns(ui, answer); }).catch(() => undefined);
  readList(page).then((answer) => { if (page.navId === revision) adoptList(page, answer); }).catch(() => undefined);
}

export function selectStep(page: WorkflowsPage, index: number) {
  const { ui } = page;
  if (!ui.instance || index === ui.step) return;
  page.navId++; ui.busy = null; ui.step = index; ui.handoff = null;
  remember(page); drawRun(page);
  void settle(page);
}

export function cancelHand(page: WorkflowsPage) {
  if (page.ui.busy) return;
  page.ui.handoff = null; drawRun(page);
  page.view.querySelector<HTMLElement>("[data-wf-action=continue]")?.focus({ preventScroll: true });
  void settle(page);
}
