import type { AgentConversationExport } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { api, sessionPath, type ClickRule } from "./helpers.js";
import type { Page } from "./page.js";

/** The conversation as a file (115-5): the format is chosen in the place of the menu that offered it, and the browser saves it. */
const button = ({ q }: Page) => q<HTMLButtonElement>("#coding-head-more-button");
const formats = ({ q }: Page) => q("#coding-export");

/** One button serves both menus: it is tied to this one for as long as it is open. */
export function openExport(page: Page): void {
  const trigger = button(page), menu = formats(page);
  trigger.setAttribute("popovertarget", menu.id);
  // The menu it was chosen in closes with the press, and puts the keyboard back on its button first.
  page.lifetime.frame(() => menu.showPopover());
}

async function save(page: Page, format: string): Promise<void> {
  const { host, s } = page, file = await api<AgentConversationExport>(page, sessionPath(s.current) + "/export?format=" + encodeURIComponent(format));
  if (!await host.download(new Blob([file.text], { type: file.media_type + ";charset=utf-8" }), file.filename)) return;
  host.showToast(uiText.text(file.hidden ? "coding.export.saved-hidden" : "coding.export.saved", { name: file.filename, count: file.hidden }), { tone: "success" });
}

export const EXPORT_CLICKS: readonly ClickRule[] = [
  ["[data-coding-export]", page => openExport(page)],
  ["[data-coding-export-as]", (page, target) => save(page, target.dataset.codingExportAs!)],
];

export function mountExport(page: Page): void {
  page.lifetime.listen(formats(page), "toggle", event => { if ((event as ToggleEvent).newState === "closed") button(page).setAttribute("popovertarget", "coding-head-more"); });
}
