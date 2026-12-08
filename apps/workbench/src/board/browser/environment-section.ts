import type { UiEnvironmentSnapshot, UiLocalePack, UiSkinFile, UiSpecFile } from "@molis-ai/molis-work-contracts/platform/ui";
import { createTextReader, resolveUiEnvironment, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The program of the board's 语言与文字 section (apps/workbench/src/environment-specimens.ts). The page's own `t` reads the words the Host handed it.
 * A switch reloads the board in the chosen language, the same way the product switches: nothing is retranslated in place.
 */
interface SectionData {
  readonly locale: string;
  readonly packs: readonly UiLocalePack[];
  readonly environment: { readonly spec: UiSpecFile; readonly skin: UiSkinFile; readonly snapshots: Readonly<Record<string, UiEnvironmentSnapshot>> };
}

const section = document.getElementById("environment");
const live = section?.querySelector<HTMLElement>("[data-board-env-live]");
const source = section?.querySelector("script[data-board-env-data]")?.textContent;
if (section && live && source) start(section, live, JSON.parse(source) as SectionData);

function start(section: HTMLElement, live: HTMLElement, data: SectionData): void {
  const { locale } = data;
  let added = 1;
  const read = createTextReader({ packs: data.packs, locale });
  const t = (key: string, args?: Record<string, string | number>) => read.text({ owner: "workbench", key, ...(args ? { args: textArgs(args) } : {}) }, { locale });

  /** The page works the snapshot out again with the same function, from the same definitions: they must agree. */
  const { spec, skin, snapshots } = data.environment;
  const same = JSON.stringify(resolveUiEnvironment({ spec, skin, locale: { tag: locale, source: "explicit" } })) === JSON.stringify(snapshots[locale]);
  const line = live.querySelector<HTMLElement>("[data-board-env-snapshot]");
  if (line) { line.dataset.same = String(same); line.textContent = t(same ? "workbench.env.snapshot-same" : "workbench.env.snapshot-differs"); }

  section.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const language = target?.closest<HTMLElement>("[data-board-env-lang]")?.dataset.boardEnvLang;
    if (language) {
      if (language === locale) return;
      const next = new URL(location.href);
      next.searchParams.set("lang", language);
      next.hash = "environment";
      location.replace(next);
      return;
    }
    const rows = live.querySelector("[data-board-env-rows]");
    if (target?.closest("[data-board-env-add-row]") && rows) {
      const row = document.createElement("li");
      row.textContent = t("workbench.env.row", { n: ++added });
      rows.append(row);
    } else if (target?.closest("[data-board-env-add-user]") && rows) {
      // The person's own words, which happen to be an interface word: written once, never looked up.
      const row = document.createElement("li");
      row.translate = false;
      row.textContent = "保存";
      rows.append(row);
    }
  });
  section.dataset.boardEnvShown = locale;
}
