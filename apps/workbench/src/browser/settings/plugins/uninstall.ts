import type { PluginDataPlaces } from "@molis-ai/molis-work-contracts/platform/plugin";
import { placeWords } from "../../data-out.js";
import { replaceLinesHtml, type ReplaceLine } from "../../../replace-details.js";
import type { Plugin, PluginPage } from "./page.js";

interface DeleteAsk {
  /** Of the space the page is in: `/projects/<id>`. */
  route(path: string): string;
  /** Taking its data out, where it may keep any: it stands in the question while that is asked. */
  readonly out: HTMLElement | undefined;
  /** Puts the press that does it beside the one that leaves it; that press asks `may` first. */
  go(into: HTMLElement, may: () => boolean): HTMLButtonElement;
  leave(): void;
}

/** What goes for good with a plugin and its data (C-08), space by space, asked right where it was pressed: the same installation is in all of them, and so is what it keeps. */
export function askDelete(page: PluginPage, plugin: Plugin, { route, out, go, leave }: DeleteAsk): HTMLElement {
  const read = globalThis.t.text, { el, button } = page, box = el("div", "plugin-trust-group"), found = el("div"), actions = el("div", "plugin-trust-actions");
  const title = el("strong", "", read("workbench.settings-plugins.uninstall-plugin")), held = el("p", "settings-form-error");
  box.dataset.deleteAsk = plugin.plugin_id;
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", title.textContent!);
  title.tabIndex = -1;
  held.hidden = true;
  held.setAttribute("role", "alert");
  const no = button(read("common.control.cancel"), "secondary");
  no.addEventListener("click", leave);
  actions.append(no);
  const yes = go(actions, () => {
    // Deleted now, what is being taken out would be gone before it is in the file.
    const going = Boolean(out?.querySelector(".data-out__busy"));
    held.textContent = going ? read("workbench.settings-plugins.uninstall-after-export") : "";
    held.hidden = !going;
    return !going;
  });
  yes.dataset.deleteNow = "";
  yes.disabled = true;
  const look = async () => {
    const reading = el("p", "settings-muted", read("workbench.plugin-data.reading"));
    reading.setAttribute("role", "status");
    found.replaceChildren(reading);
    try {
      const { places, unopened } = await molisWorkRequest<PluginDataPlaces>(route("/api/plugin-trust/data/places"), { body: { plugin_id: plugin.plugin_id }, readOnly: true });
      const lines = places.map((place): ReplaceLine => ({ part: "kept", icon: "database", text: place.name,
        detail: [...placeWords(place), ...(place.earlier ? [read("workbench.plugin-data.place-earlier", { count: place.earlier })] : [])].join(" · ") }));
      if (unopened) lines.push({ part: "unopened", icon: "lock", text: read("workbench.settings-plugins.uninstall-unopened", { count: unopened }) });
      found.replaceChildren();
      if (lines.length) found.insertAdjacentHTML("beforeend", replaceLinesHtml(lines));
      else found.append(el("p", "settings-muted", read("workbench.plugin-data.none")));
    } catch (failure) {
      const said = el("p", "settings-form-error");
      said.setAttribute("role", "alert");
      molisWorkRequest.show(said, failure, undefined, { read_again: () => void look() });
      found.replaceChildren(said);
    }
    yes.disabled = false;
  };
  box.append(title, el("p", "", read("workbench.settings-plugins.plugin-uninstalled-its-data-deleted-cannot-be-undone", { plugin: plugin.name })), found, ...(out ? [out] : []), held, actions);
  void look();
  return box;
}
