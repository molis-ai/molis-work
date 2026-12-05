import { installCommands } from "./commands.js";
import { installCompose } from "./compose.js";
import { installConnections, loadConnections, syncSaving } from "./connections.js";
import { installLimits } from "./limits.js";
import { ensureContext, loadJobs } from "./jobs.js";
import { createPage } from "./page.js";
import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { IMAGES_DIRECTORY_TOPIC } from "../refresh.js";
import type { ImagesHost, ImagesPage } from "./types.js";

const uiText = globalThis.t;

async function refreshPage(page: ImagesPage, { target, signal }: RefreshEvent): Promise<void> {
  if (signal.aborted) return;
  if (target?.topics && !target.topics.some(topic => topic === "self" || topic === IMAGES_DIRECTORY_TOPIC)) return;
  ensureContext(page);
  const subjects = target?.subjects;
  const ids = subjects?.filter(subject => subject.kind === "image_job").map(subject => subject.id);
  const services = !subjects || subjects.some(subject => subject.kind === "person_setting" || subject.kind === "image_connection");
  await Promise.all([
    services ? loadConnections(page, signal) : undefined,
    !ids || ids.length ? loadJobs(page, signal, { ids }) : undefined,
  ]);
}

/** The Images page: drafts live in the browser; jobs and credentials belong to the local host. */
export function mountImages(host: ImagesHost): void {
  const root = document.querySelector<HTMLElement>("[data-images=workbench]");
  if (!root) return;
  const life = host.mountPluginClient(root);
  if (!life) return;
  const page = createPage(host, life, root);
  installConnections(page);
  installLimits(page);
  installCompose(page);
  installCommands(page);
  // The stage stays as the workbench set it (its list first); the composer opens from 新建图片 or a chosen record. Since the
  // client loads when its surface opens (#150), expanding here would override the workbench's own choice.
  page.restoreDraft();
  page.syncGenerate();
  syncSaving(page);
  const unsubscribe = host.onRefresh?.(event => refreshPage(page, event));
  if (unsubscribe) life.own(unsubscribe);
  let firstVisit = true;
  life.whenVisible(signal => {
    page.s.connectionCardSignal = signal;
    if (!firstVisit && unsubscribe) return;
    const trigger = firstVisit ? "manual" : "visible";
    firstVisit = false;
    void refreshPage(page, { trigger, signal }).catch((error: unknown) => {
      if (!signal.aborted) page.say(error instanceof Error && error.message ? error.message : uiText.text("images.error.request"), true);
    });
  });
}
