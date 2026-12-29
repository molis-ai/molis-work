import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { bindSideBridge } from "./side-messages.js";
import { bindToolKeys } from "./home-tool-keys.js";
import type { MakeToolbar } from "../contextual/view.js";

export function bindHomeSide(toolbar: MakeToolbar, keys: string[]) {
  bindSideBridge(toolbar);
  bindToolKeys(keys);
  addEventListener("keydown", (event) => {
    if (
      event.key === "Escape" &&
      !event.defaultPrevented &&
      !composing(event) &&
      !document.querySelector("dialog[open],:popover-open:not(.mw-transfer-stage)")
    ) {
      parent.postMessage({ type: "molis:side-close" }, location.origin);
    }
  });
}
