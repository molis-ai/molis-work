import { createContext, type Host } from "./context.js";
import { createFields } from "./fields.js";
import { createView } from "./view.js";
import { createRecords } from "./records.js";
import { bindEvents } from "./events.js";

export function mountRules(host: Host) {
  const { root } = host;
  const bench =
    "matches" in root && root.matches("[data-functions=workbench]")
      ? root
      : root.querySelector<HTMLElement>("[data-functions=workbench]");
  if (!bench || bench.dataset.bound === "1") return;
  bench.dataset.bound = "1";
  const context = createContext(bench, host);
  const fields = createFields(context);
  const view = createView(context, fields);
  const records = createRecords(context, fields, view);
  bindEvents(context, fields, view, records);
}
