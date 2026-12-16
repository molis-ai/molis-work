import type { MemoryConsumer, MemoryPrefsChange } from "@molis-ai/molis-work-contracts/services/memory";
import { run } from "./commands.js";
import { PREFERENCE_SOURCE, readText } from "./labels.js";
import type { MemoryPage } from "./page.js";
import type { MemoryData } from "./state.js";

type Toggle = "form" | "auto" | "auto_merge" | "learn_from_work" | "learn_from_ui";
function preferencePath(box: HTMLInputElement) {
  const [key, consumer] = box.dataset.memoryPref!.split(".");
  return key === "consumers" ? { consumer: consumer as MemoryConsumer } : { toggle: key as Toggle };
}

export function bindPreferences(page: MemoryPage) {
  const { state, api, root, part } = page;
  const save = (patch: MemoryPrefsChange | null) =>
    run(
      page,
      async () => {
        const saved = await api.savePreference(state.data!.preference_setting!, state.scope, patch);
        Object.assign(state.data!, saved);
      },
      "workbench.settings-memory.saved",
    );

  part("preference-inherit").addEventListener("click", () => save(null));
  root.querySelectorAll<HTMLInputElement>("[data-memory-pref]").forEach((box) => {
    const path = preferencePath(box);
    box.addEventListener("change", () =>
      save(path.consumer ? { consumers: { [path.consumer]: box.checked } } : { [path.toggle!]: box.checked }),
    );
  });
}

export function paintPrefs({ root, part, state }: MemoryPage, data: MemoryData) {
  const { prefs, preference_setting: setting } = data;
  const layer = state.scope;
  part("preference-source").textContent = setting
    ? readText("workbench.settings-memory.value-source", { source: readText(PREFERENCE_SOURCE[setting.source]) })
    : "";
  part("preference-inherit").hidden = !setting || !Object.hasOwn(setting.layers, layer);
  root.querySelectorAll<HTMLInputElement>("[data-memory-pref]").forEach((box) => {
    const path = preferencePath(box);
    box.checked = Boolean(path.consumer ? prefs?.consumers[path.consumer] : prefs?.[path.toggle!]);
    box.disabled = false;
  });
  // "Remember when I ask" has no switch of its own: it follows "Allow remembering", so say so when that is off.
  const askRow = root.querySelector("[data-memory-pref-ask]");
  if (askRow) {
    askRow.setAttribute("aria-disabled", String(!prefs?.form));
    askRow.classList.toggle("is-off", !prefs?.form);
    askRow.querySelector("[data-memory-pref-ask-value]")!.textContent = readText(
      prefs?.form ? "workbench.settings-memory.always" : "workbench.settings-memory.not-in-effect",
    );
    askRow.querySelector("[data-memory-pref-ask-copy]")!.textContent = readText(
      prefs?.form
        ? "workbench.settings-memory.when-say-now-remember-kept-once-told-where"
        : "workbench.settings-memory.allow-remembering-off-ask-keeps-nothing",
    );
  }
}
