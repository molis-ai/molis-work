import { isTerminalOrReconcilingAgentPhase, PLUGIN_RUN_PICTURE_PATH } from "@molis-ai/molis-work-contracts/services/agent-host";
import { pluginRequest } from "@molis-ai/molis-work-plugin-sdk/browser";
import { pictureRow, pictureThumbnail, takenPictures, type PictureData } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { api, openBrowserPanel, sessionPath } from "./helpers.js";
import type { Page } from "./page.js";
import type { RunView } from "./shapes.js";

/** The pictures a round was sent with, under the person's words (A3 「发出后在消息里」), each read back from the platform once. */
export function sentPictures(page: Page, node: HTMLElement, run: RunView) {
  if (node.querySelector(":scope > .mw-pictures")) return;
  const images = run.frozen.image_materials!, row = pictureRow(page.readText("coding.images.sent", { n: images.length }));
  node.append(row);
  void api<{ images: (PictureData & { material_id: string })[] }>(page, sessionPath(page.s.current, run.ref.run_id) + "/images").catch(() => null).then(result => {
    if (!row.isConnected) return;
    for (const image of images) {
      const { item, show } = pictureThumbnail(image.title);
      show(result?.images.find(one => one.material_id === image.material_id));
      row.append(item);
    }
  });
}

/** The pictures a round took of pages. Read from the platform itself: they are the person's, and nothing of the plugin's own ever holds them. */
export function roundPictures({ host, lifetime, s }: Page, block: HTMLElement, run: RunView): HTMLElement[] {
  const { runtimeId: runtime, runtimeSessionId: session } = s;
  const pictures = run.pictures ?? [], stepOf = new Map(pictures.map(({ picture_id, call_id }) => [picture_id, run.activity.find(step => step.call_id === call_id)?.sequence]));
  /** The round changed the project's files after the one and before the other. */
  const changedBetween = (before: { picture_id: string }, after: { picture_id: string }) => {
    const from = stepOf.get(before.picture_id), to = stepOf.get(after.picture_id);
    return from !== undefined && to !== undefined && Boolean(run.turn_changes?.some(change => change.sequence > from && change.sequence < to));
  };
  return takenPictures(block, pictures, async ({ picture_id }) => {
    if (!runtime || !session) return null;
    const at = new URLSearchParams({ runtime, session, run: run.ref.run_id, picture: picture_id });
    return pluginRequest({ pluginRoute: path => host.pluginRoute(path), route: path => host.route(path) }, { scope: lifetime, fallback: "" })<PictureData>("GET", `${PLUGIN_RUN_PICTURE_PATH}?${at}`, undefined, s.viewSignal);
  }, changedBetween, isTerminalOrReconcilingAgentPhase(run.phase) ? undefined : openBrowserPanel);
}
