import { mountImagesWorkbench } from "./workbench.js";
import { installCommands } from "./commands.js";
import { installCompose } from "./compose.js";
import { installConnections, loadConnections, syncSaving } from "./connections.js";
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
  const { root } = host;
  const life = host.mountPluginClient(root);
  if (!life) return;
  mountImagesWorkbench(root);
  const page = createPage(host, life, root);
  installConnections(page);
  installCompose(page);
  installCommands(page);
  // The stage stays as the workbench set it (its list first); the composer opens from 新建图片 or a chosen record. Since the
  // client loads when its surface opens (#150), expanding here would override the workbench's own choice.
  page.restoreDraft();
  page.syncGenerate();
  syncSaving(page);
  life.own(host.onRefresh(event => refreshPage(page, event)));
  let firstVisit = true;
  life.whenVisible(signal => {
    page.s.connectionCardSignal = signal;
    if (!firstVisit) return;
    firstVisit = false;
    const retry = () => {
      if (signal.aborted) return;
      page.say("");
      void refreshPage(page, { trigger: "manual", signal }).catch(error => {
        if (!signal.aborted) page.showFailure(error, uiText.text("images.error.request"), undefined, { retry });
      });
    };
    retry();
  });
}
