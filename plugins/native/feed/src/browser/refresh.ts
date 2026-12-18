import type { UiPageData } from "@molis-ai/molis-work-contracts/platform/ui";
import type { FeedStageData, FeedReaderData } from "../query-actions.js";
import type { FeedHost } from "./factory.js";
import { buildFeedStageUiModel, buildFeedReaderUiModel } from "./stage-ui.js";
import { renderFeedWorkbench, renderPersistedFeedItemDetail, renderSourceWorkbench } from "./workbench.js";

/** Initial mount, source history and subsequent updates use the same detached page. */
export function feedSurface(host: FeedHost, reply: UiPageData<unknown>): HTMLElement {
  const model = buildFeedStageUiModel(reply as UiPageData<FeedStageData>, host.route(""));
  const template = document.createElement("template");
  const draw = host.mount?.surface === "source-workbench" ? renderSourceWorkbench : renderFeedWorkbench;
  template.innerHTML = draw(model);
  const element = template.content.firstElementChild;
  if (!(element instanceof HTMLElement)) throw new Error(globalThis.t.text("feed.factory.could-not-refresh-feed"));
  return element;
}

export async function refreshSurface(host: FeedHost, input: Record<string, string>, signal: AbortSignal): Promise<HTMLElement> {
  const page = await host.view.readData({ input, signal });
  signal.throwIfAborted();
  return feedSurface(host, page);
}

export function feedDetail(host: FeedHost, reply: UiPageData<unknown>): string {
  return renderPersistedFeedItemDetail(buildFeedReaderUiModel(reply as UiPageData<FeedReaderData>, host.route("")));
}
