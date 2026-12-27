import { format, listArg, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import manifest from "./manifest.json" with { type: "json" };

export default function mount(host) {
  const { count } = host.view.initial.data;
  const names = listArg(["Tom's R&D notes", "Team digest"]);
  host.root.innerHTML = "<section><h2>" + t("b7d0c5a2-3f41-4c86-9a5e-2f6d1c8e7b40.main.title") + "</h2><p>" + t("b7d0c5a2-3f41-4c86-9a5e-2f6d1c8e7b40.main.saved", { count })
    + "</p><p>" + t("b7d0c5a2-3f41-4c86-9a5e-2f6d1c8e7b40.main.saved-count", { count }) + "</p><p>" + t("b7d0c5a2-3f41-4c86-9a5e-2f6d1c8e7b40.main.source", { names })
    + "</p><p>" + format.list(manifest.ui.locales.available) + "</p></section>";
}
